#!/usr/bin/env node
// Repository-side, offline analysis. Only allowlisted values leave the raw archive.
import console from 'node:console';
import process from 'node:process';
import {mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {shareReport} from './feedback-share.mjs';
import {digest,readFeedback,requireEvidence} from './feedback-archive.mjs';
import {backends} from '../field-skills/taphound-flash/scripts/local-history.mjs';
import {reason as fieldReason,stepSummary} from '../field-skills/taphound-flash/scripts/feedback-diagnostics.mjs';
import {analyzeTiming} from '../field-skills/taphound-flash/scripts/timing.mjs';
import {evidenceStatus} from '../field-skills/taphound-flash/scripts/feedback-pack-policy.mjs';
import {coverageProjection,missingLinks} from '../field-skills/taphound-flash/scripts/feedback-projections.mjs';

const allowed=(value,list,fallback=null)=>list.includes(value)?value:fallback;
const number=value=>Number.isSafeInteger(value)&&value>=0?value:null;
// Archived Field runs can contain retired drivers. These labels never enable execution.
const drivers=[...backends,'appium'];
const backend=value=>allowed(value,drivers);
const reason=value=>allowed(value,['APPIUM_NOT_READY','APPIUM_URL_INVALID','APPIUM_ERROR','FLASH_OUTPUT_INVALID'],fieldReason(value));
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
  const probes=(ui?.probes??run.probes??[]).map(p=>({backend:backend(p?.backend),code:reason(p?.code),warning:p?.code==='MCP_BENCHMARK_INELIGIBLE'}));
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
  return steps.map(step=>({attempt:run.name,source:retained?'log':'summary',...stepSummary(step,reason)}));
}

// Inspect only literal switches of direct Gradle commands. Never emit argv or parse shell bodies.
function existingTests(runs,timing){
  const byId=new Map(runs.map(run=>[run.name,run]));
  return timing.attempts.filter(a=>a.phase==='existing-tests').map(a=>{
    const run=byId.get(a.id);
    const command=Array.isArray(run.command)?run.command:[];
    const gradle=['gradle','gradlew','gradlew.bat','gradle.bat'].includes(command[0])?{
      rerunTasks:command.includes('--rerun-tasks'),rerun:command.includes('--rerun'),
      noBuildCache:command.includes('--no-build-cache'),
      filters:command.filter(arg=>typeof arg==='string'&&(arg==='--tests'||arg.startsWith('--tests='))).length
    }:null;
    return {id:a.id,durationMs:a.durationMs,commandMs:number(a.timingsMs.command),
      reports:Array.isArray(run.testReports)?run.testReports.length:null,gradle};
  });
}

class ShareError extends Error {}

async function analyze(files,seen,id,receipt){
  const archive=await readFeedback(files,receipt);
  const {records,manifest,index,events,runs,pack,json}=archive;
  if(seen.has(manifest.runId))throw new ShareError('重复案例，请只选择一次同一份反馈。');
  requireEvidence(manifest.runId,'Missing run ID');
  seen.add(manifest.runId);
  const revision=json('runtime-context.json').feedbackRevision;
  const skill=allowed(manifest.skill,['tap-check','tap-fix','taphound-bug-fix','taphound-verify-change']);
  const status=allowed(manifest.final.status,['PASS','FIXED','BLOCKED','INCONCLUSIVE','NOT_REPRODUCED','FAIL','FAILED']);
  requireEvidence(skill&&status&&typeof revision==='string'&&/^\d{1,3}\.\d{1,3}$/.test(revision));
  const {timing,gaps}=analyzeTiming(manifest,runs,events);
  const metrics=json('metrics.json');
  requireEvidence(metrics.attemptCount===runs.length&&metrics.totalDurationMs===timing.totalMs,'Inconsistent case metrics');
  const [major,minor]=revision.split('.').map(Number);
  const timingRequired=major>3||(major===3&&minor>=26);
  const evidence=evidenceStatus(runs,{included:pack.included.map(path=>({path})),omitted:pack.omitted},timing);
  requireEvidence(!timingRequired||records.has('timing.json'),'Missing mandatory timing.json');
  if(records.has('timing.json')){
    requireEvidence(isDeepStrictEqual(json('timing.json'),JSON.parse(JSON.stringify(timing)))&&
      isDeepStrictEqual(timing.phaseMs,metrics.attemptPhaseMs)&&metrics.timedAttemptCount===timing.attempts.length,
      'Inconsistent archived timing');
    for(const [key,value] of Object.entries(evidence))requireEvidence(isDeepStrictEqual(pack[key],value),'Inconsistent retention flags');
  }
  // Only expose known categories. A custom tool may have supplied its own error code.
  delete timing.gateFailures.byCode;
  const coverage=json('coverage.json');
  const snapshot=manifest.final.evidenceSnapshot;
  const oracle=snapshot.oracleSha256;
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
    const gateSnapshot=actual?{status:actual.status,impactSha256:actual.impactSha256,oracleSha256:actual.oracleSha256??null,
      codeFingerprint:actual.codeFingerprint}:null;
    requireEvidence(isDeepStrictEqual(gateSnapshot,snapshot.gates[gate]),'Inconsistent gate snapshot');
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
      const {red,green}=snapshot.reproduction;
      requireEvidence(byId.get(red)?.status==='failed'&&byId.get(green)?.status==='passed'&&
        events.some(e=>e.type==='reproduction-confirmed'&&e.attempt===red),'Inconsistent RED/GREEN evidence');
    }
  }
  const assertions=coverage.expectations.map((e,i)=>({ordinal:i+1,scope:allowed(e.scope,['target','regression']),
    linked:!missing.includes(e.id),strength:allowed(e.assertions.at(-1)?.strength,['direct','composite','proxy'])}));
  const failures=runs.filter(r=>r.status!=='passed').map(r=>({id:r.name,
    status:allowed(r.status,['failed','inconclusive','error','interrupted'],'unknown'),
    domain:allowed(r.failureDomain,['execution','infrastructure','product','verification','environment','test-script','test-assertion','build','test-runner','undetermined'],'unknown'),
    code:reason(r.failureCode??r.classification),step:number(r.failure?.stepIndex)}));
  const sessions=runs.filter(r=>r.ui||r.probes?.length).map(summarizeBackend);
  const driversUsed=[...new Set(sessions.map(s=>s.selected).filter(Boolean))];
  const driver=driversUsed.length>1?'mixed':driversUsed[0]??'unobserved';
  const steps=runs.flatMap(r=>stepsFor(archive,r));
  const coldPlans=runs.some(r=>typeof r.forceStopped==='boolean')?runs.filter(r=>r.forceStopped===true).length:null;
  const {red,green}=snapshot.reproduction;
  return {id,revision,skill,status,success,driver,gates,reproduction:{red,green},verdictEvidenceStatus:pack.verdictEvidenceStatus,...evidence,
    timing,gaps,existingTests:existingTests(runs,timing),failures,sessions,steps,coldPlans,exportMs:number(receipt?.packagingDurationMs),phaseCounts:counts(timing.attempts.map(a=>a.phase)),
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
    for(const gap of c.gaps.toSorted((a,b)=>b.unattributedMs-a.unattributedMs).slice(0,3)){
      if(gap.unattributedMs)lines.push('- Gap '+(gap.after??'start')+' → '+(gap.before??'verdict')+
        ' · '+gap.unattributedMs+' of '+gap.durationMs+' ms unattributed');
    }
    if(t.unmeasured.length)lines.push('- Unmeasured attempts '+t.unmeasured.join(', '));
    if(c.missingSteps.length)lines.push('- Only step summaries retained for '+c.missingSteps.join(', '));
    if(c.coverage.missing)lines.push('- Review expectation numbers '+c.coverage.assertions.filter(a=>!a.linked).map(a=>a.ordinal).join(', '));
    if(t.unattributedMs>(largest?.[1]??0))lines.push('- Review unmarked gaps against host activity before attributing this time.');
    else if(largest)lines.push('- Largest cumulative phase · '+largest[0]+' ('+largest[1]+' ms). Check the longest attempts before changing coverage.');
    for(const f of c.failures)lines.push('- Attempt '+f.id+' · '+f.status+' · '+f.domain+' · '+f.code);
    for(const s of c.sessions.filter(s=>s.probes.length))lines.push('- Attempt '+s.id+' · '+(s.selected??'no selection')+' · probes '+s.probes.map(p=>p.backend+' '+p.code).join(', '));
    const slow=c.steps.toSorted((a,b)=>b.durationMs-a.durationMs).slice(0,3);
    for(const step of slow)lines.push('- Slow step '+step.attempt+'/'+step.index+' · '+step.action+' · '+step.durationMs+' ms'+(step.error?' · '+step.error:''));
  }
  return lines.join('\n')+'\n';
}

async function inputFile(file){
  if(!file.trim())throw new ShareError('输入路径为空，请直接指定本地 ZIP 或反馈目录。');
  const info=await stat(file);
  if(info.isFile())return file;
  if(info.isDirectory()){
    const zip=join(file,'feedback.zip');
    if((await stat(zip)).isFile())return zip;
  }
  throw new ShareError('请选择本地 ZIP 文件或包含 feedback.zip 的目录。');
}

async function main(){
  // Terminals can pass bracketed paste markers as ESC bytes or visible caret notation.
  const pasteMarkers=['\x1b[200~','\x1b[201~','^[[200~','^[[201~'];
  if(process.argv.slice(2).some(arg=>pasteMarkers.some(marker=>arg.includes(marker))))
    throw new ShareError('检测到终端粘贴控制符，请按 Ctrl+C 后重新输入单行命令。');
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    out:{type:'string'},parts:{type:'boolean'},receipt:{type:'string'},share:{type:'boolean'},attempt:{type:'string',multiple:true}
  }});
  if(values.share&&!positionals.length)throw new ShareError('请指定本地 ZIP 或反馈目录。');
  requireEvidence(positionals.length,'Usage: node scripts/analyze-feedback.mjs [--out NEW_DIR | --share [--attempt 001,002]] [--parts] [--receipt FILE] feedback.zip [...]');
  if(values.share&&values.out!==undefined)throw new ShareError('--share 和 --out 不能同时使用。');
  const attempts=[...new Set((values.attempt??[]).flatMap(arg=>arg.split(',')))];
  if(attempts.length&&(!values.share||!attempts.every(id=>/^\d{3,4}$/.test(id))||(!values.parts&&positionals.length!==1)))
    throw new ShareError('单个案例使用 --share --attempt 001,002，编号为三至四位数字。');
  if(values.receipt!==undefined&&!values.parts&&positionals.length>1)
    throw new ShareError('--receipt 仅适用于单个案例。分析同一案例的多个分片时请加 --parts。');
  const receipt=values.receipt?JSON.parse(await readFile(values.receipt,'utf8')):undefined;
  if(values.receipt)requireEvidence(number(receipt?.packagingDurationMs)!==null,'Invalid export receipt');
  const cases=[],seen=new Set();
  for(const files of values.parts?[positionals]:positionals.map(file=>[file])){
    cases.push(await analyze(await Promise.all(files.map(inputFile)),seen,cases.length+1,receipt));
  }
  if(attempts.length){
    const {timing}=cases[0];
    const ids=new Set([...timing.attempts.map(a=>a.id),...timing.unmeasured]);
    if(attempts.some(id=>!ids.has(id)))throw new ShareError('尝试编号不存在。请去掉 --attempt 查看案例摘要。');
  }
  const groups=compare(cases);
  const share=shareReport(cases,groups,attempts);
  if(values.share){
    process.stdout.write(share);
    return;
  }
  const out=values.out??'analysis';
  const backends=backendTotals(cases);
  const summaries=cases.map(c=>({
    id:c.id,revision:c.revision,skill:c.skill,status:c.status,driver:c.driver,gates:c.gates,
    verdictEvidenceStatus:c.verdictEvidenceStatus,performanceEvidenceStatus:c.performanceEvidenceStatus,
    diagnosticEvidenceStatus:c.diagnosticEvidenceStatus,missingSteps:c.missingSteps,missingCapture:c.missingCapture,
    coldPlans:c.coldPlans,exportMs:c.exportMs,phaseCounts:c.phaseCounts,totalMs:c.timing.totalMs,unattributedMs:c.timing.unattributedMs
  }));
  const output={'share.md':share,'report.md':markdown(cases,groups,backends),'analysis.json':{schemaVersion:1,groups,backends,cases:summaries},
    'timing.json':cases.map(({id,timing,gaps,existingTests,steps})=>({id,timing,gaps,existingTests,steps})),
    'failures.json':cases.map(({id,failures})=>({id,failures})),
    'backend.json':cases.map(({id,sessions})=>({id,sessions})),
    'coverage.json':cases.map(({id,coverage})=>({id,coverage}))};
  await mkdir(out,{mode:0o700});
  try{
    for(const [file,data] of Object.entries(output))await writeFile(join(out,file),
      typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
  }catch(error){await rm(out,{recursive:true,force:true});throw error;}
  console.log(JSON.stringify({cases:cases.length,groups},null,2));
}
main().catch(error=>{
  // File-system and parser errors can echo private paths, option values or input bytes.
  if(process.argv.some(arg=>arg==='--share'||arg.startsWith('--share='))){
    let hint='归档校验失败，请确认已封存、分片齐全且回执匹配。';
    if(error instanceof ShareError)hint=error.message;
    else if(['ENOENT','ENOTDIR'].includes(error.code))hint='找不到输入文件，请检查 ZIP、反馈目录或回执路径。';
    else if(['EACCES','EPERM'].includes(error.code))hint='没有读取权限，请检查输入文件权限。';
    else if(error.code?.startsWith('ERR_PARSE_ARGS_'))hint='参数格式有误，请使用 --share 跟本地 ZIP 路径。';
    console.error('无法生成摘要。'+hint);
  }
  else console.error(error.code==='EEXIST'?'Choose a new output directory':error instanceof SyntaxError?'Invalid feedback JSON':error.message);
  process.exitCode=1;
});
