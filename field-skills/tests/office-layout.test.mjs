// Offline only. State follows fake ADB mutations, never the number of UI reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const pkg='dev.taphound.demo';
const tap=id=>({action:'tap',target:{id}});
const expect=id=>({action:'expect',target:{id}});
const all=(...targets)=>({action:'waitAll',targets});
const view=(id,y,text)=>({'resource-id':id,text,interactions:['CLICKABLE'],bounds:[0,y,100,y+40]});
const app=(...content)=>({type:'APPLICATION',package:pkg,content});
const read=file=>readFileSync(file,'utf8');

function run(t,skill,frames,steps,launchMode='current'){
  const dir=mkdtempSync(join(tmpdir(),'th-office-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=name=>join(dir,name);
  execFileSync(process.execPath,[join(import.meta.dirname,'../../scripts/pack-standalone.mjs'),dir]);
  execFileSync('unzip',['-q',path(skill+'.zip'),'-d',dir]);
  writeFileSync(path('frames.json'),JSON.stringify(frames));
  writeFileSync(path('plan.json'),JSON.stringify({version:2,packageName:pkg,launchMode,steps,timeoutMs:3000}));
  writeFileSync(path('android'),`#!/usr/bin/env node
const fs=require('node:fs');
const trace=fs.readFileSync('trace','utf8').trim().split('\\n').map(JSON.parse);
const actions=trace.filter(a=>a[3]==='input'||a[3]==='monkey'||a[4]==='force-stop');
const frames=JSON.parse(fs.readFileSync('frames.json','utf8'));
console.log(JSON.stringify(frames[actions.length]));
`,{mode:0o700});
  const runner=path(skill+'/taphound-flash/scripts/field-runner.mjs');
  const result=spawnSync(process.execPath,[runner,'run','plan.json','--device','FAKE123','--backend','android-cli','--out','out'],{
    cwd:dir,timeout:20000,encoding:'utf8',env:{PATH:process.env.PATH,TAPHOUND_HOME:path('home'),
      ADB:join(import.meta.dirname,'fixtures/fake-adb.mjs'),FAKE_ADB_TRACE:path('trace'),
      FAKE_UI_XML:'<hierarchy/>',TAPHOUND_ANDROID_COMMAND:path('android')}
  });
  assert.ok(result.stdout,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(result.status,({passed:0,failed:1,inconclusive:4})[report.status],result.stdout);
  const actions=read(path('trace')).trim().split('\n').map(JSON.parse)
    .filter(a=>a[3]==='input'||a[3]==='monkey'||a[4]==='force-stop').map(a=>a.slice(3).join(' '));
  return {report,actions,path};
}

test('MAIL-02 simulation reopens the saved draft and never taps send',t=>{
  const editor=app(view('subject',0),view('body',50),view('save',100),view('send',150));
  const saved=app(view('draft_42',0,'Subject'));
  const reopened=app(view('draft_42',0),view('subject',50,'Subject'),view('body',100,'Body'),view('draft',150));
  const {report,actions}=run(t,'tap-check',[editor,editor,editor,editor,editor,saved,reopened],[
    expect('subject'),tap('subject'),{action:'type',text:'Subject'},tap('body'),{action:'type',text:'Body'},
    tap('save'),expect('draft_42'),tap('draft_42'),all({id:'draft_42'},{text:'Subject'},{text:'Body'},{id:'draft'})
  ]);
  assert.equal(report.status,'passed');
  assert.deepEqual(actions,['input tap 50 20','input text Subject','input tap 50 70','input text Body','input tap 50 120','input tap 50 20']);
});

test('IM-02 simulation checks the mention identifier after re-entry despite identical display names',t=>{
  const old=app(view('message_7',0,'old'),view('member_3',50,'Sam'),view('edit',100));
  const edited=app(view('message_7',0,'updated'),view('member_3',50,'Sam'));
  const editor=app(view('save',0));
  const proof=all({id:'message_7'},{text:'updated'},{id:'member_3'});
  const frames=[old,editor,editor,edited,app(view('thread',0))];
  const steps=[
    expect('member_3'),tap('edit'),{action:'type',text:'updated'},tap('save'),proof,
    {action:'back'},tap('thread'),{...proof,timeoutMs:1200}
  ];
  const {report,actions}=run(t,'tap-fix',[...frames,edited],steps);
  assert.equal(report.status,'passed');
  assert.deepEqual(actions,['input tap 50 120','input text updated','input tap 50 20','input keyevent BACK','input tap 50 20']);
  const wrong=app(view('message_7',0,'updated'),view('member_4',50,'Sam'));
  const negative=run(t,'tap-fix',[...frames,wrong],steps);
  assert.deepEqual(negative.actions,actions);
  assert.equal(negative.report.failure.code,'EXPECT_FAILED');
  assert.equal(negative.report.failure.stepIndex,7);
});

test('IM-04 simulation preserves overlay evidence and blocks the underlying click',t=>{
  const overlay={type:'SYSTEM',package:pkg,content:[view('urgent',0,'Urgent')]};
  const {report,actions,path}=run(t,'tap-check',[[app(view('open',0)),overlay]],[
    {action:'dump'},tap('open'),expect('thread')
  ]);
  assert.equal(report.failure.code,'TAP_POINT_AMBIGUOUS');
  assert.deepEqual(actions,[]);
  assert.ok(JSON.parse(read(path('out/dump-0.json'))).some(n=>n.windowType==='SYSTEM'&&n.windowPackage===pkg&&n.text==='Urgent'));
});

test('IM-05 simulation requires force-stop and launcher before re-locating the record',t=>{
  const {report,actions}=run(t,'tap-fix',[null,null,app(view('thread',0)),app(view('message_7',0,'updated'))],
    [tap('thread'),all({id:'message_7'},{text:'updated'})],'launcher');
  assert.equal(report.status,'passed');
  assert.deepEqual(actions,['am force-stop '+pkg,'monkey -p '+pkg+' -c android.intent.category.LAUNCHER 1','input tap 50 20']);
});

// Keep the device-only benchmark runnable without requiring an SDK in CI.
test('offline Android office plans bind to declared view IDs and the standalone package', async()=>{
  const {validatePlan}=await import('../taphound-flash/scripts/plan-schema.mjs');
  const fixture=join(import.meta.dirname,'../../examples/office-demo');
  const manifest=read(join(fixture,'AndroidManifest.xml'));
  assert.match(manifest,/package="dev\.taphound\.office"/);
  assert.doesNotMatch(manifest,/uses-permission/);
  const ids=new Set(Array.from(read(join(fixture,'res/values/ids.xml')).matchAll(/type="id" name="(\w+)"/g),m=>m[1]));
  const current={'IM-02':12,'IM-04':9,'MAIL-02':10};
  const cold={'IM-01':11,'IM-01-zh':11,'IM-01-panel':12,'IM-05':3,'negative-member':4,'CROSS-02-cancel':26,'CROSS-02':27,
    'CROSS-02-reopen':11,'CROSS-02-update':22};
  for(const [name,count] of Object.entries({...current,...cold})){
    const plan=validatePlan(JSON.parse(read(join(fixture,'plans',name+'.json'))));
    assert.equal(plan.packageName,'dev.taphound.office');
    assert.equal(plan.launchMode,Object.hasOwn(cold,name)?'activity':'current');
    if(plan.launchMode==='activity') assert.equal(plan.activity,'.OfficeActivity');
    assert.equal(plan.steps.length,count);
    for(const step of plan.steps){
      for(const target of step.targets??[step.target]){
        if(target?.id) assert.ok(ids.has(target.id),name+' unknown ID: '+target.id);
      }
    }
  }
});
