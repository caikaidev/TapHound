#!/usr/bin/env node
import {keyFrame} from './review-media.mjs';
import {validatePlan} from './plan-schema.mjs';
import {openPlanSession} from './plan-v2.mjs';
import {probeSummary,reason} from './feedback-diagnostics.mjs';
/** TapHound portable field runner. Uses the bundled Flash ADB runner.
 *  Plan v2 shares the script session. V1 auto uses mobile-mcp, Appium, then Flash. Never switch after a test has begun.
 *  Node 22+; no required npm dependency (MCP protocol uses stdio JSON-RPC).
 */
import {openMobile} from './mobile-session.mjs';
import {androidLayout} from './android-layout.mjs';
import { optimizeScreenshot } from './screenshot-compression.mjs';
import { spawn, execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { LogcatObserver, evaluateLogChecks, logCheckDeadline } from './logcat-evidence.mjs';
import { appProcessState } from './adb-process.mjs';
import { defaultDisplayActivity } from './adb-activity.mjs';
import { validateTarget, targetXpath, parseUiXml, coordinateMatches, coordinateTap, dispatchTap } from './ui-locator.mjs';
import { createActionFreshness } from './action-freshness.mjs';
import { observeUi, readBeforeDeadline, waitForTarget, stepFailureStatus } from './ui-observation.mjs';
const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_APPIUM = 'http://127.0.0.1:4723';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const message = error => error instanceof Error ? error.message : String(error);
const fail = (code, explanation) => Object.assign(new Error(explanation), { code });
const WINDOW_MS = 250;

function parseOptions(argv) {
  const [command, ...rest] = argv;
  if (!['probe', 'run'].includes(command)) throw fail('USAGE', 'Usage: field-runner.mjs probe|run <plan.json> [--out dir] [--backend auto|mobile-mcp|appium|android-cli|adb] [--device serial] [--require-crash-check]');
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
  if (!['auto', 'mobile-mcp', 'appium', 'android-cli', 'adb'].includes(opts.backend)) throw fail('USAGE', 'Unknown backend');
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
function expectedActivity(activity, packageName) { return activity.startsWith('.') ? packageName + activity : activity; }

function appiumUrl() {
  const raw = process.env.TAPHOUND_APPIUM_URL || DEFAULT_APPIUM;
  const url = new URL(raw);
  if (url.protocol !== 'http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password) throw fail('APPIUM_URL_INVALID', 'Appium URL must use local HTTP');
  return url.href.replace(/\/$/, '');
}
async function appiumRequest(base, method, path, body, ms = 7000) {
  const response = await fetch(base + path, { method, signal: AbortSignal.timeout(ms), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const payload = await response.json();
  if (!response.ok || payload.value?.error) throw fail('APPIUM_ERROR', `${method} ${path}: ${payload.value?.message ?? response.status}`);
  return payload.value;
}
async function openAppium(opts, plan, adbSerial) {
  const udid=opts.device??adbSerial;
  if(!udid)throw fail('DEVICE_REQUIRED','Appium requires an explicit or uniquely discovered Android device; refusing an arbitrary session');
  const url = appiumUrl();
  const status = await appiumRequest(url, 'GET', '/status');
  if (status?.ready === false) throw fail('APPIUM_NOT_READY', 'Appium server is not ready');
  if ((opts.requireCrashCheck || plan.logChecks?.length) && !adbSerial) throw fail('CAPABILITY_MISSING', 'ADB is required for Appium Crash/Logcat evidence');
  const caps = { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:deviceName': udid, 'appium:appPackage': plan.packageName, 'appium:noReset': true, 'appium:newCommandTimeout': 120 };
  caps['appium:udid'] = udid;
  if (plan.activity && plan.launchMode!=='launcher') caps['appium:appActivity'] = plan.activity;
  let created;
  try { created = await appiumRequest(url, 'POST', '/session', { capabilities: { alwaysMatch: caps, firstMatch: [{}] } }, 30000); }
  catch(error){
    if(!caps['appium:appActivity']||!/SecurityException|Permission Denial|not exported|not allowed to start/i.test(message(error)))throw error;
    // Retry only the launcher entry and keep the explicitly bound UDID.
    delete caps['appium:appActivity'];
    created=await appiumRequest(url,'POST','/session',{capabilities:{alwaysMatch:caps,firstMatch:[{}]}},30000);
  }
  const sessionId = created?.sessionId;
  if (!sessionId) throw fail('APPIUM_ERROR', 'Appium returned no sessionId');
  const reported=created?.capabilities?.['appium:udid']??created?.capabilities?.udid;
  if(reported!==udid){
    await appiumRequest(url,'DELETE',`/session/${encodeURIComponent(sessionId)}`,undefined,3500).catch(()=>undefined);
    throw fail('DEVICE_IDENTITY_UNVERIFIED',reported===undefined?'Appium session did not attest its device UDID':`Appium returned device ${reported}; expected ${udid}`);
  }
  const api = (method, path, body, ms=20000) => appiumRequest(url, method, `/session/${encodeURIComponent(sessionId)}${path}`, body, Math.min(ms,20000));
  return {
    kind: 'appium', device: udid, crashSerial: adbSerial,
    close: () => api('DELETE', '').catch(() => undefined),
    start: async () => { await api('POST', '/appium/app/terminate', { appId: plan.packageName }).catch(() => undefined); await api('POST', '/appium/app/activate', { appId: plan.packageName }); },
    find: async (target,ms) => {
      const xpath=targetXpath(target,plan.packageName);
      if (xpath !== null) {
        const all = await api('POST','/elements',{using:'xpath',value:xpath},ms);
        if (!Array.isArray(all)) throw new Error('Appium returned an invalid element list');
        return all.map(e => {
          const elementId = e?.['element-6066-11e4-a52e-4f735466cecf'] || e?.ELEMENT;
          if (typeof elementId !== 'string' || !elementId) throw new Error('Appium returned an invalid element handle');
          return {elementId};
        });
      }
      // Regex cannot be expressed in XPath 1.0. Read the live hierarchy and
      // select deterministically; tap by W3C pointer action at the clipped center.
      const source=await api('GET','/source',undefined,ms);
      const nodes=parseUiXml(source,plan.packageName,{appium:true,includeOtherPackages:true});
      return coordinateMatches(nodes,target,plan.packageName);
    },
    tap: hit => {
      if (hit.elementId) {
        return dispatchTap({method:'appium-element',sessionElementId:hit.elementId},
          () => api('POST',`/element/${encodeURIComponent(hit.elementId)}/click`,{}));
      }
      return dispatchTap(coordinateTap(hit,{requireClickable:false}), ({point}) =>
        api('POST','/actions',{actions:[{type:'pointer',id:'taphound-touch',parameters:{pointerType:'touch'},actions:[
          {type:'pointerMove',duration:0,origin:'viewport',...point},
          {type:'pointerDown',button:0},{type:'pause',duration:60},{type:'pointerUp',button:0}]}]}));
    },
    type: async (text,dispatch) => {
      const el = await api('GET', '/element/active');
      const id = el?.['element-6066-11e4-a52e-4f735466cecf'] || el?.ELEMENT;
      if (!id) throw fail('NO_FOCUSED_INPUT', 'No active Appium element');
      return dispatch(() => api('POST', `/element/${encodeURIComponent(id)}/value`, { text }));
    },
    back: async () => api('POST', '/back', {}),
    activity: ms => api('GET', '/appium/device/current_activity',undefined,ms),
    screenshot: async out => { const value = await api('GET', '/screenshot'); await writeFile(out, Buffer.from(value, 'base64')); },
    evidence: async out => { const value = await api('GET', '/source'); await writeFile(out, typeof value === 'string' ? value : JSON.stringify(value, null, 2)); }
  };
}
async function choose(opts, plan) {
  if(opts.device&&plan.device&&opts.device!==plan.device)throw fail('DEVICE_CONFLICT','Plan device differs from explicitly requested device');
  const specified=opts.device??plan.device;
  const online=await adbDeviceList();
  if(!specified&&online.length>1)throw fail('DEVICE_REQUIRED',`Multiple connected Android devices (${online.join(', ')}); specify --device SERIAL before any test`);
  const probed = [];
  const order = opts.backend === 'auto' ? ['mobile-mcp','appium','adb'] : [opts.backend];
  const adbSerial = specified ? online.find(serial => serial === specified) : online[0];
  if(plan.version===2)return openPlanSession(plan,opts,adbSerial,adbActivity);
  for (const choice of order) {
    try {
      if (choice === 'mobile-mcp') {
        const runner = await openMobile({ ...opts, device: opts.device ?? plan.device }, plan, adbSerial, adbActivity);
        return { runner, probed };
      }
      if (choice === 'appium') {
        const runner = await openAppium({ ...opts, device: opts.device ?? plan.device }, plan, adbSerial);
        return { runner, probed };
      }
      if (choice === 'adb' || choice === 'android-cli') {
        if (!adbSerial) throw fail('ADB_UNAVAILABLE', 'ADB not found or no uniquely selected online device');
        if (plan.steps.some(x => x.action === 'type' && /[^\x20-\x7e]/.test(x.text))) throw fail('CAPABILITY_MISSING', 'Flash ADB input supports printable ASCII only');
        if(choice==='android-cli')await androidLayout(adbSerial);
        return { runner: { kind: choice, device: adbSerial, crashSerial: adbSerial }, probed };
      }
    } catch (error) {
      if (error.code === 'DEVICE_CONFLICT') throw error;
      probed.push({backend:choice,code:reason(error.code),unavailable:message(error)});
      if (opts.backend !== 'auto') break;
    }
  }
  const error=fail('NO_BACKEND', 'No backend with required capabilities. ' + probed.map(x => `${x.backend}: ${x.unavailable}`).join('; '));
  error.probes=probed;
  throw error;
}
async function find(runner, target,ms) {
  if (runner.find) return observeUi(() => runner.find(target,ms));
  return coordinateMatches(await observeUi(()=>runner.elements(ms)),target);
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
  const freshness = createActionFreshness(plan.steps,{
    packageName:plan.packageName,
    readNodes:runner.elements && (() => observeUi(runner.elements)),
    find:target => find(runner,target)
  });
  let failure;
  try {
    await runner.start();
    for (const [index, step] of plan.steps.entries()) {
      const started = Date.now();
      let stepError, tap, observation, proof, dispatchedAtMs;
      try {
        const timeoutMs = step.timeoutMs ?? plan.timeoutMs ?? 10000;
        const dispatch = (send,nodes,readFrame) => freshness.dispatch(index,send,nodes,time=>{dispatchedAtMs=time;},readFrame);
        if (runner.execute) {
          proof = freshness.evidenceFor(index);
          ({tap, observation} = await runner.execute(step,index,timeoutMs,dispatch));
        }
        else if (step.action === 'tap') {
          const {match} = await waitForTarget(ms => find(runner,step.target,ms),step.target,false,timeoutMs);
          tap = runner.kind==='mobile-mcp' ? await runner.tap(match,dispatch)
            : await dispatch(() => runner.tap(match),match.nodes);
        }
        else if (step.action === 'type') await runner.type(step.text,dispatch);
        else if (step.action === 'back') await dispatch(runner.back);
        else if (step.action === 'wait') await sleep(step.ms);
        else if (step.action === 'expect') {
          proof = freshness.evidenceFor(index);
          try {
            const result = await waitForTarget(ms => find(runner,step.target,ms),step.target,step.absent === true,timeoutMs,step.holdMs);
            observation = result.observation;
          }
          catch (e) { if (e.code === 'TARGET_NOT_FOUND') e.code = 'EXPECT_FAILED'; throw e; }
        }
        else if (step.action === 'expectActivity') {
          const deadline = performance.now() + timeoutMs;
          for (;;) {
            const actual = await readBeforeDeadline(ms=>observeUi(()=>runner.activity(ms)),deadline);
            if (expectedActivity(actual,plan.packageName) === expectedActivity(step.activity,plan.packageName)) break;
            const remaining = deadline - performance.now();
            if (remaining <= WINDOW_MS) {
              if (remaining > 0) await sleep(Math.ceil(remaining));
              throw fail('ACTIVITY_MISMATCH', `Expected ${step.activity}, observed ${actual}`);
            }
            await sleep(WINDOW_MS);
          }
        }
      } catch (error) { stepError = error; tap = error.tap; }
      if (runner.crashSerial) {
        const state = await appProcessState(runner.crashSerial, plan.packageName);
        if (state === 'missing') stepError = fail('APP_CRASHED', `App process terminated during ${step.action}`);
        else if (state === 'unknown' && opts.requireCrashCheck && !stepError) {
          stepError = fail('CRASH_CHECK_UNAVAILABLE', 'ADB could not verify the app process on the selected device');
        }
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
      if(process.env.TAPHOUND_FRAME_PREFIX&&plan.version===2&&keySteps.has(index)){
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
  if (runner.crashSerial) {
    try {
      const { stdout } = await measure('crashLog',()=>adbCommand(['-s', runner.crashSerial, 'logcat', '-d', '-b', 'crash', '-t', '1000']));
      await writeFile(join(out, 'crash.log'), stdout);
      evidence.crashLog = 'crash.log';
    } catch (error) { evidence.crashError = message(error); }
  }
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
async function runAdb(opts, plan, probed, serial) {
  const flash = process.env.TAPHOUND_FLASH_SCRIPT || join(HERE, 'flash.mjs');
  await mkdir(opts.out, { recursive: true });
  const child = spawn(process.execPath, [flash, 'run', opts.planPath, '--device', serial, '--out', opts.out], { stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env,TAPHOUND_FLASH_LAYOUT:opts.backend==='android-cli'?'android-cli':'adb'} });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', x => stdout += x);
  child.stderr.setEncoding('utf8').on('data', x => stderr += x);
  const exit = await new Promise((done, reject) => { child.on('error', reject); child.on('close', done); });
  let underlying;
  try { underlying = JSON.parse(stdout); } catch { throw fail('FLASH_OUTPUT_INVALID', `Flash did not return JSON (exit ${exit}): ${stderr.slice(-800)}`); }
  return { schemaVersion:1, backend:opts.backend==='android-cli'?'android-cli':'adb', device:serial, probes:probed, status:underlying.status, failure:underlying.failure, evidence:underlying.evidence, steps:underlying.steps ?? [], flashExit: exit, source:'existing-taphound-flash', plan:opts.planPath };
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
  const runner=await openMobile(options,{steps:[]});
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
      const selected = { status: 'ready', selected: runner.kind, device: runner.device, crashMonitoring: !!runner.crashSerial, logcatAvailable: !!runner.crashSerial, probes: probed };
      console.log(JSON.stringify(selected,null,2)); return;
    }
    if (plan.logChecks?.length) {
      await mkdir(opts.out, { recursive:true });
      if (!runner.crashSerial) throw fail('LOGCAT_UNAVAILABLE','Logcat verification requires ADB access to the selected Android device');
      try { observer = await new LogcatObserver(runner.crashSerial, process.env.ADB, plan.logChecks).start(); }
      catch (error) {
        // A broken logger must never be reported as a successful full-chain verification.
        const result = { schemaVersion:2, backend:runner.kind, status:'inconclusive',
          failure:{code:'LOGCAT_UNAVAILABLE',message:message(error)},device:runner.device,plan:opts.planPath,steps:[],probes:probed };
        await writeFile(join(opts.out,'field-result.json'),JSON.stringify(result,null,2)+'\n');
        console.log(JSON.stringify(result,null,2));process.exitCode=4;return;
      }
    }
    const usesFlash = plan.version === 1 && ['adb','android-cli'].includes(runner.kind);
    const result = usesFlash
      ? await runAdb(opts,plan,probed,runner.device)
      : await runUi(runner,opts,plan,probed);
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
    if (!usesFlash) await writeFile(join(opts.out,'result.json'),report);
    console.log(JSON.stringify(result,null,2));
    if (result.status !== 'passed') process.exitCode = result.status === 'inconclusive' ? 4
      : result.status === 'error' ? (usesFlash && result.flashExit >= 2 ? result.flashExit : 3) : 1;
  } finally { await observer?.finish(opts.out).catch(()=>undefined); await runner.close?.(); }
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
