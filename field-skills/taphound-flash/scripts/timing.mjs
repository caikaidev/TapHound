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

// Declared work can overlap commands. Count only its union inside journal gaps.
function reportedWork(events,gaps){
  const phases=['requirements','source-analysis','planning','coding','diagnosis','review','preparation'];
  const active=new Map(),intervals=[];
  let unmatched=0;
  for(const event of events){
    if(!phases.includes(event.phase))continue;
    const at=Date.parse(event.at);
    if(event.type==='phase-started'){
      if(active.has(event.phase))unmatched++;
      active.set(event.phase,at);
    }else if(event.type==='phase-finished'){
      const start=active.get(event.phase);
      if(start<=at)intervals.push({start,end:at,phase:event.phase});
      else unmatched++;
      active.delete(event.phase);
    }
  }
  intervals.sort((a,b)=>a.start-b.start);
  const phaseMs={};
  let reportedMs=0;
  for(const [left,right] of gaps){
    let cursor=left;
    for(const {start,end,phase} of intervals){
      const a=Math.max(start,left),b=Math.min(end,right);
      if(a>=b)continue;
      phaseMs[phase]=(phaseMs[phase]??0)+b-a;
      reportedMs+=Math.max(0,b-Math.max(cursor,a));
      cursor=Math.max(cursor,b);
    }
  }
  return {phaseMs,reportedMs,unmatched:unmatched+active.size};
}

const attemptStart=run=>run.allocatedAt??run.startedAt;
export const timingKeys=['command','uiPreflight','deviceCapture','git','apkCheck','logcatStart','logcatStop',
  'recordStart','recordStop','reviewFrames','appLaunch','screenshot','compression','hierarchy','crashLog','beforeInput','expect','input','locate','parse','logChecks'];

export function timingReport(manifest,runs,events=[]){
  const start=Date.parse(manifest.createdAt);
  const end=manifest.final?.finishedAt?Date.parse(manifest.final.finishedAt):Date.now();
  if(!Number.isFinite(end-start)||end<start)throw Error('Invalid case timestamps');
  const attempts=[],unmeasured=[];
  const phaseMs={},last=new Map();
  const decisions=events.filter(e=>['retry','retry-decision'].includes(e.type)).length;
  const summary={gateFailures:gateFailures(events),totalMs:end-start,attemptCount:runs.length,phaseMs,uiReads:null,uiReadMs:null,
    uiPreflightMs:null,deviceCaptureMs:null,retryDecisions:decisions,retryCount:0,retryMs:0,
    repeatedAfterFailureCount:0,repeatedAfterFailureMs:0};
  for(const run of runs){
    const id=run.name;
    if(!/^\d+$/.test(id))continue;
    const from=Date.parse(attemptStart(run)),to=Date.parse(run.finishedAt);
    if(!Number.isFinite(to-from)||to<from||from<start||to>end){unmeasured.push(id);continue;}
    const timingsMs={};
    for(const key of timingKeys){
      if(Number.isFinite(run.timingsMs?.[key]))timingsMs[key]=run.timingsMs[key];
    }
    const phase=category(run);
    const reads=Number.isFinite(run.ui?.reads)?run.ui.reads:null;
    const readMs=Number.isFinite(run.ui?.readMs)?run.ui.readMs:null;
    attempts.push({id,from,to,durationMs:to-from,phase,timingsMs,reads,readMs});
  }
  const byId=new Map(runs.map(run=>[run.name,run]));
  const gaps=[];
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
    for(const [key,value] of Object.entries({uiReads:a.reads,uiReadMs:a.readMs,
      uiPreflightMs:a.timingsMs.uiPreflight,deviceCaptureMs:a.timingsMs.deviceCapture})){
      if(Number.isFinite(value))summary[key]=(summary[key]??0)+value;
    }
    a.gapBeforeMs=Math.max(0,a.from-cursor);
    if(a.gapBeforeMs)gaps.push([cursor,a.from]);
    cursor=Math.max(cursor,a.to);
    delete a.from;
    delete a.to;
  }
  const tailMs=end-cursor;
  const outsideMs=attempts.reduce((sum,a)=>sum+a.gapBeforeMs,tailMs);
  gaps.push([cursor,end]);
  const declaredWork=reportedWork(events,gaps);
  return {schemaVersion:2,declaredWork,unattributedMs:outsideMs-declaredWork.reportedMs,final:!!manifest.final?.finishedAt,...summary,insideMs:end-start-outsideMs,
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
