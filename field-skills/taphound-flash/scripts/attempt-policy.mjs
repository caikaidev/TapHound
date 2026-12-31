// Apply the same evidence rules at registration and finalization.
const reject=(code,message)=>{throw Object.assign(Error(message),{code});};
export const setupAttempt = a => [a.phase,a.label].some(value=>['build','install'].includes(value?.trim().toLowerCase()));

export function requirePassingAttempt(a, oracleHash) {
  if (setupAttempt(a)) reject('SETUP_NOT_VERIFICATION','Build/install attempts cannot prove acceptance');
  if (a.status!=='passed' || a.exitCode!==0 || a.oracleChangedDuringRun || a.apkAgreement==='mismatched')
    reject('GATE_ATTEMPT_FAILED','Expected a successful attempt with stable evidence');
  if (oracleHash && a.oracleReview?.sha256!==oracleHash)
    reject('STALE_ORACLE','This attempt predates the current Oracle. Rerun the affected test.');
}

export function requireSeparateAttempts(target, regression) {
  if(target?.status==='PASS' && regression?.status==='PASS' &&
      target.attempts.some(id=>regression.attempts.includes(id)))
    reject('GATE_ATTEMPT_REUSED','Target and regression require distinct attempts');
}

export function preChangeAttempts(events) {
  const completed=new Set();
  for (const event of events){
    if(event.type==='code-change')break;
    if(event.type==='attempt-finished')completed.add(event.attempt);
  }
  return completed;
}

export function eligibleRed(a) {
  return a?.status==='failed' && !a.flow && !setupAttempt(a) && !a.spawnError && !a.oracleChangedDuringRun &&
    ![0,126,127].includes(a.exitCode) && !['build','infrastructure','test-script','environment','execution'].includes(a.failureDomain) &&
    !['BUILD_ERROR','SCRIPT_ERROR','INFRA_ERROR','DEVICE_GUARD_ERROR','ENVIRONMENT_ERROR'].includes(a.classification);
}

export function confirmedReproductions(events,attempts) {
  const before=preChangeAttempts(events);
  const runs=new Map(attempts.map(a=>[a.name,a]));
  return events.filter(e=>e.type==='reproduction-confirmed' && e.evidence && e.evidenceSha256 &&
    before.has(e.attempt) && eligibleRed(runs.get(e.attempt)));
}

// Only compare product builds used for final device assertions. RED is deliberately excluded.
export function bindReleaseArtifact(artifacts,identity,id) {
  if(!identity?.serial || !identity.packageName)return;
  const key=JSON.stringify([identity.serial,identity.packageName]);
  const hash=identity.apk?.sha256??null;
  const previous=artifacts.get(key);
  if(previous && previous.hash!==hash)
    reject('APK_BUILD_CHANGED','Attempts '+previous.id+' and '+id+' do not verify the same build. Rerun affected checks on one APK.');
  artifacts.set(key,{hash,id});
}
