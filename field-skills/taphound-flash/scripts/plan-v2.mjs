import {isMutation} from './action-freshness.mjs';
import {waitForForeground} from './ui-observation.mjs';
// Compile the complete plan before probing a device. Keep indices stable for
// Logcat windows, regression mappings and RED/GREEN comparison.
import {validateTarget} from './ui-locator.mjs';
import {basicText,deviceSession} from './device-session.mjs';
import {chooseReader,backends} from './ui-backends.mjs';
import {adb,launchApp} from './app-launch.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const fields = {
  tap:['target'], tapIfPresent:['target'], longPress:['target','durationMs'],
  swipe:['from','to','durationMs'], type:['text'], back:[],
  expect:['target','absent','holdMs','newSinceAction'],
  waitAll:['targets','holdMs'], expectActivity:['activity'], dump:[]
};
const commands = {tapIfPresent:'tap-if-present',longPress:'long-press',waitAll:'wait-all',expect:'wait'};
const invalid = message => { throw Object.assign(Error(message),{code:'PLAN_INVALID'}); };
const int = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;
const activityName = s => typeof s==='string' && /^\.?[A-Za-z_][\w$]*(\.[A-Za-z_][\w$]*)*$/.test(s);

export function validateV2(plan) {
  const allowed = ['version','packageName','activity','device','launchMode','launchTimeoutMs','timeoutMs',
    'steps','verificationMode','logChecks'];
  for(const key of Object.keys(plan)) if(!allowed.includes(key)) invalid('Unknown Plan v2 field '+key);
  if(plan.device!==undefined && (typeof plan.device!=='string'||!plan.device.trim())) invalid('Invalid device');
  if(plan.timeoutMs!==undefined&&!int(plan.timeoutMs,1,120000)) invalid('Invalid timeoutMs');
  if(plan.launchTimeoutMs!==undefined && !int(plan.launchTimeoutMs,1,120000)) invalid('Invalid launchTimeoutMs');
  if(plan.activity!==undefined && (!activityName(plan.activity)||['current','launcher'].includes(plan.launchMode)))
    invalid('Specify a valid activity only for activity launch');
  if(plan.launchMode==='activity' && !plan.activity) invalid('Missing activity');

  for(const [index,step] of plan.steps.entries()){
    const bad = detail => invalid('Step '+index+': '+detail);
    if(!step || typeof step.action!=='string'||!Object.hasOwn(fields,step.action)) bad('unknown action');
    const assertion=['expect','expectActivity','waitAll'].includes(step.action);
    if(step.scenario!==undefined&&(!assertion||typeof step.scenario!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(step.scenario)))
      bad('scenario requires an assertion and a valid scenario ID');
    const keys=fields[step.action];
    for(const key of Object.keys(step)) if(!['action','timeoutMs','scenario',...keys].includes(key)) bad('unknown field '+key);
    if(!int(step.timeoutMs??plan.timeoutMs??10000,1,120000)) bad('invalid timeoutMs');
    if(keys.includes('target')) validateTarget(step.target);
    if(step.action==='type' && (typeof step.text!=='string'||!step.text)) bad('missing text');
    if(step.action==='expectActivity'&&!activityName(step.activity)) bad('invalid activity');
    if(step.durationMs!==undefined&&!int(step.durationMs,1,10000)) bad('invalid durationMs');
    if(step.action==='swipe') for(const point of [step.from,step.to]){
      if(!Array.isArray(point)||point.length!==2||!point.every(n=>int(n,0,65535))) bad('expected [x,y]');
    }
    if(step.action==='waitAll'){
      if(!Array.isArray(step.targets)||!int(step.targets.length,2,64)) bad('expected 2..64 selectors');
      step.targets.forEach(validateTarget);
    }
  }
  if(!['expect','expectActivity','waitAll'].includes(plan.steps.findLast(s=>s.action!=='dump')?.action))
    invalid('End the workflow with an assertion');
  if(!plan.steps.some(s=>s.action==='waitAll'||s.action==='expectActivity'||(s.action==='expect'&&!s.absent)))
    invalid('Include a positive business assertion');
}

export function checkCapabilities(plan,backend){
  const unicode=plan.steps.some(s=>s.action==='type'&&!basicText(s.text));
  if(!['auto',...backends].includes(backend)|| (unicode&&!['auto','mobile-mcp'].includes(backend)))
    throw Object.assign(Error(unicode?'Use mobile-mcp for non-basic text':'Unsupported Plan v2 backend'),{code:'CAPABILITY_MISSING'});
  return unicode?'mobile-mcp':backend;
}

function command(step,timeout){
  const action=step.absent?'assert-absent':commands[step.action]??step.action;
  const values={timeout,...step.target};
  if(step.targets) values.targets=step.targets;
  if(step.holdMs) values.hold=step.holdMs;
  if(step.text) values.value=step.text;
  if(step.durationMs) values.duration=step.durationMs;
  if(step.from) Object.assign(values,{from:step.from.join(','),to:step.to.join(',')});
  return {action,values};
}

export async function openPlanSession(plan,opts,serial,activity){
  const kind=checkCapabilities(plan,opts.backend);
  if(!serial) throw Object.assign(Error('Plan v2 needs an online ADB device'),{code:'ADB_UNAVAILABLE'});
  const pkg=plan.packageName;
  const readActivity=(ms,signal)=>activity(serial,pkg,ms,signal);
  const launch={},probed=[];
  let reader,session,failedSelection;
  let uiPreflightStarted=false;
  const timingsMs={};
  async function connect(){
    uiPreflightStarted=true;
    const start=performance.now();
    try { reader=await chooseReader(serial,kind,undefined,pkg); }
    catch(error){
      failedSelection={...error.selection,backend:null,probes:error.probes??[]};
      probed.push(...(error.probes??[]));
      throw error;
    }finally{timingsMs.uiPreflight=Math.round(performance.now()-start);}
    probed.push(...reader.probes);
    session=deviceSession(reader,pkg,opts.out);
  }
  // Probe is read-only. Runs check startup or current state before reading UI.
  if(opts.command==='probe')await connect();
  const runner={
    device:serial, crashSerial:serial, launch,
    get kind(){return reader?.kind??kind;},
    timingsMs,
    get uiPreflightStarted(){return uiPreflightStarted;},
    get stats(){
      const stats=session?.stats??failedSelection;
      return stats&&{...stats,requestedBackend:opts.backend,capabilityPin:kind!==opts.backend};
    },
    close:()=>reader?.close(),
    async start(){
      const start=performance.now();
      try{await launchApp(serial,plan,launch);}
      finally{timingsMs.appLaunch=Math.round(performance.now()-start);}
      if(!reader)await connect();
    },
    screenshot:async file=>{
      const png=await adb(['-s',serial,'exec-out','screencap','-p'],10000,true);
      if(png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw Error('Invalid screenshot');
      await writeFile(file,png);
    },
    async evidence(file){
      if(!reader)throw Error('No UI backend selected');
      const nodes=await reader.read(10000);
      await writeFile(file,JSON.stringify(nodes,(k,v)=>['children','parent'].includes(k)?undefined:v));
    },
    execute(step,index,timeout,dispatch){
      return session.record(step.action,async perform=>{
        const deadline=performance.now()+timeout;
        const remaining=()=>{
          const ms=Math.ceil(deadline-performance.now());
          if(ms<=0)throw Object.assign(Error('Step observation timed out'),{code:'UI_OBSERVATION_UNAVAILABLE'});
          return ms;
        };
        if(step.action==='expectActivity'){
          const expected=step.activity.startsWith('.')?pkg+step.activity:step.activity;
          await waitForForeground(readActivity,remaining(),expected);
          return {observation:{activity:expected}};
        }
        if(isMutation(step.action)||step.absent)await waitForForeground(readActivity,remaining());
        let result;
        const budget=remaining();
        if(step.holdMs && budget<=step.holdMs)
          throw Object.assign(Error('Insufficient observation time for holdMs after foreground check'),{code:'EXPECT_HOLD_UNVERIFIED'});
        try { result=await perform(command(step,budget),dispatch,deadline); }
        catch(error){
          if(error.code==='TARGET_NOT_FOUND'&&['expect','waitAll'].includes(step.action))error.code='EXPECT_FAILED';
          throw error;
        }
        if(step.absent || (reader.mobile && ['waitAll','expect'].includes(step.action))){
          // Only confirm foreground after a timely match. Never extend UI polling.
          const confirmMs=Math.max(Math.ceil(deadline-performance.now()),Math.min(timeout,1500));
          await waitForForeground(readActivity,confirmMs);
        }
        if(step.action==='dump'){
          const file='dump-'+index+'.json';
          await writeFile(join(opts.out,file),JSON.stringify(result.elements),{mode:0o600});
          return {observation:{file,count:result.matchedCount}};
        }
        if(result.skipped)return {skipped:true,observation:{skipped:true}};
        if(result.tap)return {tap:result.tap};
        if(result.element||result.elements||result.absent){
          return {observation:{...result.observation,matched:result.absent?0:result.elements?.length??1}};
        }
        return {};
      });
    }
  };
  return {runner,probed};
}
