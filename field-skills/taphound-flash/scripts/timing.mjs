#!/usr/bin/env node
// Standalone reader and journal projection. Never export commands, labels or UI content.
import {existsSync,realpathSync} from 'node:fs';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';

const tagsOf=run=>[run.phase,run.label].map(x=>String(x??'').trim().toLowerCase());
function category(run){
  const tags=tagsOf(run);
  for(const key of ['build','install','target-validation','regression','existing-tests','retry']){
    if(tags.includes(key))return key;
  }
  if(tags.includes('target'))return 'target-validation';
  const [exe,...args]=Array.isArray(run.command)?run.command:[];
  if(/^gradle(w)?(\.bat)?$/.test(exe)){
    if(args.some(x=>/(^|:)test\w*$/i.test(x)))return 'existing-tests';
    if(args.some(x=>/(^|:)(assemble|build|bundle)\w*$/i.test(x)))return 'build';
  }
  if(exe==='adb'&&args.includes('install'))return 'install';
  return run.deviceVerification||run.type==='device'?'verification':'other';
}

export function timingReport(manifest,runs,events=[]){
  const start=Date.parse(manifest.createdAt);
  const end=manifest.final?.finishedAt?Date.parse(manifest.final.finishedAt):Date.now();
  if(!Number.isFinite(end-start)||end<start)throw Error('Invalid case timestamps');
  const attempts=[],unmeasured=[];
  const phaseMs={},last=new Map();
  const decisions=events.filter(e=>['retry','retry-decision'].includes(e.type)).length;
  const summary={gateFailures:gateFailures(events),totalMs:end-start,attemptCount:runs.length,phaseMs,uiReads:0,uiReadMs:0,
    uiPreflightMs:0,deviceCaptureMs:0,retryDecisions:decisions,retryCount:0,retryMs:0,
    repeatedAfterFailureCount:0,repeatedAfterFailureMs:0};
  for(const run of runs){
    const id=run.name;
    if(!/^\d+$/.test(id))continue;
    const from=Date.parse(run.allocatedAt??run.startedAt),to=Date.parse(run.finishedAt);
    if(!Number.isFinite(to-from)||to<from||from<start||to>end){unmeasured.push(id);continue;}
    const timingsMs={};
    for(const key of ['command','uiPreflight','deviceCapture','git','apkCheck','logcatStart','logcatStop']){
      if(Number.isFinite(run.timingsMs?.[key]))timingsMs[key]=run.timingsMs[key];
    }
    const phase=category(run);
    const reads=Number.isFinite(run.ui?.reads)?run.ui.reads:undefined;
    const readMs=Number.isFinite(run.ui?.readMs)?run.ui.readMs:undefined;
    attempts.push({id,from,to,durationMs:to-from,phase,timingsMs,reads,readMs});
  }
  const byId=new Map(runs.map(run=>[run.name,run]));
  let cursor=start;
  for(const a of attempts.sort((a,b)=>a.from-b.from)){
    const run=byId.get(a.id);
    const key=run.planSha256??run.commandSha256;
    const prior=last.get(key);
    if(key)last.set(key,run);
    if(tagsOf(run).includes('retry')){
      summary.retryCount++;
      summary.retryMs+=a.durationMs;
    }else if(prior&&['failed','inconclusive'].includes(prior.status)){
      // Repeated RED/GREEN checks can be intentional. Keep them separate from declared retries.
      a.repeatedAfter=prior.name;
      summary.repeatedAfterFailureCount++;
      summary.repeatedAfterFailureMs+=a.durationMs;
    }
    phaseMs[a.phase]=(phaseMs[a.phase]??0)+a.durationMs;
    summary.uiReads+=a.reads??0;
    summary.uiReadMs+=a.readMs??0;
    summary.uiPreflightMs+=a.timingsMs.uiPreflight??0;
    summary.deviceCaptureMs+=a.timingsMs.deviceCapture??0;
    a.gapBeforeMs=Math.max(0,a.from-cursor);
    cursor=Math.max(cursor,a.to);
    delete a.from;
    delete a.to;
  }
  const tailMs=end-cursor;
  const outsideMs=attempts.reduce((sum,a)=>sum+a.gapBeforeMs,tailMs);
  return {schemaVersion:1,final:!!manifest.final?.finishedAt,...summary,insideMs:end-start-outsideMs,
    outsideMs,tailMs,unmeasured,attempts};
}

async function readJournal(dir){
  const load=async(...parts)=>JSON.parse(await readFile(join(dir,...parts),'utf8'));
  const manifest=await load('manifest.json');
  const runs=[];
  const optional=e=>{if(e.code!=='ENOENT')throw e;};
  for(const name of await readdir(join(dir,'attempts')).catch(optional)??[]){
    if(/^\d+$/.test(name))runs.push({...await load('attempts',name,'attempt.json').catch(optional),name});
  }
  const log=await readFile(join(dir,'timeline.jsonl'),'utf8').catch(optional);
  return timingReport(manifest,runs,(log??'').split('\n').filter(Boolean).map(line=>JSON.parse(line)));
}

if(process.argv[1] && existsSync(process.argv[1])&&realpathSync(resolve(process.argv[1]))===import.meta.filename){
  const dir=process.argv[2];
  if(!dir)throw Error('Usage: node timing.mjs <feedback-directory>');
  console.log(JSON.stringify(await readJournal(dir),null,2));
}

// Recovery windows can contain user input or productive work. Never add them to elapsed time.
export function gateFailures(events){
  const open=new Map(),byCode={};
  let count=0,rejectedMs=0,recoveryMs=0;
  for(const event of events){
    const gate=event.gate;
    if(event.type==='operation-rejected'&&event.command==='gate'){
      const code=String(event.code??event.summary??'').match(/^[A-Z][A-Z0-9_]{0,79}/)?.[0]??'UNKNOWN';
      byCode[code]=(byCode[code]??0)+1;
      count++;
      if(Number.isFinite(event.durationMs))rejectedMs+=event.durationMs;
      if(['target','existing-tests','regression'].includes(gate)&&!open.has(gate))open.set(gate,Date.parse(event.at));
    }
    if(event.type==='gate-recorded'&&open.has(gate)){
      const delta=Date.parse(event.at)-open.get(gate);
      if(delta>=0)recoveryMs+=delta;
      open.delete(gate);
    }
  }
  return {count,byCode,rejectedMs,recoveryMs,unresolved:open.size};
}
