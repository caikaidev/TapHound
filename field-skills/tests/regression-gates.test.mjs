import './fixtures/history-home.mjs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=dirname(fileURLToPath(import.meta.url));
const feedback=join(root,'..','taphound-flash','scripts','feedback.mjs');
const fake=join(root,'fixtures','fake-field-runner.mjs');
async function sandbox(fn){const base=await mkdtemp(join(tmpdir(),'tap34-'));try{await fn(base);}finally{await rm(base,{recursive:true,force:true});}}
function call(cwd,args,env={}){const x=spawnSync(process.execPath,[feedback,...args],{cwd,encoding:'utf8',env:{...process.env,...env},timeout:20000});assert.equal(x.signal,null);return {...JSON.parse(x.stdout||'{}'),exit:x.status};}
async function fixture(base,override={}){
  const fb=join(base,'feedback');const planPath=join(base,'plan.json');
  const plan={version:1,packageName:'dev.example.app',steps:[{action:'expect',target:{text:'Done'}}]};await writeFile(planPath,JSON.stringify(plan));
  const impact={version:1,changeIntent:'Preserve other routes while fixing A',target:{id:'A',expected:'Done appears'},scenarios:[{id:'B',description:'Old route works',intent:'preserve',risk:'high',required:true},{id:'C',description:'Other call site works',intent:'preserve',risk:'medium',required:true}],existingTests:[{id:'unit1',command:'node --test test.mjs',required:true}],risks:[],...override};
  const impactFile=join(base,'impact.json');await writeFile(impactFile,JSON.stringify(impact));
  assert.equal(call(base,['start','--dir',fb,'--skill','tap-check','--task','Check changed behavior']).exit,0);
  assert.equal(call(base,['impact','--dir',fb,'--file',impactFile]).exit,0);
  const reviewPath=join(base,'oracle-review.json');await writeFile(reviewPath,JSON.stringify({version:1,expectations:[{id:'A',scope:'target',when:'View target',then:'Done is visible',confidence:'supported',sources:[{kind:'requirement',ref:'task description'}]},{id:'B',scope:'regression',when:'Run other caller',then:'Original behavior remains',confidence:'supported',sources:[{kind:'existing-test',ref:'test of other caller'}]}],uncertainties:[]}));
  assert.equal(call(base,['oracle','--dir',fb,'--file',reviewPath]).exit,0);
  if(impact.existingTests.length===0){await mkdir(join(base,'src/main'),{recursive:true});await writeFile(join(base,'src/main/NoOldTest.kt'),'class NoOldTest {}');assert.equal(call(base,['discover','--dir',fb,'--project',base,'--source','src/main/NoOldTest.kt']).exit,0);}
  return {fb,planPath,impactFile};
}
function link(base,fb,expectation,id,file='evidence/field-result.json'){
  const result=call(base,['event','--dir',fb,'--type','assertion-evaluated','--expectation',expectation,'--attempt',id,
    '--evidence',`attempts/${id}/${file}`,'--status','passed','--strength','direct','--summary','Observed outcome']);
  assert.equal(result.exit,0,JSON.stringify(result));
}
function run(base,fb,planPath,status='passed'){return call(base,['run','--dir',fb,'--plan',planPath,'--runner',fake],{TAPHOUND_TEST_STATUS:status});}
function gate(base,fb,name,other=[]){const at=other.indexOf('--attempt');const id=at>=0?other[at+1]:'001';return call(base,['gate','--dir',fb,'--gate',name,'--status','PASS','--summary',`${name} verified`,'--evidence',`attempts/${id}/attempt.json`,...other]);}
async function report(base,{tests=3,failures=0,skipped=0}={}){
  const file=join(base,`TEST-${tests}-${failures}-${skipped}.xml`);
  const cases=Array.from({length:tests},(_,i)=>{
    const outcome=i<failures?'<failure/>':i<failures+skipped?'<skipped/>':'';
    return `<testcase name="case-${i}">${outcome}</testcase>`;
  });
  await writeFile(file,`<?xml version="1.0"?><testsuite tests="${tests}" failures="${failures}" errors="0" skipped="${skipped}">${cases.join('')}</testsuite>`);
  return file;
}

test('PASS requires three independent gates; a green last command alone is insufficient',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base);
  assert.equal(run(base,fb,planPath).exit,0);
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Incorrect']).code,'GATE_INCOMPLETE');
  assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Still incorrect']).code,'GATE_INCOMPLETE');
}));

test('PASS after target + old unit tests + scenarios B/C; latest attempt may be regression, not target',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base);
  assert.equal(run(base,fb,planPath).exit,0);assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  const unit=call(base,['exec','--dir',fb,'--',process.execPath,'-e','process.stdout.write("# tests 3\\n# pass 3\\n# fail 0\\n")']);assert.equal(unit.exit,0);
  const xml=await report(base);
  assert.equal(gate(base,fb,'existing-tests',['--attempt','002','--test','unit1','--test-report',xml]).exit,0);
  const newPlan=JSON.parse(await readFile(planPath,'utf8'));newPlan.scenarioIds=['B','C'];newPlan.steps=[{action:'expect',target:{text:'B expected'}},{action:'expect',target:{text:'C expected'}}];newPlan.scenarioChecks=[{id:'B',assertionSteps:[0]},{id:'C',assertionSteps:[1]}];await writeFile(planPath,JSON.stringify(newPlan));
  assert.equal(run(base,fb,planPath).exit,0);
  assert.equal(gate(base,fb,'regression',['--attempt','003','--scenario','B','--scenario','C']).exit,0);
  const finish=()=>call(base,['finish','--dir',fb,'--status','PASS','--summary','Attempt']);
  assert.equal(finish().code,'ASSERTION_COVERAGE_MISSING');
  link(base,fb,'A','001');
  link(base,fb,'B','001');
  assert.equal(finish().code,'ASSERTION_COVERAGE_MISSING');
  link(base,fb,'B','003');
  const gateFile=join(fb,'gates/existing-tests.json');
  const saved=await readFile(gateFile,'utf8');
  const altered=JSON.parse(saved);
  altered.reports[0].tests=400;
  await writeFile(gateFile,JSON.stringify(altered));
  assert.equal(finish().code,'TEST_REPORT_CHANGED');
  await writeFile(gateFile,saved);
  const fin=call(base,['finish','--dir',fb,'--status','PASS','--summary','Target and required regressions verified']);assert.equal(fin.exit,0,JSON.stringify(fin));
  assert.deepEqual(fin.testTotals,{reports:1,tests:3,passed:3,failures:0,skipped:0});
  const summary=await readFile(join(fb,'summary.md'),'utf8');assert.match(summary,/existing-tests: \*\*PASS\*\*/);assert.match(summary,/regression: \*\*PASS\*\*/);
  const zip=await readFile(join(fb,'feedback.zip'));assert.ok(zip.includes(Buffer.from('tests/reports/')));assert.ok(zip.includes(Buffer.from('impact/versions/')));
}));

test('existing test report with failures, no tests or all skipped cannot be called passed',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  assert.equal(call(base,['exec','--dir',fb,'--',process.execPath,'-e','']).exit,0);
  for(const opts of [{tests:3,failures:1},{tests:0,failures:0},{tests:2,failures:0,skipped:2}]){
    const xml=await report(base,opts);
    assert.equal(gate(base,fb,'existing-tests',['--attempt','001','--test','unit1','--test-report',xml]).code,'TEST_REPORT_EMPTY');
  }
}));

test('required regression scenario C cannot be silently skipped',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base);
  run(base,fb,planPath);
  assert.equal(gate(base,fb,'regression',['--attempt','001','--scenario','B']).code,'GATE_COVERAGE_MISSING');
}));

test('blocking unverified impact risk prevents PASS even when all gates were marked green',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base,{risks:[{id:'no-test-data',severity:'high',reason:'Cannot test active enterprise session',blocking:true}],existingTests:[],scenarios:[]});
  assert.equal(run(base,fb,planPath).exit,0);assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  for(const name of ['existing-tests','regression'])assert.equal(call(base,['gate','--dir',fb,'--gate',name,'--status','NOT_APPLICABLE','--summary','Analyzed and none applicable','--evidence',name==='existing-tests'?'tests/discovery.json':'impact/plan.json']).exit,0);
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Must refuse']).code,'BLOCKING_RISK');
}));

test('tracked source changes after a green target require rerunning the gate',()=>sandbox(async base=>{
  const git=(...args)=>spawnSync('git',args,{cwd:base,encoding:'utf8'});
  assert.equal(git('init','-q').status,0);await writeFile(join(base,'app.kt'),'class App\n');assert.equal(git('add','app.kt').status,0);
  assert.equal(git('-c','user.email=test@example.com','-c','user.name=Test','commit','-qm','baseline').status,0);
  const {fb,planPath}=await fixture(base,{existingTests:[],scenarios:[]});
  assert.equal(run(base,fb,planPath).exit,0);
  assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  for(const name of ['existing-tests','regression'])assert.equal(call(base,['gate','--dir',fb,'--gate',name,'--status','NOT_APPLICABLE','--summary','none','--evidence',name==='existing-tests'?'tests/discovery.json':'impact/plan.json']).exit,0);
  await writeFile(join(base,'app.kt'),'class App { fun newThing() = 1 }\n');
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Old gate']).code,'STALE_GATE');
}));

test('impact plan updates invalidate previous successful gates',()=>sandbox(async base=>{
  const {fb,planPath,impactFile}=await fixture(base,{existingTests:[],scenarios:[]});
  run(base,fb,planPath);
  gate(base,fb,'target',['--attempt','001']);
  for(const name of ['existing-tests','regression'])call(base,['gate','--dir',fb,'--gate',name,'--status','NOT_APPLICABLE','--summary','none','--evidence',name==='existing-tests'?'tests/discovery.json':'impact/plan.json']);
  const updated=JSON.parse(await readFile(impactFile,'utf8'));updated.changeIntent='New shared state impact';await writeFile(impactFile,JSON.stringify(updated));
  assert.equal(call(base,['impact','--dir',fb,'--file',impactFile]).exit,0);
  const reviewPath=join(base,'oracle-review.json');await writeFile(reviewPath,JSON.stringify({version:1,expectations:[{id:'A',scope:'target',when:'View target',then:'Done is visible',confidence:'supported',sources:[{kind:'requirement',ref:'task description'}]},{id:'B',scope:'regression',when:'Run other caller',then:'Original behavior remains',confidence:'supported',sources:[{kind:'existing-test',ref:'test of other caller'}]}],uncertainties:[]}));
  assert.equal(call(base,['oracle','--dir',fb,'--file',reviewPath]).exit,0);
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Old gates']).code,'STALE_GATE');
}));

test('device binding rejects different serial before executing, and forbids unscoped instrumentation',()=>sandbox(async base=>{
  const fb=join(base,'fb');assert.equal(call(base,['start','--dir',fb,'--skill','tap-fix','--task','Crash','--device','FAKE123']).exit,0);
  assert.equal(call(base,['exec','--dir',fb,'--device','OTHER','--',process.execPath,'-e','process.exit(0)']).code,'DEVICE_CONFLICT');
  assert.equal(call(base,['exec','--dir',fb,'--','adb','-s','OTHER','shell','input','tap','1','2']).code,'DEVICE_CONFLICT');
  assert.equal(call(base,['exec','--dir',fb,'--','./gradlew',':app:connectedDebugAndroidTest']).code,'UNSCOPED_INSTRUMENTATION');
  assert.equal((await readFile(join(fb,'timeline.jsonl'),'utf8')).includes('attempt-started'),false);
}));

test('device PATH guard refuses an untrusted script targeting a different serial',()=>sandbox(async base=>{
  const fb=join(base,'fb'),script=join(base,'wrong.sh'),fakeAdb=join(root,'fixtures','fake-feedback-adb.mjs');
  await writeFile(script,'#!/bin/sh\nadb -s OTHER shell input tap 20 20\n');
  assert.equal(call(base,['start','--dir',fb,'--skill','tap-fix','--task','Device guard','--device','FAKE123']).exit,0);
  const result=call(base,['exec','--dir',fb,'--package','dev.example.app','--','bash',script],{ADB:fakeAdb});
  assert.equal(result.exit,1);
  const output=await readFile(join(fb,'attempts','001','stderr.txt'),'utf8');assert.match(output,/different device/);
  const attempt=JSON.parse(await readFile(join(fb,'attempts','001','attempt.json'),'utf8'));
  assert.equal(attempt.device,'FAKE123');assert.equal(attempt.deviceIsolation,'path-guarded-not-sandboxed');
}));

test('Node TAP parser can evidence existing unit tests instead of assuming build success',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  const log=join(base,'unit.tap');await writeFile(log,'TAP version 13\n1..2\n# tests 2\n# pass 2\n# fail 0\n# skipped 0\n');
  assert.equal(call(base,['exec','--dir',fb,'--',process.execPath,'-e','']).exit,0);
  const result=gate(base,fb,'existing-tests',['--attempt','001','--test','unit1','--test-report',log]);
  assert.equal(result.exit,0,JSON.stringify(result));
}));

test('a regression plan that only declares scenario IDs with no assertion mapping cannot get a green Gate',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base,{existingTests:[],scenarios:[{id:'B',description:'Old behavior still works',intent:'preserve',risk:'high',required:true}]});
  assert.equal(run(base,fb,planPath).exit,0);assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  const p=JSON.parse(await readFile(planPath,'utf8'));p.scenarioIds=['B'];await writeFile(planPath,JSON.stringify(p));
  assert.equal(run(base,fb,planPath).exit,0);
  assert.equal(gate(base,fb,'regression',['--attempt','002','--scenario','B']).code,'GATE_SCENARIO_EVIDENCE');
  const timeline=await readFile(join(fb,'timeline.jsonl'),'utf8');assert.match(timeline,/GATE_SCENARIO_EVIDENCE/);
}));

test('untracked source edits after gates invalidate PASS as well as tracked edits',()=>sandbox(async base=>{
  const git=(...args)=>spawnSync('git',args,{cwd:base,encoding:'utf8'});
  assert.equal(git('init','-q').status,0);await writeFile(join(base,'README.md'),'baseline\n');git('add','README.md');
  assert.equal(git('-c','user.email=test@example.com','-c','user.name=Test','commit','-qm','baseline').status,0);
  const source=join(base,'app','NewFeature.kt');await mkdir(dirname(source),{recursive:true});await writeFile(source,'fun feature() = 1\n');
  const {fb,planPath}=await fixture(base,{existingTests:[],scenarios:[]});
  assert.equal(run(base,fb,planPath).exit,0);assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  for(const name of ['existing-tests','regression'])assert.equal(call(base,['gate','--dir',fb,'--gate',name,'--status','NOT_APPLICABLE','--summary','No test cases','--evidence',name==='existing-tests'?'tests/discovery.json':'impact/plan.json']).exit,0);
  await writeFile(source,'fun feature() = 2\n');
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Must not accept untracked changes']).code,'STALE_GATE');
}));

test('target gate cannot cite impact plan alone instead of actual passing attempt evidence',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base);run(base,fb,planPath);
  const r=call(base,['gate','--dir',fb,'--gate','target','--status','PASS','--attempt','001','--evidence','impact/plan.json','--summary','No actual observed result']);
  assert.equal(r.code,'GATE_EVIDENCE_MISSING');
}));

test('freshly copied JUnit report with an old suite timestamp is stale',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  assert.equal(call(base,['exec','--dir',fb,'--',process.execPath,'-e','']).exit,0);
  const xml=join(base,'cached.xml');
  await writeFile(xml,'<testsuite tests="1" failures="0" errors="0" timestamp="2000-01-01T00:00:00Z"><testcase name="cached"/></testsuite>');
  const stale=gate(base,fb,'existing-tests',['--attempt','001','--test','unit1','--test-report',xml]);
  assert.equal(stale.code,'TEST_REPORT_STALE');
  assert.match(stale.message,/\.\/gradlew .*--rerun-tasks --no-build-cache/);
}));
test('Gradle-backed regression cannot use a green command without test reports',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  assert.equal(call(base,['exec','--dir',fb,'--',process.execPath,'-e','console.log("> Task :app:testDebugUnitTest FROM-CACHE")']).exit,0);
  assert.equal(gate(base,fb,'regression',['--attempt','001','--scenario','B','--scenario','C']).code,'TEST_REPORT_REQUIRED');
}));
test('cannot register a new PASS using an attempt from an older source state',()=>sandbox(async base=>{
  const git=(...args)=>spawnSync('git',args,{cwd:base,encoding:'utf8'});
  assert.equal(git('init','-q').status,0);
  await writeFile(join(base,'app.kt'),'class App\n');
  git('add','app.kt');assert.equal(git('-c','user.email=test@example.com','-c','user.name=Test','commit','-qm','baseline').status,0);
  const {fb,planPath}=await fixture(base);
  assert.equal(run(base,fb,planPath).exit,0);
  await writeFile(join(base,'app.kt'),'class App { fun newThing() = 1 }\n');
  assert.equal(gate(base,fb,'target',['--attempt','001']).code,'STALE_ATTEMPT');
}));

async function boundCase(base) {
  const {fb}=await fixture(base,{scenarios:[{id:'B',description:'App process is running',intent:'preserve',risk:'high',required:true}]});
  const apk=join(base,'app.apk');
  await writeFile(apk,'local build');
  const env={ADB:join(root,'fixtures','fake-feedback-adb.mjs'),FAKE_INSTALLED_SHA:createHash('sha256').update('local build').digest('hex')};
  const exec=(args,extra={})=>call(base,['exec','--dir',fb,...args],{...env,...extra});
  assert.equal(exec(['--device','FAKE123','--package','dev.example.app','--apk',apk,'--',process.execPath,'-v']).exit,0);
  return {fb,apk,env,exec};
}

test('device regression wrappers require matching APK digests at exec and when replaying older gates',()=>sandbox(async base=>{
  const {fb,exec,env}=await boundCase(base);
  const script=join(base,'regression.sh');
  await writeFile(script,'set -e\nadb shell pidof dev.example.app > "$TAPHOUND_EVIDENCE_DIR/pid"\necho ran >> runs\n');
  const args=['--','env','SERIAL=FAKE123','bash',script];
  const mismatch=exec(args,{FAKE_INSTALLED_SHA:'0'.repeat(64)});
  assert.equal(mismatch.exit,4);
  assert.equal(mismatch.failure?.code,'APK_IDENTITY_REQUIRED');
  await assert.rejects(readFile(join(base,'runs')),{code:'ENOENT'});

  const match=exec(args);
  assert.equal(match.exit,0);
  const attemptPath=join(fb,'attempts',match.attempt,'attempt.json');
  const identityPath=join(dirname(attemptPath),'apk-identity.json');
  const attempt=JSON.parse(await readFile(attemptPath,'utf8'));
  const identity=JSON.parse(await readFile(identityPath,'utf8'));
  assert.equal(attempt.deviceVerification,true);
  assert.equal(identity.packageName,'dev.example.app');
  assert.equal(identity.installed.sha256,env.FAKE_INSTALLED_SHA);
  const evidence='attempts/'+match.attempt+'/evidence/';
  const pid=Number(await readFile(join(fb,evidence,'pid'),'utf8'));
  const observed=evidence+'observed.json', result=evidence+'scenario-results.json';
  await writeFile(join(fb,observed),JSON.stringify({measurements:{pid}}));
  await writeFile(join(fb,result),JSON.stringify({version:2,scenarios:[{id:'B',status:'passed',
    assertions:[{id:'pid',operator:'equals',expected:4001,actual:pid,evidence:observed}]}]}));
  const regression=()=>gate(base,fb,'regression',['--attempt',match.attempt,'--scenario','B','--evidence',observed,'--evidence',result]);
  assert.equal(regression().exit,0);

  // Older open journals misclassified the exact same command as a host-only attempt.
  await writeFile(attemptPath,JSON.stringify({...attempt,deviceVerification:false,deviceEvidence:'notRequested',apkAgreement:'unverified'}));
  await writeFile(identityPath,JSON.stringify({serial:'FAKE123',packageName:null,apk:null,agreement:'unverified'}));
  assert.equal(regression().code,'APK_IDENTITY_REQUIRED');
}));

test('host unit tests share a bound case; implicit device access requires an explicit scope',()=>sandbox(async base=>{
  const {fb,apk,exec}=await boundCase(base);
  const hostScript=join(base,'gradlew');
  await writeFile(hostScript,'#!/bin/sh\necho "unit test ran"\n',{mode:0o700});
  const host=exec(['--',hostScript,':app:testDebugUnitTest'],{ADB:'absent-adb'});
  assert.equal(host.exit,0);
  const attempt=JSON.parse(await readFile(join(fb,'attempts',host.attempt,'attempt.json'),'utf8'));
  assert.equal(attempt.deviceVerification,false);
  const xml=await report(base);
  assert.equal(gate(base,fb,'existing-tests',['--attempt',host.attempt,'--test','unit1','--test-report',xml]).exit,0);

  const script=join(base,'wrapper.sh');
  await writeFile(script,'adb shell pidof dev.example.app > device-pids || true\nexit 0\n');
  const hidden=exec(['--','bash',script],{FAKE_INSTALLED_SHA:'0'.repeat(64)});
  assert.equal(hidden.exit,4);
  assert.equal(hidden.failure?.code,'APK_IDENTITY_REQUIRED');
  assert.equal(await readFile(join(base,'device-pids'),'utf8'),'');
  assert.equal(exec(['--package','dev.example.app','--','bash',script]).exit,0);
  assert.equal((await readFile(join(base,'device-pids'),'utf8')).trim(),'4001');

  assert.equal(exec(['--package','dev.second.app','--apk',apk,'--',process.execPath,'-v']).exit,0);
  for(const label of ['android-cli','external-ui']){
    const declared=exec(['--backend',label,'--',process.execPath,'-v']);
    assert.equal(declared.failure?.code,'APK_IDENTITY_REQUIRED');
  }
  const multiple=exec(['--','env','ANDROID_SERIAL=FAKE123','bash',script]);
  assert.equal(multiple.failure?.code,'APK_IDENTITY_REQUIRED');
  assert.match(multiple.failure.message,/--package/);
  assert.equal(exec(['--package','dev.example.app','--','bash',script]).exit,0);
}));

test('a large tracked diff or a lost repository cannot reuse a green source snapshot',()=>sandbox(async base=>{
  const git=(...args)=>assert.equal(spawnSync('git',args,{cwd:base}).status,0);
  git('init','-q');
  const path=join(base,'app.kt');
  await writeFile(path,'class App\n');
  git('add','app.kt');
  git('-c','user.email=test@example.com','-c','user.name=Test','commit','-qm','baseline');
  const {fb,planPath}=await fixture(base,{existingTests:[],scenarios:[]});
  await writeFile(join(base,'未跟踪 source.kt'),'class Feature\n');
  assert.equal(run(base,fb,planPath).exit,0);
  assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  await writeFile(path,'// changed\n'.repeat(660000));
  assert.equal(gate(base,fb,'target',['--attempt','001']).code,'STALE_ATTEMPT');
  assert.equal(call(base,['finish','--dir',fb,'--status','PASS','--summary','Old']).code,'STALE_GATE');
  const other=await mkdtemp(join(tmpdir(),'outside-'));
  try{
    const result=call(other,['finish','--dir',fb,'--status','PASS','--summary','Wrong root']);
    assert.equal(result.code,'SOURCE_SNAPSHOT_INCOMPLETE');
  }finally{await rm(other,{recursive:true,force:true});}
}));

test('target and regression must be distinct in either order, including replacements',()=>sandbox(async base=>{
  const scenarios=[{id:'B',required:true,description:'history',intent:'preserve',risk:'high'}];
  const {fb,planPath}=await fixture(base,{scenarios});
  const plan=JSON.parse(await readFile(planPath,'utf8'));
  await writeFile(planPath,JSON.stringify({...plan,scenarioIds:['B'],scenarioChecks:[{id:'B',assertionSteps:[0]}]}));
  assert.equal(run(base,fb,planPath).exit,0);
  assert.equal(run(base,fb,planPath).exit,0);
  const target=id=>gate(base,fb,'target',['--attempt',id]);
  const regression=id=>gate(base,fb,'regression',['--attempt',id,'--scenario','B']);
  assert.equal(regression('001').exit,0);
  assert.equal(target('001').code,'GATE_ATTEMPT_REUSED');
  assert.equal(target('002').exit,0);
  assert.equal(regression('002').code,'GATE_ATTEMPT_REUSED');
  assert.equal(target('001').code,'GATE_ATTEMPT_REUSED');
}));

test('JUnit leaf totals cannot turn missing testcase details into passing tests',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  const file=join(base,'leaf.xml');
  const skipped='<testcase name="ignored"><skipped/></testcase>';
  const ok='<testcase name="ran"/>';
  assert.equal(call(base,['exec','--dir',fb,'--',process.execPath,'-v']).exit,0);
  const verify=async xml=>{
    await writeFile(file,xml);
    return gate(base,fb,'existing-tests',['--attempt','001','--test','unit1','--test-report',file]);
  };
  for(const xml of [
    '<testsuite tests="3">'+skipped+'</testsuite>',
    '<testsuite tests="0">'+ok+'</testsuite>',
    '<testsuite tests="1">'+ok+skipped+'</testsuite>',
    '<testsuites tests="3"><testsuite tests="3">'+skipped+'</testsuite></testsuites>'
  ]){
    const result=await verify(xml);
    assert.equal(result.code,'TEST_REPORT_UNRECOGNIZED',JSON.stringify(result));
  }
  for(const xml of [
    '<testsuite tests="2">'+ok+skipped+'</testsuite>',
    '<testsuite>'+ok+skipped+'</testsuite>',
    '<testsuite tests="2" skipped="1"/>'
  ]){
    assert.deepEqual((await verify(xml)).reports,[{tests:2,passed:1,failures:0}]);
  }
}));

test('JUnit aggregate with an unsuccessful later sibling cannot establish PASS',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  const file=join(base,'suite.xml');
  const ok='<testsuite tests="1"><testcase name="ok"/></testsuite>';
  const failed='<testsuite tests="1" failures="1"><testcase name="bad"><failure/></testcase></testsuite>';
  assert.equal(call(base,['exec','--dir',fb,'--',process.execPath,'-v']).exit,0);
  const verify=()=>gate(base,fb,'existing-tests',['--attempt','001','--test','unit1','--test-report',file]);
  await writeFile(file,'<testsuites>'+ok+failed+'</testsuites>');
  assert.equal(verify().code,'TEST_REPORT_EMPTY');
  await writeFile(file,'<testsuites tests="2" failures="0">'+ok+failed+'</testsuites>');
  assert.equal(verify().code,'TEST_REPORT_EMPTY');
  await writeFile(file,'<testsuites><testsuite tests="2">'+ok+ok+'</testsuite></testsuites>');
  assert.deepEqual(verify().reports,[{tests:2,passed:2,failures:0}]);
  await writeFile(file,ok);
  assert.equal(gate(base,fb,'existing-tests',['--attempt','001','--test','unit1','--test-report',file,'--test-report',file]).code,'TEST_REPORT_DUPLICATE');
  for(const xml of [ok.replace('tests="1"','tests="7"'),'<testsuites tests="1">'+ok+ok+'</testsuites>','<testsuites>'+ok+'<testsuite/></testsuites>']){
    await writeFile(file,xml);
    assert.equal(verify().code,'TEST_REPORT_UNRECOGNIZED');
  }
  await writeFile(file,'<testsuites><testsuite tests="1" skipped="1"/></testsuites>');
  assert.equal(verify().code,'TEST_REPORT_EMPTY');
}));

test('Android test variants are inventoried and block old-test N/A',()=>sandbox(async base=>{
  const {fb}=await fixture(base,{existingTests:[]});
  for(const variant of ['testDebug','androidTestPaidRelease']){
    const path=join(base,'src',variant,'java');
    await mkdir(path,{recursive:true});
    await writeFile(join(path,'FeatureTest.kt'),'class FeatureTest {}');
  }
  const result=call(base,['discover','--dir',fb,'--project',base,'--source','src/main/NoOldTest.kt']);
  assert.equal(result.testFiles,2);
  assert.equal(result.candidateTests.length,2);
  const custom=join(base,'src','integrationTest');
  await mkdir(custom);
  await writeFile(join(custom,'Flow.kt'),'class Flow {}');
  const discover=(...extra)=>call(base,['discover','--dir',fb,'--project',base,'--source','src/main/NoOldTest.kt',...extra]);
  assert.equal(discover().scanComplete,false);
  assert.equal(discover('--test-source-set','integrationTest','--test-source-set','typo').scanComplete,false);
  const expanded=discover('--test-source-set','integrationTest');
  assert.equal(expanded.scanComplete,true);
  assert.equal(expanded.candidateTests.length,3);
  const skip=call(base,['gate','--dir',fb,'--gate','existing-tests','--status','NOT_APPLICABLE','--summary','none','--evidence','tests/discovery.json']);
  assert.equal(skip.code,'TEST_CANDIDATES_UNREVIEWED');
}));

test('same-package final checks must agree on the build while host tests remain independent',()=>sandbox(async base=>{
  const {fb,exec,apk}=await boundCase(base);
  const original=await readFile(apk);
  assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
  const host=call(base,['exec','--dir',fb,'--',process.execPath,'-v']);
  assert.equal(gate(base,fb,'existing-tests',['--attempt',host.attempt,'--test','unit1','--test-report',await report(base)]).exit,0);
  const verify=async bytes=>{
    await writeFile(apk,bytes);
    const result=exec(['--package','dev.example.app','--',process.execPath,'-v'],{FAKE_INSTALLED_SHA:createHash('sha256').update(bytes).digest('hex')});
    assert.equal(result.exit,0);
    const prefix='attempts/'+result.attempt+'/evidence/';
    const evidence=prefix+'observed.json', scenarios=prefix+'scenario-results.json';
    await writeFile(join(fb,evidence),JSON.stringify({measurements:{alive:true}}));
    await writeFile(join(fb,scenarios),JSON.stringify({version:2,scenarios:[{id:'B',status:'passed',
      assertions:[{id:'alive',operator:'equals',actual:true,expected:true,evidence}]}]}));
    assert.equal(gate(base,fb,'regression',['--attempt',result.attempt,'--scenario','B','--evidence',scenarios,'--evidence',evidence]).exit,0);
    link(base,fb,'A','001','stdout.txt');
    link(base,fb,'B',result.attempt,'evidence/observed.json');
    return call(base,['finish','--dir',fb,'--status','PASS','--summary','one build']);
  };
  assert.equal((await verify('other build')).code,'APK_BUILD_CHANGED');
  assert.equal((await verify(original)).status,'PASS');
}));

test('gate rejects oversized required evidence before hashing and can be retried',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base);
  assert.equal(run(base,fb,planPath).exit,0);
  const path='attempts/001/evidence/trace.bin';
  await writeFile(join(fb,path),'');
  await truncate(join(fb,path),33*1024*1024);
  assert.equal(gate(base,fb,'target',['--attempt','001','--evidence',path]).code,'FEEDBACK_CORE_OMITTED');
  assert.equal(gate(base,fb,'target',['--attempt','001']).exit,0);
}));

test('impact explains one regression gate across separate exec attempts',()=>sandbox(async base=>{
  const {fb,impactFile}=await fixture(base);
  const result=call(base,['impact','--dir',fb,'--file',impactFile]);
  assert.match(result.regressionHint,/2 required.*--scenario B --scenario C.*--attempt/);
  const args=[];
  for(const id of ['B','C']){
    const run=call(base,['exec','--dir',fb,'--test-report',id+'.xml','--',process.execPath,'-e',`
      const fs=require('node:fs'),dir=process.env.TAPHOUND_EVIDENCE_DIR;
      fs.writeFileSync('${id}.xml','<testsuite tests="1"/>');
      console.log('> Task :app:testDebugUnitTest');
      const evidence='attempts/'+process.env.TAPHOUND_ATTEMPT+'/evidence/observed.json';
      fs.writeFileSync(dir+'/observed.json',JSON.stringify({measurements:{seen:true}}));
      fs.writeFileSync(dir+'/scenario-results.json',JSON.stringify({version:2,scenarios:[{
        id:'${id}',status:'passed',assertions:[{id:'seen',operator:'equals',expected:true,actual:true,evidence}]
      }]}));`]);
    assert.equal(run.exit,0,JSON.stringify(run));
    const prefix='attempts/'+run.attempt+'/evidence/';
    args.push('--scenario',id,'--attempt',run.attempt,'--evidence',prefix+'scenario-results.json','--evidence',prefix+'observed.json');
  }
  const pass=gate(base,fb,'regression',args);
  assert.equal(pass.exit,0,JSON.stringify(pass));
  assert.deepEqual(pass.attempts,['001','002']);
  assert.equal(pass.reports.length,2);
}));

test('exec rejects invalid assertion shapes, missing files and mismatched observations early',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  for(const kind of ['null','missing','mismatch','escape']){
    const run=call(base,['exec','--dir',fb,'--',process.execPath,'-e',`
      const fs=require('node:fs'),dir=process.env.TAPHOUND_EVIDENCE_DIR;
      const evidence='attempts/'+process.env.TAPHOUND_ATTEMPT+'/evidence/'+('${kind}'==='escape'?'../':'')+'observed.json';
      if('${kind}'!=='missing')fs.writeFileSync(dir+'/observed.json','{}');
      fs.writeFileSync(dir+'/scenario-results.json',JSON.stringify({version:2,scenarios:[{
        id:'C',status:'passed',assertions:['${kind}'==='null'?null:{id:'seen',operator:'equals',expected:true,actual:true,evidence}]
      }]}));`]);
    assert.equal(run.exit,4,JSON.stringify(run));
    assert.equal(run.failure.code,kind==='mismatch'?'CUSTOM_OBSERVATION_MISMATCH':'CUSTOM_ASSERTION_UNVERIFIED');
    if(kind==='mismatch')assert.match(run.failure.message,/measurements/);
  }
}));

test('task-scoped Gradle batches check all reports before PASS and gate consumes saved copies',()=>sandbox(async base=>{
  const {fb,impactFile}=await fixture(base);
  const preview=call(base,['impact','--dir',fb,'--file',impactFile,'--check-only']);
  assert.equal(preview.status,'valid');
  const rows=['a','b','a'].map(task=>({task:':'+task+':test',classes:['demo.'+task]}));
  await writeFile(join(base,'tasks.json'),JSON.stringify(rows));
  await writeFile(join(base,'gradlew'),`#!/bin/sh
set -e
for m in a b; do
  mkdir -p "$m/build/test-results/test"
  echo "<testsuite name='demo.$m' tests='1'/>" > "$m/build/test-results/test/TEST-demo.$m.xml"
done
`,{mode:0o700});
  const args=['exec','--dir',fb,'--gradle-tests','tasks.json'];
  const check=call(base,[...args,'--check-only']);
  assert.equal(check.exit,0);
  assert.deepEqual(check.command,['./gradlew',':a:test','--rerun','--tests','demo.a',':b:test','--rerun','--tests','demo.b']);
  const r=call(base,args);
  assert.equal(r.testTotals?.passed,2,JSON.stringify(r));
  assert.equal(r.attempt,'001');
  await rm(join(base,'a','build'),{recursive:true});
  const selected=['--attempt','001','--test','unit1'];
  assert.equal(gate(base,fb,'existing-tests',[...selected,'--check-only']).status,'valid');
  await assert.rejects(readFile(join(fb,'gates','existing-tests.json')),{code:'ENOENT'});
  assert.equal(gate(base,fb,'existing-tests',selected).reports.length,2);
  await writeFile(join(base,'gradlew'),'#!/bin/sh\nexit 0\n');
  assert.equal(call(base,args).failure.code,'TEST_REPORT_MISSING');
  const xml='b/build/test-results/test/TEST-demo.b.xml';
  const stale=call(base,['exec','--dir',fb,'--test-report',xml,'--',process.execPath,'--version']);
  assert.equal(stale.failure.code,'TEST_REPORT_STALE');
}));

test('pipeline failure and missing declared observations cannot silently pass',()=>sandbox(async base=>{
  const {fb}=await fixture(base);
  const exec=(...args)=>call(base,['exec','--dir',fb,...args]);
  assert.equal(exec('--','bash','-c','exit 9 | tail -4').exitCode,9);
  assert.equal(exec('--','sh','-c','false | tail -4').code,'UNSAFE_PIPELINE');
  assert.equal(exec('--','sh','-c',`echo 'Hello|World' || false`).exit,0);
  assert.equal(exec('--scenario','B','--',process.execPath,'--version').failure.code,'GATE_SCENARIO_EVIDENCE');
  const before=await readFile(join(fb,'timeline.jsonl'),'utf8');
  assert.equal(gate(base,fb,'target',['--attempt','001','--check-only']).code,'GATE_ATTEMPT_FAILED');
  assert.equal(await readFile(join(fb,'timeline.jsonl'),'utf8'),before);
  gate(base,fb,'target',['--attempt','001']);
  const metrics=JSON.parse(await readFile(join(fb,'metrics.json')));
  assert.equal(metrics.gateFailures.count,1);
  assert.equal(metrics.gateFailures.byCode.GATE_ATTEMPT_FAILED,1);
}));

test('shell pipeline protection respects long options and script arguments', async()=>{
  const {protectPipeline}=await import('../taphound-flash/scripts/gradle-tests.mjs');
  for(const options of [['--norc'],['--noprofile','--norc','-o','errexit'],['--rcfile','/dev/null']]){
    const cmd=['bash',...options,'-c','false | true'];
    protectPipeline(cmd);
    assert.deepEqual(cmd,['bash',...options,'-o','pipefail','-c','false | true']);
    assert.equal(spawnSync(cmd[0],cmd.slice(1)).status,1);
  }
  for(const shell of ['sh','bash','dash','zsh']){
    for(const prefix of [['verify.sh'],['--','verify.sh'],['-o','errexit','verify.sh']]){
      const cmd=[shell,...prefix,'-c','Saved|Done'];
      const original=[...cmd];
      protectPipeline(cmd);
      assert.deepEqual(cmd,original);
    }
  }
});

test('pipeline checks follow -c through option clusters and end-of-options markers',async()=>{
  const {protectPipeline}=await import('../taphound-flash/scripts/gradle-tests.mjs');
  const common=[['-c','--'],['-c','-e'],['-co','errexit']];
  for(const options of [...common,['-oc','errexit'],['-oe','errexit','-c'],['-Oc','extglob'],['-oo','errexit','nounset','-c']]){
    const cmd=['bash',...options,'false | true'];
    protectPipeline(cmd);
    assert.equal(spawnSync('bash',cmd.slice(1)).status,1,cmd.join(' '));
  }
  for(const options of [...common,['-oerrexit','-c']]){
    const cmd=['zsh',...options,'false | true'];
    protectPipeline(cmd);
    assert.ok(cmd.includes('pipefail'));
  }
  for(const shell of ['sh','dash']){
    for(const options of common){
      assert.throws(()=>protectPipeline([shell,...options,'false | true']),{code:'UNSAFE_PIPELINE'});
    }
  }
  const cmd=['bash','-c','--','echo ok','Saved|Done'];
  protectPipeline(cmd);
  assert.equal(cmd.includes('pipefail'),false);
});

test('a symlinked workspace excludes only its journal from untracked source',()=>sandbox(async base=>{
  const {symlink}=await import('node:fs/promises');
  const {captureGit}=await import('../taphound-flash/scripts/source-snapshot.mjs');
  const repo=join(base,'repo'),alias=join(base,'alias');
  await mkdir(repo);
  await symlink(repo,alias,'dir');
  const git=(...args)=>assert.equal(spawnSync('git',args,{cwd:repo}).status,0);
  git('init','-q');
  git('-c','user.email=test@example.com','-c','user.name=Test','commit','--allow-empty','-qm','baseline');
  const journal=join(alias,'feedback');
  await mkdir(journal);
  await writeFile(join(journal,'log.txt'),'evidence');
  await writeFile(join(repo,'app.kt'),'class App');
  const snapshot=await captureGit(repo,journal);
  assert.equal(snapshot.sourceSnapshotComplete,true);
  assert.equal(snapshot.status,'?? app.kt');
}));

test('Plan v2 binds regression coverage to named assertions in the frozen plan',()=>sandbox(async base=>{
  const {fb,planPath}=await fixture(base);
  const plan={version:2,packageName:'dev.example.app',steps:[
    {action:'waitAll',scenario:'B',targets:[{text:'Saved'},{id:'title'}]},
    {action:'expect',scenario:'C',target:{text:'Other caller'}}
  ]};
  await writeFile(planPath,JSON.stringify(plan));
  assert.equal(run(base,fb,planPath).exit,0);
  const args=['--attempt','001','--scenario','B','--scenario','C'];
  const pass=gate(base,fb,'regression',args);
  assert.equal(pass.exit,0,JSON.stringify(pass));
}));
