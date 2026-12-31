import './fixtures/history-home.mjs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=dirname(fileURLToPath(import.meta.url));
const feedback=join(root,'..','taphound-flash','scripts','feedback.mjs');
const fake=join(root,'fixtures','fake-field-runner.mjs');
async function context(fn){const dir=await mkdtemp(join(tmpdir(),'taphound-feedback-'));try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}}
function invoke(dir,args,env={}){
  const r=spawnSync(process.execPath,[feedback,...args],{cwd:dir,env:{...process.env,...env},encoding:'utf8',timeout:15000});
  assert.equal(r.signal,null,r.stderr||r.stdout); let response;try{response=JSON.parse(r.stdout);}catch{throw new Error('Invalid JSON: '+r.stdout+'\n'+r.stderr)}
  return {...response,exit:r.status};
}
function read(dir,rel){return readFile(join(dir,rel),'utf8');}
async function checkAnalysis(dir,home){
  const cli=join(root,'../../scripts/analyze-feedback.mjs');
  const r=spawnSync(process.execPath,[cli,join(home,'feedback.zip')],{cwd:dir,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  const group=JSON.parse(r.stdout).groups[0];
  assert.equal(group.successful,1);
  const share=await read(dir,'analysis/share.md');
  assert.match(share,/预期 1 项，缺少证据关联 0 项/);
  assert.doesNotMatch(share,/form submit|dev.example.app|new-behavior|Done|frozen scenario/i);
  assert.match(share,/direct 1，composite 0，proxy 0，未评估或未知 0/);
  const other=join(dir,'other');
  assert.equal(invoke(dir,['start','--dir',other,'--skill','tap-check','--task','Other case']).exit,0);
  assert.equal(invoke(dir,['finish','--dir',other,'--status','INCONCLUSIVE','--summary','Skipped']).exit,0);
  const multi=spawnSync(process.execPath,[cli,'--share',join(home,'feedback.zip'),join(other,'feedback.zip')],{cwd:dir,encoding:'utf8'});
  assert.equal(multi.status,0,multi.stderr);
  if(group.statusCounts.FIXED){
    assert.match(share,/复现 #001，复验 #002/);
    assert.match(multi.stdout,/案例 1 #001（已确认复现 RED） product/);
  }else{
    assert.match(multi.stdout,/案例 1 #001 product/);
    assert.doesNotMatch(multi.stdout,/已确认复现/);
  }
  assert.equal(group.successfulJournalMedianMs,JSON.parse(await read(home,'timing.json')).totalMs);
  assert.equal(JSON.parse(await read(dir,'analysis/coverage.json'))[0].coverage.missing,0);
  assert.equal(JSON.parse(await read(dir,'analysis/failures.json'))[0].failures[0].domain,'product');
}
async function publish(dir,home) {
  const review=join(dir,'review.md');
  await writeFile(review,'Verify the reported issue');
  const result=invoke(dir,['write-check-result','--dir',home,'--review-file',review]);
  assert.equal(result.exit,0,JSON.stringify(result));
  return JSON.parse(await read(dir,'check-result.json'));
}
async function prep(dir,skill='tap-check',options=[]){
  const home=join(dir,'feedback');const plan=join(dir,'plan.json');await writeFile(plan,'{"version":2,"packageName":"dev.example.app","steps":[{"action":"expect","target":{"text":"Done"}}]}\n');
  assert.equal(invoke(dir,['start','--dir',home,'--skill',skill,'--task','Verify form submit',...options]).exit,0);
  const impact=join(dir,'impact-plan.json');
  await writeFile(impact,JSON.stringify({version:1,changeIntent:'Verify form submit',target:{id:'form-submit',expected:'Done element visible'},scenarios:[],existingTests:[],risks:[]}));
  assert.equal(invoke(dir,['impact','--dir',home,'--file',impact]).exit,0);
  const reviewPath=join(dir,'oracle-review.json');await writeFile(reviewPath,JSON.stringify({version:1,expectations:[{id:'new-behavior',scope:'target',when:'Submit form',then:'Done is visible',confidence:'supported',sources:[{kind:'requirement',ref:'user task: form submit'}]}],uncertainties:[]}));
  assert.equal(invoke(dir,['oracle','--dir',home,'--file',reviewPath]).exit,0);
  await mkdir(join(dir,'src/main'),{recursive:true});await writeFile(join(dir,'src/main/UnrelatedFeature.kt'),'class UnrelatedFeature {}');
  assert.equal(invoke(dir,['discover','--dir',home,'--project',dir,'--source','src/main/UnrelatedFeature.kt']).exit,0);
  for(const gate of ['existing-tests','regression'])assert.equal(invoke(dir,['gate','--dir',home,'--gate',gate,'--status','NOT_APPLICABLE','--summary','No affected related tests/scenarios discovered in this synthetic fixture','--evidence',gate==='existing-tests'?'tests/discovery.json':'impact/plan.json']).exit,0);
  return {home,plan,impact};
}
function linkTarget(dir,home,id,file='evidence/field-result.json',strength='direct') {
  return invoke(dir,['event','--dir',home,'--type','assertion-evaluated','--expectation','new-behavior','--attempt',id,
    '--evidence',`attempts/${id}/${file}`,'--status','passed','--strength',strength,'--summary','Observed target']);
}
function targetGate(dir,home,id, evidence='') {
  const file=evidence||`attempts/${id}/attempt.json`;
  return invoke(dir,['gate','--dir',home,'--gate','target','--status','PASS','--attempt',id,'--evidence',file,'--summary','Target behavior verified']);
}
test('Skill A: failed attempt survives automatic self-repair and final PASS, ZIP is generated',async()=>context(async dir=>{
  const {home,plan}=await prep(dir);
  let r=invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'failed'});
  assert.equal(r.exit,1);assert.equal(r.attempt,'001');
  r=invoke(dir,['event','--dir',home,'--type','diagnosis','--summary','Wrong expected UI state']);assert.equal(r.exit,0);
  r=invoke(dir,['event','--dir',home,'--type','code-change','--summary','Fixed app state transition']);assert.equal(r.exit,0);
  r=invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'passed'});
  assert.equal(r.exit,0);assert.equal(r.attempt,'002');
  assert.equal(targetGate(dir,home,'002').exit,0);
  assert.equal(linkTarget(dir,home,'002').exit,0);
  r=invoke(dir,['finish','--dir',home,'--status','PASS','--summary','UI and logs verified']);assert.equal(r.exit,0);
  assert.match(await read(home,'summary.md'),/Intermediate failures: \*\*1\*\*/);
  assert.match(await read(home,'summary.md'),/Fixed app state transition/);
  assert.equal(JSON.parse(await read(home,'attempts/001/attempt.json')).failureDomain,'product');
  assert.match(await read(home,'attempts/002/attempt.json'),/"status": "passed"/);
  const zip=await readFile(join(home,'feedback.zip'));assert.equal(zip.readUInt32LE(0),0x04034b50);
  assert.ok(zip.includes(Buffer.from('attempts/001/attempt.json')));
  assert.ok(zip.includes(Buffer.from('attempts/002/attempt.json')));
  const result=await publish(dir,home);
  await checkAnalysis(dir,home);
  assert.equal(result.verdict,'passed');
  assert.equal(Object.hasOwn(result,'redReproduction'),false);
  assert.deepEqual(result.gates,[{name:'target',state:'passed'},{name:'existing_tests',state:'skipped'},{name:'regression',state:'skipped'}]);
}));
test('Skill B: FIXED verdict refuses unconfirmed RED or different plan; accepts frozen RED -> GREEN',async()=>context(async dir=>{
  const {home,plan}=await prep(dir,'tap-fix',['--device','sim-5554','--media','video']);
  const recording={FAKE_RECORDING:'1',ADB:join(root,'fixtures','fake-adb.mjs')};
  let r=invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{...recording,TAPHOUND_TEST_STATUS:'failed'});
  assert.equal(r.exit,1);
  r=invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{...recording,TAPHOUND_TEST_STATUS:'passed'});
  assert.equal(r.exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','Crash resolved']).code,'GATE_INCOMPLETE');
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--summary','Crash signature matches original report','--attempt','001','--evidence','attempts/001/evidence/field-result.json']).exit,0);
  assert.equal(targetGate(dir,home,'002').exit,0);
  assert.equal(linkTarget(dir,home,'002').exit,0);
  r=invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','Same frozen scenario now passes']);assert.equal(r.exit,0);
  assert.match(await read(home,'summary.md'),/Final verdict: \*\*FIXED\*\*/);

  const report=JSON.parse(await readFile(r.reportJson));
  assert.deepEqual(report.attempts.map(x=>[x.role,x.video.keep]),[['RED','red'],['GREEN','pass']]);
  for(const a of report.attempts)assert.equal((await readFile(new URL(a.video.url))).length,a.video.bytes);
  assert.doesNotMatch(await read(home,'zip-manifest.json'),/\.mp4|report\.html/);
  const result=await publish(dir,home);
  assert.deepEqual(JSON.parse(await read(home,'manifest.json')).final.evidenceSnapshot.reproduction,{red:'001',green:'002'});
  await checkAnalysis(dir,home);
  assert.equal(result.verdict,'fixed');
  assert.equal(result.redReproduction,true);
}));
test('a failed regression survives result export alongside a passing target',async()=>context(async dir=>{
  const {home,plan}=await prep(dir,'tap-fix');
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake]).exit,0);
  assert.equal(targetGate(dir,home,'001').exit,0);
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'failed'}).exit,1);
  assert.equal(invoke(dir,['gate','--dir',home,'--gate','regression','--status','FAIL','--attempt','002','--evidence','attempts/002/evidence/field-result.json','--summary','Related flow crashed']).exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','Target alone passed']).code,'GATE_INCOMPLETE');
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FAILED','--summary','Related flow crashed']).exit,0);
  const result=await publish(dir,home);
  assert.equal(result.verdict,'not_fixed');
  assert.deepEqual(result.gates,[{name:'target',state:'passed'},{name:'existing_tests',state:'skipped'},{name:'regression',state:'failed'}]);
  assert.equal(Object.hasOwn(result,'redReproduction'),false);
}));
test('cannot claim PASS on a missing-log INCONCLUSIVE; allow retaining summary',async()=>context(async dir=>{
  const {home,plan}=await prep(dir);
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'inconclusive'}).exit,4);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','PASS','--summary','It worked']).code,'GATE_INCOMPLETE');
  assert.equal(invoke(dir,['finish','--dir',home,'--status','INCONCLUSIVE','--summary','Log evidence absent']).exit,0);
  assert.match(await read(home,'summary.md'),/Log evidence absent/);
}));
test('exec records failed and passing unit tests; attach preserves additional evidence',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  let r=invoke(dir,['exec','--dir',home,'--label','unit-test','--',process.execPath,'-e','process.exit(1)']);assert.equal(r.exit,1);
  r=invoke(dir,['exec','--dir',home,'--label','unit-test','--',process.execPath,'-e','process.exit(0)']);assert.equal(r.exit,0);
  const file=join(dir,'debug.txt');await writeFile(file,'debug evidence');r=invoke(dir,['attach','--dir',home,'--file',file]);assert.equal(r.exit,0);
  assert.equal((await readdir(join(home,'attachments'))).length,1);
  assert.equal((await readdir(join(home,'attempts'))).length,2);
  assert.ok((await read(home,'timeline.jsonl')).includes('attachment'));
}));
test('FIXED refuses a changed plan and keeps the original immutable plan snapshot',async()=>context(async dir=>{
  const {home,plan}=await prep(dir,'tap-fix');
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'failed'}).exit,1);
  const original=await read(home,'attempts/001/plan.snapshot.json');
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--summary','Matched reported crash','--attempt','001','--evidence','attempts/001/evidence/field-result.json']).exit,0);
  await writeFile(plan,original.replace('Done','Success'));
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'passed'}).exit,0);
  assert.equal(targetGate(dir,home,'002').exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','Different test oracle']).code,'VERDICT_UNSUPPORTED');
  assert.equal(await read(home,'attempts/001/plan.snapshot.json'),original);
  assert.notEqual(await read(home,'attempts/002/plan.snapshot.json'),original);
}));
test('Git workspace edits between test attempts automatically leave a timeline marker',async()=>context(async dir=>{
  const git=(...args)=>spawnSync('git',args,{cwd:dir,encoding:'utf8'});
  assert.equal(git('init','-q').status,0);
  await writeFile(join(dir,'a.txt'),'one\n');
  assert.equal(git('add','a.txt').status,0);
  assert.equal(git('-c','user.name=Test','-c','user.email=t@example.invalid','commit','-qm','initial').status,0);
  const {home,plan}=await prep(dir);
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'failed'}).exit,1);
  await writeFile(join(dir,'a.txt'),'two\n');
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'passed'}).exit,0);
  assert.match(await read(home,'timeline.jsonl'),/workspace-changed-between-attempts/);
}));

test('script contents are snapshotted and changed test script cannot establish FIXED even with identical command',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const script=join(dir,'verify_repro.sh');
  await writeFile(script,'#!/usr/bin/env bash\necho "BUG_REPRODUCED: overlap"\nexit 1\n');
  const cmd=['exec','--dir',home,'--label','red','--','env','SERIAL=FAKE','bash',script];
  let r=invoke(dir,cmd);assert.equal(r.exit,1);
  const original=await read(home,'attempts/001/oracles/001-verify_repro.sh');
  assert.match(original,/BUG_REPRODUCED/);
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--attempt','001','--evidence','attempts/001/stdout.txt','--summary','Observed overlap bounds']).exit,0);
  await writeFile(script,'#!/usr/bin/env bash\necho "PASS: banner hidden"\nexit 0\n');
  r=invoke(dir,['exec','--dir',home,'--label','green','--','env','SERIAL=FAKE','bash',script]);assert.equal(r.exit,0);
  const red=JSON.parse(await read(home,'attempts/001/attempt.json'));
  const green=JSON.parse(await read(home,'attempts/002/attempt.json'));
  assert.equal(red.commandSha256,green.commandSha256);
  assert.notEqual(red.oracleSha256,green.oracleSha256);
  assert.notEqual(original,await read(home,'attempts/002/oracles/001-verify_repro.sh'));
  assert.equal(targetGate(dir,home,'002').exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','Should refuse test changes']).code,'VERDICT_UNSUPPORTED');
}));

test('matching frozen shell script and trace-backed reproduction can finish FIXED',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const script=join(dir,'verify_repro.sh');
  // The script only changes the tested condition via the environment; oracle stays frozen.
  await writeFile(script,'#!/usr/bin/env bash\nif [ "$FIXED" = "1" ]; then echo "PASS"; exit 0; else echo "ERROR actual=overlap"; exit 1; fi\n');
  const args=['exec','--dir',home,'--label','repro','--','bash',script];
  assert.equal(invoke(dir,args,{FIXED:'0'}).exit,1);
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--attempt','001','--evidence','attempts/001/stdout.txt','--summary','Confirmed overlap in RED']).exit,0);
  assert.equal(invoke(dir,args,{FIXED:'1'}).exit,0);
  assert.equal(targetGate(dir,home,'002').exit,0);
  assert.equal(linkTarget(dir,home,'002','stdout.txt').exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','Same test now green']).exit,0);
  const identity=JSON.parse(await read(home,'attempts/002/apk-identity.json'));
  assert.equal(identity.agreement,'unverified');
}));

test('launch errors cannot be declared a reproduction',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  assert.equal(invoke(dir,['exec','--dir',home,'--','file-that-does-not-exist-abcdef']).exit,1);
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--attempt','001','--evidence','attempts/001/stdout.txt','--summary','Incorrect claim']).code,'INVALID_REPRO');
  const row=JSON.parse(await read(home,'attempts/001/attempt.json'));
  assert.equal(row.classification,'INFRA_ERROR');
}));

test('extra oracle file tracks test source when invoking a wrapper command',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const testFile=join(dir,'app','src','test','ImportantCase.kt');await mkdir(dirname(testFile),{recursive:true});await writeFile(testFile,'assertEquals(1, actual)');
  const cmd=['exec','--dir',home,'--oracle-file',testFile,'--',process.execPath,'-e','process.exit(0)'];
  assert.equal(invoke(dir,cmd).exit,0);
  const doc=JSON.parse(await read(home,'attempts/001/oracle-manifest.json'));
  assert.equal(doc.files.length,1);assert.equal(doc.files[0].available,true);
  assert.equal(await read(home,'attempts/001/'+doc.files[0].snapshot),'assertEquals(1, actual)');
}));

test('run uses frozen copied plan, not a plan that may be rewritten while executing',async()=>context(async dir=>{
  const {home,plan}=await prep(dir,'tap-check');
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake]).exit,0);
  const row=JSON.parse(await read(home,'attempts/001/attempt.json'));
  assert.equal(row.command[3],join(home,'attempts','001','plan.snapshot.json'));
}));

test('exec device sidecar preserves before/after screenshot hierarchy Logcat and APK identity',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const apk=join(dir,'app-debug.apk');await writeFile(apk,'FAKE APK BYTES');
  const checksum=createHash('sha256').update('FAKE APK BYTES').digest('hex');
  const fakeAdb=join(root,'fixtures','fake-feedback-adb.mjs');
  const script=join(dir,'verify.sh');await writeFile(script,'#!/usr/bin/env bash\necho "PASS: expected UI state"\n');
  const r=invoke(dir,['exec','--dir',home,'--device','FAKE123','--package','dev.example.app','--apk',apk,'--backend','adb','--','bash',script],{ADB:fakeAdb,FAKE_INSTALLED_SHA:checksum});
  assert.equal(r.exit,0);
  const capture=JSON.parse(await read(home,'attempts/001/evidence/capture-manifest.json'));
  assert.equal(capture.before.status,'complete');assert.equal(capture.after.status,'complete');
  for(const phase of ['before','after'])assert.match(await read(home,'attempts/001/evidence/'+capture[phase].windows),/UrgentDialog.*2038/);
  assert.equal(capture.logcat.status,'captured');
  assert.equal(capture.logcat.truncated,false);
  assert.doesNotMatch(await read(home,'attempts/001/evidence/logcat.txt'),/old backlog/);
  assert.match(await read(home,'attempts/001/evidence/logcat.txt'),/Wrapped\/Log/);
  const device=JSON.parse(await read(home,'attempts/001/apk-identity.json'));
  assert.equal(device.agreement,'matched');assert.equal(device.installed.versionCode,'42');
  const attempt=JSON.parse(await read(home,'attempts/001/attempt.json'));
  assert.equal(attempt.deviceEvidence,'complete');assert.equal(attempt.apkAgreement,'matched');
}));

test('APK preflight blocks a stale install and verifies the digest after optional reinstall',async()=>context(async dir=>{
  const {home}=await prep(dir);
  const apk=join(dir,'app-debug.apk');
  await writeFile(apk,'rebuilt APK');
  const script=join(dir,'verify.sh');
  await writeFile(script,'echo ran >> ran.txt');
  const args=['exec','--dir',home,'--device','FAKE123','--package','dev.example.app','--apk',apk];
  const command=['--','bash',script];
  const env={ADB:join(root,'fixtures','fake-feedback-adb.mjs'),FAKE_APK_STATE:join(dir,'installed.sha256')};
  const first=invoke(dir,[...args,...command],env);
  assert.equal(first.exit,4);
  assert.equal(first.failure.code,'APK_IDENTITY_REQUIRED');
  await assert.rejects(read(dir,'ran.txt'),{code:'ENOENT'});
  await assert.rejects(readFile(env.FAKE_APK_STATE),{code:'ENOENT'});
  assert.equal(targetGate(dir,home,first.attempt).code,'GATE_ATTEMPT_FAILED');

  assert.equal(invoke(dir,[...args,'--reinstall-if-needed',...command],{...env,FAKE_BAD_INSTALL:'1'}).exit,4);
  await assert.rejects(read(dir,'ran.txt'),{code:'ENOENT'});
  const repaired=invoke(dir,[...args,'--reinstall-if-needed',...command],env);
  assert.equal(repaired.exit,0);
  assert.equal(await read(dir,'ran.txt'),'ran\n');
  const before=JSON.parse(await read(home,'attempts/003/apk-before-install.json'));
  const after=JSON.parse(await read(home,'attempts/003/apk-identity.json'));
  assert.equal(before.agreement,'mismatched');
  assert.equal(after.agreement,'matched');

  // A second install would deliberately break the match.
  assert.equal(invoke(dir,[...args,'--reinstall-if-needed',...command],{...env,FAKE_BAD_INSTALL:'1'}).exit,0);
  await writeFile(apk,'next rebuild');
  assert.equal(invoke(dir,[...args,'--phase','install',...command],env).exit,0);
}));

test('unverified device digest blocks the frozen plan without attempting an install',async()=>context(async dir=>{
  const {home,plan}=await prep(dir);
  const apk=join(dir,'app.apk');
  const state=join(dir,'installed.sha256');
  await writeFile(apk,'APK');
  const args=['run','--dir',home,'--device','FAKE123','--plan',plan,'--runner',fake,'--reinstall-if-needed'];
  const env={ADB:join(root,'fixtures','fake-feedback-adb.mjs'),FAKE_INSTALLED_SHA:'unreadable',FAKE_APK_STATE:state};
  assert.equal(invoke(dir,args,env).code,'USAGE');
  const result=invoke(dir,[...args,'--apk',apk],env);
  assert.equal(result.exit,4);
  assert.equal(result.failure.code,'APK_IDENTITY_REQUIRED');
  await assert.rejects(readFile(state),{code:'ENOENT'});
  await assert.rejects(read(home,'attempts/001/evidence/field-result.json'),{code:'ENOENT'});
}));

test('required Logcat rejects both an empty window and an overflowing current window',async()=>context(async dir=>{
  const {home}=await prep(dir);
  const args=['exec','--dir',home,'--device','FAKE123','--package','dev.example.app','--require-logcat','--',process.execPath,'-e','setTimeout(()=>{},200)'];
  const env={ADB:join(root,'fixtures','fake-feedback-adb.mjs')};
  assert.equal(invoke(dir,args,{...env,FAKE_LOG_EMPTY:'1'}).exit,4);
  assert.equal(invoke(dir,args,{...env,FAKE_LOG_FLOOD:'1'}).exit,4);
  const meta=JSON.parse(await read(home,'attempts/002/evidence/logcat-meta.json'));
  assert.equal(meta.bytes,8*1024*1024);
  assert.equal(meta.truncated,true);
}));

test('test-oracle mutation during one attempt is recorded and cannot be used to claim FIXED',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const script=join(dir,'oracle.sh');
  await writeFile(script,'#!/bin/bash\nif [ "$FIXED" = "1" ]; then echo "PASS"; else echo "BUG"; exit 1; fi\n');
  const cmd=['exec','--dir',home,'--','bash',script];
  assert.equal(invoke(dir,cmd,{FIXED:'0'}).exit,1);
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--summary','Verified reported failure','--attempt','001','--evidence','attempts/001/stdout.txt']).exit,0);
  // Same script bytes at start, but the test rewrites itself during the GREEN run.
  await writeFile(script,'#!/bin/bash\nif [ "$FIXED" = "1" ]; then echo "PASS"; else echo "BUG"; exit 1; fi\n');
  const mutate=join(dir,'mutate.mjs');
  await writeFile(mutate,`import {writeFileSync} from 'node:fs';\nwriteFileSync(${JSON.stringify(script)},'CHANGED');\n`);
  // Use a command with the same oracle file explicitly but execute a mutation via inline Node.
  const cmdMut=['exec','--dir',home,'--oracle-file',script,'--',process.execPath,'-e',`require('fs').writeFileSync(${JSON.stringify(script)},'CHANGED')`];
  assert.equal(invoke(dir,cmdMut).exit,0);
  const attempt=JSON.parse(await read(home,'attempts/002/attempt.json'));
  assert.equal(attempt.oracleChangedDuringRun,true);
}));

test('Gradle wrapper alone is insufficient; FIXED needs the test source as explicit oracle',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const gradlew=join(dir,'gradlew');
  await writeFile(gradlew,'#!/bin/bash\n[ "$FIXED" = "1" ] && exit 0 || exit 1\n');
  const cmd=['exec','--dir',home,'--','bash',gradlew,'test'];
  assert.equal(invoke(dir,cmd,{FIXED:'0'}).exit,1);
  assert.equal(invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--summary','Unit test failed for reported behavior','--attempt','001','--evidence','attempts/001/attempt.json']).exit,0);
  assert.equal(invoke(dir,cmd,{FIXED:'1'}).exit,0);
  assert.equal(targetGate(dir,home,'002').exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','FIXED','--summary','No actual test code snapshot']).code,'VERDICT_UNSUPPORTED');
}));

test('oracle changes after successful target gate invalidate old PASS even if device command stays green',async()=>context(async dir=>{
  const {home,plan}=await prep(dir);
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'passed'}).exit,0);
  assert.equal(targetGate(dir,home,'001').exit,0);
  const next=join(dir,'new-review.json');
  await writeFile(next,JSON.stringify({version:1,expectations:[{id:'new-behavior',scope:'target',when:'Submit form',then:'Different result',confidence:'supported',sources:[{kind:'requirement',ref:'updated task note'}]}],uncertainties:[]}));
  assert.equal(invoke(dir,['oracle','--dir',home,'--file',next]).exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','PASS','--summary','Old gate']).code,'STALE_ORACLE');
  assert.equal(targetGate(dir,home,'001').code,'STALE_ORACLE');
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake]).status,'passed');
  assert.equal(targetGate(dir,home,'002').status,'PASS');
}));


test('uncertain target requirement prevents a false PASS Gate without prompting the user',async()=>context(async dir=>{
  const {home,plan}=await prep(dir);
  const reviewed=join(dir,'uncertain-oracle.json');
  await writeFile(reviewed,JSON.stringify({version:1,expectations:[{id:'new-behavior',scope:'target',when:'Submit form',then:'Unclear result',confidence:'uncertain',sources:[{kind:'requirement',ref:'ambiguous task wording'}]}],uncertainties:[{id:'missing-product-rule',reason:'Cannot tell whether form auto-submits',blocking:true}]}));
  assert.equal(invoke(dir,['oracle','--dir',home,'--file',reviewed]).exit,0);
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'passed'}).exit,0);
  const g=targetGate(dir,home,'001');assert.equal(g.code,'ORACLE_UNRESOLVED');
  assert.equal(invoke(dir,['finish','--dir',home,'--status','INCONCLUSIVE','--summary','Continue independent tests, product behavior unclear']).exit,0);
}));

test('finished case is byte-for-byte read-only across every mutation and status inspection',async()=>context(async dir=>{
  const {home,plan,impact}=await prep(dir);
  assert.equal(invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:'passed'}).exit,0);
  assert.equal(targetGate(dir,home,'001').exit,0);
  assert.equal(linkTarget(dir,home,'001').exit,0);
  assert.equal(invoke(dir,['finish','--dir',home,'--status','PASS','--summary','All recorded gates passed']).exit,0);
  const manifest=JSON.parse(await read(home,'manifest.json'));
  assert.equal(manifest.final.evidenceSnapshot.oracleSha256,(JSON.parse(await read(home,'oracle/current.json'))).sha256);
  assert.equal(manifest.final.evidenceSnapshot.gates.target.status,'PASS');
  const files=['manifest.json','timeline.jsonl','summary.md','index.json','feedback.zip','oracle/current.json','oracle/plan.json','impact/current.json','impact/plan.json','gates/target.json'];
  const before=await Promise.all(files.map(f=>readFile(join(home,f))));
  const note=join(dir,'new-note.txt');await writeFile(note,'should never be attached');
  const attemptsBefore=(await readdir(join(home,'attempts'))).length;
  const calls=[
    ['impact','--dir',home,'--file',impact],
    ['oracle','--dir',home,'--file',join(dir,'oracle-review.json')],
    ['event','--dir',home,'--type','risk','--summary','Later risk'],
    ['attach','--dir',home,'--file',note],
    ['discover','--dir',home,'--project',dir,'--source','src/main/UnrelatedFeature.kt'],
    ['gate','--dir',home,'--gate','target','--status','PASS','--attempt','001','--evidence','attempts/001/attempt.json','--summary','Later gate'],
    ['run','--dir',home,'--plan',plan,'--runner',fake],
    ['exec','--dir',home,'--',process.execPath,'-e','process.exit(0)'],
    ['finish','--dir',home,'--status','FAIL','--summary','Rewrite verdict']
  ];
  for(const args of calls){
    const response=invoke(dir,args);
    assert.equal(response.code,'ALREADY_FINISHED',JSON.stringify({args,response}));
  }
  assert.equal(invoke(dir,['status','--dir',home]).exit,0);
  assert.equal((await readdir(join(home,'attempts'))).length,attemptsBefore);
  for(let i=0;i<files.length;i++)assert.deepEqual(await readFile(join(home,files[i])),before[i],files[i]);
  assert.equal((await readdir(join(home,'attachments'))).length,0);
}));

test('known build/assertion failures and undetermined failures have distinct evidence categories',async()=>context(async dir=>{
  const {home}=await prep(dir);
  const cases=[
    ['process.stderr.write("FAILURE: Build failed with an exception");process.exit(1)','BUILD_ERROR','build'],
    ['process.stdout.write("[failed] button missing");process.exit(1)','ASSERTION_FAILURE','test-assertion'],
    ['process.stderr.write("ModuleNotFoundError: missing module");process.exit(1)','SCRIPT_ERROR','test-script'],
    ['process.stderr.write("adb: device offline");process.exit(1)','ENVIRONMENT_ERROR','environment'],
    ['process.stdout.write(JSON.stringify({type:"AssertionError"}));process.exit(1)','ASSERTION_FAILURE','test-assertion'],
    ['process.exit(2)','UNDETERMINED_FAILURE','undetermined']
  ];
  for(const [script,expected,domain] of cases){
    const r=invoke(dir,['exec','--dir',home,'--',process.execPath,'-e',script]);
    assert.equal(r.exit,1);
    const attempt=JSON.parse(await read(home,`attempts/${r.attempt}/attempt.json`));
    assert.equal(attempt.classification,expected);
    assert.equal(attempt.failureDomain,domain);
    assert.ok(attempt.classificationBasis);
  }
  const timeline=await read(home,'timeline.jsonl');
  assert.match(timeline,/verification-gap/);
  assert.match(await read(home,'summary.md'),/UNDETERMINED_FAILURE/);
}));

test('impact risks create reviewable timeline records and summary scope',async()=>context(async dir=>{
  const {home,impact}=await prep(dir);
  const plan=JSON.parse(await readFile(impact,'utf8'));
  plan.risks=[{id:'single-chat-no-data',severity:'medium',reason:'Single chat had no historical messages',blocking:false}];
  await writeFile(impact,JSON.stringify(plan));
  assert.equal(invoke(dir,['impact','--dir',home,'--file',impact]).exit,0);
  const eventRows=(await read(home,'timeline.jsonl')).trim().split(String.fromCharCode(10)).map(s=>JSON.parse(s));
  assert.ok(eventRows.some(e=>e.type==='risk'&&e.riskId==='single-chat-no-data'&&e.blocking===false));
  assert.match(await read(home,'summary.md'),/Single chat had no historical messages/);
}));

test('local APK binding cannot be downgraded by omitting --apk',async()=>context(async dir=>{
  const {home}=await prep(dir,'tap-check');
  const fakeAdb=join(root,'fixtures','fake-feedback-adb.mjs');
  const apk=join(dir,'app-debug.apk');await writeFile(apk,'FAKE APK BYTES');
  const args=['exec','--dir',home,'--device','FAKE123','--package','dev.example.app'];
  const cmd=['--',process.execPath,'-e',''];
  const checksum=createHash('sha256').update('FAKE APK BYTES').digest('hex');
  assert.equal(invoke(dir,[...args,'--apk',apk,...cmd],{ADB:fakeAdb,FAKE_INSTALLED_SHA:checksum}).exit,0);
  await writeFile(apk,'REBUILT APK');
  assert.equal(invoke(dir,[...args,...cmd],{ADB:fakeAdb,FAKE_INSTALLED_SHA:checksum}).exit,4);
  const identity=JSON.parse(await read(home,'attempts/002/apk-identity.json'));
  assert.equal(identity.apk.path,apk);
  assert.equal(identity.agreement,'mismatched');
  assert.equal(targetGate(dir,home,'002').code,'GATE_ATTEMPT_FAILED');
}));

test('preparation and build-tool failures cannot establish an acceptance or RED',()=>context(async dir=>{
  const {home}=await prep(dir,'tap-fix');
  const exec=(...args)=>invoke(dir,['exec','--dir',home,...args]);
  const claim=id=>invoke(dir,['event','--dir',home,'--type','reproduction-confirmed','--attempt',id,
    '--summary','build only','--evidence','attempts/'+id+'/stderr.txt']);
  for(const phase of ['build','install']){
    const failed=exec('--phase',phase,'--',process.execPath,'-e','console.error("preparation failed");process.exit(1)');
    assert.equal(claim(failed.attempt).code,'INVALID_REPRO');
    const green=exec('--phase',phase,'--',process.execPath,'-v');
    assert.equal(targetGate(dir,home,green.attempt).code,'SETUP_NOT_VERIFICATION');
  }
  const build=exec('--',process.execPath,'-e','console.error("FAILURE: Build failed with an exception");process.exit(1)');
  assert.equal(claim(build.attempt).code,'INVALID_REPRO');
  const testFailure=exec('--',process.execPath,'-e','console.error("FAILURE: Build failed with an exception\\nThere were failing tests");process.exit(1)');
  assert.equal(claim(testFailure.attempt).status,'recorded');
}));

test('exec preserves inner separators, empty arguments and host tool flags',()=>context(async dir=>{
  const {home}=await prep(dir);
  const args=['test','--','--filter','inbox','','-s','stacktrace'];
  const run=invoke(dir,['exec','--dir',home,'--',process.execPath,'-e','console.log(JSON.stringify(process.argv.slice(1)))',...args]);
  assert.equal(run.status,'passed');
  assert.deepEqual(JSON.parse(await read(home,'attempts/001/stdout.txt')),args);
  const metrics=JSON.parse(await read(home,'metrics.json'));
  assert.ok(metrics.timingsMs.command>0);
  assert.ok(metrics.timingsMs.git>=0);
}));

test('required exec crash evidence needs both process state and a readable crash buffer',()=>context(async dir=>{
  const {home}=await prep(dir);
  const args=['exec','--dir',home,'--device','FAKE123','--package','dev.taphound.demo','--require-crash-check','--',process.execPath,'-v'];
  const env={ADB:join(root,'fixtures','fake-adb.mjs')};
  for(const extra of [{FAKE_CRASH_DENIED:'1'},{FAKE_PID_STATE:'offline'}]){
    const result=invoke(dir,args,{...env,...extra});
    assert.equal(result.exit,4);
    assert.equal(result.failure.code,'CRASH_CHECK_UNAVAILABLE');
  }
  assert.equal(invoke(dir,args,env).status,'passed');
}));

test('a proxy, a failed attempt and tampered evidence cannot close a case',()=>context(async dir=>{
  const {home,plan}=await prep(dir);
  for(const status of ['failed','passed']){
    invoke(dir,['run','--dir',home,'--plan',plan,'--runner',fake],{TAPHOUND_TEST_STATUS:status});
  }
  assert.equal(targetGate(dir,home,'002').exit,0);
  const finish=()=>invoke(dir,['finish','--dir',home,'--status','PASS','--summary','Done']);
  assert.equal(linkTarget(dir,home,'001').exit,0);
  assert.equal(finish().code,'ASSERTION_COVERAGE_MISSING');
  assert.equal(linkTarget(dir,home,'002','evidence/field-result.json','proxy').exit,0);
  assert.equal(finish().code,'ASSERTION_COVERAGE_MISSING');
  assert.equal(linkTarget(dir,home,'002').exit,0);
  await writeFile(join(home,'attempts/002/evidence/field-result.json'),'{}');
  assert.equal(finish().code,'ASSERTION_EVIDENCE_CHANGED');
  assert.equal(JSON.parse(await read(home,'manifest.json')).final,undefined);
}));

test('interrupted exec keeps live output and allows notes only for allocated attempts',()=>context(async dir=>{
  const {home}=await prep(dir);
  const run=spawnSync(process.execPath,[feedback,'exec','--dir',home,'--',process.execPath,'-e',`
    const fs=require('node:fs'),file=process.env.TAPHOUND_EVIDENCE_DIR+'/../stdout.txt';
    console.log('step one');
    const timer=setInterval(()=>{
      if(fs.readFileSync(file,'utf8').includes('step one')){
        clearInterval(timer);
        process.kill(process.ppid,'SIGKILL');
      }
    },20);
    setTimeout(()=>process.exit(1),4000).unref();`],{cwd:dir,timeout:10000});
  assert.equal(run.signal,'SIGKILL');
  assert.match(await read(home,'attempts/001/stdout.txt'),/step one/);
  const note=['event','--dir',home,'--type','note','--summary','host timeout','--attempt'];
  assert.equal(invoke(dir,[...note,'001']).exit,0);
  assert.notEqual(invoke(dir,[...note,'002']).exit,0);
  await assert.rejects(read(home,'attempts/001/attempt.json'),{code:'ENOENT'});
  assert.equal(invoke(dir,['finish','--dir',home,'--status','INCONCLUSIVE','--summary','Interrupted']).exit,0);
  const cli=join(root,'../../scripts/analyze-feedback.mjs');
  const focus=spawnSync(process.execPath,[cli,'--share','--attempt','001',join(home,'feedback.zip')],{cwd:dir,encoding:'utf8'});
  assert.equal(focus.status,0,focus.stderr);
  assert.match(focus.stdout,/尝试 #001 · interrupted/);
  assert.match(focus.stdout,/本次尝试缺少完整计时/);
  assert.doesNotMatch(focus.stdout,/step one|host timeout/);
}));

test('setup targets only the bound device and explicitly requested processes',()=>context(async dir=>{
  const adb=join(dir,'adb');
  const trace=join(dir,'trace');
  await writeFile(adb,`#!/bin/sh
echo "$@" >> "$TRACE"
case "$4" in
  ps) printf '429 mobilecli.DeviceServer\\n430 mobilecli.DeviceServer\\n431 app_process / com.mobilecli.DeviceServer\\n432 echo mobilecli.DeviceServer\\n';;
  cat) case "$5" in
    /proc/429/*) echo 'No such file or directory' >&2; exit 1;;
    /proc/430/*|/proc/431/*) printf 'app_process\\0/\\0com.mobilecli.DeviceServer\\0';;
    *) printf 'echo\\0mobilecli.DeviceServer\\0';;
  esac;;
  kill) if [ "$6" = 430 ]; then echo 'No such process' >&2; exit 1; fi;;
  dumpsys) echo 'Window #0 Window{abc Home}';;
esac`,{mode:0o700});
  const reset=(...args)=>spawnSync(process.execPath,[join(dirname(feedback),'reset-device-state.mjs'),...args],
    {encoding:'utf8',env:{...process.env,ADB:adb,TRACE:trace,TAPHOUND_DEVICE_SERIAL:'D'}});
  assert.equal(reset('--device','other').status,1);
  assert.equal(reset('--device','D').status,0);
  assert.doesNotMatch(await readFile(trace,'utf8'),/kill|force-stop|other/);
  const result=reset('--device','D','--stop-device-server','--overlay-package','dev.example');
  assert.equal(result.status,0,result.stdout);
  const log=await readFile(trace,'utf8');
  assert.match(log,/-s D shell kill -TERM 430/);
  assert.match(log,/-s D shell kill -TERM 431/);
  assert.doesNotMatch(log,/kill -TERM 432/);
  assert.match(log,/-s D shell am force-stop dev.example/);
}));
