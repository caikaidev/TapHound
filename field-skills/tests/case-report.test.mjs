import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile,utimes,symlink,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {mediaDirectory,pruneMedia,retention} from '../taphound-flash/scripts/review-media.mjs';
const cli=join(import.meta.dirname,'../taphound-flash/scripts/feedback.mjs');
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'th-case-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=name=>join(root,name);
  const read=name=>readFile(path(name),'utf8');
  const env={...process.env,ADB:join(import.meta.dirname,'fixtures/fake-adb.mjs'),
    FAKE_UI_XML:'<hierarchy><node package="dev.taphound.demo" resource-id="message_editor" text="private message" bounds="[0,0][120,120]" enabled="true" clickable="true" /></hierarchy>'};
  function cliAt(cwd,...args){
    const r=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',env,timeout:20000});
    assert.ok(r.stdout,r.stderr);
    return JSON.parse(r.stdout);
  }
  const run=(cmd,...args)=>cliAt(root,cmd,'--dir','case',...args);
  const start=(mode='standard')=>run('start','--skill','tap-check','--task','编辑群消息 <script>alert(1)</script>','--device','FAKE123','--media',mode);
  const plan={version:2,packageName:'dev.taphound.demo',launchMode:'current',steps:[
    {action:'expect',target:{id:'message_editor'}},
    {action:'tapIfPresent',target:{id:'optional'}},
    {action:'type',text:'Secret123'},
    {action:'expect',scenario:'edit',target:{id:'message_editor'}}
  ]};
  await writeFile(path('plan.json'),JSON.stringify(plan));
  const execute=()=>run('run','--phase','target-validation','--backend','adb','--plan','plan.json');
  const finish=()=>run('finish','--status','INCONCLUSIVE','--summary','<img src=x onerror=alert(1)>','--mode','full');
  return {root,path,read,env,run,cliAt,start,execute,finish,plan};
}

test('Plan v2 report preserves skipped operations, case links and unsealed gate gaps without promoting a pass',async t=>{
  const f=await fixture(t);
  assert.equal(f.start().media,'standard');
  const attempt=f.execute();
  assert.equal(attempt.exitCode,0,JSON.stringify(attempt));
  const result=f.finish();
  assert.equal(result.status,'INCONCLUSIVE',JSON.stringify(result));
  const report=JSON.parse(await readFile(result.reportJson));
  const html=await readFile(result.report,'utf8');
  assert.equal(report.verdict,'INCONCLUSIVE');
  assert.equal(report.attempts[0].steps[1].status,'skipped');
  assert.match(report.attempts[0].steps[0].frame,/^file:.*-frame-0.png$/);
  assert.ok((await readFile(new URL(report.attempts[0].steps[0].frame))).length);
  assert.deepEqual(report.cases.find(c=>c.id==='edit').links[0].assertions,[3]);
  assert.match(html,/href="#a001-3"/);
  assert.doesNotMatch(html,/<script>alert|<img src=x|Secret123/);
  assert.match(html,/&lt;script&gt;/);
  assert.equal(f.run('status').report,result.report);
  assert.doesNotMatch(await f.read('case/zip-manifest.json'),/report\.html|report\.json|frame-0.png/);
  assert.equal(result.history,'saved');
  const history=f.cliAt(f.root,'history','--query','群消息');
  assert.equal(history.matches[0].attempts[0].steps[0].resource,'message_editor');
  assert.equal(history.matches[0].verdict,'INCONCLUSIVE');
  assert.doesNotMatch(JSON.stringify(history),/Secret123|private message|编辑群消息|<script>|FAKE123|optional/);
  f.env.TAPHOUND_HISTORY='off';
  assert.deepEqual(f.cliAt(f.root,'history','--query','群消息').matches,[]);
});

test('history follows the Git common directory across worktrees but stays out of unrelated projects',async t=>{
  const f=await fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:f.root,stdio:'ignore'});
  git('init');git('-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-m','test');
  git('worktree','add','--detach','linked','HEAD');
  f.start('lite');
  assert.equal(f.execute().status,'passed');
  assert.equal(f.finish().history,'saved');
  const query=['history','--query','编辑'];
  assert.equal(f.cliAt(f.path('linked'),...query).matches[0].attempts[0].revision,'sameHead');
  git('-C','linked','-c','user.name=Test','-c','user.email=test@example.test','commit','--allow-empty','-m','new');
  assert.equal(f.cliAt(f.path('linked'),...query).matches[0].attempts[0].revision,'changedHead');
  await mkdir(f.path('unrelated'));
  git('init','unrelated');
  assert.deepEqual(f.cliAt(f.path('unrelated'),...query).matches,[]);
});

test('lite does not capture key frames and failure leaves future steps without execution records',async t=>{
  const f=await fixture(t);
  f.start('lite');
  f.plan.steps[0]={action:'expect',target:{id:'absent'},timeoutMs:800};
  await writeFile(f.path('plan.json'),JSON.stringify(f.plan));
  assert.equal(f.execute().status,'failed');
  const report=JSON.parse(await readFile(f.finish().reportJson));
  assert.equal(report.attempts[0].steps[0].status,'failed');
  assert.equal(report.attempts[0].steps[3].status,'notRun');
  assert.equal(report.cases.find(c=>c.id==='edit').links[0].status,'unconfirmed');
  assert.ok(report.attempts[0].steps.every(s=>!s.frame));
});

test('video is opt-in, bounded to the chosen serial and discarded without a passing gate',async t=>{
  const f=await fixture(t);
  f.env.FAKE_RECORDING='1';
  f.env.FAKE_ADB_TRACE=f.path('trace');
  assert.equal(f.start('invalid').code,'USAGE');
  assert.equal(f.start('video').status,'started');
  const attempt=f.execute();
  assert.equal(attempt.video.status,'pending',JSON.stringify(attempt));
  const id=JSON.parse(await f.read('case/manifest.json')).runId;
  const pending=join(await mediaDirectory(),id+'-001-pending.mp4');
  assert.ok((await readFile(pending)).length);
  const result=f.finish();
  assert.deepEqual(result.warnings,[]);
  await assert.rejects(readFile(pending),{code:'ENOENT'});
  assert.doesNotMatch(await f.read('case/zip-manifest.json'),/\.mp4/);
  const calls=(await f.read('trace')).trim().split('\n').map(JSON.parse).filter(a=>a[3]==='-T');
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].slice(0,4),['-s','FAKE123','shell','-T']);
  assert.match(calls[0][4],/kill -2 "\$pid"/);
  assert.doesNotMatch(calls[0][4],/pkill|killall/);
});

test('video failure does not change verification or trigger a second device attempt',async t=>{
  const f=await fixture(t);
  f.start('video');
  const run=f.execute();
  assert.equal(run.video.status,'unavailable');
  assert.equal(run.status,'passed');
  assert.equal(f.finish().attempts,1);
});

test('retention excludes retries, and eviction only removes owned cache files',async t=>{
  const final={evidenceSnapshot:{reproduction:{red:'001'}}};
  const gates={target:{status:'PASS',attempts:['003']},regression:{status:'PASS',attempts:['004']}};
  for(const [name,status,expected] of [['001','failed','red'],['002','passed',null],['003','passed','pass'],['004','passed','pass'],['005','failed',null]])
    assert.equal(retention({name,status},final,gates),expected);
  const root=await mediaDirectory(),id=randomUUID();
  const file=name=>join(root,id+'-'+name);
  const now=Date.now();
  for(const name of ['001-pass.mp4','002-red.mp4','003-pending.mp4','other.mp4']){
    await writeFile(file(name),'media');
    await utimes(file(name),new Date(now-8*86400000),new Date(now-8*86400000));
  }
  await symlink(file('other.mp4'),file('004-pass.mp4'));
  await pruneMedia(now);
  assert.deepEqual((await readdir(root)).filter(n=>n.startsWith(id)).sort(),['002-red.mp4','004-pass.mp4','other.mp4'].map(n=>id+'-'+n));
  await pruneMedia(now,1);
  await assert.rejects(readFile(file('002-red.mp4')),{code:'ENOENT'});
  assert.equal(await readFile(file('004-pass.mp4'),'utf8'),'media');
});

test('reject cache inside journal and keep a blocked report readable without attempts',async t=>{
  const f=await fixture(t);
  f.env.TAPHOUND_HOME=f.path('case/home');
  assert.equal(f.start('video').code,'USAGE');
  f.env.TAPHOUND_HOME=f.path('private');
  f.start();
  const result=f.run('finish','--status','BLOCKED','--summary','No authorized device');
  assert.equal(result.status,'BLOCKED');
  assert.match(await readFile(result.report,'utf8'),/本次未记录执行/);
  assert.deepEqual(JSON.parse(await readFile(result.reportJson)).attempts,[]);
});

test('two cases in one execution keep separate assertion links and never reuse a drifted plan',async t=>{
  const f=await fixture(t);
  f.start('lite');
  f.plan.steps[0].scenario='open';
  await writeFile(f.path('plan.json'),JSON.stringify(f.plan));
  assert.equal(f.execute().status,'passed');
  assert.equal(f.execute().status,'passed');
  await writeFile(f.path('case/attempts/002/plan.snapshot.json'),JSON.stringify({...f.plan,steps:[]}));
  const report=JSON.parse(await readFile(f.finish().reportJson));
  for(const [id,index] of [['open',0],['edit',3]]){
    const c=report.cases.find(x=>x.id===id);
    assert.equal(c.links.length,1);
    assert.deepEqual(c.links[0].assertions,[index]);
    assert.equal(c.links[0].attempt,'001');
  }
  assert.match(report.attempts[1].gap,/摘要不符/);
  assert.equal(report.attempts[1].steps.length,0);
});

test('script UI records preserve skipped commands without claiming independent measurements',async t=>{
  const f=await fixture(t);
  f.start('lite');
  const data=[{index:0,action:'tap-if-present',skipped:true},{index:1,action:'wait'}].map(s=>JSON.stringify(s)).join('\n');
  const code='require("node:fs").writeFileSync(process.env.TAPHOUND_EVIDENCE_DIR+"/ui-steps.jsonl",'+JSON.stringify(data)+')';
  const run=f.run('exec','--phase','target-validation','--',process.execPath,'-e',code);
  assert.equal(run.status,'passed');
  const report=JSON.parse(await readFile(f.finish().reportJson));
  assert.deepEqual(report.attempts[0].steps.map(s=>s.status),['skipped','recorded']);
  assert.equal(report.attempts[0].gap,undefined);
});

test('whitespace-only UI journals are empty, malformed entries remain gaps',async t=>{
  const f=await fixture(t);
  f.start('lite');
  for(const entry of [' \n\t\n','{broken']){
    const code='require("node:fs").writeFileSync(process.env.TAPHOUND_EVIDENCE_DIR+"/ui-steps.jsonl",'+JSON.stringify(entry)+')';
    assert.equal(f.run('exec','--phase','target-validation','--',process.execPath,'-e',code).status,'passed');
  }
  const report=JSON.parse(await readFile(f.finish().reportJson));
  assert.deepEqual(report.attempts[0].steps,[]);
  assert.equal(report.attempts[0].gap,undefined);
  assert.match(report.attempts[1].gap,/不完整/);
});

test('a shared target and scenario link shows both assertion success and a later attempt failure',async t=>{
  const f=await fixture(t);
  f.start('lite');
  f.plan.steps=[
    {action:'expect',scenario:'target',target:{id:'message_editor'}},
    {action:'expect',target:{id:'absent'},timeoutMs:900}
  ];
  await writeFile(f.path('plan.json'),JSON.stringify(f.plan));
  assert.notEqual(f.execute().status,'passed');
  const result=f.finish();
  const report=JSON.parse(await readFile(result.reportJson));
  const c=report.cases.find(c=>c.id==='target');
  assert.equal(c.links.length,1);
  assert.deepEqual(c.links[0].assertions,[0]);
  assert.equal(c.links[0].status,'passed');
  assert.equal(c.links[0].attemptStatus,report.attempts[0].status);
  const html=await readFile(result.report,'utf8');
  assert.match(html,/执行 <b class="(bad)?">(失败|无法判定)<\/b>\s*&emsp;关联断言 <b class="good">通过<\/b>/);
});

test('review displays evidence strength and explains why a proxy cannot prove the outcome',async t=>{
  const f=await fixture(t);
  f.start('lite');
  const oracle={version:1,uncertainties:[],expectations:[{id:'edit',when:'open',then:'visible',scope:'target',
    confidence:'supported',sources:[{kind:'requirement',ref:'edit task'}]}]};
  await writeFile(f.path('oracle.json'),JSON.stringify(oracle));
  f.run('oracle','--file','oracle.json');
  assert.equal(f.execute().status,'passed');
  for(const strength of ['direct','composite','proxy']){
    f.run('event','--type','assertion-evaluated','--attempt','001','--expectation','edit','--status','passed',
      '--strength',strength,'--summary','observed','--evidence','attempts/001/evidence/field-result.json');
  }
  const html=await readFile(f.finish().report,'utf8');
  assert.match(html,/证据强度 direct/);
  assert.match(html,/证据强度 composite/);
  assert.match(html,/证据强度 proxy（间接信号，无法单独证明业务结果）/);
  assert.match(html,/缺少有效证据关联/);
});

test('waitAll records checkpoint IDs in the report and indexes only safe IDs in history',async t=>{
  const f=await fixture(t);
  f.start('lite');
  f.env.FAKE_UI_XML=f.env.FAKE_UI_XML.replace('</hierarchy>',
    '<node package="dev.taphound.demo" resource-id="dev.taphound.demo:id/room42" text="confidential" bounds="[0,130][120,240]" enabled="true" /></hierarchy>');
  f.plan.steps=[{action:'waitAll',targets:[{id:'message_editor'},{id:'dev.taphound.demo:id/room42'},{text:'confidential'}]}];
  await writeFile(f.path('plan.json'),JSON.stringify(f.plan));
  assert.equal(f.execute().status,'passed');
  const report=JSON.parse(await readFile(f.finish().reportJson));
  assert.deepEqual(report.attempts[0].steps[0].resources,['message_editor','dev.taphound.demo:id/room42']);
  const history=f.cliAt(f.root,'history','--query','room42');
  assert.deepEqual(history.matches[0].attempts[0].steps[0].resources,['message_editor','room42']);
  assert.doesNotMatch(JSON.stringify(history),/confidential|dev\.taphound/);
  assert.deepEqual(f.cliAt(f.root,'history','--query','confidential').matches,[]);
});
