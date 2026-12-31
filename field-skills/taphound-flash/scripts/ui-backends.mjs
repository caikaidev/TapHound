import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {autoBackends,backends,cachedProfile,digest,benchmarkSummary} from './local-history.mjs';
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
async function adbNodes(serial,ms,signal,onParse){
  const file='/data/local/tmp/th-ui-'+randomUUID()+'.xml';
  try{
    const result=await adb(serial,['shell','uiautomator','dump',file],ms,signal);
    if(/ERROR:|FAILED|null root node/i.test(result))throw Error('UIAutomator dump failed');
    const raw=await adb(serial,['exec-out','cat',file],ms,signal);
    const start=performance.now();
    try{return parseUiXml(raw);}
    finally{onParse?.(performance.now()-start);}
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
    ? async(ms,signal,onParse)=>(await androidLayout(device,ms,signal,undefined,onParse)).nodes
    : (ms,signal,onParse)=>adbNodes(device,ms,signal,onParse);
  return {kind,device,read,initial:await read(10000),close:async()=>{}};
}

function usable(nodes,pkg){
  if(!nodes.some(n=>n.visible!==false&&(n.id||n.text||n.desc)))
    throw Error('No visible, identifiable UI elements. Open a populated screen before probing.');
  if(!hasAppContent(nodes,pkg))
    throw Error('Cannot establish application scope. Check the target package and unscoped UI roots.');
  return nodes;
}

// A cached selector may describe another screen. Warn without changing live
// selection or exposing the selector, package, serial or provider diagnostics.
function mobileBenchmarkWarning(saved){
  if(!saved || saved.recommended==='mobile-mcp')return;
  const mobile=saved.results.find(r=>r?.backend==='mobile-mcp');
  if(mobile?.eligible!==false)return;
  const missed=Array.isArray(mobile.targetMatches) && mobile.targetMatches.some(n=>n!==1);
  const reason=missed?'the selector matched zero or multiple elements in at least one sample':'the UI check failed';
  return {backend:'mobile-mcp',code:'MCP_BENCHMARK_INELIGIBLE',recommended:saved.recommended,
    warning:`Mobile MCP was ineligible in the last benchmark because ${reason}. The benchmark recommended ${saved.recommended}.`};
}

export async function chooseReader(device,kind,profile,pkg){
  // Only an explicit profile may move another reader ahead of Mobile MCP.
  if(kind!=='auto'&&!backends.includes(kind))throw Error('Unsupported UI backend');
  let order=kind==='auto'?autoBackends:[kind];
  let saved;
  if(profile){
    saved=JSON.parse(await readFile(profile,'utf8'));
    if(saved?.packageKey!==undefined && saved.packageKey!==digest(pkg??''))
      throw Error('UI benchmark profile is for another application');
    if(kind!=='auto'||saved?.device!==device||!autoBackends.includes(saved.recommended))
      throw Error('UI benchmark profile has no recommendation for this device');
    order=[saved.recommended,...order.filter(x=>x!==saved.recommended)];
  }else{
    saved=await cachedProfile(device);
    if(saved?.packageKey!==undefined && saved.packageKey!==digest(pkg??''))saved=undefined;
  }
  const probes=[];
  const selection={requestedBackend:kind,preference:profile?'explicit':kind==='auto'?'default':'pinned',
    benchmark:benchmarkSummary(saved),candidates:[]};
  for(const candidate of order){
    let reader;
    const start=performance.now();
    try{
      reader=await openReader(candidate,device);
      // Auto can try another backend only before the session starts. Fixed
      // CLI/ADB readers still allow diagnostic dumps of system-only frames.
      usable(reader.initial,kind==='auto'||reader.mobile?.raw?pkg:undefined);
      if(kind==='auto' && !profile && candidate==='mobile-mcp'){
        const warning=mobileBenchmarkWarning(saved);
        if(warning)probes.push(warning);
      }
      selection.candidates.push({backend:candidate,selected:true,durationMs:Math.round(performance.now()-start)});
      selection.serverVersion=reader.mobile?.serverVersion??null;
      selection.connectMs=reader.mobile?.connectMs??null;
      return {...reader,probes,selection};
    }catch(error){
      await reader?.close();
      const code=error.code??'UI_PROBE_FAILED';
      selection.candidates.push({backend:candidate,selected:false,durationMs:Math.round(performance.now()-start),code});
      probes.push({backend:candidate,code,error:error.message.slice(0,240)});
      if(code==='DEVICE_CONFLICT')throw Object.assign(error,{probes,selection});
    }
  }
  throw Object.assign(Error('No usable UI backend. '+JSON.stringify(probes)),{code:'NO_BACKEND',probes,selection});
}

// Sample Mobile MCP last. Its on-device service may outlive the host client.
export async function benchmark(device,count,target,pkg){
  const results=[];
  for(const kind of [...autoBackends].reverse()){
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
