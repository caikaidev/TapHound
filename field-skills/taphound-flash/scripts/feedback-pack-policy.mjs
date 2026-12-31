/** v3.6 deterministic, critical-first archive selection. No OS / ZIP dependencies. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const normalized = path => path.replaceAll('\\', '/');
export function archivePriority(path) {
  const p = normalized(path);
  if (['manifest.json','summary.md','index.json','timeline.jsonl','zip-omissions.txt','zip-manifest.json','metrics.json','timing.json','coverage.json','runtime-context.json'].includes(p)) return 0;
  if (/^gates\/[^/]+\.json$/.test(p) || /^impact\/(?:plan|current)\.json$/.test(p)
      || /^oracle\/(?:plan|current)\.json$/.test(p) || /^tests\/(?:discovery|execution-results)\.json$/.test(p)
      || p === 'verification-gaps.json') return 0;
  if (/^attempts\/\d+\/(?:attempt|oracle-manifest|git-before|git-after|apk-identity)\.json$/.test(p)
      || /^attempts\/\d+\/evidence\/(?:field-result|result|scenario-results|capture-manifest|logcat-meta)\.json$/.test(p)) return 1;
  if (/^attempts\/\d+\/evidence\/ui-steps\.jsonl$/.test(p)) return 2;
  if (/^impact\/versions\//.test(p)||/^oracle\/versions\//.test(p)
      || /^attempts\/\d+\/(?:plan\.snapshot\.json|oracles\/)/.test(p)
      || /^tests\/reports\//.test(p)) return 2;
  if (/^attempts\/\d+\/evidence\//.test(p) || /^attempts\/\d+\/(?:stdout|stderr)\.txt$/.test(p)) return 3;
  return 4;
}
// This describes retention and measured fields, independent of verdict validity.
export function evidenceStatus(runs,policy,timing){
  const included=new Set(policy.included.map(e=>normalized(e.path)));
  const missingSteps=runs.filter(r=>r.ui?.steps>0&&!included.has('attempts/'+r.name+'/evidence/ui-steps.jsonl')).map(r=>r.name);
  const missingCapture=runs.filter(r=>{
    if(!r.ui?.backend&&r.deviceEvidence!=='runner-managed')return false;
    // A launch failure still goes through runner evidence capture, but has no UI probe.
    const failedBeforeProbe=r.uiPreflightStarted===false&&!r.ui&&r.failure?.stepIndex===null&&
      Number.isFinite(r.timingsMs?.appLaunch);
    return !Number.isFinite(r.timingsMs?.deviceCapture)||
      (!failedBeforeProbe&&!Number.isFinite(r.timingsMs?.uiPreflight));
  }).map(r=>r.name);
  const missingDiagnostics=policy.omitted.some(e=>/^attempts\/|^attachments\//.test(normalized(e.path)));
  return {
    performanceEvidenceStatus:timing.unmeasured.length||missingSteps.length||missingCapture.length?'partial':'complete',
    diagnosticEvidenceStatus:missingDiagnostics||missingSteps.length||runs.some(r=>r.status==='interrupted'||r.deviceEvidence==='partial')?'partial':'complete',
    missingSteps,missingCapture
  };
}

export function selectForArchive(entries, limits={maxTotal:70*1024*1024,maxFile:MAX_FILE_BYTES}) {
  const required=new Set((limits.requiredPaths??[]).map(normalized));
  const priority=path=>required.has(normalized(path))?-1:archivePriority(path);
  const ranked=[...entries].sort((a,b)=>priority(a.path)-priority(b.path)||a.path.localeCompare(b.path,'en'));
  const available=new Set(entries.map(e=>normalized(e.path)));
  const included=[],omitted=[],criticalOmitted=[...required].filter(p=>!available.has(p));
  let bytes=0;
  for (const file of ranked) {
    const critical=priority(file.path)<=1;
    const rawLog=/(?:^|\/)logcat(?:[-_.][^/]*)?\.(?:txt|log)$/i.test(normalized(file.path));
    const reason=limits.mode==='review'&&rawLog&&!required.has(normalized(file.path))?'unreferenced-raw-log':file.size>limits.maxFile?'per-file-limit':bytes+file.size>limits.maxTotal?'archive-budget':null;
    if (reason) {omitted.push({...file,reason});if(critical)criticalOmitted.push(file.path);}
    else {included.push(file);bytes+=file.size;}
  }
  return {included,omitted,criticalOmitted,bytes};
}
