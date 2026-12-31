import { selectMatches } from './ui-locator.mjs';

const failure = (code, message) => Object.assign(new Error(message), {code});

export const isMutation = action => ['tap','type','back','longPress','swipe','tapIfPresent'].includes(action);

// Used in preflight (including probe) and at run time. Each expectation belongs
// to its nearest preceding mutation, not a plan-wide "before" screenshot.
export function indexFreshnessChecks(steps) {
  const byAction = new Map();
  let action;
  for (const [index,step] of steps.entries()) {
    if (isMutation(step.action)) action = index;
    if (step.newSinceAction !== undefined && (step.action !== 'expect' || step.absent === true || typeof step.newSinceAction !== 'boolean')) {
      throw failure('PLAN_INVALID', `newSinceAction only applies to positive expect at step ${index}`);
    }
    if (step.newSinceAction !== true) continue;
    if (action === undefined) throw failure('PLAN_INVALID','newSinceAction requires a preceding mutation');
    if (steps[action].action === 'tapIfPresent') {
      throw failure('PLAN_INVALID','newSinceAction cannot follow an optional tapIfPresent. Assert immediately after the required action.');
    }
    if (!byAction.has(action)) byAction.set(action,[]);
    byAction.get(action).push(index);
  }
  return byAction;
}

export function createActionFreshness(steps, {packageName, readNodes}) {
  const byAction = indexFreshnessChecks(steps), proofs = new Map();
  return {
    // Called after any target polling and before sending input.
    // Coordinate hits already carry the exact layout used to choose the point.
    async dispatch(index, send, hitNodes, recordDispatch, readFrame = readNodes) {
      const inject=()=>{
        recordDispatch?.(Date.now());
        return send();
      };
      const checks = byAction.get(index);
      if (!checks) return inject();
      const nodes = hitNodes ?? await readFrame?.();
      if(!Array.isArray(nodes))throw failure('FRESHNESS_UNVERIFIED','Missing pre-action hierarchy');
      for (const check of checks) {
        const target = steps[check].target;
        const matches = selectMatches(nodes,target,packageName);
        if (matches.length > 1) throw failure('TARGET_AMBIGUOUS', `Freshness target for expect[${check}] is ambiguous before action[${index}]; input not sent`);
        if (matches.length === 1) throw failure('STALE_EXPECTATION', `Target for expect[${check}] already exists before action[${index}]; input not sent`);
      }
      // A failed or unconfirmed dispatch cannot mint freshness evidence.
      const result = await inject();
      for (const check of checks) proofs.set(check,index);
      return result;
    },

    evidenceFor(index) {
      if (steps[index].newSinceAction !== true) return undefined;
      if (!proofs.has(index)) throw failure('FRESHNESS_UNVERIFIED', `Missing pre-action observation for expect[${index}]`);
      return {verifiedNotPresentBeforeAction:true, sourceAction:proofs.get(index)};
    }
  };
}
