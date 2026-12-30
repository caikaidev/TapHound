import {createServer} from 'node:net';
import {mkdtemp,rm,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {parseArgs} from 'node:util';
import {chooseReader,adb} from './ui-backends.mjs';
import {coordinateMatches,coordinateTap,validateTarget,dispatchTap} from './ui-locator.mjs';
import {observeUi,waitForTarget} from './ui-observation.mjs';

const compact=({parent,children,...node})=>node;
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

async function perform(reader,pkg,argv,stats,read){
  const [action,...args]=argv;
  const {values:v}=parseArgs({args,options});
  const timeout=integer(v.timeout??10000,1,120000);
  if(v.targets!==undefined&&action!=='wait-all')throw Error('--targets requires wait-all');
  const input=(...a)=>adb(reader.device,['shell','input',...a],
    a[0]==='swipe'?Math.max(timeout,Number(a.at(-1))+5000):undefined);
  if(action==='wait-all'){
    if(Object.keys(v).some(k=>!['targets','timeout','hold'].includes(k)))throw Error('Unexpected wait-all option');
    const targets=JSON.parse(v.targets??'null');
    if(!Array.isArray(targets)||targets.length<2||targets.length>64)throw Error('Expected 2..64 selectors');
    targets.forEach(validateTarget);
    stats.targetCount=targets.length;
    const hold=v.hold===undefined?0:integer(v.hold,1,timeout-1);
    // Only a complete, unique match in one fresh frame counts as a sample.
    const {match,observation}=await waitForTarget(async(ms,signal)=>{
      const nodes=await observeUi(()=>read(ms,signal));
      const groups=targets.map(target=>coordinateMatches(nodes,target,pkg));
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
    const elements=(await read(timeout)).filter(n=>n.visible!==false&&
      (!v['id-prefix']||String(n.id??'').startsWith(v['id-prefix']))&&
      (!filter||[n.id,n.text,n.desc].some(x=>x&&filter.test(x)))).map(compact);
    return {elements,matchedCount:elements.length};
  }
  if(action==='back'){
    if(reader.mobile)await reader.mobile.back();else await input('keyevent','BACK');
    return {};
  }
  if(action==='type'){
    if(!v.value)throw Error('type requires --value');
    if(reader.mobile)await reader.mobile.type(v.value,send=>send());
    else{
      if(!/^[a-zA-Z0-9_.@ +:-]+$/.test(v.value))throw Error('Use mobile-mcp for non-basic text');
      await input('text',v.value.replaceAll(' ','%s'));
    }
    return {};
  }
  const duration=String(integer(v.duration??700,1,10000));
  if(action==='swipe'){
    await input('swipe',...point(v.from),...point(v.to),duration);
    return {};
  }
  if(!['tap','long-press','wait'].includes(action))throw Error('Unknown th-ui operation');
  const target=validateTarget(Object.fromEntries(['id','text','desc','match'].filter(k=>v[k]!==undefined).map(k=>[k,v[k]])));
  const hold=v.hold===undefined?0:integer(v.hold,1,timeout-1);
  const {match,observation}=await waitForTarget(async(ms,signal)=>
    coordinateMatches(await observeUi(()=>read(ms,signal)),target,pkg),target,false,timeout,hold);
  if(action==='wait')return {element:compact(match.element),observation};
  if(action==='tap'&&reader.mobile)return {tap:await reader.mobile.tap(match)};
  const tap=coordinateTap(match,{requireClickable:action==='tap'&&reader.kind==='adb',flat:!!reader.mobile});
  const {x,y}=tap.point;
  const p=[String(x),String(y)];
  return {tap:await dispatchTap(tap,()=>action==='tap'?input('tap',...p):input('swipe',...p,...p,duration))};
}

// One private socket per attempt. No network listener, persisted daemon or cross-device requests.
export async function startSession(device,pkg,kind,profile,evidenceDir){
  const reader=await chooseReader(device,kind,profile);
  let dir,server,closing=false,busy=false,active;
  const sockets=new Set();
  const close=async()=>{
    closing=true;
    server?.close();
    for(const socket of sockets)socket.destroy();
    await active;
    await reader.close();
    if(dir)await rm(dir,{recursive:true,force:true});
  };
  try{
    dir=await mkdtemp(join(tmpdir(),'th-'));
    const path=join(dir,'ui.sock');
    const stats={backend:reader.kind,probes:reader.probes,preference:reader.preference,steps:0,failed:0,reads:0,readMs:0};
    async function request(line){
      const step={index:stats.steps++,backend:reader.kind,startedAt:Date.now(),reads:0,readMs:0};
      let pending;
      const read=(ms,signal)=>{
        const start=performance.now();
        step.reads++;
        pending=reader.read(ms,signal).then(nodes=>{
          if(!nodes.length)throw Error('Empty UI snapshot');
          return nodes;
        }).finally(()=>{step.readMs+=Math.round(performance.now()-start);});
        return pending;
      };
      try{
        const argv=JSON.parse(line);
        if(!Array.isArray(argv)||!argv.every(x=>typeof x==='string'))throw Error('Invalid command');
        step.action=argv[0];
        const data=await perform(reader,pkg,argv,step,read);
        return {status:'ok',backend:reader.kind,...data};
      }catch(e){
        stats.failed++;
        step.error=e.code??'UI_COMMAND_FAILED';
        return {status:'error',code:step.error,message:e.message};
      }finally{
        // A deadline can win the observation race before the bounded backend
        // finishes cancellation (including adbNodes' two-second remote cleanup).
        await pending?.catch(()=>{});
        step.durationMs=Date.now()-step.startedAt;
        stats.reads+=step.reads;
        stats.readMs+=step.readMs;
        await appendFile(join(evidenceDir,'ui-steps.jsonl'),JSON.stringify(step)+'\n',{mode:0o600});
      }
    }
    server=createServer(socket=>{
      sockets.add(socket);
      socket.on('close',()=>sockets.delete(socket));
      socket.on('error',()=>socket.destroy());
      socket.setEncoding('utf8');
      let line='';
      socket.on('data',function receive(chunk){
        line+=chunk;
        if(line.length>65536)return socket.destroy();
        if(!line.includes('\n'))return;
        socket.off('data',receive);
        if(closing||busy){
          stats.failed++;
          return socket.end(JSON.stringify({status:'error',code:'UI_BUSY'}));
        }
        busy=true;
        active=request(line).catch(e=>({status:'error',message:e.message})).then(data=>{
          busy=false;
          socket.end(JSON.stringify(data));
        });
      });
    });
    server.listen(path);
    await once(server,'listening');
    return {path,stats,close,finishCommands:async()=>{closing=true;await active;},
      capture:async phase=>(phase==='before'?reader.initial:await reader.read(10000)).map(compact)};
  }catch(e){await close();throw e;}
}
