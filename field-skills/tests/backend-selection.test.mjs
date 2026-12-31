import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { defaultDisplayActivity } from '../taphound-flash/scripts/adb-activity.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const runner=join(here,'..','taphound-flash','scripts','field-runner.mjs');
async function temp(fn){const d=await mkdtemp(join(tmpdir(),'tap-mcp-'));try{await fn(d)}finally{await rm(d,{recursive:true,force:true})}}
async function fakeMcp(dir, devices=['FAKE123'], appearance=false, options={}) {
  const exe = join(dir,'mcp-server-mobile.mjs');
  await copyFile(join(here,'fixtures','fake-mobile-mcp.mjs'), exe);
  await writeFile(join(dir,'mcp-config.json'), JSON.stringify({devices,appearance,...options}));
  await chmod(exe,0o700);
  return exe;
}
const plan={version:2,packageName:'dev.taphound.demo',verificationMode:'smoke',steps:[{action:'expect',target:{text:'Hello'}}]};
test('auto selects Mobile MCP for UI and ADB for evidence on the bound device',()=>temp(async dir=>{
  const run=await invoke(dir,await fakeMcp(dir),'run');
  assert.equal(run.exit,0,JSON.stringify(run.body.failure));
  assert.equal(run.body.backend,'mobile-mcp');
  assert.equal(run.body.device,'FAKE123');
  assert.ok(run.adb.some(args=>args[1]==='FAKE123'&&args[3]==='screencap'));
  assert.ok((await readFile(join(run.out,run.body.evidence.screenshot))).length>0);
}));

test('Plan v2 requires online ADB even for MCP smoke plans',()=>temp(async dir=>{
  const mcp=await fakeMcp(dir);
  for(const command of ['probe','run']){
    const run=await invoke(dir,mcp,command,{args:['--backend','mobile-mcp'],env:{ADB:join(dir,'missing-adb')}});
    assert.equal(run.exit,3);
    assert.equal(run.body.code,'ADB_UNAVAILABLE');
    assert.deepEqual(run.mcp,[]);
  }
}));

test('probe and run reject incompatible text input before enumerating devices',()=>temp(async dir=>{
  const mcp=await fakeMcp(dir);
  const input={...plan,steps:[{action:'type',text:'你好'},...plan.steps]};
  for(const command of ['probe','run']){
    for(const backend of ['adb','android-cli']){
      const run=await invoke(dir,mcp,command,{input,args:['--backend',backend]});
      assert.equal(run.body.code,'CAPABILITY_MISSING');
      assert.deepEqual(run.adb,[]);
      assert.deepEqual(run.mcp,[]);
    }
  }
}));

test('invalid locators identify the step and the selector within waitAll',()=>temp(async dir=>{
  const mcp=await fakeMcp(dir);
  const invalid={text:'[',match:'regex'};
  for(const [step,message] of [
    [{action:'tap',target:invalid},/^Step 1: target: Invalid target regex/],
    [{action:'waitAll',targets:[{id:'first'},invalid]},/^Step 1: targets\[1\]: Invalid target regex/]
  ]){
    const input={...plan,steps:[{action:'back'},step,...plan.steps]};
    const run=await invoke(dir,mcp,'probe',{input});
    assert.equal(run.body.code,'PLAN_INVALID');
    assert.match(run.body.message,message);
    assert.deepEqual(run.adb,[]);
    assert.deepEqual(run.mcp,[]);
  }
}));

test('Mobile MCP cannot silently select a device other than the bound ADB serial',()=>temp(async dir=>{
  for(const devices of [['OTHER'],['A','B']]){
    const run=await invoke(dir,await fakeMcp(dir,devices),'probe',{args:['--backend','mobile-mcp']});
    assert.equal(run.exit,3);
    assert.equal(run.body.code,'NO_BACKEND');
    assert.equal(run.body.probes[0].code,'MCP_DEVICE_UNAVAILABLE');
    assert.match(run.body.message,/selected device is unavailable in Mobile MCP/i);
    assert.deepEqual(run.mcp.map(call=>call.name),['mobile_list_available_devices']);
  }
}));

test('Mobile MCP uses the shared prefix locator for dynamic notification labels',()=>temp(async dir=>{
  const run=await invoke(dir,await fakeMcp(dir),'run',{input:{...plan,
    steps:[{action:'expect',target:{desc:'Messages',match:'prefix'}}]}});
  assert.equal(run.exit,0);
  assert.equal(run.body.backend,'mobile-mcp');
}));

test('newSinceAction fails closed when a result card already existed before the tap',()=>temp(async dir=>{
  const run=await invoke(dir,await fakeMcp(dir),'run',{input:{...plan,steps:[
    {action:'tap',target:{text:'Hello'}},{action:'expect',target:{text:'Hello'},newSinceAction:true}]}});
  assert.equal(run.exit,4);
  assert.equal(run.body.failure.code,'STALE_EXPECTATION');
  assert.ok(!run.mcp.some(call=>call.name==='mobile_click_on_screen_at_coordinates'));
}));

async function invoke(dir, mcp, command, {args=[], env={}, input=plan}={}) {
  const planPath = join(dir,'plan.json'), out = join(dir,'evidence');
  const adbTrace = join(dir,'adb.jsonl'), mcpTrace = join(dir,'mcp.jsonl');
  await Promise.all([writeFile(planPath,JSON.stringify(input)),writeFile(adbTrace,''),writeFile(mcpTrace,'')]);
  const result = spawnSync(process.execPath, [
    runner, command, planPath, ...(command==='run'?['--out',out]:[]), ...args
  ], {
    env:{...process.env, ADB:join(here,'fixtures','fake-adb.mjs'), TAPHOUND_MCP_COMMAND:mcp,
      FAKE_UI_XML:'<hierarchy><node package="dev.taphound.demo" text="Hello" bounds="[1,1][60,40]"/></hierarchy>',
      TAPHOUND_ANDROID_COMMAND:join(dir,'missing-android'), FAKE_ADB_TRACE:adbTrace, FAKE_MCP_TRACE:mcpTrace, ...env},
    encoding:'utf8', timeout:17000
  });
  assert.ifError(result.error);
  assert.equal(result.signal,null,result.stderr);
  const readTrace = async path => (await readFile(path,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {exit:result.status, body:JSON.parse(result.stdout), adb:await readTrace(adbTrace), mcp:await readTrace(mcpTrace), out};
}

test('probe reads MCP JSON before launch and enumerates ADB once',()=>temp(async dir=>{
  const run = await invoke(dir,await fakeMcp(dir),'probe');
  assert.equal(run.exit,0);
  assert.deepEqual(run.mcp,[
    {name:'mobile_list_available_devices',args:{}},
    {name:'mobile_list_elements_on_screen',args:{device:'FAKE123',format:'json'}}
  ]);
  assert.deepEqual(run.adb,[['devices']]);
}));

test('unreadable MCP hierarchy fails a pinned probe and permits auto fallback during preflight',()=>temp(async dir=>{
  const mcp = await fakeMcp(dir,['FAKE123'],false,{textOnly:true});
  const pinned = await invoke(dir,mcp,'probe',{args:['--backend','mobile-mcp']});
  assert.equal(pinned.exit,3);
  assert.equal(pinned.body.code,'NO_BACKEND');
  assert.match(pinned.body.message,/elements response/);
  const missing = await invoke(dir,mcp,'probe');
  assert.equal(missing.body.code,'NO_BACKEND');
  assert.deepEqual(missing.body.probes.map(p=>p.backend),['mobile-mcp','android-cli']);
  const android=join(dir,'android');
  await writeFile(android,`#!/bin/sh
[ "$*" = 'layout --device=FAKE123 --no-idle' ] || exit 7
echo '[{"package":"dev.taphound.demo","type":"APPLICATION","content":[{"text":"Hello","bounds":"[10,10][60,40]"}]}]'
`,{mode:0o700});
  const env={TAPHOUND_ANDROID_COMMAND:android};
  const auto = await invoke(dir,mcp,'probe',{env});
  assert.equal(auto.exit,0);
  assert.equal(auto.body.selected,'android-cli');
  const execution=await invoke(dir,mcp,'run',{env});
  assert.equal(execution.body.status,'passed',JSON.stringify(execution.body.failure));
  assert.equal(execution.body.backend,'android-cli');
  assert.ok(!execution.adb.some(args=>args.includes('uiautomator')));
  assert.ok(auto.mcp.every(call=>['mobile_list_available_devices','mobile_list_elements_on_screen'].includes(call.name)));
}));

test('a requested MCP-only serial cannot launch on another ADB device',()=>temp(async dir=>{
  const mcp=await fakeMcp(dir,['MCP_ONLY']);
  const run=await invoke(dir,mcp,'run',{args:['--backend','mobile-mcp','--device','MCP_ONLY']});
  assert.equal(run.body.code,'ADB_UNAVAILABLE');
  assert.deepEqual(run.adb,[['devices']]);
  assert.deepEqual(run.mcp,[]);
}));

test('required process checks distinguish missing, unobservable and running processes',()=>temp(async dir=>{
  const mcp = await fakeMcp(dir), args = ['--backend','mobile-mcp','--require-crash-check'];
  for (const [state,exit,code,ps] of [
    ['missing',1,'APP_CRASHED',1], ['unknown',4,'CRASH_CHECK_UNAVAILABLE',1],
    ['offline',4,'CRASH_CHECK_UNAVAILABLE',0], ['listed',0,undefined,1], ['running',0,undefined,0]
  ]) {
    const run = await invoke(dir,mcp,'run',{args,env:{FAKE_PID_AFTER_LAUNCH:state}});
    assert.equal(run.exit,exit,state);
    assert.equal(run.body.failure?.code,code,state);
    assert.equal(run.body.steps[0].status,run.body.status,state);
    assert.equal(run.adb.filter(call=>call[3]==='pidof').length,2,state);
    assert.equal(run.adb.filter(call=>call[3]==='ps').length,ps,state);
  }
  const env = {FAKE_PID_AFTER_LAUNCH:'offline'};
  assert.equal((await invoke(dir,mcp,'run',{env})).exit,0);
  const bad = await invoke(dir,mcp,'run',{args,env,input:{...plan,steps:[{action:'expect',target:{text:'Missing'},timeoutMs:300}]}});
  assert.equal(bad.exit,1);
  assert.equal(bad.body.failure.code,'EXPECT_FAILED');
}));

test('unavailable crash buffer is reported without a dangling evidence path',()=>temp(async dir=>{
  const mcp = await fakeMcp(dir), env = {FAKE_CRASH_DENIED:'1'};
  const strict = await invoke(dir,mcp,'run',{args:['--require-crash-check'],env});
  assert.equal(strict.exit,4);
  assert.equal(strict.body.failure.code,'CRASH_CHECK_UNAVAILABLE');
  assert.match(strict.body.evidence.crashError,/crash buffer unavailable/);
  assert.equal(strict.body.evidence.crashLog,undefined);
  await assert.rejects(readFile(join(strict.out,'crash.log')),{code:'ENOENT'});
  assert.deepEqual(JSON.parse(await readFile(join(strict.out,'field-result.json'),'utf8')),strict.body);
  assert.deepEqual(JSON.parse(await readFile(join(strict.out,'result.json'),'utf8')),strict.body);
  assert.equal((await invoke(dir,mcp,'run',{env})).exit,0);
}));

test('disabled MCP elements can be observed and refuse touches',()=>temp(async dir=>{
  const mcp = await fakeMcp(dir,['FAKE123'],false,{disabled:true});
  assert.equal((await invoke(dir,mcp,'run')).exit,0);
  const run = await invoke(dir,mcp,'run',{input:{...plan,steps:[{action:'tap',target:{text:'Hello'}},...plan.steps]}});
  assert.equal(run.body.failure.code,'TARGET_DISABLED');
  assert.equal(run.exit,1);
  assert.ok(!run.mcp.some(call=>call.name==='mobile_click_on_screen_at_coordinates'));
}));

test('two freshness assertions for one MCP tap share a before-action snapshot and each observe the result',()=>temp(async dir=>{
  const mcp = await fakeMcp(dir,['FAKE123'],true);
  const run = await invoke(dir,mcp,'run',{input:{...plan,steps:[
    {action:'tap',target:{text:'Open'}}, {action:'expect',target:{text:'Hello'},newSinceAction:true},
    {action:'expect',target:{desc:'Messages',match:'prefix'},newSinceAction:true}
  ]}});
  assert.equal(run.exit,0);
  assert.deepEqual(run.body.steps.slice(1).map(s=>s.freshness.sourceAction),[0,0]);
  const names=run.mcp.map(call=>call.name), tap=names.indexOf('mobile_click_on_screen_at_coordinates');
  assert.equal(names.slice(0,tap).filter(name=>name==='mobile_list_elements_on_screen').length,2);
  assert.equal(names.slice(tap+1).filter(name=>name==='mobile_list_elements_on_screen').length,3);
  assert.ok(run.mcp.filter(call=>call.name==='mobile_list_elements_on_screen').every(call=>call.args.format==='json'));
}));

test('MCP never clicks or passes when the result arrives before its tap target is ready',()=>temp(async dir=>{
  const element = (text,x) => ({text,coordinates:{x,y:20,width:50,height:30}});
  const mcp = await fakeMcp(dir,['FAKE123'],false,{sessionFrames:[
    [element('Initial',0)], [element('Loading',0)], [element('Open',0),element('Hello',100)]
  ]});
  const run = await invoke(dir,mcp,'run',{args:['--backend','mobile-mcp'],input:{...plan,steps:[
    {action:'tap',target:{text:'Open'}},{action:'expect',target:{text:'Hello'},newSinceAction:true}
  ]}});
  assert.equal(run.body.status,'inconclusive');
  assert.equal(run.exit,4);
  assert.equal(run.body.failure.code,'STALE_EXPECTATION');
  assert.ok(!run.mcp.some(call=>call.name==='mobile_click_on_screen_at_coordinates'));
}));

test('flat MCP refuses a named competing hit and ignores explicitly inert and anonymous bounds',()=>temp(async dir=>{
  const coordinates = {x:60,y:760,width:144,height:144};
  const icon = {identifier:'icon',coordinates};
  const neighbor = {text:'OTP',coordinates:{x:115,y:796,width:802,height:72}};
  const unknownRoot = {coordinates:{x:0,y:0,width:1080,height:2400}};
  const input = {...plan,steps:[{action:'tap',target:{id:'icon'}},{action:'expect',target:{id:'icon'}}]};
  for (const [other,blocked] of [[neighbor,true],[{...neighbor,clickable:false},false],[{...neighbor,visible:false},false]]) {
    const mcp = await fakeMcp(dir,['FAKE123'],false,{elements:[unknownRoot,icon,other]});
    const run = await invoke(dir,mcp,'run',{input,args:['--backend','mobile-mcp']});
    assert.equal(run.exit,blocked ? 4 : 0);
    const {tap} = run.body.steps[0];
    assert.equal(tap.boundsSource,'accessibility');
    assert.deepEqual(tap.point,{x:132,y:832});
    assert.equal(tap.outcome,blocked ? 'blocked' : 'acknowledged');
    const sent = run.mcp.filter(call=>call.name==='mobile_click_on_screen_at_coordinates');
    assert.equal(sent.length,blocked ? 0 : 1);
    if (blocked) {
      assert.equal(run.body.failure.code,'TAP_POINT_AMBIGUOUS');
      assert.equal(tap.competitors[0].text,'OTP');
    }
  }
}));

test('Plan v2 preserves an unavailable startup process check through its CLI exit and report',()=>temp(async dir=>{
  const run = await invoke(dir,await fakeMcp(dir),'run',{args:['--backend','adb','--require-crash-check'],
    input:{...plan,activity:'.MainActivity'},env:{FAKE_PID_STATE:'offline'}});
  assert.equal(run.exit,4);
  assert.equal(run.body.status,'inconclusive');
  assert.equal(run.body.failure.code,'CRASH_CHECK_UNAVAILABLE');
  assert.deepEqual(JSON.parse(await readFile(join(run.out,'field-result.json'),'utf8')),run.body);
}));

const display = (id, component) => [
  `Display #${id} (activities from top to bottom):`,
  `    topResumedActivity=ActivityRecord{abc u0 ${component} t42}`
].join('\n');
const primary = display(0, 'dev.taphound.demo/.MainActivity');
const secondary = display(2, 'other.app/.Home');
const activityPlan = {...plan, launchMode:'launcher', launchTimeoutMs:1000,
  steps:[{action:'expectActivity',activity:'.MainActivity',timeoutMs:1000}]};

test('default display selection ignores order, preambles and secondary records', () => {
  const read = dump => defaultDisplayActivity(dump, plan.packageName);
  const legacy = 'mResumedActivity: ActivityRecord{abc u0 dev.taphound.demo/.MainActivity t51}';
  for (const dump of [legacy, 'Display #0:\n'+legacy, primary+'\r\n'+secondary,
    'mResumedActivity: other.app/.Home\n'+secondary+'\n'+primary]) {
    assert.equal(read(dump), 'dev.taphound.demo.MainActivity');
  }
  for (const dump of [legacy+'\n'+secondary, primary+'\nmResumedActivity: other.app/.Home',
    'Display #0:\n  mLastPausedActivity: dev.taphound.demo/.MainActivity\n  ResumedActivity: dev.taphound.demo/.MainActivity']) {
    assert.throws(() => read(dump), {code:'ACTIVITY_UNAVAILABLE'});
  }
});

for (const backend of ['adb','mobile-mcp']) {
  test(`${backend} checks display 0 even when a secondary display is listed first`, () => temp(async dir => {
    const run = await invoke(dir, await fakeMcp(dir), 'run', {
      args:['--backend',backend], input:activityPlan,
      env:{FAKE_ACTIVITIES:JSON.stringify([secondary+'\n'+primary])}
    });
    assert.equal(run.exit, 0, JSON.stringify(run.body.failure));
    assert.equal(run.body.steps[0].status, 'passed');
  }));

  test(`${backend} cannot prove expectActivity from a secondary display alone`, () => temp(async dir => {
    const missing = display(2, 'dev.taphound.demo/.MainActivity') +
      '\nDisplay #0 (activities from top to bottom):\n  ResumedActivity: dev.taphound.demo/.MainActivity';
    const frames = [primary, missing];
    const run = await invoke(dir, await fakeMcp(dir), 'run', {
      args:['--backend',backend], input:activityPlan,
      env:{FAKE_ACTIVITIES:JSON.stringify(frames)}
    });
    assert.equal(run.exit, 4, JSON.stringify(run.body.failure));
    assert.equal(run.body.status, 'inconclusive');
    assert.equal(run.body.failure.code, 'UI_OBSERVATION_UNAVAILABLE');
    assert.equal(run.body.failure.stepIndex, 0);
  }));
}

test('ADB launcher never dispatches input when the app is only on display 2', () => temp(async dir => {
  const dump = display(2, 'dev.taphound.demo/.MainActivity')+'\n'+display(0, 'other.app/.Home');
  const run = await invoke(dir, await fakeMcp(dir), 'run', {
    args:['--backend','adb'], input:{...activityPlan,steps:[{action:'back'},...activityPlan.steps]},
    env:{FAKE_ACTIVITIES:JSON.stringify([dump])}
  });
  assert.equal(run.body.failure?.code, 'LEFT_APP');
  assert.deepEqual(run.body.steps, []);
  assert.ok(!run.adb.some(call => call[3] === 'input'));
}));

test('ADB launcher waits through empty foreground samples and launches only once', () => temp(async dir => {
  const input = {...plan, launchMode:'launcher', launchTimeoutMs:4000,
    steps:[{action:'expectActivity',activity:'.MainActivity'}]};
  const env = {FAKE_ACTIVITIES:JSON.stringify(['', 'topResumedActivity: null',
    'topResumedActivity: dev.taphound.demo/.MainActivity'])};
  const run = await invoke(dir, await fakeMcp(dir), 'run', {args:['--backend','adb'], input, env});
  assert.equal(run.exit, 0, JSON.stringify(run.body.failure));
  assert.equal(run.body.steps[0].status, 'passed');
  assert.equal(run.adb.filter(call => call[3] === 'monkey').length, 1);
}));

test('ADB launcher times out without executing a step on another package', () => temp(async dir => {
  const input = {...plan, launchMode:'launcher', launchTimeoutMs:400,
    steps:[{action:'back'},{action:'expectActivity',activity:'.MainActivity'}]};
  const env = {FAKE_ACTIVITIES:JSON.stringify(['topResumedActivity: com.android.launcher/.Home'])};
  const run = await invoke(dir, await fakeMcp(dir), 'run', {args:['--backend','adb'], input, env});
  assert.equal(run.body.failure.code, 'LEFT_APP');
  assert.deepEqual(run.body.steps, []);
  assert.ok(!run.adb.some(call => call[3] === 'input'));
}));

test('ADB launcher reports a bounded startup error for a missing process', () => temp(async dir => {
  const run = await invoke(dir, await fakeMcp(dir), 'run', {
    args:['--backend','adb'], input:{...plan,launchMode:'launcher',launchTimeoutMs:1200},
    env:{FAKE_PID_STATE:'missing'}
  });
  assert.equal(run.body.failure.code, 'UI_OBSERVATION_UNAVAILABLE');
  assert.deepEqual(run.body.steps, []);
}));

test('ADB launcher rejects a nonnumeric deadline before launching', () => temp(async dir => {
  const run = await invoke(dir, await fakeMcp(dir), 'run', {
    args:['--backend','adb'], input:{...plan,launchMode:'launcher',launchTimeoutMs:'invalid'}
  });
  assert.equal(run.exit, 2);
  assert.equal(run.body.code, 'PLAN_INVALID');
  assert.equal(run.adb.length, 0);
}));

test('elements filters one MCP sample without launching an app',()=>temp(async dir=>{
  const coordinates={x:0,y:0,width:10,height:10};
  const mcp=await fakeMcp(dir,['FAKE123'],false,{elements:['toast','other','toast2'].map(identifier=>({
    identifier,text:identifier==='toast2'?'hidden':'Urgent',coordinates
  }))});
  const trace=join(dir,'calls');
  const r=spawnSync(process.execPath,[runner,'elements','--device','FAKE123','--id-prefix','toast','--filter','^Urgent$'],
    {encoding:'utf8',env:{...process.env,TAPHOUND_MCP_COMMAND:mcp,FAKE_MCP_TRACE:trace}});
  assert.equal(r.status,0,r.stdout);
  assert.deepEqual(JSON.parse(r.stdout).elements.map(x=>x.id),['toast']);
  assert.deepEqual((await readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line).name),
    ['mobile_list_available_devices','mobile_list_elements_on_screen']);
}));
