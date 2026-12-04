import { setTimeout as sleep } from 'node:timers/promises';

export function validateObservationOptions(step, defaultTimeoutMs) {
  if (defaultTimeoutMs !== undefined && (!Number.isSafeInteger(defaultTimeoutMs) || defaultTimeoutMs < 1)) {
    throw Object.assign(new Error('timeoutMs must be a positive integer'), {code:'PLAN_INVALID'});
  }
  if (['expectedBounds','boundsKind'].some(key => Object.hasOwn(step,key))) {
    throw Object.assign(new Error('Flash v1 cannot verify layout bounds'), {code:'PLAN_INVALID'});
  }
  if (step.holdMs === undefined) return;
  const timeoutMs = step.timeoutMs ?? defaultTimeoutMs ?? 10000;
  if (step.action !== 'expect' || !Number.isSafeInteger(step.holdMs) || step.holdMs < 1 || step.holdMs >= timeoutMs) {
    throw Object.assign(new Error('holdMs requires an expect step and a positive duration shorter than its timeout'), {code:'PLAN_INVALID'});
  }
}

// Only wrap reads. A failed read cannot establish that a target was absent.
export async function observeUi(read) {
  try { return await read(); }
  catch (cause) {
    const error = new Error(cause?.message ?? String(cause), { cause });
    error.code = 'UI_OBSERVATION_UNAVAILABLE';
    throw error;
  }
}

export async function waitForTarget(readMatches, target, absent, timeoutMs, holdMs = 0) {
  const deadline = performance.now() + timeoutMs;
  const observations = { valid: 0, unavailable: 0 };
  let since, consecutive = 0, longestMs = 0, sawMatch = false;
  for (;;) {
    let matches, readError;
    try { matches = await readMatches(); }
    catch (error) {
      if (error.code !== 'UI_OBSERVATION_UNAVAILABLE') throw error;
      observations.unavailable++;
      readError = error;
    }
    const now = performance.now();
    if (!readError) {
      observations.valid++;
      if (matches.length > 1) {
        throw Object.assign(new Error(`Target ${JSON.stringify(target)} matched ${matches.length} elements`), { code:'TARGET_AMBIGUOUS' });
      }
    }
    const conditionMet = !readError && (absent ? matches.length === 0 : matches.length === 1);
    if (conditionMet) {
      if (!holdMs) return {match:matches[0]};
      sawMatch = true;
      since ??= now;
      consecutive++;
      const elapsed = Math.floor(now - since);
      longestMs = Math.max(longestMs,elapsed);
      if (consecutive >= 2 && elapsed >= holdMs && now <= deadline) {
        return {match:matches[0], observation:{requiredHoldMs:holdMs, observedMs:elapsed, consecutiveSamples:consecutive}};
      }
    } else {
      since = undefined;
      consecutive = 0;
    }
    const remaining = deadline - now;
    if (remaining <= 0) {
      let failure = readError;
      if (!failure && holdMs && sawMatch) {
        failure = Object.assign(new Error('The expected condition did not hold across the requested samples'), {code:'EXPECT_HOLD_UNVERIFIED'});
      }
      failure ??= Object.assign(new Error(`Target ${JSON.stringify(target)} ${absent ? 'still exists' : 'not found'}`),
        {code:absent ? 'EXPECT_FAILED' : 'TARGET_NOT_FOUND'});
      failure.observations = observations;
      if (holdMs) Object.assign(observations,{requiredHoldMs:holdMs,longestObservedMs:longestMs});
      throw failure;
    }
    const untilHold = since === undefined ? 250 : Math.max(1, Math.ceil(since + holdMs - now));
    await sleep(Math.min(250, Math.ceil(remaining), untilHold));
  }
}

export function stepFailureStatus(code) {
  return ['CRASH_CHECK_UNAVAILABLE','UI_OBSERVATION_UNAVAILABLE','TARGET_AMBIGUOUS','TAP_POINT_AMBIGUOUS','TAP_DISPATCH_UNCONFIRMED','EXPECT_HOLD_UNVERIFIED','STALE_EXPECTATION','FRESHNESS_UNVERIFIED'].includes(code)
    ? 'inconclusive' : 'failed';
}
