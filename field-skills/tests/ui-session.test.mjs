import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,copyFile,chmod,truncate} from 'node:fs/promises';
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
    const result=JSON.parse(r.stdout);
    if(file==='field-runner.mjs' && args[0]==='run')
      assert.equal(r.code??0,({passed:0,failed:1,inconclusive:4,error:3})[result.status],r.stdout);
    return result;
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
  assert.deepEqual(result.results.map(r=>r.backend),['android-cli','mobile-mcp']);
  const cached=await run('th-ui.mjs','benchmark','--device','FAKE123','--id','title','--samples','1');
  assert.equal(cached.reused,true);
  assert.equal(cached.createdAt,result.createdAt);
  const automatic=await exec('auto','th-ui wait --id result --timeout 1000');
  assert.equal(automatic.ui.backend,'mobile-mcp');
  assert.equal(automatic.ui.preference,'default');
  assert.equal(automatic.status,'passed');
  assert.equal(automatic.ui.probes[0].code,'MCP_BENCHMARK_INELIGIBLE');
  assert.equal(automatic.ui.probes[0].recommended,'android-cli');
  assert.match(automatic.ui.probes[0].warning,/selector/i);
  assert.doesNotMatch(JSON.stringify(automatic.ui.probes),/title|FAKE123|dev.taphound.demo/);
  const pinned=await exec('mobile-mcp','th-ui wait --id result');
  assert.equal(pinned.ui.backend,'mobile-mcp');
  assert.deepEqual(pinned.ui.probes,[]);
  const selected=await exec('auto','th-ui wait --id title; th-ui tap --text Hello','--ui-profile','profile.json');
  assert.equal(selected.status,'passed',JSON.stringify(selected));
  assert.equal(selected.ui.backend,'android-cli');
  assert.equal(selected.ui.preference,'explicit');
  assert.deepEqual(selected.ui.probes,[]);
  assert.match(await read('android.log'),/--no-idle/);
  for(const invalid of [{device:'OTHER'},{recommended:'adb'},{recommended:'appium'}]){
    await writeFile(path('profile.json'),JSON.stringify({...result,...invalid}));
    const wrong=await exec('auto','touch should-not-run','--ui-profile','profile.json');
    assert.equal(wrong.failure.code,'UI_PREFLIGHT_FAILED');
  }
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
  await writeFile(path('plan.json'),JSON.stringify({version:2,packageName:'dev.taphound.demo',
    steps:[{action:'tap',target:{id:'title'}},{action:'expect',target:{text:'Hello'}}]}));
  const r=await run('field-runner.mjs','run','plan.json','--device','FAKE123','--backend','android-cli','--out','out');
  assert.equal(r.status,'passed',JSON.stringify(r));
  assert.equal(r.backend,'android-cli');
  assert.doesNotMatch(await read('adb.log'),/uiautomator/);
  assert.match(await read('out/hierarchy.txt'),/Hello/);
  assert.ok(JSON.parse(await read('out/result.json')).startedAt);
  assert.deepEqual(JSON.parse(await read('out/field-result.json')),r);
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
  await writeFile(path(file),JSON.stringify({...saved,readerRevision:5}));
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

test('Plan v2 defaults to MCP despite an Android CLI benchmark and honors an explicit pin',async t=>{
  const ctx=await planCase(t,[{action:'expect',target:{text:'Hello'}}]);
  const bench=await ctx.run('th-ui.mjs','benchmark','--device','FAKE123','--samples','1',
    '--package','dev.taphound.demo','--id','title');
  assert.equal(bench.recommended,'android-cli');
  const prior=await ctx.read('android.log');
  const probe=await ctx.run('field-runner.mjs','probe','plan.json','--device','FAKE123');
  assert.equal(probe.selected,'mobile-mcp');
  assert.equal(probe.probes[0].code,'MCP_BENCHMARK_INELIGIBLE');
  assert.equal(probe.probes[0].recommended,'android-cli');
  const result=await ctx.journal('run','--plan','plan.json');
  assert.deepEqual(result.ui.probes,probe.probes);
  assert.deepEqual(JSON.parse(await ctx.read('journal/attempts/001/attempt.json')).probes,probe.probes);
  assert.equal(result.ui.backend,'mobile-mcp');
  assert.equal(result.ui.preference,'default');
  assert.equal(result.status,'passed');
  assert.equal(await ctx.read('android.log'),prior);
  const pinned=await ctx.launch('android-cli');
  assert.equal(pinned.ui.backend,'android-cli');
  assert.equal(pinned.ui.preference,'pinned');
  assert.equal(pinned.status,'passed');
});

test('only a fresh applicable benchmark with explicit MCP ineligibility warns',async t=>{
  const ctx=await planCase(t,[{action:'expect',target:{text:'Hello'}}]);
  await ctx.run('th-ui.mjs','benchmark','--device','FAKE123','--samples','1',
    '--package','dev.taphound.demo','--id','title');
  const file='home/benchmarks/FAKE123.json';
  const cached=JSON.parse(await ctx.read(file));
  const probe=async patch=>{
    await writeFile(ctx.path(file),JSON.stringify({...cached,...patch}));
    const r=await ctx.run('field-runner.mjs','probe','plan.json','--device','FAKE123');
    assert.equal(r.selected,'mobile-mcp');
    return r.probes;
  };
  const other=cached.results.filter(r=>r.backend!=='mobile-mcp');
  const mobile={backend:'mobile-mcp',eligible:true};
  for(const patch of [{device:'OTHER'},{createdAt:'2000-01-01'},{packageKey:'different'},
    {results:other},{results:[...other,mobile]},{results:[...other,null]}]){
    assert.deepEqual(await probe(patch),[]);
  }
  const warnings=await probe({results:[...other,{...mobile,eligible:false,error:'private backend details'}]});
  assert.equal(warnings[0].code,'MCP_BENCHMARK_INELIGIBLE');
  assert.doesNotMatch(JSON.stringify(warnings),/private|selector/i);
});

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
  for(const key of ['appLaunch','uiPreflight','deviceCapture','screenshot','compression','hierarchy','crashLog','input','locate'])
    assert.ok(report.timingsMs[key]>=0,key);
  assert.equal(report.uiPreflightStarted,true);
  assert.ok(report.ui.connectMs>=0);
  assert.equal(report.ui.candidates[0].selected,true);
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
    [{action:'tapIfPresent',target:{text:'A'}},[[a,a]],'TARGET_AMBIGUOUS'],
    [{action:'tapIfPresent',target:{text:'A'}},[[a,item('B',1)]],'TAP_POINT_AMBIGUOUS']
  ]){
    const {launch,path,read}=await planCase(t,[first,{action:'expect',target:{text:'B'}}]);
    await writeFile(path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],sessionFrames:[[a],...frames]}));
    const r=await launch('mobile-mcp');
    assert.equal(r.failure?.code,code,JSON.stringify(r));
    if(code==='EXPECT_FAILED')assert.match(r.hint,/frozen oracle/);
    if(code==='TAP_POINT_AMBIGUOUS')assert.match(r.hint,/window overlap/);
    assert.equal(Object.hasOwn(r,'probes'),false);
    assert.doesNotMatch(await read('trace'),/mobile_click/);
  }
});

const resumed='topResumedActivity: dev.taphound.demo/.MainActivity';
const otherApp='topResumedActivity: org.example.other/.Home';
const title={action:'expect',target:{id:'title'}};
const pressTitle={action:'tap',target:{id:'title'},timeoutMs:1800};
async function runPlan(ctx,backend='android-cli',mode='run'){
  return ctx.run('field-runner.mjs',mode,'plan.json','--device','FAKE123','--backend',backend,'--out','out');
}

test('Plan v2 cannot prove absence or tap a same-package system control from a system-only frame',async t=>{
  const frame=[{type:'SYSTEM',package:'dev.taphound.demo',content:[
    {'resource-id':'title',interactions:['CLICKABLE'],bounds:'[0,0][40,40]'}
  ]}];
  for(const first of [
    {action:'expect',target:{id:'error'},absent:true,timeoutMs:800},
    {action:'tapIfPresent',target:{id:'title'}}
  ]){
    const ctx=await planCase(t,[first,title]);
    await writeFile(ctx.path('android'),`#!/bin/sh
echo '${JSON.stringify(frame)}'
`);
    const r=await runPlan(ctx);
    assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
    assert.equal(r.failure.code,'UI_OBSERVATION_UNAVAILABLE');
    assert.doesNotMatch(await ctx.read('adb.log'),/"input"/);
  }
});

test('Plan v2 waits out empty foreground samples but never dispatches on missing or foreign foreground',async t=>{
  for(const [frames,status,code] of [
    [[resumed,'',resumed],'passed',undefined],
    [[resumed,''],'inconclusive','UI_OBSERVATION_UNAVAILABLE'],
    [[resumed,otherApp],'failed','LEFT_APP']
  ]){
    const ctx=await planCase(t,[pressTitle,title]);
    ctx.env.FAKE_ACTIVITIES=JSON.stringify(frames);
    const r=await runPlan(ctx);
    assert.equal(r.status,status,JSON.stringify(r.failure));
    assert.equal(r.failure?.code,code);
    assert.equal((await ctx.read('adb.log')).match(/"input","tap"/g)?.length??0,code?0:1);
  }
});

test('Plan v2 rejects an optional freshness anchor before allocating an attempt',async t=>{
  const ctx=await planCase(t,[pressTitle,{action:'tapIfPresent',target:{id:'hint'}},{...title,newSinceAction:true}]);
  assert.equal((await ctx.launch()).code,'PLAN_INVALID');
  await assert.rejects(ctx.read('adb.log'),{code:'ENOENT'});
});

test('Plan v2 refuses foreign-only frames for both positive assertions and pre-input freshness',async t=>{
  for(const steps of [
    [{...title,timeoutMs:700}],
    [{action:'waitAll',targets:[{id:'title'},{text:'Hello'}],timeoutMs:700}],
    [{action:'type',text:'x'},{...title,newSinceAction:true}]
  ]){
    const ctx=await planCase(t,steps);
    ctx.env.FAKE_UI_XML='<hierarchy><node package="com.android.systemui" text="Locked"/></hierarchy>';
    const r=await runPlan(ctx,'adb');
    assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
    assert.equal(r.failure.code,'UI_OBSERVATION_UNAVAILABLE');
    assert.doesNotMatch(await ctx.read('adb.log'),/"input"/);
    if(steps[0].action==='type')assert.equal(JSON.parse(await ctx.read('out/ui-steps.jsonl')).reads,1);
  }
});

test('Plan v2 probe does not launch and a cold run probes only after launcher or activity startup',async t=>{
  const probe=await planCase(t,[title],{launchMode:'launcher'});
  assert.equal((await runPlan(probe,'android-cli','probe')).status,'ready');
  assert.doesNotMatch(await probe.read('adb.log'),/force-stop|monkey/);
  probe.env.TAPHOUND_ANDROID_COMMAND=probe.path('missing');
  assert.equal((await runPlan(probe,'android-cli','probe')).code,'NO_BACKEND');

  for(const mode of ['launcher','activity','fallback']){
    const ctx=await planCase(t,[title],mode==='launcher'?{launchMode:undefined}:{launchMode:'activity',activity:'.MainActivity'});
    const original=await ctx.read('android');
    await writeFile(ctx.path('android'),original.replace('#!/bin/sh','#!/bin/sh\ngrep -qE \'"monkey"|"start"\' adb.log || exit 8'));
    if(mode==='fallback')ctx.env.FAKE_NONEXPORTED='1';
    const r=await runPlan(ctx);
    assert.equal(r.status,'passed',JSON.stringify(r.failure));
    const trace=await ctx.read('adb.log');
    assert.equal(trace.includes('"monkey"'),mode!=='activity');
    assert.equal(trace.includes('"start"'),mode!=='launcher');
    assert.equal(!!r.evidence.launchFallback,mode==='fallback');
  }
});

test('current mode stops before input when the app is missing or behind another app',async t=>{
  for(const code of ['APP_NOT_RUNNING','LEFT_APP']){
    const ctx=await planCase(t,[pressTitle,title]);
    if(code==='APP_NOT_RUNNING')ctx.env.FAKE_PID_STATE='missing';
    else ctx.env.FAKE_ACTIVITIES=JSON.stringify([otherApp]);
    const r=await runPlan(ctx);
    assert.equal(r.failure.code,code);
    assert.equal(r.status,'error');
    assert.doesNotMatch(await ctx.read('adb.log'),/"input"|force-stop|monkey/);
  }
});

test('Plan v2 records optional taps, activity checks and dumps at the same indices',async t=>{
  const ctx=await planCase(t,[
    {action:'tapIfPresent',target:{id:'title'}},
    {action:'expectActivity',activity:'.MainActivity'},
    {action:'dump'},
    {action:'waitAll',targets:[{id:'title'},{text:'Hello'}],holdMs:80}
  ]);
  const r=await runPlan(ctx);
  assert.equal(r.status,'passed',JSON.stringify(r.failure));
  assert.ok(r.steps[0].dispatchedAtMs);
  assert.equal(r.steps[2].observation.file,'dump-2.json');
  assert.ok(r.steps[3].observation.consecutiveSamples>=2);
  const rows=(await ctx.read('out/ui-steps.jsonl')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(({index,action})=>[index,action]),r.steps.map(({index,action})=>[index,action]));
});

test('Plan v2 Logcat cannot count a skipped tap even when the next swipe emits the event',async t=>{
  const ctx=await planCase(t,[
    {action:'tapIfPresent',target:{id:'notThere'}},
    {action:'swipe',from:[10,20],to:[40,60]},title
  ],{logChecks:[{id:'optional',fromStep:0,messageContains:'swipe performed'},
    {id:'swiped',fromStep:1,messageContains:'swipe performed'}]});
  ctx.env.FAKE_LOG_FILE=ctx.path('device.log');
  ctx.env.FAKE_LOG_ON_SWIPE='1';
  const r=await runPlan(ctx);
  assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
  assert.ok(Number.isSafeInteger(r.timingsMs.logChecks)&&r.timingsMs.logChecks>=0);
  assert.deepEqual(r.logcat.checks.map(c=>c.status),['notRun','passed']);
  assert.equal(r.logcat.checks[1].windowStartMs,r.steps[1].dispatchedAtMs);
});

test('managed scripts record parse errors and enforce Android CLI clickable ancestry',async t=>{
  const ctx=await setup(t);
  await writeFile(ctx.path('android'),(await ctx.read('android')).replace('CLICKABLE','FOCUSABLE'));
  const result=await ctx.exec('android-cli','th-ui tap --bad-flag || true; th-ui tap --id title || true');
  assert.equal(result.ui.failed,2);
  const rows=(await ctx.read('journal/attempts/001/evidence/ui-steps.jsonl')).trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].error,'ERR_PARSE_ARGS_UNKNOWN_OPTION');
  assert.equal(rows[1].error,'NOT_CLICKABLE');
});

test('Plan v2 retries transient ADB failures but an unavailable post-check stays inconclusive',async t=>{
  const ctx=await planCase(t,[{action:'expect',target:{text:'Hello'},timeoutMs:1500}]);
  const original=ctx.env.ADB;
  ctx.env.ADB=ctx.path('adb-wrapper');
  await writeFile(ctx.env.ADB,`#!/bin/sh
if [ "$4" = dumpsys ]; then
  if [ ! -e first ]; then touch first; exit 1; fi
  if [ -e resumed ]; then exit 1; fi
  touch resumed
fi
exec "${original}" "$@"`,{mode:0o700});
  const r=await runPlan(ctx,'mobile-mcp');
  assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
  assert.equal(r.failure.stepIndex,0);
  assert.equal(r.failure.code,'UI_OBSERVATION_UNAVAILABLE');
});

test('optional queries abort an over-budget read and never dispatch a late tap',async t=>{
  const {deviceSession}=await import('../taphound-flash/scripts/device-session.mjs');
  const {path}=await setup(t);
  let cancelled=0;
  const reader={kind:'mobile-mcp',read:(_ms,signal)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>resolve([]),500);
    signal?.addEventListener('abort',()=>{
      clearTimeout(timer);
      cancelled++;
      reject(Error('aborted'));
    });
  })};
  const {record}=deviceSession(reader,'dev.taphound.demo',path('.'));
  for(const action of ['exists','tap-if-present']){
    await assert.rejects(record(action,perform=>perform({action,values:{id:'title',hold:10}})),/--hold/);
    await assert.rejects(record(action,perform=>perform({action,values:{id:'title',timeout:40}})),
      {code:'UI_OBSERVATION_UNAVAILABLE'});
  }
  assert.equal(cancelled,2);
});

async function wrapAdb(ctx,script){
  const original=ctx.env.ADB;
  ctx.env.ADB=ctx.path('adb-wrapper');
  await writeFile(ctx.env.ADB,`#!/bin/sh
${script}
exec "${original}" "$@"`,{mode:0o700});
}

test('Plan v2 reports insufficient hold budget after the foreground check',async t=>{
  const ctx=await planCase(t,[title,{action:'expect',target:{text:'Error'},absent:true,timeoutMs:3000,holdMs:2999}]);
  await wrapAdb(ctx,'if [ "$4" = dumpsys ]; then sleep 0.05; fi');
  const r=await runPlan(ctx);
  assert.equal(r.status,'inconclusive');
  assert.equal(r.failure.code,'EXPECT_HOLD_UNVERIFIED');
});

test('Plan v2 startup distinguishes observed process death from an unavailable check',async t=>{
  const ctx=await planCase(t,[title],{launchMode:'launcher'});
  ctx.env.FAKE_ACTIVITIES=JSON.stringify(['']);
  await wrapAdb(ctx,'if [ "$4" = pidof ]; then if [ -e seen ]; then exit 1; fi; touch seen; fi');
  const attempt=await ctx.launch('android-cli');
  assert.equal(attempt.exitCode,1,JSON.stringify(attempt));
  const evidence='attempts/001/evidence/field-result.json';
  const crash=JSON.parse(await ctx.read('journal/'+evidence));
  assert.equal(crash.uiPreflightStarted,false);
  assert.equal(JSON.parse(await ctx.read('journal/attempts/001/attempt.json')).uiPreflightStarted,false);
  assert.equal(crash.failure.stepIndex,null);
  assert.equal(crash.failure.code,'APP_CRASHED');
  assert.equal(crash.status,'failed');
  const event=await ctx.journal('event','--type','reproduction-confirmed','--attempt','001',
    '--summary','Observed reported startup crash','--evidence',evidence);
  assert.equal(event.status,'recorded',JSON.stringify(event));
  const missing=await planCase(t,[title],{launchMode:'activity',activity:'.MainActivity',launchTimeoutMs:1000});
  missing.env.FAKE_PID_STATE='missing';
  const unseen=await runPlan(missing);
  assert.equal(unseen.status,'inconclusive');
  assert.equal(unseen.failure.code,'UI_OBSERVATION_UNAVAILABLE');
  for(const launchMode of ['launcher','current']){
    const unknown=await planCase(t,[title],{launchMode});
    unknown.env.FAKE_PID_STATE='unknown';
    const r=await runPlan(unknown);
    assert.equal(r.status,'inconclusive');
    assert.equal(r.failure.code,'CRASH_CHECK_UNAVAILABLE');
    assert.equal(r.failure.stepIndex,null);
  }
});

test('Plan v2 empty diagnostic dump is unavailable evidence',async t=>{
  const ctx=await planCase(t,[{action:'dump'},title]);
  await writeFile(ctx.path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],sessionFrames:[[{text:'Hello',coordinates:{x:0,y:0,width:50,height:50}}],[]]}));
  const r=await runPlan(ctx,'mobile-mcp');
  assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
  assert.equal(r.failure.code,'UI_OBSERVATION_UNAVAILABLE');
  assert.equal(r.failure.stepIndex,0);
});

test('Plan v2 blocked MCP tap has no dispatch timestamp or click',async t=>{
  const ctx=await planCase(t,[{action:'tap',target:{id:'result'}},title]);
  await writeFile(ctx.path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],disabled:true}));
  const r=await runPlan(ctx,'mobile-mcp');
  assert.equal(r.failure.code,'TARGET_DISABLED');
  assert.equal(r.steps[0].tap.outcome,'blocked');
  assert.equal(r.steps[0].dispatchedAtMs,undefined);
  assert.doesNotMatch(await ctx.read('trace'),/mobile_click/);
});

test('Plan v2 failed ADB inputs keep stable codes in both reports',async t=>{
  for(const step of [{action:'swipe',from:[1,2],to:[3,4]},{action:'back'},{action:'type',text:'abc'}]){
    const ctx=await planCase(t,[step,title]);
    await wrapAdb(ctx,'if [ "$4" = input ]; then exit 1; fi');
    const r=await runPlan(ctx);
    assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
    assert.equal(r.failure.code,'INPUT_DISPATCH_UNCONFIRMED');
    assert.equal(JSON.parse(await ctx.read('out/ui-steps.jsonl')).error,r.failure.code);
  }
});

test('Plan v2 activity launch waits for resume but never acts on a persistent foreign foreground',async t=>{
  for(const frames of [[otherApp,resumed],[otherApp]]){
    const ctx=await planCase(t,[title],{launchMode:'activity',activity:'.MainActivity',launchTimeoutMs:2000});
    ctx.env.FAKE_ACTIVITIES=JSON.stringify(frames);
    const r=await runPlan(ctx);
    if(frames.length===2)assert.equal(r.status,'passed',JSON.stringify(r.failure));
    else{
      assert.equal(r.failure.code,'LEFT_APP');
      assert.deepEqual(r.steps,[]);
      await assert.rejects(ctx.read('android.log'),{code:'ENOENT'});
    }
  }
});

test('MCP input failures cannot establish RED or retry an unconfirmed mutation',async t=>{
  for(const [step,failTool] of [[{action:'type',text:'周会'},'mobile_type_keys'],[{action:'back'},'mobile_press_button']]){
    const ctx=await planCase(t,[step,title]);
    await writeFile(ctx.path('mcp-config.json'),JSON.stringify({devices:['FAKE123'],failTool}));
    const attempt=await ctx.launch('mobile-mcp');
    assert.equal(attempt.exitCode,4,JSON.stringify(attempt));
    const evidence='attempts/001/evidence/field-result.json';
    const r=JSON.parse(await ctx.read('journal/'+evidence));
    assert.equal(r.status,'inconclusive');
    assert.equal(r.failure.code,'INPUT_DISPATCH_UNCONFIRMED');
    assert.ok(r.steps[0].dispatchedAtMs);
    assert.equal((await ctx.read('trace')).split(failTool).length,2);
    const claim=await ctx.journal('event','--type','reproduction-confirmed','--attempt','001',
      '--summary','Unconfirmed input','--evidence',evidence);
    assert.equal(claim.code,'INVALID_REPRO');
  }
});

test('Plan v2 reserves time for foreground confirmation after a timely absence check',async t=>{
  const ctx=await planCase(t,[title,{action:'expect',absent:true,target:{text:'Error'},timeoutMs:1500}]);
  await wrapAdb(ctx,'if [ "$4" = dumpsys ]; then sleep 0.85; fi');
  const r=await runPlan(ctx);
  assert.equal(r.status,'passed',JSON.stringify(r.failure));
  assert.equal(r.ui.reads,2);
});

test('retired backend pins fail before device access or script execution',async t=>{
  const ctx=await planCase(t,[title]);
  assert.equal((await ctx.launch('appium')).code,'USAGE');
  assert.equal((await ctx.run('field-runner.mjs','probe','plan.json','--backend','appium')).code,'USAGE');
  assert.equal((await ctx.exec('appium','touch should-not-run')).code,'USAGE');
  for(const file of ['adb.log','trace','android.log','should-not-run'])await assert.rejects(ctx.read(file),{code:'ENOENT'});
});

test('obsolete plans fail before probes, custom runners and attempt allocation',async t=>{
  const ctx=await planCase(t,[title]);
  const plan=JSON.parse(await ctx.read('plan.json'));
  for(const changes of [{version:1},{version:undefined},{version:3},{scenarioIds:['B']},
    {scenarioChecks:[{id:'B',assertionSteps:[0]}]},{steps:[{action:'wait',ms:1},title]}]){
    await writeFile(ctx.path('plan.json'),JSON.stringify({...plan,...changes}));
    const probe=await ctx.run('field-runner.mjs','probe','plan.json');
    assert.equal(probe.code,'PLAN_INVALID');
    const journal=await ctx.journal('run','--plan','plan.json','--runner',fixture('fake-field-runner.mjs'));
    assert.equal(journal.code,'PLAN_INVALID');
    if(changes.version===1)assert.match(journal.message,/Plan v2/);
  }
  for(const file of ['adb.log','trace','android.log','journal/attempts/001/plan.snapshot.json'])
    await assert.rejects(ctx.read(file),{code:'ENOENT'});
  await writeFile(ctx.path('plan.json'),JSON.stringify(plan));
  assert.equal((await ctx.launch('android-cli')).attempt,'001');
});

test('current mode checks app before probing and preserves failed backend diagnostics',async t=>{
  for(const code of ['APP_NOT_RUNNING','LEFT_APP','NO_BACKEND']){
    const ctx=await planCase(t,[title]);
    ctx.env.TAPHOUND_ANDROID_COMMAND=ctx.path('missing');
    if(code==='APP_NOT_RUNNING')ctx.env.FAKE_PID_STATE='missing';
    if(code==='LEFT_APP')ctx.env.FAKE_ACTIVITIES=JSON.stringify([otherApp]);
    const r=await runPlan(ctx);
    assert.equal(r.failure.code,code);
    assert.ok(r.evidence.screenshot);
    assert.deepEqual(JSON.parse(await ctx.read('out/field-result.json')),r);
    assert.deepEqual(r.probes.map(p=>p.backend),code==='NO_BACKEND'?['android-cli']:[]);
    if(code==='NO_BACKEND'){
      const attempt=await ctx.launch('android-cli');
      assert.equal(attempt.failure.code,code);
      assert.match(attempt.hint,/bound device/);
      assert.deepEqual(attempt.probes.map(p=>p.backend),['android-cli']);
    }
  }
});

const rawView=(id,text='Hello',children=[])=>({
  'resource-id':id,text,children,enabled:true,clickable:true,visible:true,
  rect:{x:10,y:20,width:20,height:40}
});
const rawTitle=rawView('dev.taphound.demo:id/title');
const rawDialog=rawView('android:id/alertTitle','Confirm',[rawView('android:id/button1','OK')]);
const rawConfig=(ctx,hierarchy,extra={})=>writeFile(ctx.path('mcp-config.json'),
  JSON.stringify({devices:['FAKE123'],rawHierarchy:{hierarchy},...extra}));

test('Plan v2 auto skips raw frames with unprovable app scope before input',async t=>{
  for(const hierarchy of [[rawView('')],[rawView('sdk.maps:id/map','Map',[rawTitle])],
    [rawDialog],[rawTitle,rawDialog],[rawView('another.app:id/title')]]){
    const ctx=await planCase(t,[pressTitle,title]);
    await rawConfig(ctx,hierarchy);
    const r=await runPlan(ctx,'auto');
    assert.equal(r.status,'passed',JSON.stringify(r.failure));
    assert.equal(r.backend,'android-cli');
    assert.equal(r.probes[0].backend,'mobile-mcp');
    assert.match(r.probes[0].error,/scope|application/i);
    assert.doesNotMatch(await ctx.read('trace'),/mobile_click/);
    assert.equal((await ctx.read('adb.log')).match(/"tap"/g)?.length,1);
  }
});

test('managed auto checks MCP scope despite a successful benchmark and stops at a foreign Android CLI layout',async t=>{
  const ctx=await setup(t);
  await rawConfig(ctx,[rawView('dev.taphound.demo:id/unique')]);
  const profile=await ctx.run('th-ui.mjs','benchmark','--device','FAKE123','--samples','1','--package','dev.taphound.demo','--id','unique');
  assert.equal(profile.recommended,'mobile-mcp',JSON.stringify(profile));
  await rawConfig(ctx,[rawDialog]);
  await writeFile(ctx.path('android'),(await ctx.read('android')).replaceAll('dev.taphound.demo','other.app'));
  const r=await ctx.exec('auto','touch should-not-run');
  assert.equal(r.status,'inconclusive');
  assert.equal(r.failure.code,'UI_PREFLIGHT_FAILED');
  assert.deepEqual(r.probes.map(p=>p.backend),['mobile-mcp','android-cli']);
  await assert.rejects(ctx.read('should-not-run'),{code:'ENOENT'});
  assert.equal((await ctx.exec('adb','th-ui wait --id chat --timeout 1500')).status,'passed');
});

test('benchmark scopes all samples, selectors and cache reuse without storing package names',async t=>{
  const ctx=await setup(t);
  const bench=(...args)=>ctx.run('th-ui.mjs','benchmark','--device','FAKE123','--samples','1','--text','Hello',...args);
  const mcp=result=>result.results.find(row=>row.backend==='mobile-mcp');
  await rawConfig(ctx,[rawDialog,rawTitle]);
  assert.equal(mcp(await bench()).eligible,false);
  await rawConfig(ctx,[rawTitle,rawView('other.app:id/title')]);
  const scoped=await bench('--package','dev.taphound.demo');
  assert.equal(scoped.reused,false);
  assert.deepEqual(mcp(scoped).targetMatches,[1,1]);
  assert.equal(mcp(scoped).eligible,true);
  assert.equal((await bench('--package','dev.taphound.demo')).reused,true);
  assert.doesNotMatch(await ctx.read('home/benchmarks/FAKE123.json'),/dev\.taphound\.demo/);
  const wrong=await bench('--package','wrong.package');
  assert.equal(wrong.reused,false);
  assert.equal(wrong.recommended,null);
  await rawConfig(ctx,[rawTitle],{nextRaw:{hierarchy:[rawDialog]}});
  assert.equal(mcp(await bench('--package','dev.taphound.demo','--refresh')).eligible,false);
});

test('raw dialog during a session cannot prove absence or switch backend after a tap',async t=>{
  const ctx=await planCase(t,[pressTitle,{action:'expect',target:{text:'OK'},absent:true,timeoutMs:600},title]);
  await rawConfig(ctx,[rawTitle],{afterClickRaw:{hierarchy:[rawTitle,rawDialog]}});
  const r=await runPlan(ctx,'auto');
  assert.equal(r.status,'inconclusive',JSON.stringify(r.failure));
  assert.equal(r.failure.code,'UI_OBSERVATION_UNAVAILABLE');
  assert.equal((await ctx.read('trace')).match(/mobile_click/g)?.length,1);
  await assert.rejects(ctx.read('android.log'),{code:'ENOENT'});
});

test('unscoped MCP preflight cannot bypass a pin or a Unicode input requirement',async t=>{
  for(const backend of ['auto','mobile-mcp']){
    const steps=backend==='auto'?[{action:'type',text:'你好'},title]:[pressTitle,title];
    const ctx=await planCase(t,steps);
    await rawConfig(ctx,[rawDialog]);
    const r=await runPlan(ctx,backend);
    assert.equal(r.failure.code,'NO_BACKEND');
    assert.deepEqual(r.probes.map(p=>p.backend),['mobile-mcp']);
    assert.doesNotMatch(await ctx.read('trace'),/mobile_click|mobile_type/);
    await assert.rejects(ctx.read('android.log'),{code:'ENOENT'});
  }
});

test('package-specific profile cannot override another application’s reader',async t=>{
  const ctx=await setup(t);
  await rawConfig(ctx,[rawView('other.app:id/result')]);
  const report=await ctx.run('th-ui.mjs','benchmark','--device','FAKE123','--samples','1',
    '--package','other.app','--id','result','--output','profile.json');
  assert.equal(report.recommended,'mobile-mcp');
  const explicit=await ctx.exec('auto','touch should-not-run','--ui-profile','profile.json');
  assert.equal(explicit.failure.code,'UI_PREFLIGHT_FAILED');
  await assert.rejects(ctx.read('should-not-run'),{code:'ENOENT'});
  await rawConfig(ctx,[rawView('dev.taphound.demo:id/result')]);
  const auto=await ctx.exec('auto','th-ui wait --id result');
  assert.equal(auto.ui.preference,'default');
});

test('feedback keeps only applicable benchmark observations from the time of selection',async t=>{
  const {run,exec,read,journal,path}=await setup(t);
  const benchmark=pkg=>run('th-ui.mjs','benchmark','--device','FAKE123','--package',pkg,'--samples','1','--id','title','--refresh');
  await benchmark('dev.taphound.demo');
  const a=await exec('auto','th-ui wait --id result');
  assert.equal(a.ui.benchmark.scope,'application');
  await rm(path('home/benchmarks/FAKE123.json'));
  await journal('export');
  assert.deepEqual(JSON.parse(await read('journal/metrics.json')).benchmark,a.ui.benchmark);
  await benchmark('dev.unrelated.app');
  const b=await exec('auto','th-ui wait --id result');
  assert.equal(b.ui.benchmark,null);
  assert.equal(JSON.parse(await read('journal/metrics.json')).benchmark,null);
});

test('managed preflight failures retain probes and count toward target time',async t=>{
  const {exec,env,read,journal,path}=await setup(t);
  env.TAPHOUND_MCP_COMMAND=path('missing');
  const r=await exec('mobile-mcp','touch should-not-run','--phase','target-validation');
  assert.equal(r.failure.code,'UI_PREFLIGHT_FAILED');
  await journal('finish','--status','INCONCLUSIVE','--summary','no reader');
  const run=JSON.parse(await read('journal/attempts/001/attempt.json'));
  assert.equal(run.requestedBackend,'mobile-mcp');
  assert.equal(run.backend,null);
  assert.equal(run.probes[0].code,'ENOENT');
  assert.deepEqual(r.probes,[{backend:'mobile-mcp',code:'ENOENT'}]);
  assert.match(r.hint,/bound device/);
  assert.equal(run.ui.candidates[0].selected,false);
  const events=(await read('journal/timeline.jsonl')).trim().split('\n').map(JSON.parse);
  assert.equal(events.find(e=>e.type==='verification-gap').evidence,'attempts/001/attempt.json');
  const metrics=JSON.parse(await read('journal/metrics.json'));
  const timing=JSON.parse(await read('journal/timing.json'));
  assert.equal(metrics.timedAttemptCount,1);
  assert.deepEqual(metrics.attemptPhaseMs,timing.phaseMs);
  assert.ok(timing.phaseMs['target-validation']>0);
  assert.equal(timing.deviceCaptureMs,null);
  assert.equal(timing.uiReads,null);
  assert.equal(timing.uiPreflightMs,run.timingsMs.uiPreflight);
});

test('offline backend totals separate advisory warnings, failed probes, fallbacks and passed attempts',async t=>{
  const ctx=await planCase(t,[{action:'expect',target:{text:'Hello'}}]);
  await ctx.run('th-ui.mjs','benchmark','--device','FAKE123','--samples','1','--package','dev.taphound.demo','--id','title');
  const a=await ctx.launch();
  assert.equal(a.ui.probes[0].code,'MCP_BENCHMARK_INELIGIBLE');
  ctx.env.TAPHOUND_MCP_COMMAND=ctx.path('missing');
  const b=await ctx.launch();
  assert.equal(b.ui.backend,'android-cli');
  assert.equal(b.ui.candidates[0].selected,false);
  await ctx.journal('finish','--status','INCONCLUSIVE','--summary','private');
  const cli=join(import.meta.dirname,'../../scripts/analyze-feedback.mjs');
  await invoke(process.execPath,[cli,'--out',ctx.path('analysis'),ctx.path('journal/feedback.zip')]);
  const analysis=JSON.parse(await ctx.read('analysis/analysis.json'));
  assert.equal(analysis.groups[0].fallbacks,1);
  assert.equal(analysis.cases[0].driver,'mixed');
  assert.equal(analysis.cases[0].performanceEvidenceStatus,'complete');
  const share=await ctx.read('analysis/share.md');
  assert.match(share,/回退 1 次/);
  assert.match(share,/MCP_BENCHMARK_INELIGIBLE/);
  const focus=await invoke(process.execPath,[cli,'--share','--attempt','002',ctx.path('journal/feedback.zip')]);
  assert.match(focus.stdout,/选中 android-cli/);
  assert.doesNotMatch(focus.stdout,/#001|MCP_BENCHMARK_INELIGIBLE/);
  assert.doesNotMatch(share+focus.stdout,/private|Hello|FAKE123|dev.taphound.demo|missing/);
  const mobile=analysis.backends.find(b=>b.driver==='mobile-mcp');
  assert.equal(mobile.probes,2);
  assert.equal(mobile.warnings,1);
  assert.equal(mobile.selectionRate,0.5);
  assert.equal(mobile.attemptPassRate,1);
  assert.doesNotMatch(await ctx.read('analysis/backend.json'),/private|Hello|FAKE123|dev.taphound.demo|missing/);
});

test('over-budget UI logs retain safe slow actions, failures and sub-timings in offline reports',async t=>{
  const ctx=await setup(t);
  await writeFile(ctx.path('android'),(await ctx.read('android')).replace('CLICKABLE','FOCUSABLE'));
  const run=await ctx.exec('android-cli','th-ui tap --id title || true; th-ui back');
  const tap=run.ui.slowSteps.find(s=>s.index===0);
  assert.equal(tap.action,'tap');
  assert.equal(tap.error,'NOT_CLICKABLE');
  assert.ok(tap.parseMs>=0&&tap.locateMs>=0);
  assert.ok(run.ui.slowSteps.find(s=>s.index===1).inputMs>=0);
  await truncate(ctx.path('journal/attempts/001/evidence/ui-steps.jsonl'),33*1024*1024);
  await ctx.journal('finish','--status','INCONCLUSIVE','--summary','private');
  const cli=join(import.meta.dirname,'../../scripts/analyze-feedback.mjs');
  await invoke(process.execPath,[cli,'--out',ctx.path('analysis'),ctx.path('journal/feedback.zip')]);
  const [row]=JSON.parse(await ctx.read('analysis/timing.json'));
  assert.deepEqual(row.steps.find(s=>s.index===0),{attempt:'001',source:'summary',...tap});
  assert.match(await ctx.read('analysis/share.md'),/步骤错误 #001\/0 tap .*NOT_CLICKABLE.*摘要/);
  assert.match(await ctx.read('analysis/report.md'),/001\/0 · tap .*NOT_CLICKABLE/);
});

test('slow step summaries never copy unknown command or error text',async t=>{
  const {deviceSession}=await import('../taphound-flash/scripts/device-session.mjs');
  const ctx=await setup(t);
  const session=deviceSession({kind:'adb'},'dev.taphound.demo',ctx.path('.'));
  await assert.rejects(session.record('PRIVATE_COMMAND',()=>{throw Object.assign(Error('PRIVATE_MESSAGE'),{code:'PRIVATE_CODE'});}));
  assert.equal(session.stats.slowSteps[0].action,'other');
  assert.equal(session.stats.slowSteps[0].error,'OTHER');
  assert.doesNotMatch(JSON.stringify(session.stats.slowSteps),/PRIVATE/);
});
