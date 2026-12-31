import {isMutation} from './action-freshness.mjs';
import {waitForForeground} from './ui-observation.mjs';
import {basicText,deviceSession} from './device-session.mjs';
import {chooseReader,backends} from './ui-backends.mjs';
import {adb,launchApp} from './app-launch.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const commands = {tapIfPresent:'tap-if-present',longPress:'long-press',waitAll:'wait-all',expect:'wait'};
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
    device:serial, launch,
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
