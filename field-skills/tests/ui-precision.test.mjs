import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { coordinateMatches, coordinateTap, parseUiXml } from '../taphound-flash/scripts/ui-locator.mjs';
import { observeUi, waitForTarget } from '../taphound-flash/scripts/ui-observation.mjs';
import { createActionFreshness } from '../taphound-flash/scripts/action-freshness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here,'..','taphound-flash','scripts');
const exec = promisify(execFile);
const pkg = 'dev.taphound.demo';
const serial = 'FAKE123';
const fakeAdb = join(here,'fixtures','fake-adb.mjs');
const tapOpen = {action:'tap',target:{id:'open'}};
const expectSaved = {action:'expect',target:{text:'Saved'}};
const fresh = [tapOpen,{...expectSaved,newSinceAction:true}];

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(),'tap-precision-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
async function cli(dir, script, args, env) {
  const options = {cwd:dir,env:{...process.env,ADB:fakeAdb,...env},timeout:20000};
  try {
    const {stdout} = await exec(process.execPath,[join(scripts,script),...args],options);
    return {exit:0,body:JSON.parse(stdout)};
  } catch (error) {
    if (!Number.isInteger(error.code) || error.signal) throw error;
    return {exit:error.code,body:JSON.parse(error.stdout)};
  }
}
async function planFile(dir,steps) {
  const path = join(dir,'plan.json');
  await writeFile(path,JSON.stringify({version:2,packageName:pkg,activity:'.MainActivity',verificationMode:'smoke',steps}));
  return path;
}
async function run(dir,backend,steps,env={}) {
  const path = await planFile(dir,steps);
  const out = join(dir,'out');
  const result = await cli(dir,'field-runner.mjs',['run',path,'--backend',backend,'--device',serial,'--out',out],env);
  assert.deepEqual(JSON.parse(await readFile(join(out,'field-result.json'),'utf8')),result.body);
  return result;
}
function hierarchy(neighborX) {
  return '<hierarchy><node package="'+pkg+'" bounds="[0,0][1080,2000]">' +
    '<node resource-id="icon" clickable="true" bounds="[60,760][204,904]"/>' +
    '<node text="OTP" clickable="true" bounds="['+neighborX+',796][917,868]"/></node></hierarchy>';
}

const open = {identifier:'open',text:'Open',coordinates:{x:10,y:10,width:40,height:40}};
const saved = {text:'Saved',coordinates:{x:90,y:10,width:40,height:40}};
const click = 'mobile_click_on_screen_at_coordinates';
async function mobile(dir,steps,frames,options={}) {
  const exe=join(dir,'mobile.mjs'),trace=join(dir,'mobile.jsonl');
  await copyFile(join(here,'fixtures','fake-mobile-mcp.mjs'),exe);
  await chmod(exe,0o700);
  await writeFile(join(dir,'mcp-config.json'),JSON.stringify({devices:[serial],sessionFrames:[frames[0],...frames],...options}));
  await writeFile(trace,'');
  const result=await run(dir,'mobile-mcp',steps,{TAPHOUND_MCP_COMMAND:exe,FAKE_MCP_TRACE:trace,FAKE_UI_XML:'<hierarchy/>'});
  const calls=(await readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line).name);
  return {...result,calls};
}

test('Mobile MCP checks the tap frame even when a result appears while waiting for the target',async t=>{
  const dir=await workspace(t);
  for(const target of [tapOpen.target,{id:'^open$',match:'regex'}]){
    const {exit,body,calls}=await mobile(dir,[{action:'tap',target},fresh[1]],[[{...saved,text:'Waiting'}],[open,saved]]);
    assert.equal(exit,4);
    assert.equal(body.failure.code,'STALE_EXPECTATION');
    assert.ok(!calls.includes(click));
  }
});

test('missing pre-action hierarchy blocks dispatch and cannot mint a freshness proof',async()=>{
  const gate=createActionFreshness(fresh,{packageName:pkg});
  await assert.rejects(gate.dispatch(0,()=>assert.fail('unexpected tap')),{code:'FRESHNESS_UNVERIFIED'});
  assert.throws(()=>gate.evidenceFor(1),{code:'FRESHNESS_UNVERIFIED'});
});

test('ADB uses the tap frame for freshness when a result and button appear together',async t=>{
  const dir = await workspace(t), trace = join(dir,'adb.jsonl');
  const frame = content => '<hierarchy><node package="'+pkg+'" bounds="[0,0][400,600]">'+content+'</node></hierarchy>';
  const button = '<node resource-id="open" clickable="true" bounds="[0,0][40,40]"/>';
  const saved = '<node text="Saved" bounds="[80,0][120,40]"/>';
  const {exit,body} = await run(dir,'adb',fresh,{FAKE_ADB_TRACE:trace,
    FAKE_UI_FRAMES:JSON.stringify([frame('<node text="Loading"/>'),frame(button+saved)])});
  assert.equal(body.status,'inconclusive');
  assert.equal(exit,4);
  assert.equal(body.failure.code,'STALE_EXPECTATION');
  const commands = (await readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(!commands.some(args=>args[3]==='input'));
});

test('Mobile MCP checks the baseline before type and back and records the source action',async t=>{
  const dir=await workspace(t);
  for(const [action,input] of [[{action:'type',text:'x'},'mobile_type_keys'],[{action:'back'},'mobile_press_button']]){
    const {exit,body,calls}=await mobile(dir,[action,fresh[1]],[[open],[saved]]);
    assert.equal(exit,0);
    assert.equal(calls[calls.indexOf(input)-1],'mobile_list_elements_on_screen');
    assert.equal(body.steps[1].freshness.sourceAction,0);
    const stale=await mobile(dir,[action,fresh[1]],[[saved]]);
    assert.equal(stale.body.failure.code,'STALE_EXPECTATION');
    assert.ok(!stale.calls.includes(input));
  }
});

test('an absent baseline and a readable missing postcondition still fail after one native click',async t=>{
  const dir = await workspace(t);
  const {exit,body,calls}=await mobile(dir,[tapOpen,{...fresh[1],timeoutMs:500}],[[open]]);
  assert.equal(exit,1);
  assert.equal(body.failure.code,'EXPECT_FAILED');
  assert.equal(body.failure.stepIndex,1);
  assert.equal(calls.filter(name=>name===click).length,1);
  assert.equal(body.steps[1].freshness,undefined);
});

test('freshness proof is local to one acknowledged mutation and all of its checks',async()=>{
  const check = {action:'expect',target:{text:'Saved'},newSinceAction:true};
  let sends = 0, reads = 0;
  const gate = createActionFreshness([{action:'back'},tapOpen,check,{action:'dump'},
    {...check,target:{text:'Second'}},{action:'back'},check],{packageName:pkg,readNodes:async()=>{reads++;return [];}});
  const send = () => ++sends;
  await gate.dispatch(0,send); // No bound assertion: do not read the device.
  assert.equal(reads,0);
  await assert.rejects(gate.dispatch(1,send,[{text:'Second'},{text:'Second'}]),{code:'TARGET_AMBIGUOUS'});
  assert.equal(sends,1);
  assert.throws(()=>gate.evidenceFor(2),{code:'FRESHNESS_UNVERIFIED'});
  await gate.dispatch(1,send,[]);
  assert.equal(reads,0);
  assert.deepEqual([gate.evidenceFor(2).sourceAction,gate.evidenceFor(4).sourceAction],[1,1]);
  await assert.rejects(gate.dispatch(5,()=>{throw new Error('no ack');}),/no ack/);
  assert.equal(reads,1);
  assert.throws(()=>gate.evidenceFor(6),{code:'FRESHNESS_UNVERIFIED'});
});

test('a visible disabled Mobile MCP element satisfies exact and regex expect, and a regex tap is blocked', async t=>{
  const dir = await workspace(t);
  const regex = {text:'^Saved$',match:'regex'};
  const {body,exit,calls}=await mobile(dir,[expectSaved,{action:'expect',target:regex},{action:'tap',target:regex},expectSaved],[[{...saved,enabled:false}]]);
  assert.equal(exit,1);
  assert.deepEqual(body.steps.map(step=>step.status),['passed','passed','failed']);
  assert.equal(body.failure.code,'TARGET_DISABLED');
  assert.equal(body.steps[2].tap.outcome,'blocked');
  assert.ok(!calls.includes(click));
});

test('a lost click acknowledgement is inconclusive and the mutation is sent once', async t=>{
  const dir = await workspace(t);
  const {body,exit,calls}=await mobile(dir,[tapOpen,expectSaved],[[open]],{failTool:click});
  assert.equal(exit,4);
  assert.equal(body.failure.code,'TAP_DISPATCH_UNCONFIRMED');
  assert.equal(body.steps[0].tap.outcome,'unconfirmed');
  assert.equal(calls.filter(name=>name===click).length,1);
});

test('expect hold observes a second frame and records the achieved interval', async t=>{
  const dir = await workspace(t);
  const step = {...expectSaved,absent:true,timeoutMs:700,holdMs:40};
  for (const lateCard of [true,false]) {
    const {body,exit,calls}=await mobile(dir,[{action:'expect',target:{id:'open'}},step],[[open],[open],lateCard?[saved]:[open]]);
    assert.ok(calls.filter(name=>name==='mobile_list_elements_on_screen').length>=3);
    if (lateCard) {
      assert.equal(exit,4);
      assert.equal(body.failure.code,'EXPECT_HOLD_UNVERIFIED');
      assert.ok(body.failure.observations.valid>=2);
    } else {
      assert.equal(exit,0);
      const {observation} = body.steps[1];
      assert.ok(observation.consecutiveSamples>=2 && observation.observedMs>=40);
    }
  }
});

test('an unavailable read resets an active hold, while readable mismatches can still fail the oracle',async()=>{
  let reads = 0;
  const target = {id:'x'};
  const result = await waitForTarget(()=>observeUi(async()=>{
    if (++reads===2) throw new Error('no root');
    return [];
  }),target,true,1700,20);
  assert.ok(reads>=4);
  assert.ok(result.observation.observedMs>=20);
  await assert.rejects(waitForTarget(async()=>[],target,false,5,1),error=>
    error.code==='TARGET_NOT_FOUND' && error.observations.valid>0 && error.observations.unavailable===0);
});

test('ADB and ui-probe only inject when the chosen point clears the adjacent clickable target',async t=>{
  const dir = await workspace(t);
  const trace = join(dir,'adb.jsonl');
  const target = {id:'icon'};
  for (const x of [189,115]) {
    const env = {FAKE_ADB_TRACE:trace,FAKE_UI_XML:hierarchy(x)};
    const blocked = x===115;
    for (const entry of ['field','probe']) {
      await writeFile(trace,'');
      const {body,exit} = entry==='field'
        ? await run(dir,'adb',[{action:'tap',target},{action:'expect',target:{text:'OTP'}}],env)
        : await cli(dir,'ui-probe.mjs',['tap','--device',serial,'--package',pkg,'--id','icon'],env);
      assert.equal(exit,blocked ? 4 : 0);
      const tap = entry==='field' ? body.steps[0].tap : body.tap;
      assert.equal(tap.boundsSource,'accessibility');
      assert.deepEqual(tap.matched.bounds,[60,760,204,904]);
      assert.deepEqual(tap.point,{x:132,y:832});
      if (blocked) {
        assert.equal(body.failure?.code ?? body.code,'TAP_POINT_AMBIGUOUS');
        assert.equal(tap.competitorCount,1);
        assert.equal(tap.competitors[0].text,'OTP');
      }
      const sent = (await readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(args=>args[3]==='input');
      assert.deepEqual(sent,blocked ? [] : [['-s',serial,'shell','input','tap','132','832']]);
    }
  }
});

test('clipping, hidden ancestors and right edges do not manufacture competing hits',()=>{
  const nodes = parseUiXml('<hierarchy><node resource-id="row" clickable="true" bounds="[0,0][100,100]">' +
    '<node text="Label" bounds="[40,40][60,60]"/>' +
    '<node displayed="false"><node clickable="true" text="Hidden" bounds="[0,0][100,100]"/></node>' +
    '<node bounds="[0,0][50,100]"><node clickable="true" bounds="[0,0][100,100]"/></node>' +
    '</node></hierarchy>',pkg);
  assert.equal(coordinateMatches(nodes,{text:'Hidden'},pkg).length,0);
  const tap = coordinateTap(coordinateMatches(nodes,{text:'Label'},pkg)[0]);
  assert.deepEqual(tap.point,{x:50,y:50});
  assert.equal(tap.clickableAncestor.id,'row');
  const children = parseUiXml('<hierarchy><node resource-id="row" clickable="true" bounds="[0,0][100,100]">' +
    '<node text="Button" clickable="true" bounds="[49,49][51,51]"/></node></hierarchy>',pkg);
  assert.throws(()=>coordinateTap(coordinateMatches(children,{id:'row'},pkg)[0]),{code:'TAP_POINT_AMBIGUOUS'});
});

test('XML keeps reported foreign touch targets for collision checks and rejects out-of-app or incomplete observations',()=>{
  const app = '<node package="'+pkg+'" resource-id="icon" clickable="true" bounds="[0,0][100,100]"/>';
  const overlay = '<node package="com.android.systemui"><node text="Shade" clickable="true" bounds="[0,0][100,100]"/></node>';
  const nodes = parseUiXml('<hierarchy>'+app+overlay+'</hierarchy>',pkg,{includeOtherPackages:true});
  assert.equal(coordinateMatches(nodes,{text:'Shade'},pkg).length,0);
  assert.throws(()=>coordinateTap(coordinateMatches(nodes,{id:'icon'},pkg)[0]),{code:'TAP_POINT_AMBIGUOUS'});
  for (const xml of ['<hierarchy>'+overlay+'</hierarchy>','<hierarchy>'+app,'<hierarchy>'+app+'</other>']) {
    assert.throws(()=>parseUiXml(xml,pkg),{code:'UI_DUMP_FAILED'});
  }
});

test('duplicate semantic candidates give an inconclusive verdict without injection',async t=>{
  const dir = await workspace(t);
  const {exit,body,calls}=await mobile(dir,[tapOpen,expectSaved],[[open,open]]);
  assert.equal(exit,4);
  assert.equal(body.failure.code,'TARGET_AMBIGUOUS');
  assert.ok(!calls.some(name=>name===click));
});

test('unreadable ADB hierarchies produce a journal gap and a readable mismatch can substantiate RED',async t=>{
  const dir = await workspace(t);
  const journal = join(dir,'journal');
  // One real read invokes pidof, dump, cat and cleanup as separate Node processes.
  const path = await planFile(dir,[{...expectSaved,timeoutMs:1500}]);
  const event = id => ['event','--dir',journal,'--type','reproduction-confirmed','--summary','Saved is missing',
    '--attempt',id,'--evidence','attempts/'+id+'/evidence/field-result.json'];
  const start = await cli(dir,'feedback.mjs',['start','--dir',journal,'--skill','tap-fix','--task','Check Saved','--device',serial]);
  assert.equal(start.exit,0);
  const args = ['run','--dir',journal,'--backend','adb','--plan',path];
  const unknown = await cli(dir,'feedback.mjs',args,{FAKE_ADB_TRACE:join(dir,'trace'),
    FAKE_UI_FRAMES:JSON.stringify([hierarchy(189),'ERROR: null root node'])});
  assert.equal(unknown.exit,4);
  assert.equal(unknown.body.failure.code,'UI_OBSERVATION_UNAVAILABLE');
  const detail = JSON.parse(await readFile(join(journal,'attempts','001','attempt.json'),'utf8'));
  assert.equal(detail.failureCode,'UI_OBSERVATION_UNAVAILABLE');
  assert.equal(detail.failure.observations.valid,0);
  assert.ok(detail.failure.observations.unavailable>=1);
  const refused = await cli(dir,'feedback.mjs',event('001'));
  assert.equal(refused.body.code,'INVALID_REPRO');
  // Spend over half the budget on one readable sample so a second poll
  // cannot race the deadline when CI process startup times vary.
  await planFile(dir,[{...expectSaved,timeoutMs:4000}]);
  const missing = await cli(dir,'feedback.mjs',args,{FAKE_UI_XML:hierarchy(189),FAKE_UI_CAT_DELAY_MS:'2050'});
  assert.equal(missing.exit,1,JSON.stringify(missing.body.failure));
  assert.equal(missing.body.failure.code,'EXPECT_FAILED');
  assert.equal((await cli(dir,'feedback.mjs',event('002'))).exit,0);
  await planFile(dir,[{action:'tap',target:{id:'icon'}},{action:'expect',target:{text:'OTP'},newSinceAction:true}]);
  const stale = await cli(dir,'feedback.mjs',args,{FAKE_UI_XML:hierarchy(189)});
  assert.equal(stale.exit,4);
  assert.equal(stale.body.failure.code,'STALE_EXPECTATION');
  assert.equal((await cli(dir,'feedback.mjs',event('003'))).body.code,'INVALID_REPRO');
});

test('probe and run reject invalid observation and freshness options before device access',async t=>{
  const dir = await workspace(t);
  const trace = join(dir,'adb.jsonl');
  await writeFile(trace,'');
  for (const invalid of [{expectedBounds:[0,0,1,1]},{boundsKind:'layout'},{holdMs:0},{holdMs:20,timeoutMs:20},
    {newSinceAction:true},{newSinceAction:'yes'},{newSinceAction:true,absent:true}]) {
    const path = await planFile(dir,[{...expectSaved,...invalid}]);
    for(const args of [['probe',path],['run',path,'--out',join(dir,'invalid')]]){
      const {exit,body}=await cli(dir,'field-runner.mjs',args,{FAKE_ADB_TRACE:trace});
      assert.equal(exit,2);
      assert.equal(body.code,'PLAN_INVALID');
    }
  }
  assert.equal(await readFile(trace,'utf8'),'');
});

test('a late observation can prove neither presence nor absence',async()=>{
  for(const absent of [false,true]){
    let signal;
    const read=async (remaining,abort)=>{
      assert.ok(remaining>0 && remaining<=25);
      signal=abort;
      await new Promise(resolve=>setTimeout(resolve,100));
      return absent?[]:[{id:'button'}];
    };
    await assert.rejects(waitForTarget(read,{id:'button'},absent,25),e=>
      e.code==='UI_OBSERVATION_UNAVAILABLE' && e.observations.valid===0);
    assert.equal(signal.aborted,true);
  }
});

test('dispatch time follows baseline reads and is absent when the input is blocked',async()=>{
  const events=[];
  let stale=false;
  const freshness=createActionFreshness([tapOpen,{...expectSaved,newSinceAction:true}],{
    readNodes:async()=>{events.push('read');return stale?[{text:'Saved'}]:[];}
  });
  const dispatch=()=>freshness.dispatch(0,()=>events.push('click'),undefined,time=>{
    assert.ok(Number.isFinite(time));
    events.push('mark');
  });
  await dispatch();
  stale=true;
  await assert.rejects(dispatch(),{code:'STALE_EXPECTATION'});
  assert.deepEqual(events,['read','mark','click','read']);
});
