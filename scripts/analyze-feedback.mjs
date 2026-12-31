#!/usr/bin/env node
// Repository-side, offline analysis. Only allowlisted values leave the raw archive.
import console from 'node:console';
import process from 'node:process';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {digest,readFeedback,requireEvidence} from './feedback-archive.mjs';
import {timingReport} from '../field-skills/taphound-flash/scripts/timing.mjs';
import {evidenceStatus} from '../field-skills/taphound-flash/scripts/feedback-pack-policy.mjs';
import {coverageProjection,missingLinks} from '../field-skills/taphound-flash/scripts/feedback-projections.mjs';

const allowed=(value,list,fallback=null)=>list.includes(value)?value:fallback;
const number=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const drivers=['mobile-mcp','android-cli','adb','appium'];
const backend=value=>allowed(value,drivers);
const actions=['tap','tap-if-present','tapIfPresent','long-press','longPress','type','back','swipe','dump','windows',
  'wait','expect','waitAll','wait-all','expectActivity','assert-absent','exists'];
const reasons=['APK_IDENTITY_REQUIRED','APP_CRASHED','APP_NOT_INSTALLED','APP_NOT_RUNNING','UI_STEP_FAILED','UI_PREFLIGHT_FAILED',
  'NO_BACKEND','MCP_BENCHMARK_INELIGIBLE','UI_PROBE_FAILED','MCP_DEVICE_UNAVAILABLE','MCP_DISCONNECTED','MCP_ERROR',
  'MCP_TIMEOUT','ENOENT','ETIMEDOUT','EACCES','DEVICE_CONFLICT','ADB_FAILED','ADB_MISSING','ADB_UNAVAILABLE',
  'UI_OBSERVATION_UNAVAILABLE','TARGET_NOT_FOUND','TARGET_AMBIGUOUS','EXPECT_FAILED','EXPECT_HOLD_UNVERIFIED',
  'CRASH_CHECK_UNAVAILABLE','INPUT_DISPATCH_UNCONFIRMED','ACTIVITY_MISMATCH','LOGCAT_UNAVAILABLE','LOG_CHAIN_MISMATCH',
  'LOG_EVIDENCE_INSUFFICIENT','ASSERTION_FAILURE','SCRIPT_ERROR','BUILD_ERROR','ENVIRONMENT_ERROR','ASYNC_NOT_COMPLETED',
  'INFRA_ERROR','INCONCLUSIVE','UNDETERMINED_FAILURE','DEVICE_GUARD_ERROR','TEST_RUNNER_FAILURE','LOGCAT_EVIDENCE_UNAVAILABLE'];
const reason=value=>allowed(value,reasons,'OTHER');
function counts(values){
  const result={};
  for(const key of values)result[key]=(result[key]??0)+1;
  return result;
}
function median(values){
  if(!values.length)return null;
  const sorted=values.toSorted((a,b)=>a-b),mid=Math.floor(values.length/2);
  return sorted.length%2?sorted[mid]:(sorted[mid]+sorted[mid-1])/2;
}

function summarizeBackend(run){
  const ui=run.ui;
  const probes=(ui?.probes??run.probes??[]).map(p=>({backend:backend(p.backend),code:reason(p.code),
    warning:p.code==='MCP_BENCHMARK_INELIGIBLE'}));
  const selected=backend(ui?.backend);
  return {id:run.name,requested:allowed(ui?.requestedBackend??run.requestedBackend,['auto',...drivers]),
    selected,preference:allowed(ui?.preference,['explicit','pinned','default']),capabilityPin:ui?.capabilityPin===true,
    recommendation:backend(ui?.benchmark?.recommended),benchmarkScope:allowed(ui?.benchmark?.scope,['device','application']),
    serverVersion:typeof ui?.serverVersion==='string'&&/^v?\d{1,4}(?:\.\d{1,4}){1,3}$/.test(ui.serverVersion)?ui.serverVersion:null,
    connectMs:number(ui?.connectMs),reads:number(ui?.reads),readMs:number(ui?.readMs),
    candidates:(ui?.candidates??[]).map(c=>({backend:backend(c.backend),selected:c.selected===true,durationMs:number(c.durationMs)})),
    probes,fallback:!!selected&&probes.some(p=>!p.warning&&p.backend!==selected),
    attemptPassed:run.status==='passed'};
}

function stepsFor(archive,run){
  const path='attempts/'+run.name+'/evidence/ui-steps.jsonl';
  const retained=archive.records.has(path);
  const steps=retained?archive.lines(path):run.ui?.slowSteps??[];
  if(retained&&run.ui)requireEvidence(steps.length===run.ui.steps,'UI step count mismatch');
  return steps.map(step=>({attempt:run.name,source:retained?'log':'summary',index:number(step.index),action:allowed(step.action,actions,'other'),
    durationMs:number(step.durationMs),readMs:number(step.readMs),reads:number(step.reads),
    inputMs:number(step.inputMs),parseMs:number(step.parseMs),locateMs:number(step.locateMs),error:step.error?reason(step.error):null}));
}

async function analyze(files,seen,id,receipt){
  const archive=await readFeedback(files,receipt);
  const {records,manifest,index,events,runs,pack,json}=archive;
  requireEvidence(manifest.runId&&!seen.has(manifest.runId),'Duplicate or missing run ID');
  seen.add(manifest.runId);
  const revision=json('runtime-context.json').feedbackRevision;
  const skill=allowed(manifest.skill,['tap-check','tap-fix','taphound-bug-fix','taphound-verify-change']);
  const status=allowed(manifest.final.status,['PASS','FIXED','BLOCKED','INCONCLUSIVE','NOT_REPRODUCED','FAIL','FAILED']);
  requireEvidence(skill&&status&&typeof revision==='string'&&/^\d{1,3}\.\d{1,3}$/.test(revision));
  const timing=timingReport(manifest,runs,events);
  const metrics=json('metrics.json');
  requireEvidence(metrics.attemptCount===runs.length&&metrics.totalDurationMs===timing.totalMs,'Inconsistent case metrics');
  if(records.has('timing.json')||revision==='3.26'){
    requireEvidence(isDeepStrictEqual(json('timing.json'),JSON.parse(JSON.stringify(timing)))&&
      isDeepStrictEqual(timing.phaseMs,metrics.attemptPhaseMs)&&metrics.timedAttemptCount===timing.attempts.length,
      'Inconsistent archived timing');
  }
  // Only expose known categories. A custom tool may have supplied its own error code.
  delete timing.gateFailures.byCode;
  const evidence=evidenceStatus(runs,{included:pack.included.map(path=>({path})),omitted:pack.omitted},timing);
  if(records.has('timing.json')){
    for(const [key,value] of Object.entries(evidence))requireEvidence(isDeepStrictEqual(pack[key],value),'Inconsistent retention flags');
  }
  const coverage=json('coverage.json');
  const oracle=manifest.final.evidenceSnapshot.oracleSha256;
  const review=oracle?json('oracle/plan.json'):null;
  if(oracle)requireEvidence(oracle===digest(records.get('oracle/plan.json')),'Oracle digest mismatch');
  const projected=coverageProjection(review,oracle,events);
  const missing=missingLinks(projected,index.gates);
  requireEvidence(isDeepStrictEqual(coverage.expectations,JSON.parse(JSON.stringify(projected.expectations)))&&
    coverage.oracleSha256===oracle,'Inconsistent assertion evidence');
  requireEvidence(isDeepStrictEqual(missing,coverage.missingLinks),'Inconsistent coverage');
  const gates={};
  for(const gate of ['target','existing-tests','regression']){
    if(index.gates[gate])requireEvidence(isDeepStrictEqual(index.gates[gate],json('gates/'+gate+'.json')));
    gates[gate]=allowed(index.gates[gate]?.status,['PASS','FAIL','NOT_APPLICABLE','INCONCLUSIVE','BLOCKED'],'NOT_RUN');
    const actual=index.gates[gate];
    const snapshot=actual?{status:actual.status,impactSha256:actual.impactSha256,oracleSha256:actual.oracleSha256??null,
      codeFingerprint:actual.codeFingerprint}:null;
    requireEvidence(isDeepStrictEqual(snapshot,manifest.final.evidenceSnapshot.gates[gate]),'Inconsistent gate snapshot');
  }
  const success=status==='PASS'||status==='FIXED';
  if(success){
    requireEvidence(coverage.expectations.some(e=>e.scope==='target'&&e.confidence==='supported')&&
      !missing.length&&gates.target==='PASS'&&Object.values(gates).every(g=>['PASS','NOT_APPLICABLE'].includes(g)),
      'Unsubstantiated success');
    const byId=new Map(runs.map(run=>[run.name,run]));
    for(const expectation of coverage.expectations){
      const run=byId.get(expectation.assertions.at(-1).attempt);
      requireEvidence(run?.status==='passed'&&run.oracleReview?.sha256===oracle,'Inconsistent assertion attempt');
    }
    if(status==='FIXED'){
      const {red,green}=manifest.final.evidenceSnapshot.reproduction;
      requireEvidence(byId.get(red)?.status==='failed'&&byId.get(green)?.status==='passed'&&
        events.some(e=>e.type==='reproduction-confirmed'&&e.attempt===red),'Inconsistent RED/GREEN evidence');
    }
  }
  const assertions=coverage.expectations.map((e,i)=>({ordinal:i+1,scope:allowed(e.scope,['target','regression']),
    linked:!missing.includes(e.id),strength:allowed(e.assertions.at(-1)?.strength,['direct','composite','proxy'])}));
  const failures=runs.filter(r=>r.status!=='passed').map(r=>({id:r.name,
    status:allowed(r.status,['failed','inconclusive','error','interrupted'],'unknown'),
    domain:allowed(r.failureDomain,['execution','infrastructure','product','verification','environment','test-script','test-assertion','build','test-runner'],'unknown'),
    code:reason(r.failureCode??r.classification),step:number(r.failure?.stepIndex)}));
  const sessions=runs.filter(r=>r.ui||r.probes?.length).map(summarizeBackend);
  const driversUsed=[...new Set(sessions.map(s=>s.selected).filter(Boolean))];
  const driver=driversUsed.length>1?'mixed':driversUsed[0]??'unobserved';
  const steps=runs.flatMap(r=>stepsFor(archive,r));
  const coldPlans=runs.some(r=>typeof r.forceStopped==='boolean')?runs.filter(r=>r.forceStopped===true).length:null;
  return {id,revision,skill,status,success,driver,gates,verdictEvidenceStatus:pack.verdictEvidenceStatus,...evidence,
    timing,failures,sessions,steps,coldPlans,exportMs:number(receipt?.packagingDurationMs),phaseCounts:counts(timing.attempts.map(a=>a.phase)),
    coverage:{source:'agent-attestation',expected:assertions.length,missing:missing.length,assertions}};
}

function compare(cases){
  const groups=Map.groupBy(cases,c=>[c.revision,c.skill,c.driver].join('/'));
  return [...groups].map(([group,rows])=>{
    const passed=rows.filter(c=>c.success);
    const sessions=rows.flatMap(c=>c.sessions);
    const reads=sessions.filter(s=>s.reads!==null&&s.readMs!==null);
    const count=reads.reduce((sum,s)=>sum+s.reads,0);
    return {group,cases:rows.length,successful:passed.length,successRate:passed.length/rows.length,
      successfulJournalMedianMs:median(passed.map(c=>c.timing.totalMs)),
      allJournalMedianMs:median(rows.map(c=>c.timing.totalMs)),
      statusCounts:counts(rows.map(c=>c.status)),partialTimings:rows.filter(c=>c.performanceEvidenceStatus!=='complete').length,
      retries:rows.reduce((sum,c)=>sum+c.timing.retryCount,0),
      fallbacks:sessions.filter(s=>s.fallback).length,meanReadMs:count?Math.round(reads.reduce((sum,s)=>sum+s.readMs,0)/count):null,
      failureDomains:counts(rows.flatMap(c=>c.failures.map(f=>f.domain)))};
  });
}
// Attribute failed preflights to the probed driver even when a different driver won.
function backendTotals(cases){
  const sessions=cases.flatMap(c=>c.sessions);
  return drivers.flatMap(driver=>{
    const selected=sessions.filter(s=>s.selected===driver);
    const failedProbes=sessions.flatMap(s=>s.probes).filter(p=>p.backend===driver&&!p.warning).length;
    const probes=selected.length+failedProbes;
    if(!probes)return [];
    const passed=selected.filter(s=>s.attemptPassed).length;
    const measured=selected.filter(s=>s.reads!==null&&s.readMs!==null);
    const reads=measured.reduce((sum,s)=>sum+s.reads,0);
    return [{driver,probes,failedProbes,selected:selected.length,selectionRate:selected.length/probes,
      attemptsPassed:passed,attemptPassRate:selected.length?passed/selected.length:null,
      warnings:sessions.flatMap(s=>s.probes).filter(p=>p.backend===driver&&p.warning).length,
      reads:measured.length?reads:null,meanReadMs:reads?Math.round(measured.reduce((sum,s)=>sum+s.readMs,0)/reads):null}];
  });
}

function markdown(cases,groups,backends){
  const lines=['# Field feedback review','',
    'Journal times exclude host work before start, export and delivery. Only PASS and FIXED enter successful medians.',
    'Groups describe the supplied cases. Check workload, APK, device, coverage and environment before comparing them.',
    'Assertions are Agent attestations. Review the original evidence for business correctness.','',
    '| Revision / skill / observed backend | Successful | Success median ms | All median ms | Fallbacks | Mean read ms |',
    '|---|---:|---:|---:|---:|---:|'];
  for(const g of groups)lines.push('| '+[g.group,g.successful+'/'+g.cases,g.successfulJournalMedianMs??'—',g.allJournalMedianMs,g.fallbacks,g.meanReadMs??'—'].join(' | ')+' |');
  if(backends.length){
    lines.push('', '## Observed UI sessions', '',
      '| Backend | Selected / probed | Passed attempts / selected | Benchmark warnings | Mean read ms |',
      '|---|---:|---:|---:|---:|');
    for(const b of backends)lines.push('| '+[b.driver,b.selected+'/'+b.probes,b.attemptsPassed+'/'+b.selected,b.warnings,b.meanReadMs??'—'].join(' | ')+' |');
  }
  for(const c of cases){
    const t=c.timing;
    lines.push('', '## Case '+c.id+' · '+c.skill+' · '+c.status,'',
      '- Evidence for verdict, performance and diagnostics — '+[c.verdictEvidenceStatus,c.performanceEvidenceStatus,c.diagnosticEvidenceStatus].join(', '),
      '- Gates — '+Object.entries(c.gates).map(([k,v])=>k+' '+v).join(', '),
      '- Expected outcomes '+c.coverage.expected+', missing links '+c.coverage.missing+(c.coverage.expected?'':' (no expectations recorded)'),
      '- Journal '+t.totalMs+' ms, attempts '+t.insideMs+' ms, gaps '+t.outsideMs+' ms, unattributed '+t.unattributedMs+' ms',
      '- Export time (ms) · '+(c.exportMs??'receipt unavailable'),
      '- Declared retries '+t.retryCount+', repeats after failure '+t.repeatedAfterFailureCount+', confirmed plan force-stops '+(c.coldPlans??'unmeasured'),
      '- Recorded attempts by phase — '+Object.entries(c.phaseCounts).map(([k,v])=>k+' × '+v+' ('+t.phaseMs[k]+' ms)').join(', '));
    const [largest]=Object.entries(t.phaseMs).sort((a,b)=>b[1]-a[1]);
    if(t.unmeasured.length)lines.push('- Unmeasured attempts '+t.unmeasured.join(', '));
    if(c.missingSteps.length)lines.push('- Only step summaries retained for '+c.missingSteps.join(', '));
    if(c.coverage.missing)lines.push('- Review expectation numbers '+c.coverage.assertions.filter(a=>!a.linked).map(a=>a.ordinal).join(', '));
    if(t.unattributedMs>(largest?.[1]??0))lines.push('- Review unmarked gaps against host activity before attributing this time.');
    else if(largest)lines.push('- Largest cumulative phase · '+largest[0]+' ('+largest[1]+' ms). Check the longest attempts before changing coverage.');
    for(const f of c.failures)lines.push('- Attempt '+f.id+' · '+f.status+' · '+f.domain+' · '+f.code);
    for(const s of c.sessions.filter(s=>s.probes.length))lines.push('- Attempt '+s.id+' · '+(s.selected??'no selection')+' · probes '+s.probes.map(p=>p.backend+' '+p.code).join(', '));
    const slow=c.steps.toSorted((a,b)=>b.durationMs-a.durationMs).slice(0,3);
    for(const step of slow)lines.push('- Slow step '+step.attempt+'/'+step.index+' · '+step.action+' · '+step.durationMs+' ms');
  }
  return lines.join('\n')+'\n';
}

async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{out:{type:'string',default:'analysis'},parts:{type:'boolean'},receipt:{type:'string'}}});
  requireEvidence(positionals.length,'Usage: node scripts/analyze-feedback.mjs [--out NEW_DIR] [--parts] [--receipt FILE] feedback.zip [...]');
  requireEvidence(!values.receipt||values.parts||positionals.length===1,'Use one receipt for one case');
  const receipt=values.receipt?JSON.parse(await readFile(values.receipt,'utf8')):undefined;
  if(values.receipt)requireEvidence(number(receipt?.packagingDurationMs)!==null,'Invalid export receipt');
  const cases=[],seen=new Set();
  for(const files of values.parts?[positionals]:positionals.map(file=>[file]))cases.push(await analyze(files,seen,cases.length+1,receipt));
  const groups=compare(cases),backends=backendTotals(cases);
  const summaries=cases.map(c=>({
    id:c.id,revision:c.revision,skill:c.skill,status:c.status,driver:c.driver,gates:c.gates,
    verdictEvidenceStatus:c.verdictEvidenceStatus,performanceEvidenceStatus:c.performanceEvidenceStatus,
    diagnosticEvidenceStatus:c.diagnosticEvidenceStatus,missingSteps:c.missingSteps,missingCapture:c.missingCapture,
    coldPlans:c.coldPlans,exportMs:c.exportMs,phaseCounts:c.phaseCounts,totalMs:c.timing.totalMs,unattributedMs:c.timing.unattributedMs
  }));
  const output={'report.md':markdown(cases,groups,backends),'analysis.json':{schemaVersion:1,groups,backends,cases:summaries},
    'timing.json':cases.map(({id,timing,steps})=>({id,timing,steps})),
    'failures.json':cases.map(({id,failures})=>({id,failures})),
    'backend.json':cases.map(({id,sessions})=>({id,sessions})),
    'coverage.json':cases.map(({id,coverage})=>({id,coverage}))};
  await mkdir(values.out,{mode:0o700});
  try{
    for(const [file,data] of Object.entries(output))await writeFile(join(values.out,file),
      typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
  }catch(error){await rm(values.out,{recursive:true,force:true});throw error;}
  console.log(JSON.stringify({cases:cases.length,groups},null,2));
}
main().catch(error=>{
  console.error(error.code==='EEXIST'?'Choose a new output directory':error instanceof SyntaxError?'Invalid feedback JSON':error.message);
  process.exitCode=1;
});
