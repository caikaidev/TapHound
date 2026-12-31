import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, rm, readFile, readdir, mkdir, writeFile, truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {sealJournal,withJournalWriter} from '../taphound-flash/scripts/journal-transaction.mjs';

const cli=fileURLToPath(new URL('../taphound-flash/scripts/feedback.mjs',import.meta.url));
const exec=promisify(execFile);
async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'field-seal-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const dir=join(cwd,'journal');
  const path=name=>join(dir,name);
  const run=async (command,...args)=>{
    const result=await exec(process.execPath,[cli,command,'--dir',dir,...args],{cwd,timeout:20000})
      .catch(e=>{if(!e.stdout)throw e;return e;});
    return JSON.parse(result.stdout);
  };
  const finish=()=>run('finish','--status','INCONCLUSIVE','--summary','Review');
  assert.equal((await run('start','--skill','tap-check','--task','Test closure')).status,'started');
  return {dir,run,path,finish};
}

test('an active execution excludes other writers, then finishes exactly once',async t=>{
  const {dir,run,path,finish}=await fixture(t);
  const child=run('exec','--',process.execPath,'-e',
    'const fs=require("node:fs");fs.writeFileSync("journal/ready","");'+
    'const timer=setInterval(()=>{if(fs.existsSync("journal/done"))clearInterval(timer)},20);'+
    'setTimeout(()=>process.exit(9),12000).unref()');
  try{
    for(let i=0;i<300 && !(await readdir(dir)).includes('ready');i++)await delay(20);
    assert.ok((await readdir(dir)).includes('ready'));
    assert.equal((await finish()).code,'CASE_BUSY');
    assert.equal((await run('event','--type','note','--summary','racing')).code,'CASE_BUSY');
    assert.equal((await run('status')).status,'ready');
  }finally{
    await writeFile(path('done'),'');
    assert.equal((await child).status,'passed');
  }
  assert.equal((await finish()).status,'INCONCLUSIVE');
  const journal=(await readFile(path('timeline.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(journal.at(-1).type,'finish');
  assert.equal(journal.filter(e=>e.type==='finish').length,1);
  assert.equal((await run('status')).zipCurrent,true);
  assert.doesNotMatch(await readFile(path('zip-manifest.json'),'utf8'),/journal-lock|finish-pending|\.writer-/);
});

test('failed staging keeps the last checkpoint and permits another finish',async t=>{
  const {path,finish}=await fixture(t);
  const initial=await readFile(path('feedback.zip'));
  const large=path('attempts/001/evidence/field-result.json');
  await mkdir(path('attempts/001/evidence'),{recursive:true});
  await writeFile(large,'');
  await truncate(large,33*1024*1024);
  assert.equal((await finish()).code,'FEEDBACK_CORE_OMITTED');
  assert.equal(JSON.parse(await readFile(path('manifest.json'))).final,undefined);
  assert.deepEqual(await readFile(path('feedback.zip')),initial);
  assert.doesNotMatch(await readFile(path('timeline.jsonl'),'utf8'),/"type":"finish"/);
  await writeFile(large,'{}');
  assert.equal((await finish()).status,'INCONCLUSIVE');
  assert.equal((await finish()).code,'ALREADY_FINISHED');
});

test('rollback restores prior outputs even if publication fails after its first rename',async t=>{
  const {dir,path,finish}=await fixture(t);
  const before=await readFile(path('summary.md'));
  await assert.rejects(withJournalWriter(dir,()=>sealJournal(dir,async stage=>{
    await writeFile(join(stage,'summary.md'),'not committed');
    // The missing staged index forces an error midway through publication.
  })),{code:'ENOENT'});
  assert.deepEqual(await readFile(path('summary.md')),before);
  assert.equal((await finish()).status,'INCONCLUSIVE');
});

test('a dead writer and interrupted commit are recovered before the next mutation',async t=>{
  const {path,run,finish}=await fixture(t);
  await mkdir(path('.journal-lock'));
  await writeFile(path('.journal-lock/2147483646-dead'),'');
  const pending=path('.finish-pending');
  await mkdir(join(pending,'previous'),{recursive:true});
  for(const name of ['timeline.jsonl','feedback.zip','index.json','summary.md']){
    await writeFile(join(pending,'previous',name),await readFile(path(name)));
  }
  await writeFile(join(pending,'prepared'),'1');
  await writeFile(path('timeline.jsonl'),'interrupted');
  assert.equal((await run('status')).code,'CASE_BUSY');
  assert.equal((await run('event','--type','note','--summary','Recovered')).status,'recorded');
  assert.match(await readFile(path('timeline.jsonl'),'utf8'),/Recovered/);
  assert.equal((await finish()).status,'INCONCLUSIVE');
});

test('oversize feedback is split into independent, bounded ZIPs without recursive inclusion',async t=>{
  const {randomBytes,createHash}=await import('node:crypto');
  const {inflateRawSync}=await import('node:zlib');
  const {path,run,finish}=await fixture(t);
  const hashes=new Map();
  for(const name of ['one.png','two.png','three.png']){
    const data=randomBytes(14_000_000);
    hashes.set(name,createHash('sha256').update(data).digest('hex'));
    await writeFile(path(name),data);
  }
  const exported=await run('export');
  assert.equal(exported.uploadFiles.length,2);
  assert.ok(exported.exportMetrics.archiveBytes>40_000_000);
  const final=await finish();
  assert.equal(final.status,'INCONCLUSIVE',JSON.stringify(final));
  assert.deepEqual(final.uploadFiles,exported.uploadFiles);
  assert.deepEqual((await run('status')).uploadFiles,final.uploadFiles);
  const analyzer=fileURLToPath(new URL('../../scripts/analyze-feedback.mjs',import.meta.url));
  const args=[analyzer,'--out',path('analysis'),'--receipt',path('export-metrics.json'),'--parts'];
  await assert.rejects(exec(process.execPath,[...args,final.uploadFiles[0]]));
  const summary=await exec(process.execPath,[...args,...final.uploadFiles]);
  assert.equal(JSON.parse(summary.stdout).cases,1);
  const share=await exec(process.execPath,[analyzer,'--share','--receipt',path('export-metrics.json'),'--parts',...final.uploadFiles]);
  assert.equal(share.stdout,await readFile(path('analysis/share.md'),'utf8'));
  const names=new Set();
  for(const [index,file] of final.uploadFiles.entries()){
    const zip=await readFile(file);
    assert.ok(zip.length<=39_900_000);
    const metric=final.exportMetrics.uploadParts[index];
    assert.equal(metric.bytes,zip.length);
    assert.equal(metric.sha256,createHash('sha256').update(zip).digest('hex'));
    const end=zip.length-22;
    assert.equal(zip.readUInt32LE(end),0x06054b50);
    let cursor=zip.readUInt32LE(end+16);
    while(cursor<end){
      assert.equal(zip.readUInt32LE(cursor),0x02014b50);
      const n=zip.readUInt16LE(cursor+28);
      const name=zip.toString('utf8',cursor+46,cursor+46+n);
      const pos=zip.readUInt32LE(cursor+42);
      assert.equal(zip.readUInt32LE(pos),0x04034b50);
      assert.equal(zip.toString('utf8',pos+30,pos+30+n),name);
      assert.ok(!names.has(name));
      names.add(name);
      if(hashes.has(name)){
        const start=pos+30+n;
        const data=inflateRawSync(zip.subarray(start,start+zip.readUInt32LE(cursor+20)));
        assert.equal(createHash('sha256').update(data).digest('hex'),hashes.get(name));
        hashes.delete(name);
      }
      cursor+=46+n;
    }
    if(!index)assert.ok(names.has('summary.md'));
  }
  assert.equal(hashes.size,0);
  const manifest=JSON.parse(await readFile(path('zip-manifest.json'),'utf8'));
  assert.deepEqual(names,new Set([...manifest.included,'zip-manifest.json','zip-omissions.txt']));
  assert.ok(![...names].some(name=>name.startsWith('feedback.part-')));
});
