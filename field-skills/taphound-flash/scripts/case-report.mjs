import {readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {scenarioChecks} from './plan-schema.mjs';
import {digest} from './local-history.mjs';
import {retention,videoUrl,frameUrl} from './review-media.mjs';

async function local(path){
  const stat=await lstat(path).catch(()=>null);
  if(!stat?.isFile()||stat.size>32*1024*1024)return;
  return readFile(path,'utf8').catch(()=>undefined);
}
async function json(path){
  try{return JSON.parse(await local(path));}catch{return null;}
}
const list=x=>Array.isArray(x)?x:[];
const target=t=>[t?.id,t?.text,t?.desc,t?.match].filter(Boolean).join(' · ');

function stepView(s,index,result,prefix){
  const obs=result?.observation;
  const status=obs?.skipped||result?.skipped?'skipped':result?.status??'notRun';
  const details=[s.absent?'应不存在':'',s.newSinceAction?'本次新增':'',
    s.target?target(s.target):list(s.targets).map(target).join(' + '),
    s.activity,s.action==='type'?'〈输入内容已隐藏〉':null,
    s.from&&s.to?s.from+' → '+s.to:null,s.holdMs?'持续 '+s.holdMs+' ms':null,
    s.ms?s.ms+' ms':null].filter(Boolean).join(' · ');
  return {index,action:s.action,scenario:s.scenario,details,status,
    resource:result?s.target?.id:undefined,
    resources:result&&s.action==='waitAll'?list(s.targets).map(t=>t.id).filter(Boolean):undefined,
    startedAtMs:result?.startedAtMs,durationMs:result?.durationMs,
    observed:result?.failure?.code??(obs?.matched!=null?'命中 '+obs.matched:obs?.activity??result?.tap?.matched?.text??result?.tap?.outcome),
    frame:result?.reviewFrame==='captured'?frameUrl(prefix,index):undefined,
    frameMissing:result?.reviewFrame==='unavailable'||undefined};
}

async function execution(dir,run,manifest,gates){
  const id=run.name;
  if(!/^\d{3,4}$/.test(id))throw Error('Invalid attempt number');
  const root=join(dir,'attempts',id);
  const evidence=join(root,'evidence');
  const prefix=manifest.runId+'-'+id;
  const {red,green}=manifest.final.evidenceSnapshot.reproduction;
  const role=id===red?'RED':id===green?'GREEN':
    Object.keys(gates).find(k=>gates[k]?.attempts?.includes(id))??run.phase??run.type;
  const row={id,role,status:run.status,backend:run.backend,failure:run.failure?.code??run.failureCode,
    steps:[],checks:[],images:[]};
  const after=await json(join(root,'git-after.json'));
  if(/^[a-f0-9]{40,64}$/.test(after?.head))row.head=after.head;
  if(run.video?.status==='pending'){
    const keep=retention(run,manifest.final,gates);
    row.video={cached:true,keep,startedAtMs:run.video.startedAtMs,bytes:run.video.bytes,
      stopAtMs:run.video.stopAtMs,limited:run.video.limited,
      url:keep?videoUrl(prefix,keep):undefined};
  }else if(run.video)row.video={status:'unavailable'};
  for(const name of ['before-screenshot','screenshot','after-screenshot']){
    for(const ext of ['png','webp']){
      const path='attempts/'+id+'/evidence/'+name+'.'+ext;
      if((await lstat(join(dir,path)).catch(()=>null))?.isFile())row.images.push(path);
    }
  }
  if(run.type==='command'){
    const lines=(await local(join(evidence,'ui-steps.jsonl')))?.trim();
    if(lines)for(const line of lines.split('\n')){
      try{
        const s=JSON.parse(line);
        row.steps.push({index:s.index,action:s.action,status:s.error?'failed':s.skipped?'skipped':'recorded',
          observed:s.error,startedAtMs:s.startedAt,durationMs:s.durationMs});
      }catch{row.gap='脚本步骤记录不完整';}
    }
    return row;
  }
  const planText=await local(join(root,'plan.snapshot.json'));
  if(!planText||!run.planSha256||digest(planText)!==run.planSha256){
    row.gap='计划缺失或摘要不符，无法关联步骤';
    return row;
  }
  try{
    const plan=JSON.parse(planText);
    const result=await json(join(evidence,'field-result.json'))??await json(join(evidence,'result.json'));
    row.plan='attempts/'+id+'/plan.snapshot.json';
    row.launch=plan.launchMode??'cold';
    const checks=scenarioChecks(plan);
    const actual=new Map();
    for(const s of list(result?.steps))actual.set(s.index,actual.has(s.index)?null:s);
    row.steps=plan.steps.map((s,i)=>{
      const step=actual.get(i);
      if(step?.action!==s.action&&!(Number.isInteger(result?.failure?.stepIndex)&&result.failure.stepIndex<i))
        row.gap='部分步骤缺少匹配记录，无法确认执行';
      return stepView(s,i,step?.action===s.action?step:undefined,prefix);
    });
    row.checks=checks;
    if(run.flow){
      const {start,sourceAttempt,checkpoint,boundaries}=run.flow;
      const entries=boundaries.map(({id,index})=>({
        id,index,status:row.steps[index]?.status??'notRun'
      }));
      const reused=entries.filter((b,i)=>b.status==='passed'&&(start==='current'||i>0));
      row.flow={start,sourceAttempt,checkpoint,entries,avoidedSteps:checkpoint*reused.length};
    }
  }catch{row.gap='无法读取计划或执行记录';}
  return row;
}

export async function caseReport(dir,manifest,runs,gates,impact,coverage,timing,events){
  const final=manifest.final;
  const attempts=[];
  for(const run of runs)attempts.push(await execution(dir,run,manifest,gates));
  const cases=new Map();
  const add=(id,description,scope)=>{
    if(!cases.has(id))cases.set(id,{id,description,scope,links:[]});
    return cases.get(id);
  };
  const main=add(impact?.target?.id??'target',impact?.target?.expected??manifest.task,'target');
  for(const s of list(impact?.scenarios))add(s.id,s.description,'regression');
  for(const a of attempts){
    if(['RED','GREEN','target','target-validation'].includes(a.role)&&!a.checks.some(c=>c.id===main.id))
      main.links.push({attempt:a.id,role:a.role,status:a.status});
    for(const check of a.checks){
      const c=add(check.id,check.id,'scenario');
      const statuses=list(check.assertionSteps).map(i=>a.steps[i]?.status);
      c.links.push({attempt:a.id,role:a.role,attemptStatus:a.status,assertions:check.assertionSteps,
        status:statuses.length&&statuses.every(s=>s==='passed')?'passed':statuses.includes('failed')?'failed':'unconfirmed'});
    }
  }
  for(const source of gates.regression?.verificationSources??[]){
    const c=cases.get(source.scenarioId);
    if(c&&!c.links.some(l=>l.attempt===source.attempt))
      c.links.push({attempt:source.attempt,role:source.method,status:'recorded'});
  }
  // A tagged plan can cover several cases in one execution.
  const tagged=new Set(attempts.filter(a=>a.checks.length).map(a=>a.id));
  if(!impact?.target&&cases.size>1&&main.links.every(l=>!l.assertions&&tagged.has(l.attempt)))cases.delete(main.id);
  return {schemaVersion:1,runId:manifest.runId,skill:manifest.skill,task:manifest.task,verdict:final.status,
    media:manifest.media,summary:final.summary,finishedAt:final.finishedAt,totalMs:timing.totalMs,testTotals:final.testTotals,
    gates:['target','existing-tests','regression'].map(id=>({id,status:gates[id]?.status??'NOT_RUN',summary:gates[id]?.summary})),
    cases:[...cases.values()],expectations:coverage.expectations,missingLinks:coverage.missingLinks,
    gaps:events.filter(e=>e.type==='verification-gap').map(e=>e.summary),attempts};
}
