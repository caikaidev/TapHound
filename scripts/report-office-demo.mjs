// Offline audit. Emit only fixed labels, digests and measurements.
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import {checkDialog,checkFrame,pkg,scenarios} from './office-demo-evidence.mjs';

const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const load=(...parts)=>JSON.parse(readFileSync(join(...parts),'utf8'));
const backends=['android-cli','mobile-mcp'];

function readSample(dir){
  const {sha256,runs,series}=load(dir,'summary.json');
  assert.match(sha256,/^[a-f0-9]{64}$/);
  assert.ok(Array.isArray(runs) && runs.length>0);
  // Validate path components before opening any versioned evidence. Each
  // completed round must also match its original runtime-context revision.
  for(const {version,round} of runs){
    assert.ok(typeof version==='string' && /^[1-9]\d{0,5}\.(?:0|[1-9]\d{0,5})$/.test(version),'Invalid Field revision');
    assert.ok(Number.isSafeInteger(round)&&round>0);
  }
  if(series!==undefined){
    assert.ok(backends.includes(series?.backend));
    assert.ok(Number.isInteger(series.rounds)&&series.rounds>=runs.length&&series.rounds<=10);
    const {version}=runs[0];
    assert.ok(runs.every((row,i)=>row.version===version&&row.round===i+1));
    assert.equal(digest(join(dir,version,'tap-check.zip')),series.zipSha256);
  }
  return {dir,sha256,runs,series};
}

// Time to first step includes app readiness and backend setup. It does not isolate connection cost.
function auditSteps(path,report,attempt,id,row){
  const plan=join(path,'plan.snapshot.json');
  assert.equal(digest(plan),attempt.planSha256);
  assert.equal(digest(plan),digest(join(import.meta.dirname,'../examples/office-demo/plans',id+'.json')));
  assert.ok(attempt.requiredCrashCheck && attempt.requestedBackend===attempt.backend);
  assert.ok(report.device===attempt.device && report.backend===attempt.backend && report.ui.preference==='pinned');
  const steps=load(plan).steps;
  const trace=readFileSync(join(path,'evidence/ui-steps.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(trace.length,steps.length);
  let reads=0,readMs=0;
  for(const [i,step] of steps.entries()){
    const entry=trace[i];
    assert.ok(entry.index===i && entry.backend===attempt.backend && entry.action===step.action);
    assert.ok(report.steps[i].index===i && report.steps[i].action===step.action);
    assert.ok([entry.reads,entry.readMs].every(n=>Number.isSafeInteger(n)&&n>=0));
    reads+=entry.reads;
    readMs+=entry.readMs;
    row.byAction[step.action]=(row.byAction[step.action]??0)+entry.readMs;
  }
  assert.equal(reads,attempt.ui.reads);
  assert.equal(readMs,attempt.ui.readMs);
  const before=report.steps[0].startedAtMs-Date.parse(report.startedAt);
  const after=Date.parse(report.finishedAt)-report.steps.at(-1).finishedAtMs;
  assert.ok(before>=0 && after>=0,'Invalid runner timing');
  if(id===scenarios[0])row.firstStepStartMs=before;
  row.beforeStepsMs+=before;
  row.afterStepsMs+=after;
}

function audit(sample,row){
  const {dir,sha256,series}=sample;
  const backend=series?.backend??'android-cli';
  const {version,round}=row;
  const root=join(dir,version,'round-'+round);
  const context=load(root,'runtime-context.json');
  assert.equal(context.feedbackRevision,version);
  const manifest=load(root,'manifest.json');
  assert.ok(manifest.final?.finishedAt && manifest.final.status==='INCONCLUSIVE');
  assert.match(manifest.runId,/^[a-f0-9-]{36}$/);
  const timing=load(dir,'history/performance',manifest.runId+'.json');
  assert.ok(timing.final && !timing.unmeasured.length && timing.attemptCount===4);
  assert.ok(row.scenarios.length===4 && scenarios.every((id,i)=>row.scenarios[i].id===id));
  for(const key of ['totalMs','insideMs','outsideMs','uiReadMs','uiReads']) assert.equal(row[key],timing[key]);
  if(series){
    const serial=manifest.deviceBinding.serial;
    assert.ok(serial && context.scriptsSha256 && context.layout==='standalone');
    assert.equal(timing.uiReads,row.scenarios.reduce((sum,s)=>sum+s.reads,0));
    assert.equal(timing.uiReadMs,row.scenarios.reduce((sum,s)=>sum+s.readMs,0));
    sample.serial??=serial;
    sample.scripts??=context.scriptsSha256;
    assert.ok(sample.serial===serial && sample.scripts===context.scriptsSha256,'Device or runtime changed');
    row.byAction={};
    row.beforeStepsMs=0;
    row.afterStepsMs=0;
  }
  for(const [i,id] of scenarios.entries()){
    const path=join(root,'attempts',String(i+1).padStart(3,'0'));
    const attempt=load(path,'attempt.json');
    assert.ok(attempt.status==='passed' && attempt.backend===backend && attempt.ui.backend===backend);
    assert.equal(attempt.ui.failed,0);
    assert.equal(attempt.ui.steps,[12,3,9,10][i]);
    assert.equal(attempt.ui.reads,row.scenarios[i].reads);
    assert.equal(attempt.ui.readMs,row.scenarios[i].readMs);
    assert.equal(attempt.timingsMs.command,row.scenarios[i].commandMs);
    const apk=load(path,'apk-identity.json');
    assert.ok(apk.packageName===pkg && apk.agreement==='matched' && apk.installed.sha256===sha256 && apk.apk.sha256===sha256);
    const evidence=join(path,'evidence');
    const legacy=version==='3.22';
    if(legacy) assert.equal(attempt.deviceEvidence,'complete');
    else {
      const report=load(evidence,'field-result.json');
      assert.ok(report.status==='passed' && report.steps.length===attempt.ui.steps && report.steps.every(s=>s.status==='passed'));
      assert.ok(statSync(join(evidence,report.evidence.screenshot)).size>0);
      if(series){
        assert.ok(attempt.device===sample.serial);
        auditSteps(path,report,attempt,id,row);
      }
    }
    const nodes=load(evidence,legacy?'after-hierarchy.json':'hierarchy.txt');
    if(id==='IM-02'||id==='IM-05'){
      checkFrame(nodes,backend,{message_7:'RoomB-1730',member_3:'@林夏  ·  U03'});
    }else if(id==='IM-04'){
      checkDialog(load(evidence,'dump-3.json'),load(evidence,'dump-6.json'),backend);
    }else{
      checkFrame(nodes,backend,{subject:'Weekly-42',body:'Meet-at-1730',draft_state:'草稿 · 未发送'});
    }
  }
}

function stats(values){
  assert.ok(values.every(n=>Number.isFinite(n)&&n>=0));
  const sorted=values.toSorted((a,b)=>a-b),mid=Math.floor(sorted.length/2);
  const median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  return {min:sorted[0],median,max:sorted.at(-1)};
}

function summarize(sample,rows,labels){
  const complete=rows.filter(r=>r.completed===true);
  for(const row of complete) audit(sample,row);
  const group={...labels,rounds:rows.length,completed:complete.length};
  if(sample.series){
    group.planned=labels.phase==='first'?1:sample.series.rounds-1;
  }
  if(complete.length){
    for(const key of ['totalMs','wallMs','insideMs','outsideMs','uiReads','uiReadMs','exportMs']){
      group[key]=stats(complete.map(row=>row[key]));
    }
    group.scenarioCommandMs=Object.fromEntries(scenarios.map((id,i)=>[id,stats(complete.map(r=>r.scenarios[i].commandMs))]));
    if(sample.series){
      for(const key of ['firstStepStartMs','beforeStepsMs','afterStepsMs'])group[key]=stats(complete.map(r=>r[key]));
      group.actionReadMs=Object.fromEntries(Object.keys(complete[0].byAction).map(action=>[action,stats(complete.map(r=>r.byAction[action]))]));
    }
  }
  return group;
}

function compare(groups){
  if(groups.length<2 || !groups.every(g=>g.rounds>=3 && g.rounds===groups[0].rounds && g.completed===g.rounds))return;
  assert.ok(groups[0].totalMs.median>0);
  for(const group of groups.slice(1)) group.journalReductionPercent=Number(((1-group.totalMs.median/groups[0].totalMs.median)*100).toFixed(2));
}

const dirs=process.argv.slice(2);
assert.ok(dirs.length===1 || dirs.length===2,'Supply one benchmark directory or two backend series');
const samples=dirs.map(dir=>readSample(resolve(dir)));
const {sha256,series,runs}=samples[0];
const groups=[];
if(series){
  assert.ok(samples.every(s=>s.series),'Supply two --backend series');
  assert.equal(new Set(samples.map(s=>s.series.backend)).size,samples.length,'Duplicate backend');
  for(const sample of samples){
    assert.ok(sample.runs[0].version===runs[0].version && sample.sha256===sha256 && sample.series.zipSha256===series.zipSha256,'Different APK or tap-check ZIP');
  }
  samples.sort((a,b)=>backends.indexOf(a.series.backend)-backends.indexOf(b.series.backend));
  for(const sample of samples){
    const labels={version:sample.runs[0].version,backend:sample.series.backend};
    groups.push(summarize(sample,sample.runs.slice(0,1),{...labels,phase:'first'}));
    if(sample.series.rounds>1) groups.push(summarize(sample,sample.runs.slice(1),{...labels,phase:'repeat'}));
  }
  if(samples.length===2 && groups.every(g=>g.planned===g.completed)){
    assert.ok(samples[0].serial===samples[1].serial && samples[0].scripts===samples[1].scripts,'Different device or runtime');
    compare(groups.filter(g=>g.phase==='repeat'));
  }
}else{
  assert.equal(samples.length,1);
  const versions=[...new Set(runs.map(r=>r.version))].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  for(const version of versions){
    const rows=runs.filter(r=>r.version===version);
    assert.equal(new Set(rows.map(r=>r.round)).size,rows.length);
    groups.push(summarize(samples[0],rows,{version}));
  }
  if(groups.length===3 && versions[0]==='3.22' && versions[1]==='3.23')compare(groups);
}
console.log(JSON.stringify({sha256,zipSha256:series?.zipSha256,groups},null,2));
if(groups.some(g=>(g.planned??g.rounds)!==g.completed))process.exitCode=1;
