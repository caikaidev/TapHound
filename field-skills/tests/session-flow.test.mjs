import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,symlinkSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expandFlow,isFlowCheckpointFailure} from '../taphound-flash/scripts/session-flow.mjs';
import {scenarioChecks} from '../taphound-flash/scripts/plan-schema.mjs';
import {eligibleRed} from '../taphound-flash/scripts/attempt-policy.mjs';
import {digest} from '../taphound-flash/scripts/local-history.mjs';

const pkg='dev.taphound.demo';
const tap=id=>({action:'tap',target:{id}});
const expect=id=>({action:'expect',target:{id}});
const checkpoint={action:'waitAll',targets:[{id:'chat_42'},{id:'message_7'}],timeoutMs:1200};
const source={version:2,packageName:pkg,launchMode:'launcher',steps:[tap('im'),tap('room'),checkpoint]};
const cases=['members','more'].map(id=>({id,steps:[tap(id),expect(id+'_panel'),{action:'back'},expect('chat_42')]}));
const spec={version:1,sourceAttempt:'001',checkpoint:2,start:'current',navigationIds:['im','room'],cases};

test('only reviewed paths are expanded and guard assertions cannot count as scenario evidence',()=>{
  const template=JSON.parse(readFileSync(join(import.meta.dirname,'../taphound-flash/templates/session-flow.json')));
  assert.deepEqual(template,spec);
  const {plan,flow}=expandFlow(spec,source);
  assert.equal(plan.launchMode,'current');
  assert.deepEqual(flow.boundaries,[{id:'members',index:0},{id:'more',index:5}]);
  assert.deepEqual(scenarioChecks(plan),[{id:'members',assertionSteps:[2,4]},{id:'more',assertionSteps:[7,9]}]);
  const cold=expandFlow({...spec,start:'navigate'},source);
  assert.equal(cold.plan.launchMode,'launcher');
  assert.deepEqual(cold.plan.steps.slice(0,3),source.steps);
  assert.deepEqual(cold.flow.boundaries.map(x=>x.index),[2,7]);
  assert.equal(eligibleRed({flow,status:'failed',exitCode:1}),false);
  for(const patch of [{navigationIds:['room']},{extra:true},{sourceAttempt:'../other'},{checkpoint:1},
    {cases:[cases[0],cases[0]]},{cases:[{id:'A',steps:[{...expect('x'),scenario:'B'}]}]},
    {cases:[cases[0],{id:'B',steps:[{...expect('x'),newSinceAction:true}]}]},
    {cases:[{id:'A',steps:[tap('x')]}]},{cases:[{id:'A',steps:Array(50).fill(expect('x'))}]}]){
    assert.throws(()=>expandFlow({...spec,...patch},source));
  }
  for(const step of [{action:'type',text:'input'},{action:'back'},{...expect('x'),scenario:'other'},
    {...tap('x'),action:'tapIfPresent'},{...tap('im'),target:{id:'im',match:'prefix'}}]){
    assert.throws(()=>expandFlow(spec,{...source,steps:[step,tap('room'),checkpoint]}));
  }
  assert.throws(()=>expandFlow(spec,{...source,steps:[tap('im'),tap('room'),{...checkpoint,targets:[{id:'a'},{id:'a'}]}]}));
});

function fixture(t){
  const cwd=mkdtempSync(join(tmpdir(),'th-flow-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const path=p=>join(cwd,p);
  const read=p=>readFileSync(path(p),'utf8');
  const json=p=>JSON.parse(read(p));
  const save=(p,x)=>writeFileSync(path(p),JSON.stringify(x));
  const env={...process.env,ADB:join(import.meta.dirname,'fixtures/fake-adb.mjs'),FAKE_UI_XML:'<hierarchy/>',
    FAKE_ADB_TRACE:path('trace'),FAKE_APK_DIGEST:digest('app'),TAPHOUND_ANDROID_COMMAND:path('android')};
  writeFileSync(path('app.apk'),'app');
  // Device state is driven by actual inputs, including the previous execution.
  writeFileSync(path('android'),`#!/usr/bin/env node
const fs=require('node:fs');
const calls=fs.readFileSync('trace','utf8').trim().split('\\n').map(JSON.parse);
let state='home',returned=false;
for(const a of calls){
  if(a[4]==='force-stop'){state='home';returned=false;}
  if(a[3]!=='input')continue;
  if(a[4]==='keyevent'){state='chat';returned=true;continue;}
  state=({'20':'im','70':'chat','120':'members','170':'more'})[a[6]];
}
const bad=process.env.WRONG==='always'||(process.env.WRONG==='after'&&returned);
const ids={home:['im'],im:['room'],chat:[bad?'chat_99':'chat_42','message_7','members','more'],members:['members_panel'],more:['more_panel']}[state];
const content=ids.map((id,i)=>{
 const top=({im:0,room:50,members:100,more:150})[id]??(200+i*50);
 return {resourceId:id,interactions:['CLICKABLE'],bounds:[0,top,100,top+40]};
});
fs.appendFileSync('reads','1');
console.log(JSON.stringify([{type:'APPLICATION',package:'dev.taphound.demo',content}]));
`,{mode:0o700});
  const cli=join(import.meta.dirname,'../taphound-flash/scripts/feedback.mjs');
  const call=(cmd,...args)=>{
    const r=spawnSync(process.execPath,[cli,cmd,'--dir','fb',...args],{cwd,env,timeout:25000,encoding:'utf8'});
    assert.ok(r.stdout,r.stderr);
    return {...JSON.parse(r.stdout),exit:r.status};
  };
  const run=(plan,phase='target-validation')=>{
    save('plan.json',plan);
    return call('run','--phase',phase,'--plan','plan.json','--apk','app.apk','--backend','android-cli');
  };
  const flow=(value=spec)=>{
    save('flow.json',value);
    return call('run','--phase','regression','--flow','flow.json','--backend','android-cli');
  };
  const trace=()=>read('trace').trim().split('\n').map(JSON.parse);
  const metrics=()=>[trace().filter(a=>a[4]==='force-stop').length,
    trace().filter(a=>a[3]==='input'&&a[4]==='tap').length,read('reads').length];
  const ok=result=>assert.equal(result.exit,0,JSON.stringify(result));
  const seed=()=>{ok(call('start','--skill','tap-check','--task','Verify navigation','--media','lite','--device','FAKE123'));};
  return {cwd,path,read,json,save,env,call,run,flow,metrics,ok,seed};
}

test('measured navigation savings with fresh assertions, regression-only gates and clickable report',t=>{
  const f=fixture(t);
  f.seed();
  f.save('impact.json',{version:1,changeIntent:'test',target:{id:'main',expected:'chat open'},
    scenarios:cases.map(({id})=>({id,description:id,intent:'preserve',risk:'medium',required:true})),existingTests:[],risks:[]});
  f.save('oracle.json',{version:1,uncertainties:[],expectations:['target','regression'].map(scope=>({
    id:scope,scope,confidence:'supported',when:'open chat',then:'chat visible',sources:[{kind:'requirement',ref:'test task'}]}))});
  for(const cmd of ['impact','oracle'])f.ok(f.call(cmd,'--file',cmd+'.json'));
  f.ok(f.run(source));
  const diff=(base,after)=>after.map((v,i)=>v-base[i]);
  const first=f.metrics();
  for(const c of cases)f.ok(f.run({...source,steps:[...source.steps,...c.steps]},'regression'));
  const second=f.metrics();
  f.ok(f.flow({...spec,start:'navigate'}));
  const third=f.metrics();
  f.ok(f.flow());
  const fourth=f.metrics();
  const measured=[diff(first,second),diff(second,third),diff(third,fourth)];
  t.diagnostic('force-stops, taps, all layout reads for separate / navigate / current: '+JSON.stringify(measured));
  assert.deepEqual(measured,[[2,6,16],[1,4,12],[0,2,10]]);
  const gate=(key,...extra)=>f.call('gate','--gate',key,'--status','PASS','--attempt','005','--summary','verified',
    '--evidence','attempts/005/evidence/field-result.json',...extra);
  assert.equal(gate('target').code,'FLOW_REGRESSION_ONLY');
  assert.equal(f.call('event','--type','reproduction-not-observed','--attempt','005','--summary','missing',
    '--evidence','attempts/005/attempt.json').code,'INVALID_REPRO');
  f.ok(gate('regression','--scenario','members','--scenario','more'));
  f.ok(f.call('finish','--status','INCONCLUSIVE','--summary','timing fixture'));
  const report=f.json('fb/report.json');
  assert.deepEqual(report.attempts.slice(-2).map(a=>a.flow.avoidedSteps),[2,4]);
  assert.equal(report.verdict,'INCONCLUSIVE');
  assert.match(f.read('fb/report.html'),/href="#a001-2"/);
  assert.match(f.read('fb/report.html'),/省去 4 步/);
  assert.equal(f.json('fb/attempts/005/plan.snapshot.json').steps.length,10);
});

test('a changed record aborts before input, including between cases, with no automatic restart',t=>{
  const f=fixture(t);
  f.seed();f.ok(f.run(source));
  const before=f.metrics();
  f.env.WRONG='always';
  const bad=f.flow();
  assert.equal(bad.exit,4,JSON.stringify(bad));
  const checkBlocked=(attempt,index)=>{
    const raw=f.json('fb/attempts/'+attempt.attempt+'/evidence/field-result.json').failure;
    assert.equal(attempt.exit,4);
    assert.equal(raw.stepIndex,index);
    // A last poll may exceed its deadline. Preserve that read failure instead of
    // turning it into a business mismatch. In either case no input may follow.
    assert.ok(raw.observations.valid>0);
    if(raw.code==='UI_OBSERVATION_UNAVAILABLE'){
      assert.ok(raw.observations.unavailable>0);
      assert.equal(attempt.failure.code,raw.code);
    }else{
      assert.equal(raw.code,'EXPECT_FAILED');
      assert.equal(attempt.failure.code,'FLOW_CHECKPOINT_MISMATCH');
    }
  };
  checkBlocked(bad,0);
  assert.deepEqual(f.metrics().slice(0,2),before.slice(0,2));
  f.env.WRONG='after';
  const later=f.flow({...spec,cases:[{...cases[0],steps:[...cases[0].steps.slice(0,-1),expect('message_7')]},cases[1]]});
  checkBlocked(later,5);
  assert.equal(f.metrics()[1],before[1]+1);
  assert.equal(f.metrics()[0],before[0]);
});

test('reject changed APK, redirected evidence, stale plans, and non-regression calls',t=>{
  const f=fixture(t);
  f.seed();f.ok(f.run(source));
  const before=f.metrics();
  assert.equal(f.call('run','--flow','flow.json','--phase','target-validation').code,'USAGE');
  assert.equal(f.call('run','--flow','flow.json','--phase','regression','--runner','x').code,'USAGE');
  writeFileSync(f.path('app.apk'),'replacement');f.env.FAKE_APK_DIGEST=digest('replacement');
  assert.equal(f.flow().failure?.code,'FLOW_STALE');
  const plan='fb/attempts/001/plan.snapshot.json';
  f.save(plan,{...source,launchMode:'current'});
  assert.equal(f.flow().code,'FLOW_STALE');
  f.save(plan,source);
  const result='fb/attempts/001/evidence/field-result.json';
  renameSync(f.path(result),f.path('redirected'));
  symlinkSync(f.path('redirected'),f.path(result));
  assert.equal(f.flow().code,'FLOW_STALE');
  rmSync(f.path(result));
  renameSync(f.path('redirected'),f.path(result));
  f.save(result,{status:'passed'});
  assert.equal(f.flow().code,'FLOW_STALE');
  assert.deepEqual(f.metrics(),before);
});

test('one changed tracked file or a replaced Oracle invalidates the session route',t=>{
  const f=fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:f.cwd,stdio:'ignore'});
  git('init');
  writeFileSync(f.path('.gitignore'),'*\n!App.kt\n');
  writeFileSync(f.path('App.kt'),'class App');
  git('add','App.kt');
  git('-c','user.name=Tester','-c','user.email=test@example.test','commit','-m','fixture');
  f.seed();f.ok(f.run(source));
  const before=f.metrics();
  writeFileSync(f.path('App.kt'),'class AppChanged');
  assert.equal(f.flow().failure?.code,'STALE_ATTEMPT');
  writeFileSync(f.path('App.kt'),'class App');
  f.save('oracle.json',{version:1,uncertainties:[],expectations:[{id:'test',when:'open',then:'shown',scope:'target',
    confidence:'supported',sources:[{kind:'requirement',ref:'new requirement'}]}]});
  f.ok(f.call('oracle','--file','oracle.json'));
  assert.equal(f.flow().failure?.code,'FLOW_STALE');
  const gaps=f.read('fb/timeline.jsonl').trim().split('\n').map(JSON.parse).filter(e=>e.type==='verification-gap');
  assert.deepEqual(gaps.map(e=>e.evidence),['attempts/002/attempt.json','attempts/003/attempt.json']);
  assert.deepEqual(f.metrics(),before);
});

test('only observed prefix or checkpoint mismatches are setup gaps',()=>{
  const {flow}=expandFlow({...spec,start:'navigate'},source);
  for(const stepIndex of [0,1,2,7,3,8,-1,null]){
    for(const code of ['ACTIVITY_MISMATCH','LEFT_APP','EXPECT_FAILED','UI_OBSERVATION_UNAVAILABLE','APP_CRASHED','TARGET_AMBIGUOUS']){
      const mismatch=['ACTIVITY_MISMATCH','LEFT_APP','EXPECT_FAILED'].includes(code);
      assert.equal(isFlowCheckpointFailure(flow,{stepIndex,code}),mismatch&&[0,1,2,7].includes(stepIndex));
    }
  }
  assert.equal(isFlowCheckpointFailure(flow),false);
});

test('navigation foreground mismatch preserves raw LEFT_APP and stops before dispatch',t=>{
  const f=fixture(t);
  f.seed();f.ok(f.run(source));
  const before=f.metrics();
  const calls=f.read('trace').trim().split('\n').map(JSON.parse).filter(args=>args[3]==='dumpsys').length;
  // One package check and one launcher foreground sample precede the first tap.
  f.env.FAKE_ACTIVITIES=JSON.stringify([...Array(calls+2).fill('topResumedActivity: dev.taphound.demo/.MainActivity'),
    'topResumedActivity: dev.other.app/.OtherActivity']);
  const result=f.flow({...spec,start:'navigate'});
  const raw=f.json('fb/attempts/002/evidence/field-result.json');
  assert.equal(raw.failure?.code,'LEFT_APP');
  assert.equal(raw.failure.stepIndex,0);
  assert.equal(result.failure.code,'FLOW_CHECKPOINT_MISMATCH');
  assert.equal(result.status,'inconclusive');
  assert.equal(result.exit,4);
  assert.equal(f.metrics()[1],before[1]);
});

test('missing primary Flow result closes the attempt as inconclusive with a verification gap',t=>{
  const f=fixture(t);
  f.seed();f.ok(f.run(source));
  // Simulate loss after the runner wrote both files. The redundant result
  // still reports success, but cannot supply the required primary digest.
  writeFileSync(f.path('lose-result.cjs'),`
if(process.argv[1]?.endsWith('field-runner.mjs')){
  const fs=require('node:fs');
  process.once('exit',()=>fs.unlinkSync(process.env.TAPHOUND_EVIDENCE_DIR+'/field-result.json'));
}`);
  f.env.NODE_OPTIONS='--require ./lose-result.cjs';
  const result=f.flow({...spec,cases:[cases[0]]});
  assert.equal(result.exit,4,JSON.stringify(result));
  assert.equal(result.failure.code,'FLOW_STALE');
  const attempt=f.json('fb/attempts/002/attempt.json');
  assert.equal(attempt.status,'inconclusive');
  assert.equal(attempt.exitCode,4);
  assert.equal(attempt.classificationBasis,'flow-result');
  assert.equal(f.json('fb/attempts/002/evidence/result.json').status,'passed');
  const entries=f.read('fb/timeline.jsonl').trim().split('\n').map(JSON.parse).filter(e=>e.attempt==='002');
  assert.deepEqual(entries.slice(-2).map(e=>e.type),['attempt-finished','verification-gap']);
  f.ok(f.call('finish','--status','INCONCLUSIVE','--summary','lost result'));
  assert.equal(f.json('fb/report.json').attempts[1].status,'inconclusive');
});
