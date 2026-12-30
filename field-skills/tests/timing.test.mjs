import test from 'node:test';
import assert from 'node:assert/strict';
import {timingReport} from '../taphound-flash/scripts/timing.mjs';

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
