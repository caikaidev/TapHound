#!/usr/bin/env node
import process from 'node:process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const deviceTime = '1796652000.123456789';
const state = process.env.FAKE_APK_STATE;
const args=process.argv.slice(2);
if(args[0]!=='-s'||args[1]!=='FAKE123') process.exit(2);
const a=args.slice(2);
if(a[0]==='exec-out'&&a[1]==='screencap') process.stdout.write(process.env.FAKE_SCREENSHOT_FILE ? readFileSync(process.env.FAKE_SCREENSHOT_FILE) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WTn23wAAAAASUVORK5CYII=','base64'));
else if(a[0]==='exec-out'&&a[1]==='cat') process.stdout.write('<hierarchy><node resource-id="app:id/chat" /></hierarchy>');
else if(a[0]==='shell'&&a[1]==='pm')process.stdout.write('package:/data/app/base.apk\n');
else if(a.slice(0,4).join(' ')==='shell dumpsys window windows')process.stdout.write('Window #0 Window{abc u0 UrgentDialog} ty=2038');
else if(a[0]==='shell'&&a[1]==='dumpsys'&&a[2]==='package')process.stdout.write('versionCode=42 versionName=1.0.1\n');
else if(a[0]==='shell'&&a[1]==='dumpsys')process.stdout.write('topResumedActivity: app/.Main\n');
else if (a[0] === 'shell' && a[1] === 'date' && a[2] === '+%s.%N') process.stdout.write(deviceTime);
else if (a[0] === 'install') {
  if (!state || a[1] !== '-r' || a[2] !== '--pkg' || a[3] !== 'dev.example.app') process.exit(2);
  const digest = createHash('sha256').update(readFileSync(a[4])).digest('hex');
  writeFileSync(state, process.env.FAKE_BAD_INSTALL ? '0'.repeat(64) : digest);
}
else if(a[0]==='shell'&&a[1]==='sha256sum' && state && existsSync(state)) process.stdout.write(readFileSync(state));
else if(a[0]==='shell'&&a[1]==='sha256sum')process.stdout.write(`${process.env.FAKE_INSTALLED_SHA??'f'.repeat(64)}  /data/app/base.apk\n`);
else if(a[0]==='shell'&&a[1]==='pidof')process.stdout.write('4001\n');
else if(a[0]==='logcat'&&a.includes('-d')) process.stdout.write('');
else if(a[0]==='logcat'){
  if (a[a.indexOf('-T') + 1] !== deviceTime) process.stdout.write('old backlog\n'.repeat(800000));
  if (process.env.FAKE_LOG_FLOOD) process.stdout.write(Buffer.alloc(9 * 1024 * 1024, 65));
  if (!process.env.FAKE_LOG_EMPTY) process.stdout.write('11-04 17:00:01.001  4001  4001 I Wrapped/Log: session started\n');
  const timer=setInterval(()=>{},200);process.on('SIGTERM',()=>{clearInterval(timer);process.exit(0)});
}
