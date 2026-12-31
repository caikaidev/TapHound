import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,mkdir,writeFile} from 'node:fs/promises';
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
 assert.equal(runtime.skillVersion,'3.31-copy-ready');
 assert.equal(runtime.feedbackRevision,'3.31');
 assert.equal(runtime.flashVersion,runtime.skillVersion);
 assert.match(runtime.scriptsSha256,/^[a-f0-9]{64}$/);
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

test('assertion event is bound to the current Oracle and changed evidence cannot export as complete',()=>sandbox(async root=>{
 const fb=join(root,'feedback');assert.equal(call(root,fb,'start','--skill','tap-check','--task','Assertion').exit,0);
 const plan=join(root,'oracle.json');
 const review={version:1,expectations:[{id:'a',scope:'target',when:'tap',then:'render',confidence:'supported',sources:[{kind:'requirement',ref:'user requirement'}]}],uncertainties:[]};
 await writeFile(plan,JSON.stringify(review));assert.equal(call(root,fb,'oracle','--file',plan).exit,0);
 assert.equal(call(root,fb,'exec','--',process.execPath,'-e','console.log("observed")').exit,0);
 const evidence='attempts/001/stdout.txt';
 const args=['event','--type','assertion-evaluated','--expectation','a','--attempt','001','--evidence',evidence,'--strength','direct','--status','passed','--summary','Agent observation'];
 assert.equal(call(root,fb,...args).exit,0);
 const coverage=JSON.parse(await readFile(join(fb,'coverage.json'),'utf8'));
 assert.equal(coverage.expectations[0].assertions.length,1);
 await writeFile(join(fb,evidence),'modified');
 assert.equal(call(root,fb,'export').code,'FEEDBACK_CORE_OMITTED');
 const pack=JSON.parse(await readFile(join(fb,'zip-manifest.json'),'utf8'));assert.equal(pack.verdictEvidenceStatus,'incomplete');assert.ok(pack.criticalChanged.includes(evidence));
 review.expectations[0].then='different outcome';
 await writeFile(plan,JSON.stringify(review));assert.equal(call(root,fb,'oracle','--file',plan).exit,0);
 assert.equal(call(root,fb,...args).code,'ASSERTION_EVENT_INVALID');
}));

test('runtime drift blocks writes and preserves diagnostic export',()=>sandbox(async root=>{
 const fb=join(root,'feedback');
 assert.equal(call(root,fb,'start','--skill','tap-check','--task','Review').exit,0);
 const file=join(fb,'runtime-context.json');
 const saved=JSON.parse(await readFile(file,'utf8'));
 await writeFile(file,JSON.stringify({...saved,feedbackRevision:'3.7'}));
 const before=await readFile(join(fb,'timeline.jsonl'));
 assert.equal(call(root,fb,'exec','--',process.execPath,'-v').code,'RUNTIME_MISMATCH');
 assert.deepEqual(await readFile(join(fb,'timeline.jsonl')),before);
 assert.equal(call(root,fb,'export').exit,0);
}));

test('oracle replacements retain changed requirements and potential coverage loss',()=>sandbox(async root=>{
 const fb=join(root,'feedback');
 assert.equal(call(root,fb,'start','--skill','tap-check','--task','Review').exit,0);
 const file=join(root,'oracle.json');
 const a={id:'a',scope:'target',when:'save',then:'row renders',confidence:'supported',sources:[{kind:'requirement',ref:'ticket'}]};
 for(const expectations of [[a,{...a,id:'b'}],[{...a,then:'badge changes'},{...a,id:'c'}]]){
   await writeFile(file,JSON.stringify({version:1,expectations,uncertainties:[]}));
   assert.equal(call(root,fb,'oracle','--file',file).exit,0);
 }
 const events=(await readFile(join(fb,'timeline.jsonl'),'utf8')).trim().split('\n').map(x=>JSON.parse(x));
 const {from,to,diff}=events.find(e=>e.type==='oracle-diff');
 assert.notEqual(from,to);
 assert.deepEqual(diff.added,['c']);
 assert.deepEqual(diff.removed,['b']);
 assert.equal(diff.changed[0].before.then,'row renders');
 assert.equal(diff.changed[0].after.then,'badge changes');
 assert.deepEqual(diff.potentialCoverageLoss,['b','a']);
}));

test('explicit phase changes pair existing events, avoid duplicates and preserve sealed journals',()=>sandbox(async root=>{
  const fb=join(root,'case');
  const phase=name=>call(root,fb,'phase','--to',name);
  assert.equal(call(root,fb,'start','--skill','tap-fix','--task','Fix','--phase','build').code,'USAGE');
  assert.equal(call(root,fb,'start','--skill','tap-fix','--task','Fix','--phase','source-analysis').exit,0);
  assert.equal(phase('coding').previous,'source-analysis');
  assert.equal(phase('coding').status,'unchanged');
  assert.equal(phase('PRIVATE').code,'USAGE');
  assert.equal(phase('stop').previous,'coding');
  assert.equal(phase('stop').status,'unchanged');
  const events=(await readFile(join(fb,'timeline.jsonl'),'utf8')).trim().split('\n').map(JSON.parse).filter(e=>e.type.startsWith('phase-'));
  assert.deepEqual(events.map(e=>[e.type,e.phase]),[
    ['phase-started','source-analysis'],['phase-finished','source-analysis'],['phase-started','coding'],['phase-finished','coding']
  ]);
  assert.equal(events[1].at,events[2].at);
  const timing=JSON.parse(await readFile(join(fb,'timing.json')));
  assert.equal(timing.declaredWork.unmatched,0);
  assert.ok(timing.declaredWork.phaseMs.coding>0);
  for(const name of ['planning','review']){
    assert.equal(call(root,fb,'event','--type','phase-started','--phase',name,'--summary','Begin').exit,0);
  }
  assert.equal(phase('stop').code,'PHASE_OVERLAP');
  assert.equal(call(root,fb,'finish','--status','INCONCLUSIVE','--summary','Review').exit,0);
  assert.equal(phase('diagnosis').code,'ALREADY_FINISHED');
  const archive=join(fb,'feedback.zip');
  const analyzer=join(dirname(feedback),'../../../scripts/analyze-feedback.mjs');
  const share=spawnSync(process.execPath,[analyzer,'--share',archive],{encoding:'utf8'});
  assert.equal(share.status,0,share.stderr);
  assert.match(share.stdout,/未配对的阶段事件 2 条/);
  assert.match(share.stdout,/间隔内已标记 .*编码/);
}));
