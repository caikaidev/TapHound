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
  assert.deepEqual((await readdir(dir)).sort(),['analysis.json','backend.json','coverage.json','failures.json','report.md','timing.json']);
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
