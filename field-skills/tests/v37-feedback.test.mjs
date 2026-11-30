import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {selectForArchive} from '../taphound-flash/scripts/feedback-pack-policy.mjs';
import {feedbackMetrics,coverageProjection} from '../taphound-flash/scripts/feedback-projections.mjs';
const feedback=join(dirname(fileURLToPath(import.meta.url)),'../taphound-flash/scripts/feedback.mjs');
async function sandbox(fn){const root=await mkdtemp(join(tmpdir(),'tap37-feedback-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
function call(root,fb,...args){const [command,...rest]=args;const r=spawnSync(process.execPath,[feedback,command,'--dir',fb,...rest],{cwd:root,encoding:'utf8',timeout:20000});assert.equal(r.signal,null,r.stderr);return {...JSON.parse(r.stdout),exit:r.status};}
test('runtime identity, delayed archive, explicit export, read-only status and finish',()=>sandbox(async root=>{
 const fb=join(root,'feedback');
 const start=call(root,fb,'start','--skill','tap-check','--task','Review');
 assert.equal(start.exit,0,JSON.stringify(start));
 const runtime=JSON.parse(await readFile(join(fb,'runtime-context.json'),'utf8'));
 assert.equal(runtime.skillVersion,'3.7-copy-ready');assert.match(runtime.scriptsSha256,/^[a-f0-9]{64}$/);
 const initial=await readFile(join(fb,'feedback.zip'));
 assert.equal(call(root,fb,'event','--type','phase-started','--phase','diagnosis','--summary','Begin').exit,0);
 assert.equal(call(root,fb,'exec','--phase','diagnosis','--',process.execPath,'-e','').zipCurrent,false);
 assert.equal(call(root,fb,'event','--type','phase-finished','--phase','diagnosis','--summary','End').exit,0);
 assert.deepEqual(await readFile(join(fb,'feedback.zip')),initial);
 const status=call(root,fb,'status');
 assert.equal(status.zipCurrent,false);assert.equal(status.metrics.attemptCount,1);assert.equal(status.metrics.unmatchedPhaseStarts,0);
 assert.deepEqual(await readFile(join(fb,'feedback.zip')),initial);
 const exported=call(root,fb,'export');assert.equal(exported.exit,0,JSON.stringify(exported));assert.equal(exported.zipCurrent,true);
 assert.equal(call(root,fb,'status').zipCurrent,true);
 const zip=await readFile(join(fb,'feedback.zip'));assert.ok(zip.includes(Buffer.from('metrics.json')));assert.ok(zip.includes(Buffer.from('runtime-context.json')));
 const finished=call(root,fb,'finish','--status','INCONCLUSIVE','--summary','Diagnostic only');assert.equal(finished.exit,0,JSON.stringify(finished));
 const final=await readFile(join(fb,'feedback.zip'));
 assert.equal(call(root,fb,'export').code,'ALREADY_FINISHED');
 assert.equal(call(root,fb,'status').zipCurrent,true);assert.deepEqual(await readFile(join(fb,'feedback.zip')),final);
}));
test('review export omits only unreferenced raw Logcat; full mode keeps it within budget',()=>{
 const old='attempts/001/evidence/logcat.txt',required='attempts/002/evidence/logcat.txt';
 const entries=[{path:old,size:5},{path:required,size:5}];
 const limits={maxTotal:20,maxFile:20,requiredPaths:[required]};
 const review=selectForArchive(entries,{...limits,mode:'review'});
 assert.deepEqual(review.included.map(e=>e.path),[required]);assert.equal(review.omitted[0].reason,'unreferenced-raw-log');
 assert.equal(selectForArchive(entries,{...limits,mode:'full'}).included.length,2);
});
test('incomplete attempt is visible in metrics and recorded at finish without inventing a cause',()=>sandbox(async root=>{
 const fb=join(root,'feedback');assert.equal(call(root,fb,'start','--skill','tap-fix','--task','Interrupt').exit,0);
 await mkdir(join(fb,'attempts','001'));
 assert.equal(call(root,fb,'status').metrics.incompleteAttemptCount,1);
 const done=call(root,fb,'finish','--status','INCONCLUSIVE','--summary','No terminal result');
 assert.equal(done.exit,0,JSON.stringify(done));assert.match(await readFile(join(fb,'timeline.jsonl'),'utf8'),/attempt-interrupted/);
}));
test('coverage projection never promotes Agent assertion or an old oracle to verified outcome',()=>{
 const review={expectations:[{id:'a',scope:'target',when:'tap',then:'render',confidence:'supported'}]};
 const event={type:'assertion-evaluated',oracleSha256:'old',expectation:'a',strength:'direct',assertionStatus:'passed'};
 assert.equal(coverageProjection(review,'new',[event]).expectations[0].status,'unmapped');
 assert.equal(coverageProjection(review,'old',[event]).expectations[0].status,'reported-not-independently-verified');
 assert.equal(coverageProjection(review,'old',[event]).machineEnforced,false);
});
test('metrics separate recorded RED claims and incomplete attempts from other failures',()=>{
 const m={createdAt:'2026-01-01T00:00:00Z',final:{finishedAt:'2026-01-01T00:01:00Z'}};
 const runs=[{name:'001',status:'failed',failureDomain:'test-assertion',startedAt:m.createdAt,finishedAt:'2026-01-01T00:00:10Z'},{name:'002',status:'interrupted'}];
 const r=feedbackMetrics(m,runs,[{type:'reproduction-confirmed',attempt:'001'}]);
 assert.equal(r.confirmedRedCount,1);assert.equal(r.incompleteAttemptCount,1);assert.equal(r.attemptDurationSumMs,10000);assert.equal(r.totalDurationMs,60000);
});
