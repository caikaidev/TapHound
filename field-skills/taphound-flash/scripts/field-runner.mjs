#!/usr/bin/env node
import {keyFrame} from './review-media.mjs';
import {validatePlan} from './plan-schema.mjs';
import {backends} from './local-history.mjs';
import {checkCapabilities,openPlanSession} from './plan-v2.mjs';
import {probeSummary} from './feedback-diagnostics.mjs';
import {openMobile} from './mobile-session.mjs';
import { optimizeScreenshot } from './screenshot-compression.mjs';
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { LogcatObserver, evaluateLogChecks, logCheckDeadline } from './logcat-evidence.mjs';
import { appProcessState } from './adb-process.mjs';
import { defaultDisplayActivity } from './adb-activity.mjs';
import { validateTarget } from './ui-locator.mjs';
import { createActionFreshness } from './action-freshness.mjs';
import { stepFailureStatus } from './ui-observation.mjs';
const execFileAsync = promisify(execFile);
const message = error => error instanceof Error ? error.message : String(error);
const fail = (code, explanation) => Object.assign(new Error(explanation), { code });
function parseOptions(argv) {
  const [command, ...rest] = argv;
  if (!['probe', 'run'].includes(command)) throw fail('USAGE', 'Usage: field-runner.mjs probe|run <plan.json> [--out dir] [--backend auto|mobile-mcp|android-cli|adb] [--device serial] [--require-crash-check]');
  const opts = { command, backend: 'auto', out: undefined, device: undefined, requireCrashCheck: false };
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === '--require-crash-check') { opts.requireCrashCheck = true; continue; }
    if (['--out', '--backend', '--device'].includes(word)) {
      const val = rest[++i];
      if (!val || val.startsWith('--')) throw fail('USAGE', `Missing ${word} value`);
      opts[word.slice(2)] = val;
    } else if (opts.planPath === undefined && !word.startsWith('--')) opts.planPath = resolve(word);
    else throw fail('USAGE', `Unknown argument: ${word}`);
  }
  if (!opts.planPath) throw fail('USAGE', 'Plan file required');
  if (!['auto', ...backends].includes(opts.backend)) throw fail('USAGE', 'Unknown backend');
  if (command === 'run' && !opts.out) throw fail('USAGE', '--out is required');
  if (opts.out) opts.out = resolve(opts.out);
  return opts;
}
function adbCommand(args, timeoutMs = 5000, signal) {
  return execFileAsync(process.env.ADB || 'adb', args, { timeout: timeoutMs, signal, maxBuffer: 4 * 1024 * 1024 });
}
async function adbDeviceList() {
  try {const {stdout}=await adbCommand(['devices'],2000);return stdout.split(/\r?\n/).filter(l=>/\sdevice\s*$/.test(l)).map(l=>l.trim().split(/\s+/)[0]);}
  catch {return [];}
}
async function adbActivity(serial, packageName, ms=5000, signal) {
  const { stdout } = await adbCommand(['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], Math.min(ms,5000),signal);
  return defaultDisplayActivity(stdout, packageName);
}
// Plan v2 shares the device session with managed scripts. Never switch after preflight.
async function choose(opts, plan) {
  if(opts.device&&plan.device&&opts.device!==plan.device)throw fail('DEVICE_CONFLICT','Plan device differs from explicitly requested device');
  const specified=opts.device??plan.device;
  const kind=checkCapabilities(plan,opts.backend);
  const online=await adbDeviceList();
  if(!specified&&online.length>1)throw fail('DEVICE_REQUIRED',`Multiple connected Android devices (${online.join(', ')}); specify --device SERIAL before any test`);
  const serial = specified ? online.find(device => device === specified) : online[0];
  return openPlanSession(plan,opts,{serial,kind,activity:adbActivity});
}

async function runUi(runner, opts, plan, probed) {
  const out = opts.out;
  await mkdir(out, { recursive: true });
  const startedAt = new Date().toISOString();
  const steps = [];
  const checkpoints=plan.steps.flatMap((s,i)=>i<plan.steps.length-1&&
    ['expect','waitAll','expectActivity'].includes(s.action)?[i]:[]);
  const keySteps=new Set([checkpoints[0],checkpoints.at(-1)]);
  let reviewFrameMs=0;
  const freshness = createActionFreshness(plan.steps,{packageName:plan.packageName});
  let failure;
  try {
    await runner.start();
    for (const [index, step] of plan.steps.entries()) {
      const started = Date.now();
      let stepError, tap, observation, proof, dispatchedAtMs;
      try {
        const timeoutMs = step.timeoutMs ?? plan.timeoutMs ?? 10000;
        const dispatch = (send,nodes,readFrame) => freshness.dispatch(index,send,nodes,time=>{dispatchedAtMs=time;},readFrame);
        proof = freshness.evidenceFor(index);
        ({tap, observation} = await runner.execute(step,index,timeoutMs,dispatch));
      } catch (error) { stepError = error; tap = error.tap; }
      const state = await appProcessState(runner.device, plan.packageName);
      if (state === 'missing') stepError = fail('APP_CRASHED', `App process terminated during ${step.action}`);
      else if (state === 'unknown' && opts.requireCrashCheck && !stepError) {
        stepError = fail('CRASH_CHECK_UNAVAILABLE', 'ADB could not verify the app process on the selected device');
      }
      const finished = Date.now();
      const record = { index, action: step.action, startedAtMs:started, finishedAtMs:finished, durationMs:finished-started };
      if(dispatchedAtMs!==undefined)record.dispatchedAtMs=dispatchedAtMs;
      if (tap) record.tap = {target:step.target,...tap};
      if (observation) record.observation = observation;
      if (stepError) {
        failure = { stepIndex:index, code:stepError.code || 'STEP_FAILED', message:message(stepError) };
        if (stepError.observations) failure.observations = stepError.observations;
        steps.push({ ...record, status:stepFailureStatus(failure.code), failure });
        break;
      }
      if(process.env.TAPHOUND_FRAME_PREFIX&&keySteps.has(index)){
        const capture=performance.now();
        try{
          await keyFrame(process.env.TAPHOUND_FRAME_PREFIX,index,path=>runner.screenshot(path));
          record.reviewFrame='captured';
        }catch{record.reviewFrame='unavailable';}
        reviewFrameMs+=performance.now()-capture;
      }
      steps.push({ ...record, status:'passed', ...(proof ? {freshness:proof} : {}) });
    }
  } catch (error) { failure = { stepIndex: null, code: error.code || 'EXECUTION_ERROR', message: message(error) }; }
  const timingsMs={...runner.timingsMs,...runner.stats?.timingsMs};
  if(reviewFrameMs)timingsMs.reviewFrames=Math.round(reviewFrameMs);
  const captureStart=performance.now();
  async function measure(key,fn){
    const start=performance.now();
    try{return await fn();}
    finally{timingsMs[key]=Math.round(performance.now()-start);}
  }
  const evidence = {...runner.launch};
  const png=join(out,'screenshot.png');
  try {
    await measure('screenshot',()=>runner.screenshot(png));
    evidence.screenshot=basename(png);
    evidence.screenshotAtMs=Date.now();
  } catch (error) { evidence.screenshotError = message(error); }
  try {
    await measure('hierarchy',()=>runner.evidence(join(out,'hierarchy.txt')));
    evidence.hierarchy = 'hierarchy.txt';
    evidence.hierarchyAtMs=Date.now();
  } catch (error) { evidence.hierarchyError = message(error); }
  if(evidence.screenshot){
    const saved=await measure('compression',()=>optimizeScreenshot(png));
    evidence.screenshot=basename(saved.path);
    if(saved.compression)evidence.screenshotCompression=saved.compression;
  }
  try {
    const { stdout } = await measure('crashLog',()=>adbCommand(['-s', runner.device, 'logcat', '-d', '-b', 'crash', '-t', '1000']));
    await writeFile(join(out, 'crash.log'), stdout);
    evidence.crashLog = 'crash.log';
  } catch (error) { evidence.crashError = message(error); }
  timingsMs.deviceCapture=Math.round(performance.now()-captureStart);
  let status = evidence.screenshot ? 'passed' : 'error';
  if (failure) {
    status = stepFailureStatus(failure.code);
    if (failure.stepIndex === null && status !== 'inconclusive' && failure.code !== 'APP_CRASHED') status = 'error';
  }
  return {
    schemaVersion: 1, status, backend: runner.kind,
    device: runner.device, startedAt, finishedAt: new Date().toISOString(),
    plan: opts.planPath, probes: probed, steps, evidence, timingsMs, ui:runner.stats,
    uiPreflightStarted:runner.uiPreflightStarted,
    ...(failure ? { failure } : (!evidence.screenshot ? { failure: { stepIndex: null, code: 'EVIDENCE_MISSING', message: evidence.screenshotError || 'Screenshot capture unavailable' } } : {}))
  };
}
// Read-only exploration. Filter the single preflight sample without launching an app.
async function listElements(args){
  let options;
  try {
    options=parseArgs({args,options:{device:{type:'string'},filter:{type:'string'},'id-prefix':{type:'string'}}}).values;
  }catch(e){throw fail('USAGE',message(e));}
  if(!options.device)throw fail('USAGE','elements requires --device SERIAL');
  let filter;
  if(options.filter!==undefined){
    validateTarget({text:options.filter,match:'regex'});
    filter=new RegExp(options.filter);
  }
  const runner=await openMobile(options);
  try {
    const elements=runner.initialElements.filter(e=>
      (!options['id-prefix']||String(e.id??'').startsWith(options['id-prefix']))&&
      (!filter||[e.id,e.text,e.desc].some(value=>typeof value==='string'&&filter.test(value))));
    console.log(JSON.stringify({device:runner.device,matchedCount:elements.length,elements}));
  }finally{await runner.close();}
}
async function main() {
  if(process.argv[2]==='elements')return listElements(process.argv.slice(3));
  const opts = parseOptions(process.argv.slice(2));
  const plan = validatePlan(JSON.parse(await readFile(opts.planPath,'utf8')));
  const { runner, probed } = await choose(opts,plan);
  let observer;
  try {
    if (opts.command === 'probe') {
      const selected = { status: 'ready', selected: runner.kind, device: runner.device, crashMonitoring: true, logcatAvailable: true, probes: probed };
      console.log(JSON.stringify(selected,null,2)); return;
    }
    if (plan.logChecks?.length) {
      await mkdir(opts.out, { recursive:true });
      try { observer = await new LogcatObserver(runner.device, process.env.ADB, plan.logChecks).start(); }
      catch (error) {
        // A broken logger must never be reported as a successful full-chain verification.
        const result = { schemaVersion:2, backend:runner.kind, status:'inconclusive',
          failure:{code:'LOGCAT_UNAVAILABLE',message:message(error)},device:runner.device,plan:opts.planPath,steps:[],probes:probed };
        await writeFile(join(opts.out,'field-result.json'),JSON.stringify(result,null,2)+'\n');
        console.log(JSON.stringify(result,null,2));process.exitCode=4;return;
      }
    }
    const result = await runUi(runner,opts,plan,probed);
    if (observer !== undefined) {
      const logStart = performance.now();
      const now = Date.now();
      const uiFinishedAt = Math.min(result.steps.at(-1)?.finishedAtMs ?? now, now);
      const deadlines = plan.logChecks.map(check => logCheckDeadline(check, result.steps, uiFinishedAt) ?? 0);
      if (result.status === 'passed') await observer.wait(Math.max(...deadlines) - now);
      const logEvidence = await observer.finish(opts.out);
      const assessment = evaluateLogChecks(plan.logChecks, result.steps, observer, uiFinishedAt);
      observer = undefined;
      (result.timingsMs??={}).logChecks=Math.round(performance.now()-logStart);
      result.logcat = { ...logEvidence, ...assessment };
      if (result.status === 'passed') {
        if (assessment.status === 'passed' && plan.verificationMode === 'full'
          && !plan.logChecks.some(x => (x.minCount ?? (x.maxCount === 0 ? 0 : 1)) > 0)) {
          result.status = 'inconclusive';
          result.failure = {code:'POSITIVE_LOG_EVIDENCE_MISSING',message:'Negative-only Logcat checks do not prove execution of the required business path'};
        } else if (assessment.status === 'failed') {
          result.status = 'failed';
          result.failure = {code:'LOG_CHAIN_MISMATCH',message:'Observed Logcat events contradict the required execution chain'};
        } else if (assessment.status !== 'passed') {
          result.status = 'inconclusive';
          result.failure = {code:'LOG_EVIDENCE_INSUFFICIENT',message:'Required Logcat evidence was not established'};
        }
      }
    }
    if (plan.verificationMode === 'full' && !plan.logChecks?.length && result.status === 'passed') {
      result.status = 'inconclusive';
      result.failure = {code:'LOG_ORACLE_NOT_DEFINED',message:'Full-chain verification requires app-derived Logcat checks or separately documented independent integration evidence'};
    }
    if (opts.requireCrashCheck && result.status === 'passed' && !result.evidence?.crashLog) {
      result.status = 'inconclusive';
      result.failure = {code:'CRASH_CHECK_UNAVAILABLE',message:result.evidence?.crashError || 'ADB crash buffer was unavailable'};
    }
    const report = JSON.stringify(result,null,2)+'\n';
    await writeFile(join(opts.out,'field-result.json'),report);
    await writeFile(join(opts.out,'result.json'),report);
    console.log(JSON.stringify(result,null,2));
    if (result.status !== 'passed') process.exitCode = result.status === 'inconclusive' ? 4
      : result.status === 'error' ? 3 : 1;
  } finally { await observer?.finish(opts.out).catch(()=>undefined); await runner.close(); }
}
try { await main(); }
catch (error) {
  const result={status:'error',code:error.code||'RUNNER_ERROR',message:message(error)};
  // Selection can fail before a runner exists to write field-result.json.
  if(error.code==='NO_BACKEND'&&Array.isArray(error.probes)&&error.probes.length){
    result.probes=error.probes.map(probeSummary);
    result.failure={code:error.code,message:'No backend with required capabilities.'};
  }
  console.log(JSON.stringify(result,null,2));
  process.exitCode=error.code==='PLAN_INVALID'||error.code==='USAGE'?2:3;
}
