#!/usr/bin/env node
/**
 * TapHound Flash ADB runner — portable, no npm dependencies.
 * node flash.mjs run plan.json --device SERIAL --out DIRECTORY
 * Node.js 22+, Android platform-tools. It does NOT build/install the APK.
 * Portable field edition: limited to the Flash v1 plan vocabulary.
 */
import { optimizeScreenshot } from './screenshot-compression.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import {androidLayout} from './android-layout.mjs';
import { validateTarget, parseUiXml, coordinateMatches, coordinateTap, dispatchTap } from './ui-locator.mjs';
import { createActionFreshness, indexFreshnessChecks } from './action-freshness.mjs';
import { observeUi, readBeforeDeadline, waitForTarget, stepFailureStatus, validateObservationOptions } from './ui-observation.mjs';
import { appProcessState } from './adb-process.mjs';
import { defaultDisplayActivity } from './adb-activity.mjs';

const execAsync = promisify(execFile);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const fail = (code, message) => Object.assign(new Error(message), { code });
const errorText = error => error instanceof Error ? error.message : String(error);
const POLL_MS = 250;

function options(argv) {
  const [command, planFile, ...words] = argv;
  if (command !== 'run' || !planFile || planFile.startsWith('--')) throw fail('USAGE', 'Usage: flash.mjs run <plan.json> --out <directory> [--device <serial>]');
  const opts = { command, planFile: resolve(planFile) };
  for (let i = 0; i < words.length; i++) {
    const key = words[i], value = words[++i];
    if (!['--device', '--out'].includes(key) || !value) throw fail('USAGE', `Unexpected or missing option ${key}`);
    opts[key.slice(2)] = value;
  }
  if (!opts.out) throw fail('USAGE', '--out is required');
  opts.out = resolve(opts.out);
  return opts;
}

function validate(p) {
  if (!p || p.version !== 1 || typeof p.packageName !== 'string' || !/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(p.packageName)) throw fail('PLAN_INVALID','Invalid Flash v1 plan');
  if (!Array.isArray(p.steps) || !p.steps.length || p.steps.length > 50) throw fail('PLAN_INVALID', 'Plan must have 1..50 steps');
  if (p.launchMode!==undefined && !['launcher','activity'].includes(p.launchMode)) throw fail('PLAN_INVALID','launchMode must be launcher or activity');
  if (p.launchTimeoutMs !== undefined && (!Number.isSafeInteger(p.launchTimeoutMs) || p.launchTimeoutMs < 1)) throw fail('PLAN_INVALID','launchTimeoutMs must be a positive integer');
  if (!p.steps.some(s => s.action === 'expect' || s.action === 'expectActivity')) throw fail('PLAN_INVALID', 'Plan requires at least one observable assertion');
  for (const [i,s] of p.steps.entries()) {
    if (!s || !['tap','type','back','wait','expect','expectActivity'].includes(s.action)) throw fail('PLAN_INVALID', `Invalid step ${i}`);
    validateObservationOptions(s,p.timeoutMs);
    if (s.action === 'tap' || s.action === 'expect') {
      const t = s.target;
      try { validateTarget(t); } catch (error) { throw fail('PLAN_INVALID', `Invalid target at step ${i}: ${error.message}`); }
    }
    if (s.action === 'type' && (typeof s.text !== 'string' || !/^[\x20-\x7e]+$/.test(s.text))) throw fail('PLAN_INVALID', `Step ${i} ADB typing supports printable ASCII only`);
    if (s.action === 'expectActivity' && (typeof s.activity !== 'string' || !s.activity)) throw fail('PLAN_INVALID', `Invalid Activity at step ${i}`);
    if (s.action === 'wait' && (!Number.isInteger(s.ms) || s.ms < 1 || s.ms > 30000)) throw fail('PLAN_INVALID', `Invalid wait at step ${i}`);
    if (s.timeoutMs !== undefined && (!Number.isInteger(s.timeoutMs) || s.timeoutMs < 1)) throw fail('PLAN_INVALID', `Invalid timeout at step ${i}`);
    if (s.absent !== undefined && (s.action !== 'expect' || typeof s.absent !== 'boolean')) throw fail('PLAN_INVALID', `Invalid absent flag at step ${i}`);
  }
  indexFreshnessChecks(p.steps);
  return p;
}

async function adb(args, timeoutMs=10000, binary=false, signal) {
  try {
    const { stdout } = await execAsync(process.env.ADB || 'adb', args, {
      timeout: timeoutMs, signal, maxBuffer: 32 * 1024 * 1024,
      encoding: binary ? 'buffer' : 'utf8', windowsHide: true
    });
    return stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw fail('ADB_MISSING', 'adb command not found');
    throw fail('ADB_FAILED', `adb ${args.join(' ')}: ${errorText(error).slice(0,350)}`);
  }
}

async function detectSerial(requested) {
  const list = await adb(['devices'],4000);
  const devices = list.split(/\r?\n/).filter(s => /\sdevice\s*$/.test(s)).map(s => s.trim().split(/\s+/)[0]);
  if (requested && !devices.includes(requested)) throw fail('DEVICE_UNAVAILABLE', `Device ${requested} is not connected`);
  if (!requested && devices.length !== 1) throw fail('DEVICE_UNAVAILABLE', `Exactly one online device is required, found ${devices.length}; pass --device`);
  return requested ?? devices[0];
}

function activityName(name,pkg) { return name?.startsWith('.') ? pkg+name : name; }
async function currentActivity(serial,pkg,signal) {
  const output=await adb(['-s',serial,'shell','dumpsys','activity','activities'],6000,false,signal);
  return defaultDisplayActivity(output,pkg);
}
async function requireAppProcess(serial,pkg,signal) {
  const state = await appProcessState(serial,pkg,signal);
  if (state === 'missing') throw fail('APP_CRASHED', `App ${pkg} process terminated`);
  if (state === 'unknown') throw fail('CRASH_CHECK_UNAVAILABLE', `ADB could not verify process ${pkg}`);
}
async function hierarchy(serial,signal) {
  const remote=`/sdcard/taphound-field-${randomUUID().slice(0,10)}.xml`;
  try {
    const dumped=await adb(['-s',serial,'shell','uiautomator','dump',remote],13000,false,signal);
    if (/ERROR:|null root node|FAILED/i.test(dumped)) throw fail('UI_DUMP_FAILED',dumped.trim());
    const xml=await adb(['-s',serial,'exec-out','cat',remote],6000,false,signal);
    if (!xml.includes('<hierarchy') && !xml.includes('<node')) throw fail('UI_DUMP_FAILED','ADB returned an empty UI hierarchy');
    return xml;
  } finally {
    await adb(['-s',serial,'shell','rm','-f',remote],3000).catch(()=>undefined);
  }
}
function snapshot(serial,pkg,signal) {
  if(process.env.TAPHOUND_FLASH_LAYOUT==='android-cli'){
    return observeUi(async()=> (await androidLayout(serial,13000,signal,pkg)).nodes);
  }
  return observeUi(async () => parseUiXml(await hierarchy(serial,signal),pkg,{includeOtherPackages:true}));
}
async function waitTarget(serial,pkg,target,absent,timeoutMs,holdMs) {
  return waitForTarget(async (_remaining,signal) => {
    await requireAppProcess(serial,pkg,signal);
    return coordinateMatches(await snapshot(serial,pkg,signal),target,pkg);
  },target,absent,timeoutMs,holdMs);
}
async function waitActivity(serial,pkg,expect,timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  const expected = activityName(expect, pkg);
  // A launcher intent (including the non-exported Activity fallback) has no fixed Activity.
  const launcher = expected === undefined;
  let observedProcess = false;
  let timeoutError;
  for (;;) {
    try {
      const actual = await readBeforeDeadline(async (_ms,signal)=>{
        await requireAppProcess(serial,pkg,signal);
        observedProcess = true;
        return currentActivity(serial,pkg,signal);
      }, deadline);
      if (launcher || actual === expected) return;
      timeoutError = fail('ACTIVITY_MISMATCH', `Expected ${expected}; actual ${actual}`);
    } catch (error) {
      // A timed-out final poll supplies no new foreground sample. Preserve the
      // last launcher diagnostic without ever accepting a late match.
      if (launcher && timeoutError && error.code === 'UI_OBSERVATION_UNAVAILABLE') throw timeoutError;
      if (launcher && !observedProcess && error.code === 'APP_CRASHED') {
        timeoutError = fail('ACTIVITY_UNAVAILABLE', `No process observed for ${pkg} after launcher start`);
      } else if (error.code === 'ACTIVITY_UNAVAILABLE' || error.code === 'ADB_FAILED') {
        timeoutError = launcher ? error : fail('UI_OBSERVATION_UNAVAILABLE', error.message);
      } else if (launcher && error.code === 'LEFT_APP') {
        timeoutError = error;
      } else {
        throw error;
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= POLL_MS) {
      if (remaining > 0) await sleep(Math.ceil(remaining));
      throw timeoutError;
    }
    await sleep(POLL_MS);
  }
}
async function doStep(step,serial,plan,record,dispatch) {
  const timeout=step.timeoutMs??plan.timeoutMs??10000;
  if(step.action==='tap') {
    const {match}=await waitTarget(serial,plan.packageName,step.target,false,timeout);
    const tap=await dispatch(() => dispatchTap(coordinateTap(match), ({point}) =>
      adb(['-s',serial,'shell','input','tap',String(point.x),String(point.y)])), match.nodes);
    record.tap={target:step.target,...tap};
  } else if(step.action==='type') {
    // Constrain to printable ASCII. Shell quoting is handled by adb command argument vector;
    // spaces use Android input's documented %s escape.
    const encoded=step.text.replaceAll(' ','%s');
    await dispatch(() => adb(['-s',serial,'shell','input','text',encoded]));
  } else if(step.action==='back') {
    await dispatch(() => adb(['-s',serial,'shell','input','keyevent','BACK']));
  } else if(step.action==='wait') await sleep(step.ms);
  else if(step.action==='expectActivity') await waitActivity(serial,plan.packageName,step.activity,timeout);
  else if(step.action==='expect') {
    try {
      const {observation}=await waitTarget(serial,plan.packageName,step.target,step.absent===true,timeout,step.holdMs);
      if (observation) record.observation=observation;
    }
    catch(e){if(e.code==='TARGET_NOT_FOUND')e.code='EXPECT_FAILED';throw e;}
  }
  await requireAppProcess(serial,plan.packageName);
}

async function run(opts,plan) {
  const startedAt=new Date().toISOString(),steps=[],evidence={};let failure;
  const serial=await detectSerial(opts.device ?? plan.device);
  const freshness=createActionFreshness(plan.steps,{
    packageName:plan.packageName,readNodes:()=>snapshot(serial,plan.packageName)
  });
  await mkdir(opts.out,{recursive:true});
  try {
    const path=await adb(['-s',serial,'shell','pm','path',plan.packageName]);
    if (!path.includes('package:')) throw fail('APP_NOT_INSTALLED',`Package ${plan.packageName} is not installed`);
    await adb(['-s',serial,'shell','am','force-stop',plan.packageName]);
    let startupActivity=plan.launchMode==='launcher'?undefined:plan.activity;
    if(startupActivity){
      try {await adb(['-s',serial,'shell','am','start','-n',`${plan.packageName}/${activityName(startupActivity,plan.packageName)}`],15000);}
      catch(error){
        if(!/SecurityException|Permission Denial|not exported|not allowed to start/i.test(errorText(error)))throw error;
        // An internal/non-exported Activity is reached through the public launcher UI.
        startupActivity=undefined;
        evidence.launchFallback='launcher-after-nonexported-activity';
      }
    }
    if(!startupActivity)await adb(['-s',serial,'shell','monkey','-p',plan.packageName,'-c','android.intent.category.LAUNCHER','1'],15000);
    await waitActivity(serial,plan.packageName,startupActivity,plan.launchTimeoutMs??30000);
    for(const [index,step] of plan.steps.entries()){
      const at=Date.now();
      const record={index,action:step.action,startedAtMs:at};
      try {
        const proof=freshness.evidenceFor(index);
        await doStep(step,serial,plan,record,(send,nodes)=>freshness.dispatch(index,send,nodes,time=>{record.dispatchedAtMs=time;}));
        steps.push({...record,status:'passed',...(proof?{freshness:proof}:{}),finishedAtMs:Date.now(),durationMs:Date.now()-at});
      }
      catch(error) {
        let cause = error;
        if (!['APP_CRASHED','CRASH_CHECK_UNAVAILABLE'].includes(error.code)
            && await appProcessState(serial,plan.packageName) === 'missing') {
          cause = fail('APP_CRASHED', `App process terminated during ${step.action}`);
        }
        failure={stepIndex:index,code:cause.code??'STEP_FAILED',message:errorText(cause)};
        if (cause.observations) failure.observations=cause.observations;
        if (error.tap) record.tap={target:step.target,...error.tap};
        steps.push({...record,status:stepFailureStatus(failure.code),failure,finishedAtMs:Date.now(),durationMs:Date.now()-at});
        break;
      }
    }
  } catch(error) {failure={stepIndex:null,code:error.code??'EXECUTION_ERROR',message:errorText(error)};}
  try {
    const cli=process.env.TAPHOUND_FLASH_LAYOUT==='android-cli';
    const data=cli?(await androidLayout(serial)).raw:await hierarchy(serial);
    const file=join(opts.out,cli?'hierarchy.json':'hierarchy.xml');
    await writeFile(file,data);
    evidence.hierarchy=file;
    evidence.hierarchyAtMs=Date.now();
  }
  catch(error){evidence.hierarchyError=errorText(error);}
  try {
    const png=join(opts.out,'screenshot.png');
    await writeFile(png,await adb(['-s',serial,'exec-out','screencap','-p'],10000,true));
    evidence.screenshotAtMs=Date.now();
    const saved=await optimizeScreenshot(png);
    evidence.screenshot=saved.path;
    if (saved.compression) evidence.screenshotCompression=saved.compression;
  }
  catch(error){evidence.screenshotError=errorText(error);}
  try {const log=await adb(['-s',serial,'logcat','-d','-b','crash','-t','1000'],6000);await writeFile(join(opts.out,'crash.log'),log);evidence.crashLog=join(opts.out,'crash.log');}
  catch(error){evidence.crashError=errorText(error);}
  let status=evidence.screenshot?'passed':'error';
  if (failure && stepFailureStatus(failure.code) === 'inconclusive') status='inconclusive';
  else if (failure) status=failure.stepIndex===null && failure.code!=='APP_CRASHED'?'error':'failed';
  if(status==='error'&&!failure) failure={stepIndex:null,code:'EVIDENCE_MISSING',message:evidence.screenshotError??'Screenshot missing'};
  const result={schemaVersion:1,status,backend:process.env.TAPHOUND_FLASH_LAYOUT==='android-cli'?'android-cli':'adb',device:serial,startedAt,finishedAt:new Date().toISOString(),steps,evidence,...(failure?{failure}:{})};
  await writeFile(join(opts.out,'result.json'),JSON.stringify(result,null,2)+'\n');
  return result;
}
try {
  const opts=options(process.argv.slice(2));
  const plan=validate(JSON.parse(await readFile(opts.planFile,'utf8')));
  const result=await run(opts,plan);
  console.log(JSON.stringify(result,null,2));
  if(result.status!=='passed')process.exitCode=result.status==='inconclusive'?4:result.status==='failed'?1:result.failure?.code==='DEVICE_UNAVAILABLE'?3:2;
} catch(error) {
  console.log(JSON.stringify({status:'error',failure:{stepIndex:null,code:error.code??'RUNNER_ERROR',message:errorText(error)}},null,2));
  process.exitCode=['PLAN_INVALID','USAGE'].includes(error.code)?2:3;
}
