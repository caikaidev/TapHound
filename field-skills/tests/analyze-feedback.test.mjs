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
  await writeFile(path,JSON.stringify(run));
  const {included}=JSON.parse(await readFile(join(dir,'zip-manifest.json')));
  await writeArchive(join(cwd,'test.zip'),[...included,'zip-manifest.json','zip-omissions.txt'],name=>join(dir,name));
  const result=analyze('test.zip');
  assert.equal(result.status,0,result.stderr);
  const load=async file=>JSON.parse(await readFile(join(cwd,'analysis',file)));
  assert.equal((await load('failures.json'))[0].failures[0].domain,'undetermined');
  const {probes}=(await load('backend.json'))[0].sessions[0];
  assert.deepEqual(probes.map(p=>p.code),[...known,'OTHER']);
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
  for(const args of [
    [file,join(cwd,'PRIVATE_PATH')],[file,file],['--receipt','second/export-metrics.json',file],
    ['--out','PRIVATE_PATH',file],['--attempt','PRIVATE_INPUT',file],['--attempt','001',file],
    ['--attempt','001',file,other],['--attempt']
  ]){
    const result=analyze('--share',...args);
    assert.notEqual(result.status,0);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/无法生成摘要/);
    assert.ok(!result.stderr.includes(cwd)&&!result.stderr.includes('PRIVATE_'));
  }
  assert.notEqual(analyze('--attempt','001',file).status,0);
  assert.deepEqual((await readdir(cwd)).sort(),['first','second']);
});
