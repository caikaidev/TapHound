import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {appProcessState} from './adb-process.mjs';
import {defaultDisplayActivity} from './adb-activity.mjs';
import {readBeforeDeadline,waitForForeground} from './ui-observation.mjs';
const execAsync = promisify(execFile);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const fail = (code, message) => Object.assign(new Error(message), { code });
const errorText = error => error instanceof Error ? error.message : String(error);
const POLL_MS = 250;

export async function adb(args, timeoutMs=10000, binary=false, signal) {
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

function activityName(name,pkg) { return name?.startsWith('.') ? pkg+name : name; }
async function currentActivity(serial,pkg,signal) {
  const output=await adb(['-s',serial,'shell','dumpsys','activity','activities'],6000,false,signal);
  return defaultDisplayActivity(output,pkg);
}
export async function requireAppProcess(serial,pkg,signal,current=false) {
  const state = await appProcessState(serial,pkg,signal);
  if (current && state === 'missing') throw fail('APP_NOT_RUNNING', `Current mode requires a running app: ${pkg}`);
  if (state === 'missing') throw fail('APP_CRASHED', `App ${pkg} process terminated`);
  if (state === 'unknown') throw fail('CRASH_CHECK_UNAVAILABLE', `ADB could not verify process ${pkg}`);
}
export async function waitActivity(serial,pkg,expect,timeoutMs,{starting=false}={}) {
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
      // last startup diagnostic without ever accepting a late match.
      if ((launcher || starting) && timeoutError && error.code === 'UI_OBSERVATION_UNAVAILABLE') throw timeoutError;
      if ((launcher || starting) && !observedProcess && error.code === 'APP_CRASHED') {
        timeoutError = fail('ACTIVITY_UNAVAILABLE', `No process observed for ${pkg} after launch`);
      } else if (error.code === 'ACTIVITY_UNAVAILABLE' || error.code === 'ADB_FAILED') {
        timeoutError = launcher ? error : fail('UI_OBSERVATION_UNAVAILABLE', error.message);
      } else if ((launcher || starting) && error.code === 'LEFT_APP') {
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

export async function launchApp(serial,plan,evidence){
    if(plan.launchMode==='current'){
      await requireAppProcess(serial,plan.packageName,undefined,true);
      await waitForForeground((_ms,signal)=>currentActivity(serial,plan.packageName,signal),
        plan.launchTimeoutMs??plan.timeoutMs??10000);
      return;
    }
    const path=await adb(['-s',serial,'shell','pm','path',plan.packageName]);
    if (!path.includes('package:')) throw fail('APP_NOT_INSTALLED',`Package ${plan.packageName} is not installed`);
    await adb(['-s',serial,'shell','am','force-stop',plan.packageName]);
    evidence.forceStopped=true;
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
    try{
      await waitActivity(serial,plan.packageName,startupActivity,plan.launchTimeoutMs??30000,{starting:plan.version===2});
    }catch(error){
      if(plan.version===2&&['ACTIVITY_UNAVAILABLE','ADB_FAILED'].includes(error.code))
        error.code='UI_OBSERVATION_UNAVAILABLE';
      throw error;
    }
}
