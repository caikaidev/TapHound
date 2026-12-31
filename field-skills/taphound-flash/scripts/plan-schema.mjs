import {validateV2} from './plan-v2.mjs';
import {validateTarget} from './ui-locator.mjs';
import {indexFreshnessChecks} from './action-freshness.mjs';
import {validateObservationOptions} from './ui-observation.mjs';
const fail=(code,message)=>Object.assign(Error(message),{code});
const message=error=>error.message;
const ACTIONS = ['tap', 'type', 'back', 'expect', 'expectActivity', 'wait'];
const LOG_FIELDS = ['tag', 'tagRegex', 'messageContains', 'messageRegex', 'rawContains', 'rawRegex'];
export function validatePlan(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || ![1,2].includes(data.version) || !Array.isArray(data.steps) || !data.steps.length || data.steps.length > 50) throw fail('PLAN_INVALID', 'Expected flash plan version 1 or 2 with 1..50 steps');
  if(data.version===2)validateV2(data);
  if (typeof data.packageName !== 'string' || !/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(data.packageName)) throw fail('PLAN_INVALID', 'Invalid packageName');
  if (data.activity !== undefined && (typeof data.activity !== 'string' || !data.activity)) throw fail('PLAN_INVALID', 'Invalid activity');
  if (data.launchMode !== undefined && !['launcher','activity'].includes(data.launchMode) && !(data.version===2&&data.launchMode==='current')) throw fail('PLAN_INVALID','Invalid launchMode for plan version');
  if (data.launchTimeoutMs !== undefined && (!Number.isSafeInteger(data.launchTimeoutMs) || data.launchTimeoutMs < 1)) throw fail('PLAN_INVALID','launchTimeoutMs must be a positive integer');
  for (const [i, s] of data.steps.entries()) {
    if (!s || (data.version===1&&!ACTIONS.includes(s.action))) throw fail('PLAN_INVALID', `Invalid action at step ${i}`);
    validateObservationOptions(s,data.timeoutMs);
    if (['tap', 'expect'].includes(s.action)) {
      const t = s.target;
      try { validateTarget(t); } catch (error) { throw fail('PLAN_INVALID', `Invalid target at step ${i}: ${message(error)}`); }
    }
    if (s.action === 'type' && (typeof s.text !== 'string' || !s.text)) throw fail('PLAN_INVALID', `Invalid type text at step ${i}`);
    if (s.action === 'expectActivity' && (typeof s.activity !== 'string' || !s.activity)) throw fail('PLAN_INVALID', `Invalid activity at step ${i}`);
    if (s.action === 'wait' && (!Number.isInteger(s.ms) || s.ms < 1)) throw fail('PLAN_INVALID', `Invalid wait duration at step ${i}`);
    if (s.timeoutMs !== undefined && (!Number.isInteger(s.timeoutMs) || s.timeoutMs < 1)) throw fail('PLAN_INVALID', `Invalid timeout at step ${i}`);
    if (s.absent !== undefined && (s.action !== 'expect' || typeof s.absent !== 'boolean')) throw fail('PLAN_INVALID', `Invalid absent flag at step ${i}`);
  }
  indexFreshnessChecks(data.steps);
  if (data.verificationMode !== undefined && !['smoke', 'full'].includes(data.verificationMode)) throw fail('PLAN_INVALID', 'verificationMode must be smoke or full');
  if (data.logChecks !== undefined) {
    if (!Array.isArray(data.logChecks) || !data.logChecks.length || data.logChecks.length > 30) throw fail('PLAN_INVALID', 'logChecks must contain 1..30 checks');
    const ids = new Set();
    for (const check of data.logChecks) {
      if (!check || typeof check !== 'object' || Array.isArray(check) || typeof check.id !== 'string' || !/^[a-z][\w-]{0,63}$/.test(check.id) || ids.has(check.id)) throw fail('PLAN_INVALID', 'logChecks need distinct ids');
      ids.add(check.id);
      if (!Number.isInteger(check.fromStep) || check.fromStep < 0 || check.fromStep >= data.steps.length) throw fail('PLAN_INVALID', `logCheck ${check.id} has invalid fromStep`);
      if (check.toStep !== undefined && (!Number.isInteger(check.toStep) || check.toStep < check.fromStep || check.toStep >= data.steps.length)) throw fail('PLAN_INVALID', `logCheck ${check.id} has invalid toStep`);
      if (!LOG_FIELDS.some(k=>check[k] !== undefined)) throw fail('PLAN_INVALID', `logCheck ${check.id} needs an application-derived matching predicate`);
      for (const field of LOG_FIELDS) if (check[field] !== undefined) {
        if (typeof check[field] !== 'string' || !check[field] || check[field].length > 512) throw fail('PLAN_INVALID', `Invalid ${field} in ${check.id}`);
        if (field.endsWith('Regex')) { try { new RegExp(check[field]); } catch { throw fail('PLAN_INVALID', `Invalid regex in ${check.id}`); } }
      }
      if (check.minCount !== undefined && (!Number.isInteger(check.minCount) || check.minCount < 0)) throw fail('PLAN_INVALID', `Invalid minCount in ${check.id}`);
      if (check.maxCount !== undefined && (!Number.isInteger(check.maxCount) || check.maxCount < 0 || (check.minCount !== undefined && check.maxCount < check.minCount))) throw fail('PLAN_INVALID', `Invalid maxCount in ${check.id}`);
      if (check.timeoutMs !== undefined && (!Number.isInteger(check.timeoutMs) || check.timeoutMs < 0 || check.timeoutMs > 20000)) throw fail('PLAN_INVALID', `Invalid log timeout in ${check.id}`);
      if (check.orderGroup !== undefined && (typeof check.orderGroup !== 'string' || !check.orderGroup)) throw fail('PLAN_INVALID', `Invalid orderGroup in ${check.id}`);
      if (check.sourceRef !== undefined && (typeof check.sourceRef !== 'string' || !check.sourceRef)) throw fail('PLAN_INVALID', `Invalid sourceRef in ${check.id}`);
    }
  }
  if(data.scenarioIds!==undefined){
    if(!Array.isArray(data.scenarioIds)||data.scenarioIds.some(id=>typeof id!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(id))||new Set(data.scenarioIds).size!==data.scenarioIds.length)throw fail('PLAN_INVALID','scenarioIds must be unique identifiers');
    if(!Array.isArray(data.scenarioChecks)||data.scenarioChecks.length!==data.scenarioIds.length)throw fail('PLAN_INVALID','Each scenarioId needs an independent scenarioChecks assertion mapping');
    if(new Set(data.scenarioChecks.map(check=>check?.id)).size!==data.scenarioIds.length)throw fail('PLAN_INVALID','Repeated scenario mapping');
    const usedIndices=new Set();
    for(const check of data.scenarioChecks){
      if(!data.scenarioIds.includes(check?.id)||!Array.isArray(check.assertionSteps)||!check.assertionSteps.length)throw fail('PLAN_INVALID','scenarioChecks needs id and nonempty assertionSteps[]');
      for(const idx of check.assertionSteps){
        if(!Number.isInteger(idx)||idx<0||idx>=data.steps.length||!['expect','expectActivity','waitAll'].includes(data.steps[idx].action))throw fail('PLAN_INVALID','scenarioChecks can reference only assertion step indices');
        if(usedIndices.has(idx))throw fail('PLAN_INVALID','Independent regression scenarios must not share the same sole assertion step');
        usedIndices.add(idx);
      }
    }
  }
  // A test with only tapping is a smoke action, not an acceptance test.
  if (!data.steps.some(x => x.action === 'expect' || x.action === 'expectActivity' || x.action==='waitAll')) throw fail('PLAN_INVALID', 'At least one independent outcome assertion is required');
  return data;
}

// Resolve coverage from the frozen plan, never from a runner's self-reported IDs.
export function scenarioChecks(plan){
  if(plan.version!==2) return (plan.scenarioChecks??[]).filter(c=>plan.scenarioIds?.includes(c.id));
  const groups=new Map();
  for(const [index,step] of plan.steps.entries()){
    if(!step.scenario) continue;
    if(!groups.has(step.scenario)) groups.set(step.scenario,[]);
    groups.get(step.scenario).push(index);
  }
  return [...groups].map(([id,assertionSteps])=>({id,assertionSteps}));
}
