import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {mediaDirectory,startVideo} from '../taphound-flash/scripts/review-media.mjs';

// Execute the actual remote script under sh with a private output path. No ADB
// or Android device is used. The recorder writes the trailer only on shutdown.
async function recorder(t,mode){
  const root=await mkdtemp(join(tmpdir(),'th-recorder-'));
  const path=name=>join(root,name);
  const old=process.env.ADB;
  t.after(async()=>{
    if(old===undefined)delete process.env.ADB;else process.env.ADB=old;
    await rm(root,{recursive:true,force:true});
  });
  process.env.ADB=path('adb');
  const prefix=randomUUID()+'-001';
  await writeFile(path('adb'),`#!/bin/sh
cd "$(dirname "$0")" || exit 2
export PATH="$PWD:$PATH"
echo $$ > shell
case ${mode} in
  garbage) printf 'wrong\\n'; cat >/dev/null; exit 0 ;;
  split) printf 'rea'; sleep 0.1; printf 'dy\\n'; read -r stop; printf '0000ftyp0000mdat0000moov'; exit 0 ;;
  short) echo ready; read -r stop; exit 0 ;;
  failure) echo ready; read -r stop; exit 1 ;;
esac
script=$(printf '%s' "$5" | sed 's|/data/local/tmp/|./|g')
if [ "${mode}" = eof ]; then exec /bin/sh -c "$script" </dev/null; fi
exec /bin/sh -c "$script"
`,{mode:0o700});
  await writeFile(path('screenrecord'),`#!/usr/bin/env node
const fs=require('node:fs');
if('${mode}'==='broken')process.exit(1);
const file=process.argv.at(-1);
const end=(reason,code)=>{
  fs.appendFileSync(file,'0000moov');
  fs.writeFileSync('ended',reason);
  process.exit(code);
};
process.on('SIGINT',()=>end('interrupt',130));
process.on('SIGTERM',()=>end('terminate',143));
setInterval(()=>{if(fs.existsSync('limit'))end('natural',0);},20);
fs.writeFileSync('pid',String(process.pid));
fs.writeFileSync(file,'0000ftyp0000mdat');
`,{mode:0o700});
  return {
    start:()=>startVideo('fake',prefix),
    video:join(await mediaDirectory(),prefix+'-pending.mp4'),
    async interrupt(signal){process.kill(Number(await readFile(path('shell'))),signal);},
    async finishEarly(){
      await writeFile(path('limit'),'');
      const pid=Number(await readFile(path('pid')));
      // Some shells reap background jobs only after the blocking read ends.
      // A zombie has exited, but kill(pid, 0) succeeds until the shell waits.
      for(let i=0;i<100;i++){
        try{
          process.kill(pid,0);
          if(process.platform==='linux'&&/^State:\s+Z/m.test(await readFile('/proc/'+pid+'/status','utf8')))return;
        }catch(e){if(['ESRCH','ENOENT'].includes(e.code))return;throw e;}
        await sleep(25);
      }
      assert.fail('Recorder did not exit naturally');
    },
    async verifyEnd(reason){
      const pid=Number(await readFile(path('pid')));
      for(let i=0;i<100;i++){
        try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}
        await sleep(25);
      }
      assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
      assert.equal(await readFile(path('ended'),'utf8'),reason);
    },
    async verifyClean(){assert.deepEqual((await readdir(root)).filter(f=>f.endsWith('.mp4')),[]);}
  };
}

test('natural time limit before host stop preserves the completed clip',async t=>{
  const r=await recorder(t,'natural');
  const stop=await r.start();
  let result;
  try{await r.finishEarly();}finally{result=await stop();}
  await r.verifyEnd('natural');
  assert.equal(result.status,'pending');
  assert.equal(await readFile(r.video,'utf8'),'0000ftyp0000mdat0000moov');
  await r.verifyClean();
});

test('an immediate stop still collects a finalized file after nonzero wait',async t=>{
  const r=await recorder(t,'shortAttempt');
  const stop=await r.start();
  assert.equal((await stop()).bytes,24);
  await r.verifyEnd('interrupt');
  await r.verifyClean();
});

for(const signal of ['SIGHUP','SIGTERM']){
  test(signal+' cleans the remote recording and releases the encoder',async t=>{
    const r=await recorder(t,'interrupted');
    const stop=await r.start();
    await r.interrupt(signal);
    await assert.rejects(stop(),/Incomplete recording/);
    await r.verifyEnd('interrupt');
    await r.verifyClean();
  });
}

test('exact ready handshake tolerates chunk boundaries',async t=>{
  const r=await recorder(t,'split');
  const stop=await r.start();
  assert.equal((await stop()).status,'pending');
});

for(const mode of ['broken','garbage','failure','short']){
  test('invalid recording fails predictably: '+mode,async t=>{
    const r=await recorder(t,mode);
    if(mode==='broken'||mode==='garbage')await assert.rejects(r.start(),/Recorder unavailable/);
    else await assert.rejects((await r.start())(),/Incomplete recording/);
    await assert.rejects(readFile(r.video),{code:'ENOENT'});
    await r.verifyClean();
  });
}

test('lost host stdin requests cleanup without a stop message',async t=>{
  const r=await recorder(t,'eof');
  const stop=await r.start();
  await r.verifyEnd('interrupt');
  await assert.rejects(stop(),/Incomplete recording/);
  await r.verifyClean();
});

test('long attempts collect the first clip at the time limit before the attempt ends',async t=>{
  const r=await recorder(t,'long');
  const schedule=globalThis.setTimeout;
  let onLimit;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    if(ms===180000)onLimit=fn;
    return schedule(fn,ms,...args);
  });
  const stop=await r.start();
  onLimit();
  await r.verifyEnd('interrupt');
  const result=await stop();
  assert.equal(result.status,'pending');
  assert.equal(result.limited,true);
  await r.verifyClean();
});
