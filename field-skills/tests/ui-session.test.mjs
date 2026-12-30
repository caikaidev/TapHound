import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,copyFile,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parseAndroidLayout} from '../taphound-flash/scripts/android-layout.mjs';
const invoke=promisify(execFile);
const scripts=join(import.meta.dirname,'../taphound-flash/scripts');
const fixture=name=>join(import.meta.dirname,'fixtures',name);
async function setup(t){
  const cwd=await mkdtemp(join(tmpdir(),'th-session-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const path=name=>join(cwd,name);
  const env={...process.env,TAPHOUND_HOME:path('home'),ADB:fixture('fake-feedback-adb.mjs'),TAPHOUND_MCP_COMMAND:path('mcp.mjs'),
    TAPHOUND_ANDROID_COMMAND:path('android'),FAKE_MCP_TRACE:path('trace')};
  await copyFile(fixture('fake-mobile-mcp.mjs'),env.TAPHOUND_MCP_COMMAND);
  await chmod(env.TAPHOUND_MCP_COMMAND,0o700);
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123']}));
  await writeFile(path('android'),`#!/bin/sh
[ "$*" = 'layout --device=FAKE123 --no-idle' ] || exit 7
echo "$*" >> android.log
echo '[{"window-title":"","package":"dev.taphound.demo","type":"APPLICATION","bounds":"[0,0][200,300]","content":[{"text":"Hello","resource-id":"dev.taphound.demo:id/title","interactions":["CLICKABLE"],"bounds":"[10,20][30,60]"}]}]'
`,{mode:0o700});
  const run=async(file,...args)=>{
    const r=await invoke(process.execPath,[join(scripts,file),...args],{cwd,env,timeout:25000})
      .catch(e=>{if(!e.stdout)throw e;return e;});
    return JSON.parse(r.stdout);
  };
  const journal=(cmd,...args)=>run('feedback.mjs',cmd,'--dir','journal',...args);
  const exec=(backend,command,...args)=>journal('exec','--package','dev.taphound.demo','--ui-backend',backend,...args,'--','sh','-ec',command);
  const read=name=>readFile(path(name),'utf8');
  assert.equal((await journal('start','--device','FAKE123','--skill','tap-check','--task','session')).status,'started');
  return {path,env,run,read,exec,journal};
}

test('managed exec shares one MCP, captures both snapshots and rejects competing dumps',async t=>{
  const {exec,read}=await setup(t);
  const r=await exec('mobile-mcp',`
    th-ui wait --text Hello --timeout 3000
    th-ui tap --id result
    th-ui dump --filter '^Hello$'
    th-ui long-press --text Hello
    th-ui swipe --from 10,10 --to 20,20
    th-ui type --value hello
    th-ui back
    th-ui windows --filter UrgentDialog
    th-ui screenshot --output "$TAPHOUND_EVIDENCE_DIR/mid.png"
    if adb exec-out uiautomator dump /dev/tty; then exit 8; fi
    if adb shell uiautomator dump; then exit 9; fi`);
  assert.equal(r.status,'passed',JSON.stringify(r));
  assert.equal(r.ui.backend,'mobile-mcp');
  assert.equal(r.ui.reads,4);
  const calls=(await read('trace')).trim().split('\n').map(line=>JSON.parse(line).name);
  assert.equal(calls.filter(x=>x==='mobile_list_available_devices').length,1);
  assert.equal(calls.filter(x=>x==='mobile_list_elements_on_screen').length,6);
  assert.equal(calls.filter(x=>x==='mobile_click_on_screen_at_coordinates').length,1);
  const p='journal/attempts/001/evidence/';
  assert.equal(JSON.parse(await read(p+'before-hierarchy.json'))[0].id,'result');
  assert.equal(JSON.parse(await read(p+'after-hierarchy.json'))[0].id,'result');
  assert.equal((await read(p+'ui-steps.jsonl')).trim().split('\n').length,8);
  assert.match(await read('journal/attempts/001/stderr.txt'),/contention/);
});

test('benchmark checks a required selector and binds the profile to the serial',async t=>{
  const {run,exec,path,read,journal}=await setup(t);
  const result=await run('th-ui.mjs','benchmark','--device','FAKE123','--id','title','--samples','1','--output','profile.json');
  assert.equal(result.recommended,'android-cli',JSON.stringify(result));
  assert.equal(result.results.length,3);
  const cached=await run('th-ui.mjs','benchmark','--device','FAKE123','--id','title','--samples','1');
  assert.equal(cached.reused,true);
  assert.equal(cached.createdAt,result.createdAt);
  const automatic=await exec('auto','th-ui wait --id title');
  assert.equal(automatic.ui.backend,'android-cli');
  assert.equal(automatic.ui.preference,'cached');
  const pinned=await exec('mobile-mcp','th-ui wait --id result');
  assert.equal(pinned.ui.backend,'mobile-mcp');
  const selected=await exec('auto','th-ui wait --id title; th-ui tap --text Hello','--ui-profile','profile.json');
  assert.equal(selected.status,'passed',JSON.stringify(selected));
  assert.equal(selected.ui.backend,'android-cli');
  assert.match(await read('android.log'),/--no-idle/);
  await writeFile(path('profile.json'),JSON.stringify({...result,device:'OTHER'}));
  const wrong=await exec('auto','touch should-not-run','--ui-profile','profile.json');
  assert.equal(wrong.failure.code,'UI_PREFLIGHT_FAILED');
  await journal('export');
  const summary=JSON.parse((await invoke('unzip',['-p',path('journal/feedback.zip'),'metrics.json'])).stdout).benchmark;
  assert.equal(summary.recommended,'android-cli');
  assert.doesNotMatch(JSON.stringify(summary),/FAKE123|title|error|sampleKey/);
  await assert.rejects(read('should-not-run'),{code:'ENOENT'});
});

test('MCP ambiguity cannot be ignored and never triggers another backend',async t=>{
  const {path,exec,read}=await setup(t);
  const item={identifier:'same',coordinates:{x:0,y:0,width:10,height:20}};
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],elements:[item,item]}));
  const r=await exec('auto','th-ui tap --id same || true');
  assert.equal(r.failure.code,'UI_STEP_FAILED',JSON.stringify(r));
  assert.equal(r.ui.backend,'mobile-mcp');
  assert.doesNotMatch(await read('trace'),/mobile_click/);
  await assert.rejects(read('android.log'),{code:'ENOENT'});
});

test('Android CLI runner launches via ADB and uses JSON for all layout reads',async t=>{
  const {env,run,path,read}=await setup(t);
  env.ADB=fixture('fake-adb.mjs');
  env.FAKE_UI_XML='<hierarchy/>';
  env.FAKE_ADB_TRACE=path('adb.log');
  await writeFile(path('plan.json'),JSON.stringify({version:1,packageName:'dev.taphound.demo',
    steps:[{action:'tap',target:{id:'title'}},{action:'expect',target:{text:'Hello'}}]}));
  const r=await run('field-runner.mjs','run','plan.json','--device','FAKE123','--backend','android-cli','--out','out');
  assert.equal(r.status,'passed',JSON.stringify(r));
  assert.equal(r.backend,'android-cli');
  assert.doesNotMatch(await read('adb.log'),/uiautomator/);
  assert.match(await read('out/hierarchy.json'),/Hello/);
  assert.ok(JSON.parse(await read('out/result.json')).startedAt);
  assert.equal(JSON.parse(await read('out/field-result.json')).flashExit,0);
});

test('Android layout preserves ancestors and omits hidden nodes',()=>{
  const nodes=parseAndroidLayout(JSON.stringify({clickable:true,bounds:{left:0,top:0,right:15,bottom:20},children:[
    {'resource-id':'ok',text:'Hi',bounds:'[0,0][10,10]'},{'off-screen':true,text:'Hi'}]}));
  assert.equal(nodes.length,2);
  assert.equal(nodes[1].parent,nodes[0]);
  assert.throws(()=>parseAndroidLayout('[]'));
  assert.throws(()=>parseAndroidLayout('{"text":"bad","bounds":"broken"}'));
});

test('wait-all shares only one frame per poll and reads again after a tap',async t=>{
  const {exec,path,read,run}=await setup(t);
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],appearance:true}));
  const r=await exec('mobile-mcp',`
    th-ui wait-all --targets '[{"id":"open"},{"text":"Open"}]'
    th-ui tap --id open
    th-ui wait-all --targets '[{"id":"result"},{"text":"Hello"}]'
  `);
  assert.equal(r.status,'passed',JSON.stringify(r));
  assert.equal(r.ui.reads,3);
  const report=await run('timing.mjs','journal');
  assert.equal(report.attempts[0].reads,3);
  assert.equal(report.insideMs,report.attempts[0].durationMs);
  assert.equal(report.totalMs,report.insideMs+report.outsideMs);
  assert.doesNotMatch(JSON.stringify(report),/FAKE123|Hello/);
  assert.equal((await read('trace')).match(/mobile_list_elements_on_screen/g).length,5);
});

test('wait-all rejects mixed frames, ambiguous targets and incomplete checks',async t=>{
  const {exec,path,read}=await setup(t);
  const item=identifier=>({identifier,coordinates:{x:1,y:1,width:5,height:5}});
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],sessionFrames:[
    [item('a')],[item('a')],[item('b')],[item('b')]
  ]}));
  const result=await exec('mobile-mcp',`
    th-ui wait-all --targets '[{"id":"a"},{"id":"b"}]' --timeout 850 || true
    th-ui wait-all --targets '[]' || true
  `);
  assert.equal(result.ui.failed,2);
  assert.ok(result.ui.reads>=2);
  assert.match(await read('journal/attempts/001/evidence/ui-steps.jsonl'),/TARGET_NOT_FOUND/);
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],elements:[item('a'),item('a')]}));
  const ambiguous=await exec('mobile-mcp',`th-ui wait-all --targets '[{"id":"a"},{"id":"b"}]'`);
  assert.equal(ambiguous.ui.failed,1);
  assert.match(await read('journal/attempts/002/evidence/ui-steps.jsonl'),/TARGET_AMBIGUOUS/);
});

test('performance checkpoint and final report survive journal removal without command or UI content',async t=>{
  const {path,read,journal}=await setup(t);
  const {runId}=JSON.parse(await read('journal/manifest.json'));
  const file='home/performance/'+runId+'.json';
  const result=await journal('exec','--phase','build','--',process.execPath,'-e','console.log("secret")');
  assert.equal(result.status,'passed');
  assert.equal(JSON.parse(await read(file)).final,false);
  const done=await journal('finish','--status','INCONCLUSIVE','--summary','private summary');
  assert.equal(done.performance.path,path(file));
  await rm(path('journal'),{recursive:true});
  const report=await read(file);
  assert.doesNotMatch(report,/secret|private summary|FAKE123/);
  const data=JSON.parse(report);
  assert.equal(data.final,true);
  assert.equal(data.phaseMs.build,data.attempts[0].durationMs);
  assert.equal(data.totalMs,done.performance.totalMs);
});

test('history write errors never reject a sealed verdict',async t=>{
  const {env,path,journal}=await setup(t);
  env.TAPHOUND_HOME=path('mcp-config.json');
  const done=await journal('finish','--status','BLOCKED','--summary','no device');
  assert.equal(done.status,'BLOCKED');
  assert.match(done.performance.warning,/unavailable/);
});

test('expired benchmarks and wrong serials fall back to fresh detection',async t=>{
  const {run,exec,path,read,journal}=await setup(t);
  const args=['benchmark','--device','FAKE123','--samples','1','--id','title'];
  await run('th-ui.mjs',...args);
  const file='home/benchmarks/FAKE123.json';
  const saved=JSON.parse(await read(file));
  for(const patch of [{createdAt:'2000-01-01'}, {createdAt:'2100-01-01'}, {results:[]}]){
    await writeFile(path(file),JSON.stringify({...saved,...patch}));
    await journal('export');
    assert.equal(JSON.parse(await read('journal/metrics.json')).benchmark,null);
  }
  await writeFile(path(file),JSON.stringify({...saved,readerRevision:1}));
  assert.equal((await run('th-ui.mjs',...args)).reused,false);
  await writeFile(path(file),JSON.stringify({...saved,createdAt:'2000-01-01T00:00:00Z'}));
  assert.equal((await run('th-ui.mjs',...args)).reused,false);
  assert.equal((await run('th-ui.mjs',...args,'--refresh')).reused,false);
  await writeFile(path(file),JSON.stringify({...saved,device:'OTHER'}));
  assert.equal((await exec('auto','th-ui wait --id result')).ui.preference,'default');
  await writeFile(path(file),'broken');
  assert.equal((await exec('auto','th-ui wait --id result')).ui.preference,'default');
  assert.equal(await read(file),'broken');
});

test('Android CLI window content inherits package and handles uppercase interaction flags',()=>{
  const raw=JSON.stringify([{'window-title':'',package:'com.sec.android.app.launcher',type:'SYSTEM',
    layer:1,bounds:'[1033,454][1080,796]',content:[{class:'android.view.ViewGroup',
      'resource-id':'com.sec.android.app.launcher:id/trigger_container','content-desc':'侧屏幕面板',
      interactions:['CLICKABLE','FOCUSABLE'],children:[{text:'child',package:'',packageName:'',state:['DISABLED'],interactions:['LONG_CLICKABLE']}]}]}]);
  const nodes=parseAndroidLayout(raw);
  assert.equal(nodes.length,3);
  assert.equal(nodes[1].desc,'侧屏幕面板');
  assert.equal(nodes[1].clickable,true);
  assert.equal(nodes[2].enabled,false);
  assert.equal(nodes[2].clickable,false);
  assert.equal(nodes[2].pkg,'com.sec.android.app.launcher');
  assert.equal(nodes[2].parent,nodes[1]);
});

test('timed-out ADB reads finish remote cleanup before the next command and metrics flush',async t=>{
  const {exec,env,path,read}=await setup(t);
  const fallback=env.ADB;
  env.ADB=path('adb-test');
  await writeFile(env.ADB,`#!/bin/sh
case "$3 $4" in
  "shell uiautomator")
    if [ -e ready ] && [ ! -e delayed ]; then touch delayed; exec sleep 5; fi
    touch ready; echo dumped;;
  "shell rm")
    if [ -e delayed ]; then sleep 0.3; echo cleaned >> order; fi;;
  "shell input") echo input >> order;;
  *) exec "${fallback}" "$@";;
esac`,{mode:0o700});
  const r=await exec('adb','th-ui wait --text Missing --timeout 500 || true; th-ui back');
  assert.equal(r.ui.failed,1,JSON.stringify(r));
  assert.equal(r.ui.reads,1);
  assert.deepEqual((await read('order')).trim().split('\n').slice(0,2),['cleaned','input']);
  const first=JSON.parse((await read('journal/attempts/001/evidence/ui-steps.jsonl')).split('\n')[0]);
  assert.equal(first.reads,1);
  assert.ok(first.readMs>=700);
});

async function planCase(t,steps,overrides={}){
  const ctx=await setup(t);
  ctx.env.ADB=fixture('fake-adb.mjs');
  ctx.env.FAKE_ADB_TRACE=ctx.path('adb.log');
  ctx.env.FAKE_UI_XML='<hierarchy/>';
  await writeFile(ctx.path('plan.json'),JSON.stringify({version:2,packageName:'dev.taphound.demo',
    launchMode:'current',steps,...overrides}));
  return {...ctx,launch:(backend='auto')=>ctx.journal('run','--plan','plan.json','--backend',backend)};
}

test('Plan v2 runs an office workflow in one MCP session with fresh evidence',async t=>{
  const {launch,read,path}=await planCase(t,[
    {action:'tapIfPresent',target:{text:'Later'}},
    {action:'longPress',target:{id:'result'},durationMs:800},
    {action:'swipe',from:[50,150],to:[50,50]},
    {action:'type',text:'项目周会'},
    {action:'waitAll',scenario:'edit',targets:[{id:'result'},{text:'Saved'}]},
    {action:'expect',target:{text:'Error'},absent:true,holdMs:60,timeoutMs:2500},
    {action:'dump'}
  ]);
  const elements=['Hello','Saved'].map((text,i)=>({text,identifier:i?'status':'result',coordinates:{x:i*100,y:50,width:80,height:40}}));
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],elements}));
  const result=await launch();
  assert.equal(result.status,'passed',JSON.stringify(result));
  assert.equal(result.ui.backend,'mobile-mcp');
  const dir='journal/attempts/001/evidence/';
  const report=JSON.parse(await read(dir+'field-result.json'));
  assert.equal(report.steps[0].observation.skipped,true);
  assert.equal(report.steps[4].observation.matched,2);
  assert.ok(report.steps[5].observation.consecutiveSamples>=2);
  assert.match(await read(dir+'dump-6.json'),/Saved/);
  const records=(await read(dir+'ui-steps.jsonl')).trim().split('\n').map(JSON.parse);
  assert.equal(records[4].reads,1);
  const trace=await read('trace');
  assert.equal(trace.match(/mobile_list_available_devices/g).length,1);
  assert.match(trace,/项目周会/);
  assert.doesNotMatch(trace,/mobile_click/);
  assert.doesNotMatch(await read('adb.log'),/force-stop|monkey/);
});

test('Plan v2 validates all actions and text capabilities before device work',async t=>{
  for(const [step,code] of [
    [{action:'type',text:'你好'},'CAPABILITY_MISSING'],
    [{action:'swipe',from:[1,2],to:[2,-1]},'PLAN_INVALID'],
    [{action:'tap',target:{id:'send'},optional:true},'PLAN_INVALID'],
    [{action:'waitAll',targets:[{id:'ok'}]},'PLAN_INVALID']
  ]){
    const {launch,read}=await planCase(t,[{action:'tap',target:{id:'a'}},step,{action:'expect',target:{id:'saved'}}]);
    const r=await launch('android-cli');
    assert.equal(r.code,code,JSON.stringify(r));
    await assert.rejects(read('adb.log'),{code:'ENOENT'});
    await assert.rejects(read('journal/attempts/001/attempt.json'),{code:'ENOENT'});
  }
});

test('Plan v2 checks freshness before Android CLI dispatch and preserves a skipped optional action',async t=>{
  const {launch,read}=await planCase(t,[
    {action:'tapIfPresent',target:{text:'Later'}},
    {action:'tap',target:{id:'title'}},
    {action:'expect',target:{text:'Hello'},newSinceAction:true}
  ]);
  const r=await launch('android-cli');
  assert.equal(r.failure?.code,'STALE_EXPECTATION',JSON.stringify(r));
  assert.doesNotMatch(await read('adb.log'),/"input"/);
});

test('a missing optional query is healthy and a failed read cannot prove absence',async t=>{
  const {exec,path}=await setup(t);
  const result=await exec('android-cli','th-ui exists --text Later; th-ui assert-absent --text Error');
  assert.equal(result.ui.failed,0);
  await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],sessionFrames:[
    [{text:'Hello',coordinates:{x:0,y:0,width:100,height:100}}],[]]}));
  const failed=await exec('mobile-mcp','th-ui exists --text Later || true');
  assert.equal(failed.failure.code,'UI_STEP_FAILED');
});

test('Plan v2 refuses to combine two different screens or tap ambiguous hints',async t=>{
  const item=(text,x)=>({text,coordinates:{x,y:10,width:20,height:20}});
  const a=item('A',1),b=item('B',50);
  for(const [first,frames,code] of [
    [{action:'waitAll',targets:[{text:'A'},{text:'B'}],timeoutMs:900},[[a],[b]],'EXPECT_FAILED'],
    [{action:'tapIfPresent',target:{text:'A'}},[[a,a]],'TARGET_AMBIGUOUS']
  ]){
    const {launch,path,read}=await planCase(t,[first,{action:'expect',target:{text:'B'}}]);
    await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],sessionFrames:[[a],...frames]}));
    const r=await launch('mobile-mcp');
    assert.equal(r.failure?.code,code,JSON.stringify(r));
    assert.doesNotMatch(await read('trace'),/mobile_click/);
  }
});
