#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import process from 'node:process';
const args = process.argv.slice(2);
if (process.env.FAKE_ADB_TRACE) appendFileSync(process.env.FAKE_ADB_TRACE, JSON.stringify(args) + '\n');
if (args[0] === 'devices') { process.stdout.write('List of devices attached\nFAKE123\tdevice\n'); process.exit(0); }
if (process.env.FAKE_RECORDING && ['FAKE123','sim-5554'].includes(args[1]) && args[2]==='shell' && args[3]==='-T') {
  process.stdout.write('ready\n');
  for await(const line of process.stdin){
    if(line.toString().trim()==='stop')process.stdout.write('0000ftyp0000mdat0000moov');
    break;
  }
  process.exit(0);
}
if (args[0] !== '-s' || args[1] !== 'FAKE123') process.exit(2);
const cmd=args.slice(2);
if(process.env.FAKE_NONEXPORTED && cmd[1]==='am' && cmd[2]==='start'){
  console.error('Permission Denial: not exported');
  process.exit(1);
}
// Emit application logs at input dispatch so the real plan runner owns the observation window.
if(process.env.SIM_VARIANT && cmd[1]==='input' && cmd[2]==='tap'){
  const variant=process.env.SIM_VARIANT;
  function emit(tag,content) {appendFileSync(process.env.FAKE_LOG_FILE,`10-30 14:00:01.000  4242  4242 I ${tag}: ${content}\n`);}
  if (variant === 'busy' || variant === 'busy-fatal') {
    appendFileSync(process.env.FAKE_LOG_FILE, '10-30 14:00:01.000  1010  1010 I System: noise\n'.repeat(26000));
    emit('Wrapped/LogProxy','start key=Q9');
    emit('StorageFacade','persisted key=Q9');
    if (variant === 'busy-fatal') emit('AndroidRuntime','FATAL EXCEPTION');
  }
  if(variant==='pass'||variant==='reverse'||variant==='forbidden') {
    if(variant==='reverse') { emit('AppLogger','persisted key=Q9'); emit('AppLogger','start key=Q9'); }
    else { emit('Wrapped/LogProxy','start key=Q9'); emit('StorageFacade','persisted key=Q9'); }
  } else if(variant==='partial') emit('Wrapped/LogProxy','start key=Q9');
  if(variant==='forbidden') emit('Wrapped/LogProxy','error invalid state key=Q9');
}
if(process.env.FAKE_LOG_ON_SWIPE && cmd[1]==='input' && cmd[2]==='swipe'){
  appendFileSync(process.env.FAKE_LOG_FILE,'10-30 13:00:00.000  4242  4242 I Ui: swipe performed\n');
}
const afterLaunch=process.env.FAKE_PID_AFTER_LAUNCH &&
  readFileSync(process.env.FAKE_ADB_TRACE,'utf8').includes('"dumpsys","activity"');
const state = afterLaunch ? process.env.FAKE_PID_AFTER_LAUNCH : process.env.FAKE_PID_STATE ?? 'running';
if (process.env.FAKE_UI_XML || process.env.FAKE_UI_DUMP_ERROR || process.env.FAKE_UI_FRAMES) {
  if (cmd[0] === 'shell' && cmd[1] === 'uiautomator') {
    console.log(process.env.FAKE_UI_DUMP_ERROR ?? 'UI hierarchy dumped');
    process.exit(0);
  }
  if (cmd[0] === 'exec-out' && cmd[1] === 'cat') {
    if (process.env.FAKE_UI_CAT_DELAY_MS) await new Promise(resolve=>setTimeout(resolve,Number(process.env.FAKE_UI_CAT_DELAY_MS)));
    if (process.env.FAKE_UI_FRAMES) {
      const frames = JSON.parse(process.env.FAKE_UI_FRAMES);
      const reads = readFileSync(process.env.FAKE_ADB_TRACE,'utf8').trim().split('\n')
        .map(line=>JSON.parse(line)).filter(args=>args[2]==='exec-out' && args[3]==='cat').length;
      process.stdout.write(frames[Math.min(reads,frames.length)-1]);
      process.exit(0);
    }
    process.stdout.write(process.env.FAKE_UI_XML ?? '');
    process.exit(0);
  }
  if (cmd[0] === 'exec-out' && cmd[1] === 'screencap') {
    process.stdout.write(process.env.FAKE_SCREENSHOT_FILE ? readFileSync(process.env.FAKE_SCREENSHOT_FILE) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WTn23wAAAAASUVORK5CYII=','base64'));
    process.exit(0);
  }
  if (cmd[0] === 'shell' && ['input','rm'].includes(cmd[1])) process.exit(0);
}
if (cmd[0] === 'shell') {
  switch (cmd[1]) {
    case 'pidof':
      if (state === 'running') { console.log('4242'); process.exit(0); }
      if (state === 'offline') console.error('error: device offline');
      process.exit(1);
    case 'ps':
      if (state === 'unknown') process.exit(1);
      console.log('PID NAME\n1 init\n4243 dev.taphound.demo:worker');
      if (state === 'listed') console.log('4242 dev.taphound.demo');
      process.exit(0);
    case 'sha256sum':
      if(process.env.FAKE_APK_DIGEST){console.log(process.env.FAKE_APK_DIGEST+'  '+cmd[2]);process.exit(0);}
      process.exit(1);
    case 'pm':
      console.log('package:/data/app/demo/base.apk'); process.exit(0);
    case 'monkey':
    case 'am':
      process.exit(0);
    case 'dumpsys':
      if (process.env.FAKE_ACTIVITIES) {
        const frames = JSON.parse(process.env.FAKE_ACTIVITIES);
        const reads = readFileSync(process.env.FAKE_ADB_TRACE, 'utf8').trim().split('\n')
          .map(line => JSON.parse(line)).filter(args => args[3] === 'dumpsys').length;
        console.log(frames[Math.min(reads, frames.length) - 1]);
        process.exit(0);
      }
      console.log('topResumedActivity: dev.taphound.demo/.MainActivity'); process.exit(0);
  }
}
if (cmd[0] === 'logcat' && cmd.includes('-d')) {
  if (process.env.FAKE_CRASH_DENIED) { console.error('crash buffer unavailable'); process.exit(1); }
  process.exit(0);
}
const log = process.env.FAKE_LOG_FILE;
if (!log) { process.stderr.write('Missing FAKE_LOG_FILE'); process.exit(1); }
if (cmd[0] === 'shell' && cmd[1] === 'log') {
  const marker=cmd.at(-1);
  appendFileSync(log,`10-30 14:00:00.000  1010  1010 I TapHoundFieldProbe: ${marker}\n`);
} else if (cmd[0] === 'logcat') {
  let offset=0;
  const tick=() => {
    if(!existsSync(log))return;
    const data=readFileSync(log,'utf8');
    if (data.length > offset) { process.stdout.write(data.slice(offset)); offset=data.length; }
  };
  tick();const t=setInterval(tick,10);
  const stop=()=>{clearInterval(t);process.exit(0);};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
} else process.exit(0);
