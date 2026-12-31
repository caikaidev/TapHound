// Synthetic, device-free journals exercise the report's comparison gates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkDialog,pkg,scenarios} from '../../scripts/office-demo-evidence.mjs';

const scripts=join(import.meta.dirname,'../../scripts');
const digest=data=>createHash('sha256').update(data).digest('hex');
const device='emulator-1234';
const save=(path,value)=>{
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,typeof value==='string'?value:JSON.stringify(value));
};
const run=(...args)=>spawnSync(process.execPath,[join(scripts,'report-office-demo.mjs'),...args],{encoding:'utf8'});
const frame=(backend,values)=>Object.entries(values).map(([id,text])=>({
  id:pkg+':id/'+id,text,visible:true,...(backend==='mobile-mcp'?{resourcePackage:pkg}:{pkg,windowType:'APPLICATION',windowPackage:pkg})
}));

function series(t,backend,totals,version='3.25'){
  const dir=mkdtempSync(join(tmpdir(),'th-report-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sha256=digest('apk');
  const runs=[];
  save(join(dir,version,'tap-check.zip'),'zip');
  for(const totalMs of totals){
    const round=runs.length+1,root=join(dir,version,'round-'+round);
    const runId=randomUUID();
    const timing={totalMs,insideMs:totalMs-10,outsideMs:10,uiReads:31,uiReadMs:31};
    const row={version,round,completed:true,scenarios:[],wallMs:totalMs+10,exportMs:5,...timing};
    runs.push(row);
    save(join(root,'runtime-context.json'),{feedbackRevision:version,layout:'standalone',scriptsSha256:digest('scripts')});
    save(join(root,'manifest.json'),{runId,deviceBinding:{serial:device},final:{status:'INCONCLUSIVE',finishedAt:'done'}});
    save(join(dir,'history/performance',runId+'.json'),{...timing,final:true,attemptCount:4,unmeasured:[]});
    for(const [i,id] of scenarios.entries()){
      const path=join(root,'attempts','00'+(i+1));
      const plan=readFileSync(join(scripts,'../examples/office-demo/plans',id+'.json'),'utf8');
      const steps=JSON.parse(plan).steps.map(({action},index)=>({action,index,startedAtMs:12,finishedAtMs:25,status:'passed'}));
      const trace=steps.map(({action,index})=>{
        const reads=action==='type'?0:1;
        return {action,index,backend,reads,readMs:reads};
      });
      const reads=trace.reduce((sum,step)=>sum+step.reads,0);
      const ui={backend,reads,readMs:reads,steps:steps.length,failed:0,preference:'pinned'};
      const common={device,backend,ui,status:'passed'};
      row.scenarios.push({id,reads,readMs:reads,commandMs:20});
      save(join(path,'plan.snapshot.json'),plan);
      save(join(path,'attempt.json'),{...common,requestedBackend:backend,requiredCrashCheck:true,
        timingsMs:{command:20},planSha256:digest(plan)});
      save(join(path,'apk-identity.json'),{packageName:pkg,agreement:'matched',installed:{sha256},apk:{sha256}});
      const evidence=(name,value)=>save(join(path,'evidence',name),value);
      evidence('field-result.json',{...common,startedAt:new Date(0).toISOString(),finishedAt:new Date(30).toISOString(),steps,evidence:{screenshot:'screenshot.png'}});
      evidence('screenshot.png','fixture');
      evidence('ui-steps.jsonl',trace.map(s=>JSON.stringify(s)).join('\n'));
      if(id==='IM-04'){
        evidence('dump-3.json',frame(backend,{urgent_body:'会议地点已变更，请确认。',acknowledge:'我已知晓'}));
        evidence('dump-6.json',frame(backend,{acknowledged:'已确认提醒'}));
      }
      evidence('hierarchy.txt',frame(backend,id==='MAIL-02'
        ?{subject:'Weekly-42',body:'Meet-at-1730',draft_state:'草稿 · 未发送'}
        :{message_7:'RoomB-1730',member_3:'@林夏  ·  U03'}));
    }
  }
  const summary={sha256,runs,series:{backend,rounds:runs.length,zipSha256:digest('zip')}};
  const persist=()=>save(join(dir,'summary.json'),summary);
  persist();
  return {dir,summary,persist};
}

test('pinned series compare repeat medians against Android CLI only after complete rounds',t=>{
  const cli=series(t,'android-cli',[900,200,220,180]);
  const mcp=series(t,'mobile-mcp',[800,150,130,140]);
  const result=run(mcp.dir,cli.dir);
  assert.equal(result.status,0,result.stderr);
  const {groups}=JSON.parse(result.stdout);
  assert.deepEqual(groups.map(g=>g.totalMs.median),[900,200,800,140]);
  assert.equal(groups[3].journalReductionPercent,30);
  assert.equal(groups[3].actionReadMs.tap.median,16);
  assert.equal(groups[3].beforeStepsMs.median,48);
  assert.equal(groups[3].afterStepsMs.median,20);
  assert.ok(!result.stdout.includes(device));
  mcp.summary.runs[0].completed=false;
  mcp.persist();
  const incomplete=run(cli.dir,mcp.dir);
  assert.equal(incomplete.status,1);
  assert.doesNotMatch(incomplete.stdout,/journalReductionPercent/);
  assert.equal(JSON.parse(incomplete.stdout).groups[2].completed,0);
});

test('the report rejects mismatched APK, bundle, backend, plan and device evidence',t=>{
  const cli=series(t,'android-cli',[200]);
  const mcp=series(t,'mobile-mcp',[150]);
  const reject=()=>assert.notEqual(run(cli.dir,mcp.dir).status,0);
  const replace=(path,edit)=>{
    const file=join(mcp.dir,path);
    const original=readFileSync(file,'utf8');
    save(file,edit(original));
    reject();
    save(file,original);
  };
  assert.equal(run(cli.dir,mcp.dir).status,0);
  replace('summary.json',s=>s.replace(digest('apk'),digest('another apk')));
  replace('3.25/tap-check.zip',()=> 'changed');
  const root='3.25/round-1/';
  replace(root+'runtime-context.json',s=>s.replace('3.25','3.26'));
  replace(root+'runtime-context.json',s=>s.replace(digest('scripts'),digest('changed')));
  replace(root+'manifest.json',s=>s.replace(device,'other'));
  const attempt=root+'attempts/001/';
  replace(attempt+'evidence/ui-steps.jsonl',s=>s.replace('mobile-mcp','android-cli'));
  replace(attempt+'plan.snapshot.json',s=>s+' ');
  replace(attempt+'evidence/hierarchy.txt',s=>s.replace('U03','U04'));
});

test('series accept numeric Field revisions independently of the checkout and reject unsafe paths',t=>{
  const sample=series(t,'mobile-mcp',[160],'3.26');
  const result=run(sample.dir);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).groups[0].version,'3.26');
  assert.notEqual(run(sample.dir,series(t,'android-cli',[200]).dir).status,0);
  delete sample.summary.series;
  sample.persist();
  for(const version of ['../3.26','3.26/../3.26',3.26]){
    sample.summary.runs[0].version=version;
    sample.persist();
    assert.notEqual(run(sample.dir).status,0);
  }
});

test('dialog audit rejects unscoped or ambiguous roots, same-package system controls and stale dialogs',()=>{
  const labels={urgent_body:'会议地点已变更，请确认。',acknowledge:'我已知晓'};
  for(const backend of ['mobile-mcp','android-cli']){
    const before=frame(backend,labels),after=frame(backend,{acknowledged:'已确认提醒'});
    checkDialog(before,after,backend);
    assert.throws(()=>checkDialog([...before,...before],after,backend));
    assert.throws(()=>checkDialog(before,[...after,...before],backend));
    const wrong=backend==='mobile-mcp'?{resourcePackage:null}:{windowType:'SYSTEM'};
    assert.throws(()=>checkDialog(before.map(n=>({...n,...wrong})),after,backend));
    assert.throws(()=>checkDialog(before,after.map(({id,text})=>({id,text})),backend));
  }
});

test('a truncated series and two runs of the same backend cannot establish a reduction',t=>{
  const cli=series(t,'android-cli',[900,200,220,180]);
  const mcp=series(t,'mobile-mcp',[800,150,130,140]);
  assert.notEqual(run(cli.dir,cli.dir).status,0);
  mcp.summary.series.rounds++;
  mcp.persist();
  const result=run(cli.dir,mcp.dir);
  assert.equal(result.status,1);
  assert.equal(JSON.parse(result.stdout).groups.at(-1).planned,4);
  assert.doesNotMatch(result.stdout,/journalReductionPercent/);
});

test('the version comparison and unsupported backend combinations fail before device access',()=>{
  for(const [args,expected] of [
    [['--backend','auto'],/Invalid --backend/],
    [['--compare','--backend','mobile-mcp'],/Cannot combine --compare and --backend/]
  ]){
    const result=spawnSync(process.execPath,[join(scripts,'benchmark-office-demo.mjs'),'--device',device,...args],{
      encoding:'utf8',env:{PATH:''}
    });
    assert.notEqual(result.status,0);
    assert.match(result.stderr,expected);
  }
});
