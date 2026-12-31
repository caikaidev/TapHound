import './fixtures/history-home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {writeArchive} from '../taphound-flash/scripts/archive-writer.mjs';
import {evidenceStatus,selectForArchive} from '../taphound-flash/scripts/feedback-pack-policy.mjs';

const cli=join(import.meta.dirname,'../../scripts/analyze-feedback.mjs');
const journal=join(import.meta.dirname,'../taphound-flash/scripts/feedback.mjs');
async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'field-analysis-'));
  t.after(()=>rm(cwd,{force:true,recursive:true}));
  function invoke(...args){
    return spawnSync(process.execPath,args,{cwd,encoding:'utf8',timeout:12000});
  }
  function run(dir,cmd,...args){
    const r=invoke(journal,cmd,'--dir',dir,...args);
    assert.equal(r.status,0,r.stderr+r.stdout);
  }
  function start(dir){
    run(dir,'start','--skill','tap-check','--task','PRIVATE_TASK','--device','PRIVATE_DEVICE');
  }
  const finish=dir=>run(dir,'finish','--status','INCONCLUSIVE','--summary','PRIVATE_SUMMARY');
  const analyze=(...args)=>invoke(cli,...args);
  return {cwd,run,start,finish,analyze};
}

test('offline comparison keeps failed cases, excludes them from success medians and omits private data',async t=>{
  const {cwd,run,start,finish,analyze}=await fixture(t);
  for(const dir of ['first','second']){
    start(dir);
    run(dir,'exec','--phase','build','--label','PRIVATE_LABEL','--',process.execPath,'-e','console.log("PRIVATE_OUTPUT")');
    finish(dir);
  }
  const files=['first/feedback.zip','second/feedback.zip'];
  const result=analyze(...files);
  assert.equal(result.status,0,result.stderr);
  const group=JSON.parse(result.stdout).groups[0];
  assert.equal(group.cases,2);
  assert.equal(group.successfulJournalMedianMs,null);
  assert.equal(group.meanReadMs,null);
  const dir=join(cwd,'analysis');
  assert.deepEqual((await readdir(dir)).sort(),['analysis.json','backend.json','coverage.json','failures.json','report.md','share.md','timing.json']);
  const share=analyze('--share',...files);
  assert.equal(share.status,0,share.stderr);
  assert.equal(share.stdout,await readFile(join(dir,'share.md'),'utf8'));
  assert.match(share.stdout,/成功 0\/2，成功耗时中位数 未测/);
  assert.ok(share.stdout.includes('全部耗时中位数 '+group.allJournalMedianMs+' ms'));
  for(const name of await readdir(dir)){
    const content=await readFile(join(dir,name),'utf8');
    assert.doesNotMatch(content,/PRIVATE_|console\.log|node_modules/);
    assert.ok(!content.includes(cwd));
  }
  const receipt='first/export-metrics.json';
  assert.notEqual(analyze('--out','wrong','--receipt',receipt,files[1]).status,0);
  assert.equal(analyze('--out','bound','--receipt',receipt,files[0]).status,0);
  assert.equal(JSON.parse(await readFile(join(cwd,'bound/analysis.json'))).cases[0].exportMs,
    JSON.parse(await readFile(join(cwd,receipt))).packagingDurationMs);
  assert.notEqual(analyze(...files).status,0);
  assert.notEqual(analyze('--out','dup',files[0],files[0]).status,0);
  await assert.rejects(readdir(join(cwd,'dup')),{code:'ENOENT'});
});

test('offline analysis refuses open, corrupt and internally inconsistent feedback',async t=>{
  const {cwd,start,finish,analyze}=await fixture(t);
  start('case');
  assert.notEqual(analyze('case/feedback.zip').status,0);
  finish('case');
  const dir=join(cwd,'case');
  const original=await readFile(join(dir,'feedback.zip'));
  original[30+original.readUInt16LE(26)]^=1;
  await writeFile(join(cwd,'bad.zip'),original);
  assert.notEqual(analyze('bad.zip').status,0);
  const files=JSON.parse(await readFile(join(dir,'zip-manifest.json'))).included;
  const repack=async()=>{
    await writeArchive(join(cwd,'changed.zip'),[...files,'zip-manifest.json','zip-omissions.txt'],name=>join(dir,name));
    return analyze('changed.zip');
  };
  await writeFile(join(dir,'timing.json'),'{}');
  assert.match((await repack()).stderr,/timing/);
  await writeFile(join(dir,'timeline.jsonl'),'{}\n');
  assert.match((await repack()).stderr,/journal/);
  await assert.rejects(readdir(join(cwd,'analysis')),{code:'ENOENT'});
});

test('budget omissions mark missing step diagnostics separately from verdict evidence',()=>{
  const entries=['attempt.json','evidence/screenshot.png','evidence/ui-steps.jsonl'].map((name,i)=>({
    path:'attempts/001/'+name,size:[10,85,15][i]
  }));
  const selection=selectForArchive(entries,{mode:'review',maxFile:100,maxTotal:100,requiredPaths:[entries[1].path]});
  assert.deepEqual(selection.criticalOmitted,[]);
  const result=evidenceStatus([{name:'001',ui:{backend:'adb',steps:1},timingsMs:{uiPreflight:21,deviceCapture:160}}],selection,{unmeasured:[]});
  assert.equal(result.performanceEvidenceStatus,'partial');
  assert.equal(result.diagnosticEvidenceStatus,'partial');
  assert.deepEqual(result.missingSteps,['001']);
});

async function sealedCase(t){
  const {cwd,start,finish,analyze}=await fixture(t);
  start('case');
  finish('case');
  const dir=join(cwd,'case');
  const load=async name=>JSON.parse(await readFile(join(dir,name)));
  const save=(name,value)=>writeFile(join(dir,name),JSON.stringify(value));
  const pack=await load('zip-manifest.json');
  async function repack(out){
    await save('zip-manifest.json',pack);
    await writeArchive(join(cwd,'modified.zip'),[...pack.included,'zip-manifest.json','zip-omissions.txt'],name=>join(dir,name));
    return analyze('--out',out,'modified.zip');
  }
  return {load,save,pack,repack};
}

test('timing is mandatory from revision 3.26 onward even if removed from the file list',async t=>{
  const {load,save,pack,repack}=await sealedCase(t);
  const runtime=await load('runtime-context.json');
  await save('runtime-context.json',{...runtime,feedbackRevision:'3.27'});
  const previous=pack.performanceEvidenceStatus;
  delete pack.performanceEvidenceStatus;
  assert.match((await repack('missing-retention')).stderr,/retention/);
  pack.performanceEvidenceStatus=previous;
  pack.included=pack.included.filter(p=>p!=='timing.json');
  for(const revision of ['3.24','3.25','3.26','3.27','3.100','4.0']){
    await save('runtime-context.json',{...runtime,feedbackRevision:revision});
    const result=await repack(revision);
    if(['3.24','3.25'].includes(revision))assert.equal(result.status,0,result.stderr);
    else{
      assert.equal(result.status,1,revision);
      assert.match(result.stderr,/timing/i);
    }
  }
});

test('invalid snapshot, gates or reproduction produce controlled evidence errors',async t=>{
  const {load,save,repack}=await sealedCase(t);
  const manifest=await load('manifest.json'),index=await load('index.json');
  const snapshot=manifest.final.evidenceSnapshot;
  for(const [name,value] of Object.entries({snapshot:null,gates:{...snapshot,gates:null},reproduction:{...snapshot,reproduction:null}})){
    const final={...manifest.final,evidenceSnapshot:value};
    await save('manifest.json',{...manifest,final});
    await save('index.json',{...index,final});
    const result=await repack(name);
    assert.equal(result.status,1);
    assert.match(result.stderr,/evidence snapshot|gate snapshot|reproduction/i);
    assert.doesNotMatch(result.stderr,/Cannot read|Cannot destructure|TypeError/);
  }
});

test('launch failures skip only preflight timing, never the capture check',()=>{
  const run={name:'001',deviceEvidence:'runner-managed',failure:{code:'APP_NOT_INSTALLED',stepIndex:null},
    uiPreflightStarted:false,timingsMs:{appLaunch:5,deviceCapture:0}};
  const check=patch=>evidenceStatus([{...run,...patch}],{included:[],omitted:[]},{unmeasured:[]}).missingCapture;
  assert.deepEqual(check({}),[]);
  assert.deepEqual(check({uiPreflightStarted:true}),['001']);
  assert.deepEqual(check({timingsMs:{appLaunch:5}}),['001']);
  assert.deepEqual(check({ui:{backend:'adb'}}),['001']);
  assert.deepEqual(check({uiPreflightStarted:true,timingsMs:{uiPreflight:0,deviceCapture:0}}),[]);
});

test('offline failure projection preserves undetermined failures and known UI codes only',async t=>{
  const {cwd,start,finish,analyze}=await fixture(t);
  start('case');
  const failed=spawnSync(process.execPath,[journal,'exec','--dir','case','--',process.execPath,'-e','process.exit(1)'],{cwd,encoding:'utf8'});
  assert.equal(failed.status,1,failed.stderr);
  finish('case');
  const dir=join(cwd,'case');
  const path=join(dir,'attempts/001/attempt.json');
  const run=JSON.parse(await readFile(path));
  assert.equal(run.failureDomain,'undetermined');
  const known=['STALE_EXPECTATION','FRESHNESS_UNVERIFIED','TAP_POINT_AMBIGUOUS','NOT_CLICKABLE','TARGET_DISABLED',
    'TARGET_UNAVAILABLE','TAP_DISPATCH_UNCONFIRMED','UI_DUMP_FAILED','UI_BUSY','UI_COMMAND_FAILED','ACTIVITY_UNAVAILABLE',
    'EVIDENCE_MISSING','CAPABILITY_MISSING','POSITIVE_LOG_EVIDENCE_MISSING','LOG_ORACLE_NOT_DEFINED','MCP_TOOL_FAILED','MCP_CLOSED'];
  run.probes=[...known,'PRIVATE_CODE'].map(code=>({backend:'mobile-mcp',code}));
  run.probes.push({backend:'adb',code:'FLASH_OUTPUT_INVALID'},{backend:'appium',code:'APPIUM_NOT_READY'});
  await writeFile(path,JSON.stringify(run));
  const {included}=JSON.parse(await readFile(join(dir,'zip-manifest.json')));
  await writeArchive(join(cwd,'test.zip'),[...included,'zip-manifest.json','zip-omissions.txt'],name=>join(dir,name));
  const result=analyze('test.zip');
  assert.equal(result.status,0,result.stderr);
  const load=async file=>JSON.parse(await readFile(join(cwd,'analysis',file)));
  assert.equal((await load('failures.json'))[0].failures[0].domain,'undetermined');
  const {probes}=(await load('backend.json'))[0].sessions[0];
  assert.deepEqual(probes.map(p=>p.code),[...known,'OTHER','FLASH_OUTPUT_INVALID','APPIUM_NOT_READY']);
  assert.equal(probes.at(-1).backend,'appium');
});

test('share mode prints repeatable local statistics without writing files or echoing private evidence',async t=>{
  const {cwd,run,start,finish,analyze}=await fixture(t);
  const dir='PRIVATE_PATH',file=dir+'/feedback.zip';
  start(dir);
  run(dir,'exec','--phase','private-phase','--label','PRIVATE_LABEL','--',process.execPath,'-e','console.log("PRIVATE_OUTPUT Bearer PRIVATE_TOKEN")');
  run(dir,'event','--type','diagnosis','--summary','PRIVATE_DIAGNOSIS','--details','PRIVATE_UI');
  finish(dir);
  const before=await readdir(cwd);
  const args=['--receipt',dir+'/export-metrics.json',file];
  const share=analyze('--share',...args);
  assert.equal(share.status,0,share.stderr);
  assert.match(share.stdout,/INCONCLUSIVE/);
  assert.match(share.stdout,/导出 \d+ ms/);
  assert.equal(analyze('--share',...args).stdout,share.stdout);
  const focus=analyze('--share','--attempt','001',file);
  assert.equal(focus.status,0,focus.stderr);
  assert.match(focus.stdout,/尝试 #001 · passed/);
  const {runId}=JSON.parse(await readFile(join(cwd,dir,'manifest.json')));
  for(const result of [share,focus]){
    assert.equal(result.stderr,'');
    assert.doesNotMatch(result.stdout,/private-phase|PRIVATE_|Bearer|console\.log|[a-f0-9]{64}/i);
    assert.ok(!result.stdout.includes(cwd)&&!result.stdout.includes(runId));
  }
  assert.deepEqual(await readdir(cwd),before);
  assert.equal(analyze(...args).status,0);
  assert.equal(await readFile(join(cwd,'analysis/share.md'),'utf8'),share.stdout);
});

test('share rejects invalid requests without partial output or sensitive errors',async t=>{
  const {cwd,start,finish,analyze}=await fixture(t);
  for(const dir of ['first','second']){start(dir);finish(dir);}
  const file='first/feedback.zip',other='second/feedback.zip';
  for(const [args,message] of [
    [['--out','PRIVATE_PATH',file],/--share.*--out/],
    [['--receipt','PRIVATE_PATH',file,other],/--receipt.*单个案例/]
  ]){
    const result=analyze('--share',...args);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,message);
    assert.doesNotMatch(result.stderr,/PRIVATE_PATH|归档校验失败/);
  }
  for(const args of [
    [file,join(cwd,'PRIVATE_PATH')],[file,file],['--receipt','second/export-metrics.json',file],
    ['--attempt','PRIVATE_INPUT',file],['--attempt','001',file],
    ['--attempt','001',file,other],['--attempt']
  ]){
    const result=analyze('--share',...args);
    assert.notEqual(result.status,0);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/无法生成摘要/);
    assert.ok(!result.stderr.includes(cwd)&&!result.stderr.includes('PRIVATE_'));
  }
  const invalid=analyze('--share=PRIVATE_INPUT',file);
  assert.notEqual(invalid.status,0);
  assert.equal(invalid.stdout,'');
  assert.match(invalid.stderr,/无法生成摘要/);
  assert.doesNotMatch(invalid.stderr,/PRIVATE_INPUT/);
  assert.notEqual(analyze('--attempt','001',file).status,0);
  assert.deepEqual((await readdir(cwd)).sort(),['first','second']);
});

test('share counts the latest assertion for every expectation, including proxy and missing evidence',async t=>{
  const {cwd,start,run,finish,analyze}=await fixture(t);
  start('case');
  const expectations=['first','second'].map(id=>({id,scope:'target',when:'PRIVATE_WHEN',then:'PRIVATE_THEN '+id,
    confidence:'supported',sources:[{kind:'requirement',ref:'PRIVATE_SOURCE'}]}));
  await writeFile(join(cwd,'oracle.json'),JSON.stringify({version:1,expectations,uncertainties:[]}));
  run('case','oracle','--file','oracle.json');
  run('case','exec','--',process.execPath,'-e','console.log("PRIVATE_OUTPUT")');
  for(const strength of ['direct','proxy']){
    run('case','event','--type','assertion-evaluated','--expectation','first','--attempt','001',
      '--evidence','attempts/001/stdout.txt','--status','passed','--strength',strength,'--summary','PRIVATE_SUMMARY');
  }
  finish('case');
  const share=analyze('--share','case/feedback.zip');
  assert.equal(share.status,0,share.stderr);
  assert.match(share.stdout,/预期 2 项，缺少证据关联 2 项/);
  assert.match(share.stdout,/direct 0，composite 0，proxy 1，未评估或未知 1/);
  assert.match(share.stdout,/缺失预期序号 #1（proxy），#2（未评估或未知）/);
  assert.doesNotMatch(share.stdout,/PRIVATE_|first|second/);
});

test('share suppresses invalid read counts and marks only probes of a different backend as fallbacks',async t=>{
  const {cwd,start,run,finish,analyze}=await fixture(t);
  for(const reads of [-1,1.5,Number.MAX_SAFE_INTEGER+1]){
    const dir='case-'+reads;
    start(dir);
    run(dir,'exec','--',process.execPath,'-e','');
    const path=join(cwd,dir,'attempts/001/attempt.json');
    const doc=JSON.parse(await readFile(path));
    doc.ui={backend:'adb',reads,steps:0,probes:[
      {backend:'mobile-mcp',code:'MCP_BENCHMARK_INELIGIBLE'},
      {backend:'mobile-mcp',code:'MCP_TIMEOUT'},
      {backend:'adb',code:'UI_PROBE_FAILED'}
    ]};
    await writeFile(path,JSON.stringify(doc));
    finish(dir);
    for(const args of [[],['--attempt','001']]){
      const result=analyze('--share',...args,dir+'/feedback.zip');
      assert.equal(result.status,0,result.stderr);
      assert.match(result.stdout,/UI 读取 未测/);
      assert.match(result.stdout,/mobile-mcp MCP_TIMEOUT → adb/);
      assert.doesNotMatch(result.stdout,/MCP_BENCHMARK_INELIGIBLE →|adb UI_PROBE_FAILED →/);
    }
  }
});

test('one offline pass covers several attempts, Gradle switches and case directories without exposing arguments',async t=>{
  const {cwd,start,run,finish,analyze}=await fixture(t);
  const dir='PRIVATE case';
  start(dir);
  await writeFile(join(cwd,'gradlew'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  run(dir,'exec','--phase','existing-tests','--','./gradlew',':PRIVATE:test','--rerun-tasks','--no-build-cache','--tests','PRIVATE.Test','--tests=PRIVATE.Second');
  run(dir,'exec','--phase','existing-tests','--','sh','-c','./gradlew :PRIVATE:test --rerun --tests PRIVATE.Test');
  finish(dir);
  const result=analyze('--share','--attempt','002,001','--attempt','002',dir);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(result.stdout.match(/尝试 #\d+ ·/g),['尝试 #002 ·','尝试 #001 ·']);
  assert.match(result.stdout,/既有测试 #001 .*命令 \d+ ms.*Gradle --tests 2 次，--rerun-tasks，--no-build-cache/);
  assert.doesNotMatch(result.stdout,/最长既有测试|既有测试 #002 .*Gradle/);
  assert.doesNotMatch(result.stdout,/PRIVATE/);
  const summary=analyze('--share',dir);
  assert.match(summary.stdout,/间隔 建案 → #001/);
  assert.match(summary.stdout,/间隔 #002 → 判定/);
  assert.match(summary.stdout,/未归因 \d+ ms（\d+\.\d%）/);
  assert.equal(summary.stdout,analyze('--share',dir+'/feedback.zip').stdout);
  start('other');
  finish('other');
  const multi=analyze('--share',dir,'other');
  assert.match(multi.stdout,/案例 1 · tap-check/);
  assert.match(multi.stdout,/案例 2 · tap-check/);
  assert.match(multi.stdout,/最长既有测试 #00[12]/);
  assert.match(multi.stdout,/间隔 建案 → 判定/);
  assert.doesNotMatch(multi.stdout,/PRIVATE/);
  assert.equal(analyze(dir).status,0);
  const [{timing,gaps,existingTests}]=JSON.parse(await readFile(join(cwd,'analysis/timing.json')));
  assert.equal(gaps.reduce((sum,g)=>sum+g.unattributedMs,0),timing.unattributedMs);
  assert.deepEqual(existingTests[0].gradle,{rerunTasks:true,rerun:false,noBuildCache:true,filters:2});
  assert.equal(existingTests[1].gradle,null);
  assert.doesNotMatch(JSON.stringify(existingTests),/PRIVATE/);
  for(const [args,message] of [
    [['--attempt','001,999',dir],/编号不存在/],
    [['--attempt','001,',dir],/编号为/],
    [['PRIVATE_MISSING'],/找不到输入文件/],
    [[''],/输入路径为空/],
    [['\x1b[200~'+dir],/粘贴控制符/],
    [[dir+'\x1b[201~'],/粘贴控制符/],
    [['^[[200~'+dir],/粘贴控制符/],
    [[dir+'^[[201~'],/粘贴控制符/]
  ]){
    const invalid=analyze('--share',...args);
    assert.equal(invalid.status,1);
    assert.match(invalid.stderr,message);
    assert.equal(invalid.stdout,'');
    assert.doesNotMatch(invalid.stderr,/PRIVATE/);
  }
});

test('macOS launcher requires Node 22 before opening the archive picker',{skip:process.platform!=='darwin'},async t=>{
  const {cwd}=await fixture(t);
  const launcher=join(import.meta.dirname,'../../scripts/analyze-feedback.command');
  await writeFile(join(cwd,'node'),'#!/bin/sh\n[ "$1" = --version ] || exit 2\necho "$TEST_NODE_VERSION"\n',{mode:0o700});
  await writeFile(join(cwd,'osascript'),'#!/bin/sh\ntouch picker-opened\n',{mode:0o700});
  const launch=version=>spawnSync('/bin/zsh',['-f',launcher],{cwd,encoding:'utf8',timeout:5000,
    env:{...process.env,PATH:cwd+':'+process.env.PATH,TEST_NODE_VERSION:version}});
  for(const version of ['v18.20.0','v20.19.1','unknown']){
    const result=launch(version);
    assert.equal(result.status,1);
    assert.match(result.stderr,/Node\.js 22/);
    await assert.rejects(readFile(join(cwd,'picker-opened')),{code:'ENOENT'});
  }
  assert.equal(launch('v22.0.0').status,0);
  assert.equal(await readFile(join(cwd,'picker-opened'),'utf8'),'');
});
