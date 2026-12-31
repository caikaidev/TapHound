// Shared in-process execution. Only the script adapter needs an IPC socket.
import {appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {adb} from './ui-backends.mjs';
import {hasAppContent,coordinateMatches,coordinateTap,validateTarget,dispatchTap} from './ui-locator.mjs';
import {observeUi,readBeforeDeadline,waitForTarget} from './ui-observation.mjs';

export const compact=({parent,children,...node})=>node;
const integer=(value,min,max)=>{
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('Expected integer '+min+'..'+max);
  return n;
};
const optionNames=['id','text','desc','match','timeout','hold','filter','id-prefix','targets','duration','from','to','value'];
const options=Object.fromEntries(optionNames.map(name=>[name,{type:'string'}]));
const point=value=>{
  const parts=value?.split(',');
  if(parts?.length!==2||!parts.every(s=>/^\d+$/.test(s)))throw Error('Expected x,y');
  return parts.map(s=>String(integer(s,0,65535)));
};

export function requireAppFrame(nodes,pkg){
  if(!hasAppContent(nodes,pkg)){
    throw Object.assign(Error('No visible app nodes'),{code:'UI_OBSERVATION_UNAVAILABLE'});
  }
  return nodes;
}

export function parseCommand(argv){
  const [action,...args]=argv;
  const {values}=parseArgs({args,options});
  return {action,values};
}

export const basicText = value => /^[a-zA-Z0-9_.@ +:-]+$/.test(value);

async function perform(reader,pkg,action,v,stats,read,dispatch){
  const timeout=integer(v.timeout??10000,1,120000);
  if(v.hold!==undefined&&['exists','tap-if-present'].includes(action))throw Error('--hold requires a polling operation');
  if(v.targets!==undefined&&action!=='wait-all')throw Error('--targets requires wait-all');
  const input=(...a)=>adb(reader.device,['shell','input',...a],
    a[0]==='swipe'?Math.max(timeout,Number(a.at(-1))+5000):undefined).catch(cause=>{
      throw Object.assign(Error('ADB input was not confirmed',{cause}),{code:'INPUT_DISPATCH_UNCONFIRMED'});
    });
  const locate=(nodes,target)=>{
    const start=performance.now();
    try{return coordinateMatches(nodes,target,pkg);}
    finally{stats.locateMs=(stats.locateMs??0)+performance.now()-start;}
  };
  if(action==='wait-all'){
    if(Object.keys(v).some(k=>!['targets','timeout','hold'].includes(k)))throw Error('Unexpected wait-all option');
    const targets=Array.isArray(v.targets)?v.targets:JSON.parse(v.targets??'null');
    if(!Array.isArray(targets)||targets.length<2||targets.length>64)throw Error('Expected 2..64 selectors');
    targets.forEach(validateTarget);
    stats.targetCount=targets.length;
    const hold=v.hold===undefined?0:integer(v.hold,1,timeout-1);
    // Only a complete, unique match in one fresh frame counts as a sample.
    const {match,observation}=await waitForTarget(async(ms,signal)=>{
      const nodes=await observeUi(()=>read(ms,signal));
      const groups=targets.map(target=>locate(nodes,target));
      const ambiguous=groups.findIndex(group=>group.length>1);
      if(ambiguous>=0)throw Object.assign(Error('Ambiguous target at index '+ambiguous),{code:'TARGET_AMBIGUOUS'});
      if(groups.some(group=>!group.length))return [];
      return [groups.map(group=>compact(group[0].element))];
    },targets,false,timeout,hold);
    return {elements:match,observation};
  }
  if(action==='dump'||action==='windows'){
    if(v.filter!==undefined)validateTarget({text:v.filter,match:'regex'});
    const filter=v.filter?new RegExp(v.filter):null;
    if(action==='windows'){
      const raw=await adb(reader.device,['shell','dumpsys','window','windows'],timeout);
      if(!/Window #\d+|Window\{/.test(raw))throw Error('Window inventory unavailable');
      return {lines:raw.split('\n').filter(l=>filter?filter.test(l):/Window #|mCurrentFocus|ty=/.test(l))};
    }
    const nodes=await readBeforeDeadline((ms,signal)=>observeUi(()=>read(ms,signal)),performance.now()+timeout);
    const elements=nodes.filter(n=>n.visible!==false&&
      (!v['id-prefix']||String(n.id??'').startsWith(v['id-prefix']))&&
      (!filter||[n.id,n.text,n.desc].some(x=>x&&filter.test(x)))).map(compact);
    return {elements,matchedCount:elements.length};
  }
  if(action==='back'){
    await dispatch(()=>reader.mobile?reader.mobile.back():input('keyevent','BACK'));
    return {};
  }
  if(action==='type'){
    if(!v.value)throw Error('type requires --value');
    if(reader.mobile)await reader.mobile.type(v.value,dispatch);
    else{
      if(!basicText(v.value))throw Error('Use mobile-mcp for non-basic text');
      await dispatch(()=>input('text',v.value.replaceAll(' ','%s')));
    }
    return {};
  }
  const duration=String(integer(v.duration??700,1,10000));
  if(action==='swipe'){
    await dispatch(()=>input('swipe',...point(v.from),...point(v.to),duration));
    return {};
  }
  if(!['tap','long-press','wait','exists','tap-if-present','assert-absent'].includes(action))throw Error('Unknown th-ui operation');
  const target=validateTarget(Object.fromEntries(['id','text','desc','match'].filter(k=>v[k]!==undefined).map(k=>[k,v[k]])));
  const hold=v.hold===undefined?0:integer(v.hold,1,timeout-1);
  const matches=async(ms,signal)=>{
    const nodes=await observeUi(()=>read(ms,signal));
    return locate(nodes,target);
  };
  let match;
  if(action==='exists'||action==='tap-if-present'){
    const hits=await readBeforeDeadline(matches,performance.now()+timeout);
    if(action==='exists')return {found:hits.length>0,count:hits.length};
    if(hits.length>1)throw Object.assign(Error('Optional target ambiguous'),{code:'TARGET_AMBIGUOUS'});
    if(!hits.length)return {skipped:true};
    match=hits[0];
    action='tap';
  }else{
    const result=await waitForTarget(matches,target,action==='assert-absent',timeout,hold);
    if(action==='assert-absent')return {absent:true,observation:result.observation};
    match=result.match;
    if(action==='wait')return {element:compact(match.element),observation:result.observation};
  }
  if(action==='tap'&&reader.mobile)return {tap:await reader.mobile.tap(match,dispatch)};
  const tap=coordinateTap(match,{requireClickable:action==='tap',flat:reader.mobile?.raw===false});
  const {x,y}=tap.point;
  const p=[String(x),String(y)];
  return {tap:await dispatch(()=>dispatchTap(tap,()=>action==='tap'?input('tap',...p):input('swipe',...p,...p,duration)),match.nodes)};
}

export function deviceSession(reader,pkg,evidenceDir){
    const stats={backend:reader.kind,probes:reader.probes,...reader.selection,timingsMs:{},slowSteps:[],steps:0,failed:0,reads:0,readMs:0};
    async function record(action,work){
      const step={index:stats.steps++,backend:reader.kind,startedAt:Date.now(),reads:0,readMs:0};
      let pending;
      const read=(ms,signal)=>{
        const start=performance.now();
        step.reads++;
        pending=reader.read(ms,signal,elapsed=>{step.parseMs=(step.parseMs??0)+elapsed;}).then(nodes=>{
          if(!nodes.length)throw Error('Empty UI snapshot');
          return action==='dump'?nodes:requireAppFrame(nodes,pkg);
        }).finally(()=>{step.readMs+=Math.round(performance.now()-start);});
        return pending;
      };
      try{
        step.action=action;
        const performCommand=({action:name,values},dispatch=send=>send(),deadline)=>{
          // Lazily sample only when freshness needs a frame and no hit supplied one.
          const readFrame=()=>readBeforeDeadline((ms,signal)=>observeUi(()=>read(ms,signal)),deadline);
          return perform(reader,pkg,name,values,step,read,(send,nodes)=>dispatch(async()=>{
            const start=performance.now();
            try{return await send();}
            finally{step.inputMs=Math.round(performance.now()-start);}
          },nodes,readFrame));
        };
        const data=await work(performCommand);
        if(data.skipped)step.skipped=true;
        return data;
      }catch(e){
        stats.failed++;
        step.error=e.code??'UI_COMMAND_FAILED';
        throw e;
      }finally{
        // A deadline can win the observation race before the bounded backend
        // finishes cancellation (including adbNodes' two-second remote cleanup).
        await pending?.catch(()=>{});
        step.durationMs=Date.now()-step.startedAt;
        for(const key of ['locate','input','parse']){
          const field=key+'Ms';
          if(step[field]===undefined)continue;
          step[field]=Math.round(step[field]);
          stats.timingsMs[key]=(stats.timingsMs[key]??0)+step[field];
        }
        // Retain bounded hot spots even when the raw step log exceeds the ZIP budget.
        stats.slowSteps.push({index:step.index,durationMs:step.durationMs,reads:step.reads,readMs:step.readMs});
        stats.slowSteps.sort((a,b)=>b.durationMs-a.durationMs);
        if(stats.slowSteps.length>3)stats.slowSteps.pop();
        stats.reads+=step.reads;
        stats.readMs+=step.readMs;
        await appendFile(join(evidenceDir,'ui-steps.jsonl'),JSON.stringify(step)+'\n',{mode:0o600});
      }
    }
    return {record,stats};
}
