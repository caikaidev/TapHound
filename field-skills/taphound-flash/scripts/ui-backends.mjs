import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {backends,cachedProfile,digest} from './local-history.mjs';
import {openMobile} from './mobile-session.mjs';
import {androidLayout} from './android-layout.mjs';
import {hasAppContent,parseUiXml,selectMatches} from './ui-locator.mjs';

const execute=promisify(execFile);
export {backends};
export async function adb(serial,args,timeout=10000,signal){
  const {stdout}=await execute(process.env.ADB||'adb',['-s',serial,...args],
    {timeout,signal,maxBuffer:16*1024*1024});
  return stdout;
}
async function adbNodes(serial,ms,signal){
  const file='/data/local/tmp/th-ui-'+randomUUID()+'.xml';
  try{
    const result=await adb(serial,['shell','uiautomator','dump',file],ms,signal);
    if(/ERROR:|FAILED|null root node/i.test(result))throw Error('UIAutomator dump failed');
    return parseUiXml(await adb(serial,['exec-out','cat',file],ms,signal));
  }finally{
    await adb(serial,['shell','rm','-f',file],2000).catch(()=>{});
  }
}

async function openReader(kind,device){
  if(kind==='mobile-mcp'){
    const verifyAvd=async id=>{
      if(!/^emulator-\d+$/.test(device)||typeof id!=='string'||!/^[\w.-]+$/.test(id))return false;
      const {stdout}=await execute(process.env.ADB||'adb',['devices'],{timeout:3000});
      const emulators=stdout.split(/\r?\n/).filter(line=>/^emulator-\d+\s+device\s*$/.test(line));
      if(emulators.length!==1||emulators[0].split(/\s+/)[0]!==device)return false;
      const output=await adb(device,['emu','avd','name'],3000);
      return output.trimEnd().replaceAll('\r\n','\n')===id+'\nOK';
    };
    const mobile=await openMobile({device,verifyAvd,preferRaw:true},{steps:[]});
    return {kind,device,mobile,initial:mobile.initialElements,read:mobile.elements,close:mobile.close};
  }
  const read=kind==='android-cli'
    ? async(ms,signal)=>(await androidLayout(device,ms,signal)).nodes
    : (ms,signal)=>adbNodes(device,ms,signal);
  return {kind,device,read,initial:await read(10000),close:async()=>{}};
}

function usable(nodes,pkg){
  if(!nodes.some(n=>n.visible!==false&&(n.id||n.text||n.desc)))
    throw Error('No visible, identifiable UI elements. Open a populated screen before probing.');
  if(!hasAppContent(nodes,pkg))
    throw Error('Cannot establish application scope. Check the target package and unscoped UI roots.');
  return nodes;
}

export async function chooseReader(device,kind,profile,pkg){
  let order=kind==='auto'?[...backends]:[kind];
  let saved=profile?JSON.parse(await readFile(profile,'utf8')):kind==='auto'?await cachedProfile(device):null;
  if(saved?.packageKey!==undefined&&saved.packageKey!==digest(pkg??'')){
    if(profile)throw Error('UI benchmark profile is for another application');
    saved=null;
  }
  if(profile||backends.includes(saved?.recommended)){
    if(saved?.device!==device || !backends.includes(saved.recommended))
      throw Error('UI benchmark profile has no recommendation for this device');
    order=[saved.recommended,...order.filter(x=>x!==saved.recommended)];
  }
  const probes=[];
  for(const candidate of order){
    let reader;
    try{
      reader=await openReader(candidate,device);
      // Auto can try another backend only before the session starts. Fixed
      // CLI/ADB readers still allow diagnostic dumps of system-only frames.
      usable(reader.initial,kind==='auto'||reader.mobile?.raw?pkg:undefined);
      return {...reader,probes,preference:profile?'explicit':kind!=='auto'?'pinned':
        backends.includes(saved?.recommended)?'cached':'default'};
    }catch(error){
      await reader?.close();
      if(error.code==='DEVICE_CONFLICT')throw error;
      probes.push({backend:candidate,error:error.message.slice(0,240)});
    }
  }
  throw Object.assign(Error('No usable UI backend. '+JSON.stringify(probes)),{code:'NO_BACKEND',probes});
}

// Sample Mobile MCP last. Its on-device service may outlive the host client.
export async function benchmark(device,count,target,pkg){
  const results=[];
  for(const kind of [...backends].reverse()){
    const result={backend:kind,samplesMs:[],visibleCounts:[],targetMatches:[]};
    results.push(result);
    let reader;
    try{
      const start=performance.now();
      reader=await openReader(kind,device);
      result.coldMs=Math.round(performance.now()-start);
      for(let i=0;i<=count;i++){
        const t=performance.now();
        const nodes=usable(i===0?reader.initial:await reader.read(10000),pkg);
        if(i)result.samplesMs.push(Math.round(performance.now()-t));
        result.visibleCounts.push(nodes.filter(n=>n.visible!==false).length);
        if(target)result.targetMatches.push(selectMatches(nodes,target,pkg).length);
      }
      result.medianMs=[...result.samplesMs].sort((a,b)=>a-b)[Math.floor(count/2)];
      result.eligible=result.targetMatches.every(n=>n===1);
    }catch(e){
      result.error=e.message.slice(0,240);
      result.eligible=false;
    }finally{await reader?.close();}
  }
  const best=results.filter(r=>r.eligible).sort((a,b)=>a.medianMs-b.medianMs)[0];
  return {device,...(pkg?{packageKey:digest(pkg)}:{}),createdAt:new Date().toISOString(),recommended:best?.backend??null,results};
}
