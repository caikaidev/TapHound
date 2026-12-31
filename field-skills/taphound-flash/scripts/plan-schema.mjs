import {validateTarget} from './ui-locator.mjs';
import {indexFreshnessChecks} from './action-freshness.mjs';

// Keep indices stable for Logcat windows, regression coverage and RED/GREEN comparison.
const fields = {
  tap:['target'], tapIfPresent:['target'], longPress:['target','durationMs'],
  swipe:['from','to','durationMs'], type:['text'], back:[],
  expect:['target','absent','holdMs','newSinceAction'],
  waitAll:['targets','holdMs'], expectActivity:['activity'], dump:[]
};
const LOG_FIELDS = ['tag', 'tagRegex', 'messageContains', 'messageRegex', 'rawContains', 'rawRegex'];
const invalid = message => { throw Object.assign(Error(message),{code:'PLAN_INVALID'}); };
const int = (n,min,max) => Number.isSafeInteger(n) && n>=min && n<=max;
const activityName = s => typeof s==='string' && /^\.?[A-Za-z_][\w$]*(\.[A-Za-z_][\w$]*)*$/.test(s);

export function validatePlan(plan) {
  if(plan?.version!==2) invalid('Only Plan v2 is supported. See references/plan-v2.md.');
  if(!Array.isArray(plan.steps)||!plan.steps.length||plan.steps.length>50) invalid('Expected 1..50 steps');
  if(typeof plan.packageName!=='string'||!/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(plan.packageName)) invalid('Invalid packageName');
  if(plan.launchMode!==undefined&&!['current','launcher','activity'].includes(plan.launchMode)) invalid('Invalid launchMode');
  const allowed = ['version','packageName','activity','device','launchMode','launchTimeoutMs','timeoutMs',
    'steps','verificationMode','logChecks'];
  for(const key of Object.keys(plan)) if(!allowed.includes(key)) invalid('Unknown Plan v2 field '+key);
  if(plan.device!==undefined && (typeof plan.device!=='string'||!plan.device.trim())) invalid('Invalid device');
  if(plan.timeoutMs!==undefined&&!int(plan.timeoutMs,1,120000)) invalid('Invalid timeoutMs');
  if(plan.launchTimeoutMs!==undefined && !int(plan.launchTimeoutMs,1,120000)) invalid('Invalid launchTimeoutMs');
  if(plan.activity!==undefined && (!activityName(plan.activity)||['current','launcher'].includes(plan.launchMode)))
    invalid('Specify a valid activity only for activity launch');
  if(plan.launchMode==='activity' && !plan.activity) invalid('Missing activity');

  for(const [index,step] of plan.steps.entries()){
    const bad = detail => invalid('Step '+index+': '+detail);
    if(!step || typeof step.action!=='string'||!Object.hasOwn(fields,step.action)) bad('unknown action');
    const assertion=['expect','expectActivity','waitAll'].includes(step.action);
    if(step.scenario!==undefined&&(!assertion||typeof step.scenario!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(step.scenario)))
      bad('scenario requires an assertion and a valid scenario ID');
    const keys=fields[step.action];
    for(const key of Object.keys(step)) if(!['action','timeoutMs','scenario',...keys].includes(key)) bad('unknown field '+key);
    const timeout=step.timeoutMs===undefined ? plan.timeoutMs??10000 : step.timeoutMs;
    if(!int(timeout,1,120000)) bad('invalid timeoutMs');
    if(step.holdMs!==undefined&&!int(step.holdMs,1,timeout-1)) bad('holdMs must be positive and shorter than the timeout');
    if(step.absent!==undefined&&typeof step.absent!=='boolean') bad('invalid absent flag');
    const checkTarget=(target,key)=>{
      try { validateTarget(target); }
      catch(error){
        if(error.code!=='PLAN_INVALID') throw error;
        bad(key+': '+error.message);
      }
    };
    if(keys.includes('target')) checkTarget(step.target,'target');
    if(step.action==='type' && (typeof step.text!=='string'||!step.text)) bad('missing text');
    if(step.action==='expectActivity'&&!activityName(step.activity)) bad('invalid activity');
    if(step.durationMs!==undefined&&!int(step.durationMs,1,10000)) bad('invalid durationMs');
    if(step.action==='swipe') for(const point of [step.from,step.to]){
      if(!Array.isArray(point)||point.length!==2||!point.every(n=>int(n,0,65535))) bad('expected [x,y]');
    }
    if(step.action==='waitAll'){
      if(!Array.isArray(step.targets)||!int(step.targets.length,2,64)) bad('expected 2..64 selectors');
      step.targets.forEach((target,i)=>checkTarget(target,'targets['+i+']'));
    }
  }
  if(!['expect','expectActivity','waitAll'].includes(plan.steps.findLast(s=>s.action!=='dump')?.action))
    invalid('End the workflow with an assertion');
  if(!plan.steps.some(s=>s.action==='waitAll'||s.action==='expectActivity'||(s.action==='expect'&&!s.absent)))
    invalid('Include a positive business assertion');
  indexFreshnessChecks(plan.steps);
  if(plan.verificationMode!==undefined&&!['smoke','full'].includes(plan.verificationMode)) invalid('verificationMode must be smoke or full');
  if(plan.logChecks!==undefined) validateLogChecks(plan);
  return plan;
}

function validateLogChecks(data) {
  if (!Array.isArray(data.logChecks) || !data.logChecks.length || data.logChecks.length > 30) invalid('logChecks must contain 1..30 checks');
  const ids = new Set();
  for (const check of data.logChecks) {
    if (!check || typeof check !== 'object' || Array.isArray(check) || typeof check.id !== 'string' || !/^[a-z][\w-]{0,63}$/.test(check.id) || ids.has(check.id)) invalid('logChecks need distinct ids');
    ids.add(check.id);
    if (!Number.isInteger(check.fromStep) || check.fromStep < 0 || check.fromStep >= data.steps.length) invalid(`logCheck ${check.id} has invalid fromStep`);
    if (check.toStep !== undefined && (!Number.isInteger(check.toStep) || check.toStep < check.fromStep || check.toStep >= data.steps.length)) invalid(`logCheck ${check.id} has invalid toStep`);
    if (!LOG_FIELDS.some(k=>check[k] !== undefined)) invalid(`logCheck ${check.id} needs an application-derived matching predicate`);
    for (const field of LOG_FIELDS) if (check[field] !== undefined) {
      if (typeof check[field] !== 'string' || !check[field] || check[field].length > 512) invalid(`Invalid ${field} in ${check.id}`);
      if (field.endsWith('Regex')) { try { new RegExp(check[field]); } catch { invalid(`Invalid regex in ${check.id}`); } }
    }
    if (check.minCount !== undefined && (!Number.isInteger(check.minCount) || check.minCount < 0)) invalid(`Invalid minCount in ${check.id}`);
    if (check.maxCount !== undefined && (!Number.isInteger(check.maxCount) || check.maxCount < 0 || (check.minCount !== undefined && check.maxCount < check.minCount))) invalid(`Invalid maxCount in ${check.id}`);
    if (check.timeoutMs !== undefined && (!Number.isInteger(check.timeoutMs) || check.timeoutMs < 0 || check.timeoutMs > 20000)) invalid(`Invalid log timeout in ${check.id}`);
    if (check.orderGroup !== undefined && (typeof check.orderGroup !== 'string' || !check.orderGroup)) invalid(`Invalid orderGroup in ${check.id}`);
    if (check.sourceRef !== undefined && (typeof check.sourceRef !== 'string' || !check.sourceRef)) invalid(`Invalid sourceRef in ${check.id}`);
  }
}

// Resolve coverage from the frozen plan, never from a runner's self-reported IDs.
export function scenarioChecks(plan){
  if(plan.version!==2) return [];
  const groups=new Map();
  for(const [index,step] of plan.steps.entries()){
    if(!step.scenario) continue;
    if(!groups.has(step.scenario)) groups.set(step.scenario,[]);
    groups.get(step.scenario).push(index);
  }
  return [...groups].map(([id,assertionSteps])=>({id,assertionSteps}));
}
