import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
const handleKey = 'element-6066-11e4-a52e-4f735466cecf';
const screenshot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WTn23wAAAAASUVORK5CYII=';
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
  await writeFile(path,JSON.stringify({version:1,packageName:pkg,activity:'.MainActivity',verificationMode:'smoke',steps}));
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

// Use a real HTTP session. The fixture controls observations before and after the single mutation.
async function appium(t, {find,source,clickFails=false}) {
  const calls = [];
  let clicked = false;
  const server = createServer(async (req,res)=>{
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const path = req.url.replace(/^\/session\/test/,'');
    let value = null;
    if (path === '/status') value = {ready:true};
    else if (path === '/session') value = {sessionId:'test',capabilities:{'appium:udid':serial}};
    else if (path === '/source') {
      calls.push('source');
      value = source ?? hierarchy(189);
    } else if (path === '/elements') {
      const name = data.value.includes('Saved') ? 'Saved' : 'open';
      calls.push('find '+name);
      value = find(name,clicked);
    } else if (path === '/element/active') {
      calls.push('active'); value = {[handleKey]:'input'};
    } else if (path.endsWith('/click') || path.endsWith('/value') || path === '/back' || path === '/actions') {
      calls.push(path);
      clicked = true;
      if (clickFails) { res.statusCode=500; value={error:'unknown error',message:'driver lost acknowledgement'}; }
    } else if (path === '/screenshot') value = screenshot;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({value}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>server.close(done)));
  return {calls,env:{ADB:'__no_adb__',TAPHOUND_APPIUM_URL:'http://127.0.0.1:'+server.address().port}};
}

test('Appium checks the real pre-action selector and links the native click to its session handle', async t=>{
  const dir = await workspace(t);
  for (const alreadyPresent of [true,false]) {
    const {calls,env} = await appium(t,{find:(name,clicked)=>
      name==='open' || alreadyPresent || clicked ? [{[handleKey]:name}] : []});
    const {exit,body} = await run(dir,'appium',fresh,env);
    assert.deepEqual(calls.slice(0,2),['find open','find Saved']);
    if (alreadyPresent) {
      assert.equal(exit,4);
      assert.equal(body.failure.code,'STALE_EXPECTATION');
      assert.ok(!calls.some(path=>path.endsWith('/click')));
    } else {
      assert.equal(exit,0);
      assert.equal(calls[2],'/element/open/click');
      assert.deepEqual(body.steps[0].tap,{target:tapOpen.target,method:'appium-element',sessionElementId:'open',outcome:'acknowledged'});
      assert.deepEqual(body.steps[1].freshness,{verifiedNotPresentBeforeAction:true,sourceAction:0});
    }
  }
});

test('Appium refuses malformed freshness responses before injecting a tap', async t=>{
  const dir = await workspace(t);
  for (const response of [null,[{}]]) {
    const {calls,env} = await appium(t,{find:name=>name==='open' ? [{[handleKey]:'open'}] : response});
    const {exit,body} = await run(dir,'appium',fresh,env);
    assert.equal(exit,4);
    assert.equal(body.failure.code,'UI_OBSERVATION_UNAVAILABLE');
    assert.deepEqual(calls,['find open','find Saved','source']);
  }
});

test('Appium does not credit a result that arrived while waiting for the tap handle', async t=>{
  const dir = await workspace(t);
  let polls = 0;
  const {calls,env} = await appium(t,{find:name=>{
    if (name === 'open') return ++polls < 2 ? [] : [{[handleKey]:'open'}];
    // Background work finishes before the button becomes actionable. The click does nothing.
    return polls > 0 ? [{[handleKey]:'old-result'}] : [];
  }});
  const {exit,body} = await run(dir,'appium',fresh,env);
  assert.equal(body.status,'inconclusive');
  assert.equal(exit,4);
  assert.equal(body.failure.code,'STALE_EXPECTATION');
  assert.equal(body.failure.stepIndex,0);
  assert.equal(polls,2);
  assert.ok(!calls.some(path=>path.endsWith('/click')));
});

test('ADB uses the tap frame for freshness when a result and button appear together',async t=>{
  const dir = await workspace(t), trace = join(dir,'adb.jsonl');
  const frame = content => '<hierarchy><node package="'+pkg+'" bounds="[0,0][400,600]">'+content+'</node></hierarchy>';
  const button = '<node resource-id="open" clickable="true" bounds="[0,0][40,40]"/>';
  const saved = '<node text="Saved" bounds="[80,0][120,40]"/>';
  const {exit,body} = await run(dir,'adb',fresh,{FAKE_ADB_TRACE:trace,
    FAKE_UI_FRAMES:JSON.stringify([frame(''),frame(button+saved)])});
  assert.equal(body.status,'inconclusive');
  assert.equal(exit,4);
  assert.equal(body.failure.code,'STALE_EXPECTATION');
  const commands = (await readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(!commands.some(args=>args[3]==='input'));
});

test('Appium guards type after acquiring focus and guards back immediately before input',async t=>{
  const dir = await workspace(t);
  for (const [action,input] of [[{action:'type',text:'x'},'/element/input/value'],[{action:'back'},'/back']]) {
    const {calls,env} = await appium(t,{find:(_name,acted)=>acted ? [{[handleKey]:'saved'}] : []});
    const {exit,body} = await run(dir,'appium',[action,{...expectSaved,newSinceAction:true}],env);
    assert.equal(exit,0);
    assert.deepEqual(calls,[...(action.action==='type' ? ['active'] : []),'find Saved',input,'find Saved','source']);
    assert.equal(body.steps[1].freshness.sourceAction,0);
  }
});

test('an absent baseline and a readable missing postcondition still fail after one native click',async t=>{
  const dir = await workspace(t);
  const {calls,env} = await appium(t,{find:name=>name==='open' ? [{[handleKey]:'open'}] : []});
  const {exit,body} = await run(dir,'appium',[tapOpen,{...expectSaved,newSinceAction:true,timeoutMs:500}],env);
  assert.equal(exit,1);
  assert.equal(body.failure.code,'EXPECT_FAILED');
  assert.equal(body.failure.stepIndex,1);
  assert.equal(calls.filter(path=>path.endsWith('/click')).length,1);
  assert.equal(body.steps[1].freshness,undefined);
});

test('an Appium regex tap checks for stale results in its coordinate frame before pointer dispatch',async t=>{
  const dir = await workspace(t);
  const {calls,env} = await appium(t,{source:hierarchy(189),find:()=>[]});
  const {exit,body} = await run(dir,'appium',[
    {action:'tap',target:{id:'^icon$',match:'regex'}},
    {action:'expect',target:{text:'OTP'},newSinceAction:true}
  ],env);
  assert.equal(exit,4);
  assert.equal(body.failure.code,'STALE_EXPECTATION');
  assert.deepEqual(calls,['source','source']); // Target frame and final evidence, no actions or second selector read.
});

test('freshness proof is local to one acknowledged mutation and all of its checks',async()=>{
  const check = {action:'expect',target:{text:'Saved'},newSinceAction:true};
  let sends = 0, reads = 0;
  const gate = createActionFreshness([{action:'back'},tapOpen,check,{action:'wait',ms:1},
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

test('a visible disabled Appium element satisfies exact and regex expect, and a regex tap is blocked', async t=>{
  const dir = await workspace(t);
  const source = '<hierarchy><android.widget.Button package="'+pkg+'" text="Saved" enabled="false" clickable="true" bounds="[2,3][12,7]"/></hierarchy>';
  const {calls,env} = await appium(t,{find:()=>[{[handleKey]:'saved'}],source});
  const regex = {text:'^Saved$',match:'regex'};
  const {body,exit} = await run(dir,'appium',[expectSaved,{action:'expect',target:regex},{action:'tap',target:regex}],env);
  assert.equal(exit,1);
  assert.deepEqual(body.steps.map(step=>step.status),['passed','passed','failed']);
  assert.equal(body.failure.code,'TARGET_DISABLED');
  assert.equal(body.steps[2].tap.outcome,'blocked');
  assert.ok(!calls.includes('/actions'));
});

test('a lost click acknowledgement is inconclusive and the mutation is sent once', async t=>{
  const dir = await workspace(t);
  const {calls,env} = await appium(t,{find:()=>[{[handleKey]:'open'}],clickFails:true});
  const {body,exit} = await run(dir,'appium',[tapOpen,expectSaved],env);
  assert.equal(exit,4);
  assert.equal(body.failure.code,'TAP_DISPATCH_UNCONFIRMED');
  assert.equal(body.steps[0].tap.outcome,'unconfirmed');
  assert.equal(calls.filter(path=>path.endsWith('/click')).length,1);
});

test('expect hold observes a second frame and records the achieved interval', async t=>{
  const dir = await workspace(t);
  const step = {...expectSaved,absent:true,timeoutMs:700,holdMs:40};
  for (const lateCard of [true,false]) {
    let reads = 0;
    const {env} = await appium(t,{find:()=>++reads > 1 && lateCard ? [{[handleKey]:'saved'}] : []});
    const {body,exit} = await run(dir,'appium',[step],env);
    assert.ok(reads>=2);
    if (lateCard) {
      assert.equal(exit,4);
      assert.equal(body.failure.code,'EXPECT_HOLD_UNVERIFIED');
      assert.ok(body.failure.observations.valid>=2);
    } else {
      assert.equal(exit,0);
      const {observation} = body.steps[0];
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
  const {calls,env} = await appium(t,{find:()=>[{[handleKey]:'one'},{[handleKey]:'two'}]});
  const {exit,body} = await run(dir,'appium',[tapOpen,expectSaved],env);
  assert.equal(exit,4);
  assert.equal(body.failure.code,'TARGET_AMBIGUOUS');
  assert.ok(!calls.some(path=>path.endsWith('/click')));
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
  const unknown = await cli(dir,'feedback.mjs',args,{FAKE_UI_DUMP_ERROR:'ERROR: null root node'});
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

test('both plan entry points reject invalid observation and freshness options before device access',async t=>{
  const dir = await workspace(t);
  const trace = join(dir,'adb.jsonl');
  await writeFile(trace,'');
  for (const invalid of [{expectedBounds:[0,0,1,1]},{boundsKind:'layout'},{holdMs:0},{holdMs:20,timeoutMs:20},
    {newSinceAction:true},{newSinceAction:'yes'},{newSinceAction:true,absent:true}]) {
    const path = await planFile(dir,[{...expectSaved,...invalid}]);
    for (const script of ['field-runner.mjs','flash.mjs']) {
      const {exit,body} = await cli(dir,script,['run',path,'--out',join(dir,'invalid')],{FAKE_ADB_TRACE:trace});
      assert.equal(exit,2);
      assert.equal(body.code ?? body.failure.code,'PLAN_INVALID');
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
    find:async()=>{events.push('read');return stale?[{}]:[];}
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
