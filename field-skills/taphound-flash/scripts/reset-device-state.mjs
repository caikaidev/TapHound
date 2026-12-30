#!/usr/bin/env node
// Explicit setup only. Never dismiss unknown dialogs or clear application data.
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const actions = [];
try {
  const {values:opts} = parseArgs({options:{
    device:{type:'string'}, 'overlay-package':{type:'string'}, 'stop-device-server':{type:'boolean'}
  }});
  const pkg = opts['overlay-package'];
  if (!opts.device || (process.env.TAPHOUND_DEVICE_SERIAL && opts.device !== process.env.TAPHOUND_DEVICE_SERIAL))
    throw Error('Supply --device SERIAL matching the bound device');
  if (pkg !== undefined && !/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/.test(pkg))
    throw Error('Invalid --overlay-package');
  const shell = async (...args) => (await run(process.env.ADB || 'adb',
    ['-s',opts.device,'shell',...args],{timeout:8000,maxBuffer:8*1024*1024})).stdout;
  if (opts['stop-device-server']) {
    const processes = await shell('ps','-A','-o','PID,ARGS');
    for (const line of processes.split('\n')) {
      const pid = line.match(/^\s*([1-9]\d*)\s+.*\bmobilecli\.DeviceServer(?:\s|$)/)?.[1];
      if (!pid) continue;
      try{
        const argv = (await shell('cat',`/proc/${pid}/cmdline`)).split('\0');
        if (!/(^|\/)app_process(32|64)?$/.test(argv[0]) ||
            !argv.some(arg=>/^(?:\w+\.)*mobilecli\.DeviceServer$/.test(arg))) continue;
        await shell('kill','-TERM',pid);
        actions.push({terminated:pid});
      }catch(error){
        // Never signal a PID whose identity could not be verified.
        if(!/no such (file|process)|not found|ESRCH|ENOENT/i.test(error.stderr??'')){
          actions.push({skipped:pid,error:'DeviceServer cleanup failed'});
          process.exitCode=1;
        }
      }
    }
  }
  if (pkg) {
    await shell('am','force-stop',pkg);
    actions.push({forceStopped:pkg});
  }
  await shell('input','keyevent','KEYCODE_HOME');
  actions.push('HOME');
  const windows = (await shell('dumpsys','window','windows')).split('\n')
    .filter(line=>/Window #\d+|mCurrentFocus|ty=(2038|APPLICATION_OVERLAY)/.test(line));
  if (!windows.length) throw Error('Window inventory unavailable');
  console.log(JSON.stringify({device:opts.device,actions,windows}));
} catch (e) {
  console.log(JSON.stringify({status:'error',actions,message:e.message}));
  process.exitCode=1;
}
