// Offline audit of a benchmark directory. Emit only measurements and fixed labels.
import {readFileSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';

const dir=resolve(process.argv[2]??'');
const load=(...parts)=>JSON.parse(readFileSync(join(dir,...parts),'utf8'));
const {sha256,runs}=load('summary.json');
const scenarios=['IM-02','IM-05','IM-04','MAIL-02'];
const pkg='dev.taphound.office';
const check=(nodes,id,text)=>{
  const matches=nodes.filter(node=>node.pkg===pkg && node.visible!==false && node.id?.split('/').at(-1)===id);
  assert.equal(matches.length,1,'Expected one '+id);
  assert.ok(matches[0].text===text,'Unexpected text on '+id);
};

function audit(row){
  const {version,round}=row;
  assert.ok(['3.22','3.23','3.24'].includes(version)&&Number.isSafeInteger(round)&&round>0);
  const root=join(version,'round-'+round);
  assert.equal(load(root,'runtime-context.json').feedbackRevision,version);
  const manifest=load(root,'manifest.json');
  assert.ok(manifest.final?.finishedAt);
  assert.match(manifest.runId,/^[a-f0-9-]{36}$/);
  const timing=load('history/performance',manifest.runId+'.json');
  assert.ok(timing.final && !timing.unmeasured.length && timing.attemptCount===4);
  assert.deepEqual(row.scenarios.map(s=>s.id),scenarios);
  for(const key of ['totalMs','insideMs','outsideMs','uiReadMs','uiReads']) assert.equal(row[key],timing[key]);
  for(const [i,id] of scenarios.entries()){
    const path=join(root,'attempts',String(i+1).padStart(3,'0'));
    const attempt=load(path,'attempt.json');
    assert.equal(attempt.status,'passed');
    assert.equal(attempt.backend,'android-cli');
    assert.equal(attempt.ui.failed,0);
    assert.equal(attempt.ui.steps,[12,3,9,10][i]);
    assert.equal(attempt.ui.reads,row.scenarios[i].reads);
    assert.equal(attempt.ui.readMs,row.scenarios[i].readMs);
    assert.equal(attempt.timingsMs.command,row.scenarios[i].commandMs);
    const apk=load(path,'apk-identity.json');
    assert.ok(apk.packageName===pkg && apk.agreement==='matched' && apk.installed.sha256===sha256 && apk.apk.sha256===sha256);
    const evidence=join(path,'evidence');
    const legacy=version==='3.22';
    if(legacy) assert.equal(attempt.deviceEvidence,'complete');
    else {
      const report=load(evidence,'field-result.json');
      assert.ok(report.status==='passed' && report.steps.length===attempt.ui.steps && report.steps.every(s=>s.status==='passed'));
      assert.ok(statSync(join(dir,evidence,report.evidence.screenshot)).size>0);
    }
    const nodes=load(evidence,legacy?'after-hierarchy.json':'hierarchy.txt');
    if(id==='IM-02'||id==='IM-05'){
      check(nodes,'message_7','RoomB-1730');
      check(nodes,'member_3','@林夏  ·  U03');
    }else if(id==='IM-04'){
      const before=load(evidence,'dump-3.json'),after=load(evidence,'dump-6.json');
      check(before,'urgent_body','会议地点已变更，请确认。');
      check(before,'acknowledge','我已知晓');
      check(after,'acknowledged','已确认提醒');
      assert.ok(!after.some(n=>n.pkg===pkg && n.id?.split('/').at(-1)==='urgent_body'));
    }else{
      check(nodes,'subject','Weekly-42');
      check(nodes,'body','Meet-at-1730');
      check(nodes,'draft_state','草稿 · 未发送');
    }
  }
}

function stats(values){
  assert.ok(values.every(n=>Number.isFinite(n)&&n>=0));
  const sorted=values.toSorted((a,b)=>a-b),mid=Math.floor(sorted.length/2);
  const median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  return {min:sorted[0],median,max:sorted.at(-1)};
}

assert.match(sha256,/^[a-f0-9]{64}$/);
assert.ok(runs.length>0);
const groups=[];
for(const version of ['3.22','3.23','3.24']){
  const rows=runs.filter(r=>r.version===version);
  if(!rows.length)continue;
  assert.equal(new Set(rows.map(r=>r.round)).size,rows.length);
  const complete=rows.filter(r=>r.completed);
  for(const row of complete) audit(row);
  const group={version,rounds:rows.length,completed:complete.length};
  if(complete.length){
    for(const key of ['totalMs','wallMs','insideMs','outsideMs','uiReads','uiReadMs','exportMs']){
      group[key]=stats(complete.map(row=>row[key]));
    }
    group.scenarioCommandMs=Object.fromEntries(scenarios.map((id,i)=>[id,stats(complete.map(r=>r.scenarios[i].commandMs))]));
  }
  groups.push(group);
}
assert.equal(groups.reduce((sum,g)=>sum+g.rounds,0),runs.length);
if(groups.length===3 && groups.every(g=>g.rounds>=3 && g.rounds===groups[0].rounds && g.completed===g.rounds)){
  for(const group of groups.slice(1)) group.journalReductionPercent=Number(((1-group.totalMs.median/groups[0].totalMs.median)*100).toFixed(2));
}
console.log(JSON.stringify({sha256,groups},null,2));
if(groups.some(g=>g.rounds!==g.completed))process.exitCode=1;
