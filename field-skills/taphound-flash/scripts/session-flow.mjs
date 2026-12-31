// Expand an explicitly selected navigation prefix into one ordinary Plan v2.
// Only plan instructions are reusable. Every boundary is a fresh waitAll.
import {readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {digest} from './local-history.mjs';
import {validatePlan} from './plan-schema.mjs';
import {requirePassingAttempt} from './attempt-policy.mjs';
import {requireSource} from './source-snapshot.mjs';
import {verifySourceAtAttempt,codeFingerprint} from './regression-gates.mjs';

const invalid=message=>{throw Object.assign(Error(message),{code:'FLOW_INVALID'});};
const stale=message=>{throw Object.assign(Error(message),{code:'FLOW_STALE'});};
const assertion=s=>['expect','waitAll','expectActivity'].includes(s.action);
const exact=t=>t.match===undefined||t.match==='exact';
function fields(value,allowed){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))
    invalid('Expected an object with only '+allowed.join(', '));
}

export function isFlowCheckpointFailure(flow,failure){
  const index=failure?.stepIndex;
  return Number.isInteger(index)&&index>=0&&
    (index<flow.boundaries[0].index||flow.boundaries.some(b=>b.index===index))&&
    ['EXPECT_FAILED','ACTIVITY_MISMATCH','LEFT_APP'].includes(failure.code);
}

export function expandFlow(spec,source){
  fields(spec,['version','sourceAttempt','checkpoint','start','navigationIds','cases']);
  const {sourceAttempt,checkpoint,start,navigationIds,cases}=spec;
  if(spec.version!==1||typeof sourceAttempt!=='string'||!/^\d{3,4}$/.test(sourceAttempt)||
     !['current','navigate'].includes(start)||!Number.isInteger(checkpoint)||checkpoint<1||
     !Array.isArray(cases)||!cases.length||cases.length>25||!Array.isArray(navigationIds))
    invalid('Expected version 1, sourceAttempt, checkpoint, start, navigationIds and cases');
  validatePlan(source);
  if(source.version!==2||source.logChecks||source.verificationMode==='full')
    invalid('Only UI-only Plan v2 sources can supply navigation');
  const entry=source.steps[checkpoint];
  if(entry?.action!=='waitAll'||!entry.targets.every(exact)||
     new Set(entry.targets.map(t=>JSON.stringify([t.id,t.text,t.desc]))).size!==entry.targets.length)
    invalid('Checkpoint must be a waitAll with distinct exact selectors');
  const prefix=source.steps.slice(0,checkpoint);
  const taps=[];
  for(const step of prefix){
    if(step.scenario||step.newSinceAction||step.absent||step.holdMs)invalid('Cannot skip a business assertion or freshness guard');
    if(step.action==='tap'&&step.target.id&&exact(step.target))taps.push(step.target.id);
    else if(!assertion(step))invalid('Navigation supports only exact resource ID taps and positive observations');
  }
  if(!taps.length||JSON.stringify(taps)!==JSON.stringify(navigationIds))
    invalid('List all authorized navigation-only tap IDs in order');
  if(start==='navigate'&&source.launchMode==='current'&&!assertion(prefix[0]))
    invalid('Navigation from current requires a verified starting screen');
  // Never credit a previous scenario for a boundary assertion.
  const guard={...entry};
  delete guard.scenario;
  const steps=start==='navigate'?[...prefix]:[];
  const boundaries=[];
  const ids=new Set();
  for(const item of cases){
    fields(item,['id','steps']);
    if(typeof item.id!=='string'||!/^[A-Za-z][\w-]{0,79}$/.test(item.id)||ids.has(item.id)||
        !Array.isArray(item.steps)||!item.steps.length||item.steps.some(s=>!s||s.scenario!==undefined))
      invalid('Each case needs a unique id and untagged steps');
    ids.add(item.id);
    // In particular, newSinceAction cannot reach into a previous case.
    validatePlan({version:2,packageName:source.packageName,timeoutMs:source.timeoutMs,steps:item.steps});
    boundaries.push({id:item.id,index:steps.length});
    steps.push(guard,...item.steps.map(s=>assertion(s)?{...s,scenario:item.id}:s));
  }
  const plan={...source,steps};
  if(start==='current'){
    plan.launchMode='current';
    delete plan.activity;
  }
  validatePlan(plan);
  return {plan,flow:{sourceAttempt,checkpoint,start,boundaries}};
}

export async function sessionFlow(dir,manifest,spec){
  const id=spec?.sourceAttempt;
  if(typeof id!=='string'||!/^\d{3,4}$/.test(id))invalid('Expected a local source attempt number');
  const root=await realpath(dir);
  const load=async name=>{
    const path=join(root,'attempts',id,name);
    if(await realpath(path).catch(()=>null)!==path)stale('Missing or redirected source evidence');
    return readFile(path);
  };
  const attempt=JSON.parse(await load('attempt.json'));
  const binding=attempt.flowSource;
  if(!binding||!manifest.runId||binding.runId!==manifest.runId||attempt.device!==manifest.deviceBinding?.serial||
     !attempt.device||attempt.type!=='device'||attempt.flow)stale('Choose a passing built-in plan from this journal and device');
  requirePassingAttempt(attempt);
  const bytes=await load('plan.snapshot.json');
  const result=await load('evidence/field-result.json');
  if(digest(bytes)!==attempt.planSha256||digest(result)!==binding.resultSha256)stale('Source plan or result changed');
  const source=JSON.parse(bytes);
  const executed=JSON.parse(result);
  const {plan,flow}=expandFlow(spec,source);
  if(executed.status!=='passed'||executed.device!==attempt.device||
     !source.steps.slice(0,flow.checkpoint+1).every((s,i)=>{
       const actual=executed.steps?.[i];
       return actual?.index===i&&actual.action===s.action&&actual.status==='passed'&&!actual.observation?.skipped;
     }))stale('Source navigation was not observed');
  return {plan,flow:{...flow,sourcePlanSha256:attempt.planSha256,sourceResultSha256:binding.resultSha256},
    apkSha256:binding.apkSha256,oracle:attempt.oracleReview?.sha256,crashCheck:attempt.requiredCrashCheck};
}

export async function checkFlowBindings(dir,session,manifest,git,apk,oracle){
  if(!session.apkSha256||apk.agreement!=='matched'||apk.apk?.sha256!==session.apkSha256)
    stale('APK changed or could not be verified');
  if(session.oracle!==oracle?.sha256)stale('Oracle changed');
  requireSource(git,manifest.sourceScope);
  await verifySourceAtAttempt(dir,session.flow.sourceAttempt,codeFingerprint(git),manifest.sourceScope);
}
