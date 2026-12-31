import test from 'node:test';
import assert from 'node:assert/strict';
import {timingReport,analyzeTiming} from '../taphound-flash/scripts/timing.mjs';

test('reports gaps, explicit retries and repeated failures without double-counting intervals',()=>{
  const time=s=>new Date(s*1000).toISOString();
  const attempt=(name,a,b)=>({name,allocatedAt:time(a),finishedAt:time(b),commandSha256:'same',status:'passed'});
  const report=timingReport({createdAt:time(0),final:{finishedAt:time(30)}},[
    {...attempt('001',2,10),command:['gradlew',':app:assembleDebug'],status:'failed'},
    {...attempt('002',12,16),phase:'build'},
    {...attempt('003',15,20),label:' Retry ',phase:'target-validation',ui:{reads:2,readMs:3000}},
    {name:'004',status:'interrupted'}
  ],[{type:'retry-decision'}]);
  assert.equal(report.insideMs,16000);
  assert.equal(report.outsideMs,14000);
  assert.deepEqual(report.phaseMs,{build:12000,'target-validation':5000});
  assert.equal(report.uiReadMs,3000);
  assert.equal(report.retryMs,5000);
  assert.equal(report.retryDecisions,1);
  assert.equal(report.repeatedAfterFailureMs,4000);
  assert.deepEqual(report.unmeasured,['004']);
});

test('gate rejection windows stop at registration and do not count overlapping retries twice',()=>{
  const report=timingReport({createdAt:'2026-01-01',final:{finishedAt:'2026-01-02'}},[],[
    {type:'operation-rejected',gate:'targets',command:'gate',code:'GATE_INVALID'},
    ...[1,2].map(n=>({type:'operation-rejected',gate:'target',command:'gate',code:'INVALID',durationMs:9,at:'2026-01-01T00:00:0'+n+'Z'})),
    {type:'gate-recorded',gate:'target',at:'2026-01-01T00:00:06Z'}
  ]);
  assert.deepEqual(report.gateFailures,{count:3,byCode:{INVALID:2,GATE_INVALID:1},rejectedMs:18,recoveryMs:5000,unresolved:0});
});

test('declared work intersects gaps only and overlapping declarations count once',()=>{
  const time=s=>new Date(s*1000).toISOString();
  const work=(phase,start,end)=>[{type:'phase-started',phase,at:time(start)},{type:'phase-finished',phase,at:time(end)}];
  const t=timingReport({createdAt:time(0),final:{finishedAt:time(30)}},[
    {name:'001',allocatedAt:time(10),finishedAt:time(20),status:'passed'}
  ],[...work('diagnosis',1,24),...work('review',5,26),...work('sensitive-name',0,30)]);
  assert.deepEqual(t.declaredWork,{reportedMs:15000,phaseMs:{diagnosis:13000,review:11000},unmatched:0});
  assert.equal(t.unattributedMs,5000);
  assert.equal(t.uiPreflightMs,null);
  assert.doesNotMatch(JSON.stringify(t),/sensitive/);
});

test('analysis ranks real gap boundaries even with nested attempts, missing timing and overlapping work',()=>{
  const at=s=>new Date(s*1000).toISOString();
  const manifest={createdAt:at(0),final:{finishedAt:at(60)}};
  const run=(name,a,b)=>({name,allocatedAt:at(a),finishedAt:at(b)});
  const work=(phase,a,b)=>[{phase,type:'phase-started',at:at(a)},{phase,type:'phase-finished',at:at(b)}];
  const runs=[run('001',5,24),run('002',10,12),{name:'003'},run('004',40,45)];
  const events=[...work('coding',2,30),...work('review',26,35),...work('PRIVATE',0,60)];
  const {timing,gaps}=analyzeTiming(manifest,runs,events);
  assert.deepEqual(gaps,[
    {after:null,before:'001',durationMs:5000,reportedMs:3000,unattributedMs:2000},
    {after:'001',before:'004',durationMs:16000,reportedMs:11000,unattributedMs:5000},
    {after:'004',before:null,durationMs:15000,reportedMs:0,unattributedMs:15000}
  ]);
  assert.equal(timing.unattributedMs,22000);
  assert.deepEqual(timing.unmeasured,['003']);
  assert.equal(Object.hasOwn(timing,'gaps'),false);
  assert.deepEqual(analyzeTiming(manifest,[]).gaps,[
    {after:null,before:null,durationMs:60000,reportedMs:0,unattributedMs:60000}
  ]);
  assert.deepEqual(analyzeTiming(manifest,[run('001',0,60)]).gaps,[]);
});
