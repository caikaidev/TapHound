import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateLogChecks, LogcatObserver } from '../taphound-flash/scripts/logcat-evidence.mjs';
const exec=promisify(execFile);
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const runner=join(root,'taphound-flash','scripts','field-runner.mjs');
const fakeAdb=join(root,'tests','fixtures','fake-adb.mjs');
const basePlan={version:2,verificationMode:'full',packageName:'dev.taphound.demo',steps:[{action:'tap',target:{id:'save'}},{action:'expect',target:{text:'Saved'}}],logChecks:[
  {id:'request-start',fromStep:0,messageContains:'start key=Q9',sourceRef:'src/logging/Facade.kt:call',orderGroup:'save'},
  {id:'persisted',fromStep:0,messageContains:'persisted key=Q9',sourceRef:'src/storage/Repo.kt:call',orderGroup:'save'}
]};
async function run(t,variant,plan=basePlan,prepend='') {
  const dir=await mkdtemp(join(tmpdir(),'taphound-log-v3-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const log=join(dir,'device.log'); const p=join(dir,'plan.json');const out=join(dir,'run');
  await writeFile(log,prepend);await writeFile(p,JSON.stringify(plan));
  const env={...process.env,ADB:fakeAdb,FAKE_UI_XML:
    '<hierarchy><node package="dev.taphound.demo" text="Saved" resource-id="save" clickable="true" bounds="[1,1][50,50]"/></hierarchy>',
    TAPHOUND_MCP_COMMAND:'___MCP_NOT_INSTALLED___',FAKE_LOG_FILE:log,SIM_VARIANT:variant};
  try {const r=await exec(process.execPath,[runner,'run',p,'--backend','adb','--out',out],{env,timeout:15000});return {code:0,result:JSON.parse(r.stdout),out};}
  catch(e){if(typeof e.code==='number'&&e.stdout)return {code:e.code,result:JSON.parse(e.stdout),out};throw e;}
}
test('source-derived messages match despite wrapper and custom tag prefixes',async t=>{
  const {code,result,out}=await run(t,'pass',basePlan,'10-30 13:00:00.000  4242  4242 I Wrapped/LogProxy: persisted key=Q9\n');
  assert.equal(code,0);assert.equal(result.status,'passed');assert.equal(result.logcat.status,'passed');
  assert.equal(result.logcat.checks[0].observedCount,1);
  assert.equal(result.logcat.checks[1].observedCount,1);
  assert.ok((await readFile(join(out,'logcat.txt'),'utf8')).includes('StorageFacade'));
});
test('missing actual path event is INCONCLUSIVE, not a false green',async t=>{
  const {code,result}=await run(t,'partial');
  assert.equal(code,4);assert.equal(result.status,'inconclusive');
  assert.equal(result.failure.code,'LOG_EVIDENCE_INSUFFICIENT');
});
test('out-of-order logs fail the causal chain',async t=>{
  const {code,result}=await run(t,'reverse');
  assert.equal(code,1);assert.equal(result.status,'failed');
  assert.equal(result.failure.code,'LOG_CHAIN_MISMATCH');
});
test('forbidden error event within action window fails',async t=>{
  const plan={...basePlan,logChecks:[...basePlan.logChecks,{id:'forbidden',fromStep:0,messageContains:'error invalid state key=Q9',maxCount:0,sourceRef:'src/logging/Error.kt'}]};
  const {code,result}=await run(t,'forbidden',plan);
  assert.equal(code,1);assert.equal(result.status,'failed');
});
test('full-chain mode with no log oracle cannot greenlight UI-only',async t=>{
  const {code,result}=await run(t,'pass',{...basePlan,logChecks:undefined});
  assert.equal(code,4);assert.equal(result.failure.code,'LOG_ORACLE_NOT_DEFINED');
});
test('invalid log matching regex is rejected before any device work',async t=>{
  const {code,result}=await run(t,'pass',{...basePlan,logChecks:[{id:'invalid',fromStep:0,messageRegex:'('}]});
  assert.equal(code,2);assert.equal(result.code,'PLAN_INVALID');
});

test('each Logcat check has its own inclusive deadline and toStep closes at the step boundary',()=>{
  const steps=[{startedAtMs:100,finishedAtMs:200},{startedAtMs:200,finishedAtMs:300}];
  const entries=[99,100,200,400,401,500].map((receivedAtMs,sequence)=>({receivedAtMs,sequence,raw:'saved',message:'saved'}));
  const common={fromStep:0,messageContains:'saved'};
  const checks=[
    {...common,id:'short',timeoutMs:100,minCount:3,maxCount:3},
    {...common,id:'long',timeoutMs:200,minCount:5,maxCount:5},
    {...common,id:'bounded',toStep:0,timeoutMs:20000,minCount:2,maxCount:2},
    {...common,id:'no-grace',timeoutMs:0,minCount:2,maxCount:2},
    {...common,id:'unexecuted',toStep:2}
  ];
  const result=evaluateLogChecks(checks,steps,{ready:true,entries},300);
  assert.deepEqual(result.checks.map(check=>[check.status,check.observedCount]),
    [['passed',3],['passed',5],['passed',2],['passed',2],['notRun',undefined]]);
});

test('runner finishes a step-bounded Logcat check without waiting its 20 second post-UI budget',async t=>{
  const check={id:'forbidden',fromStep:0,toStep:1,timeoutMs:20000,messageContains:'unexpected error',maxCount:0};
  const {code,result}=await run(t,'pass',{...basePlan,verificationMode:'smoke',logChecks:[check]});
  assert.equal(code,0);
  assert.equal(result.logcat.checks[0].status,'passed');
});

for (const variant of ['busy', 'busy-fatal']) {
  test(`Field Runner observes late events after 26000 unrelated lines (${variant})`, async t => {
    const check = {id:'no-crash', fromStep:0, tagRegex:'^AndroidRuntime$', messageRegex:'FATAL', maxCount:0};
    const {code,result,out} = await run(t,variant,{...basePlan, logChecks:[...basePlan.logChecks,check]});
    assert.equal(code, variant === 'busy' ? 0 : 1, JSON.stringify(result.failure));
    assert.equal(result.logcat.complete, true);
    assert.ok(result.logcat.scannedLines >= 26002);
    assert.deepEqual(result.logcat.checks.map(check => check.observedCount), [1,1,variant === 'busy' ? 0 : 1]);
    const lines = (await readFile(join(out,'logcat.txt'),'utf8')).trimEnd().split('\n');
    assert.equal(lines.length, result.logcat.lines);
    assert.ok(lines.length < 100);
    for (const check of result.logcat.checks) {
      for (const evidence of check.matchingLines) {
        assert.equal(createHash('sha256').update(lines[evidence.line - 1]).digest('hex'), evidence.sha256);
      }
    }
  });
}

test('losing matching lines leaves an upper-bound check inconclusive', () => {
  const checks = [
    {id:'received', fromStep:0, messageContains:'event'},
    {id:'no-fatal', fromStep:0, messageContains:'FATAL', maxCount:0}
  ];
  const observer = new LogcatObserver('FAKE123', fakeAdb, checks);
  observer.onLine(`TapHoundFieldProbe: ${observer.marker}`);
  for (let i = 0; i <= 25000; i++) observer.onLine('event');
  const result = evaluateLogChecks(checks, [{startedAtMs:0}], observer, Date.now());
  assert.equal(result.complete, false);
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.checks[1].status, 'inconclusive');
});

test('input windows exclude loading logs, including when no dispatch was possible',()=>{
  const checks=[{id:'commit',fromStep:0,messageContains:'saved'}];
  const entry=receivedAtMs=>({receivedAtMs,sequence:0,raw:'saved',message:'saved'});
  for(const action of ['tap','type','back','longPress','swipe','tapIfPresent']){
    const step={action,startedAtMs:20,finishedAtMs:200};
    const evaluate=entries=>evaluateLogChecks(checks,[step],{ready:true,entries},200);
    assert.equal(evaluate([entry(50)]).status,'inconclusive');
    assert.equal(evaluate([entry(50)]).checks[0].status,'notRun');
    step.dispatchedAtMs=100;
    assert.equal(evaluate([entry(50)]).status,'inconclusive');
    const result=evaluate([entry(50),entry(100)]);
    assert.equal(result.status,'passed');
    assert.equal(result.checks[0].observedCount,1);
    assert.equal(result.checks[0].windowStartMs,100);
  }
});
