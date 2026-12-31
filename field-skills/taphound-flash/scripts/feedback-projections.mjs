/** Runtime identity and measurements for Field feedback cases. */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
export const feedbackRevision='3.25';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function optionalDocument(path){
  try{return await readFile(path);}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function metadata(bytes,key){
  const header=bytes?.toString('utf8').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  const pattern=key==='name'?/^name:[ \t]*["']?([^"'\r\n]+)["']?[ \t]*$/m
    :/^[ \t]*version:[ \t]*["']?([^"'\r\n]+)["']?[ \t]*$/m;
  return header?.match(pattern)?.[1]?.trim()??null;
}
export async function runtimeContext(scripts,skill,skillDir){
  const flashRoot=join(scripts,'..');
  // Standalone packages keep just one discoverable SKILL.md, at their root.
  const flashFile=await optionalDocument(join(flashRoot,'FLASH.md'));
  const embedded=await optionalDocument(join(flashRoot,'..','SKILL.md'));
  const root=embedded?join(flashRoot,'..'):skillDir?resolve(skillDir):join(flashRoot,'..',skill);
  if(embedded&&skillDir)throw Object.assign(Error('Standalone packages use their own SKILL.md. Omit --skill-dir.'),{code:'USAGE'});
  const skillFile=embedded??await optionalDocument(join(root,'SKILL.md'));
  const layout=embedded?'standalone':skillDir?'explicit':'siblings';
  const identity={layout,skillName:metadata(skillFile,'name'),flashName:metadata(flashFile,'name'),
    flashSha256:flashFile?sha(flashFile):null,...(skillDir?{skillDir:root}:{})};
  const version=bytes=>metadata(bytes,'version');
  const files=[];
  for(const name of (await readdir(scripts)).filter(x=>x.endsWith('.mjs')).sort()){
    files.push({name,sha256:sha(await readFile(join(scripts,name)))});
  }
  return {schemaVersion:1,feedbackRevision,...identity,skill,skillVersion:version(skillFile),flashVersion:version(flashFile),skillSha256:skillFile?sha(skillFile):null,runnerSha256:files.find(x=>x.name==='field-runner.mjs')?.sha256??null,scriptsSha256:sha(JSON.stringify(files)),scripts:files,nodeVersion:process.version,platform:process.platform,arch:process.arch};
}
const interval=(a,b)=>{const start=Date.parse(a),end=Date.parse(b);return Number.isFinite(start)&&Number.isFinite(end)&&end>=start?end-start:null;};
export function feedbackMetrics(manifest,runs,events){
  const terminal=runs.filter(r=>r.status!=='interrupted');
  const measured=terminal.map(r=>interval(r.startedAt,r.finishedAt)).filter(x=>x!==null);
  const counts={};const attemptPhaseMs={},timingsMs={};
  for(const r of runs){
    for(const [key,value] of Object.entries(r.timingsMs??{})){
      if(Number.isFinite(value))timingsMs[key]=(timingsMs[key]??0)+value;
    }
    counts[r.status]=(counts[r.status]??0)+1;
    const d=interval(r.startedAt,r.finishedAt);
    if(r.phase&&d!==null)attemptPhaseMs[r.phase]=(attemptPhaseMs[r.phase]??0)+d;
  }
  const phases={};const starts=new Map();let unmatchedPhaseEnds=0;
  for(const e of events){
    if(e.type==='phase-started'&&e.phase){
      const pending=starts.get(e.phase)??[];pending.push(e.at);starts.set(e.phase,pending);
    }else if(e.type==='phase-finished'&&e.phase){
      const pending=starts.get(e.phase);const d=interval(pending?.shift(),e.at);
      if(d===null)unmatchedPhaseEnds++;
      else phases[e.phase]=(phases[e.phase]??0)+d;
    }
  }
  const failureDomains={};
  for(const r of terminal.filter(r=>r.status!=='passed')){
    const key=r.failureDomain??'unknown';failureDomains[key]=(failureDomains[key]??0)+1;
  }
  const confirmedRedIds=new Set(events.filter(e=>e.type==='reproduction-confirmed').map(e=>e.attempt));
  const elapsed=interval(manifest.createdAt,manifest.final?.finishedAt??events.at(-1)?.at??manifest.createdAt);
  return {schemaVersion:1,totalDurationMs:elapsed,attemptCount:runs.length,terminalAttemptCount:terminal.length,incompleteAttemptCount:runs.length-terminal.length,statusCounts:counts,attemptDurationSumMs:measured.reduce((a,b)=>a+b,0),timedAttemptCount:measured.length,attemptPhaseMs,timingsMs,declaredPhaseDurationMs:phases,unmatchedPhaseStarts:[...starts.values()].reduce((n,x)=>n+x.length,0),unmatchedPhaseEnds,failureDomains,confirmedRedCount:runs.filter(r=>r.status==='failed'&&confirmedRedIds.has(r.name)).length,recordedRetryDecisions:events.filter(e=>e.type==='retry'||e.type==='retry-decision').length,oracleRegistrationCount:events.filter(e=>e.type==='oracle-review').length,verificationGapCount:events.filter(e=>e.type==='verification-gap').length,notes:['Attempt and phase durations are cumulative and may overlap; undeclared time is not attributed.','RED and retry counts describe recorded claims, not independent business proof.']};
}
export function coverageProjection(review,currentHash,events){
  const records=events.filter(e=>e.type==='assertion-evaluated'&&e.oracleSha256===currentHash);
  return {schemaVersion:1,oracleSha256:currentHash??null,source:'agent-attestation',machineEnforced:false,expectations:(review?.expectations??[]).map(e=>{
    const assertions=records.filter(r=>r.expectation===e.id).map(({at,attempt,evidence,evidenceSha256,strength,assertionStatus,summary})=>({at,attempt,evidence,evidenceSha256,strength,status:assertionStatus,summary}));
    return {id:e.id,scope:e.scope,when:e.when,then:e.then,confidence:e.confidence,status:assertions.length?'reported-not-independently-verified':'unmapped',assertions};
  })};
}

// Enforce evidence linkage only. The meaning of an observation is still attested.
export function missingLinks(coverage,gates){
  return coverage.expectations.filter(e=>{
    const gate=gates[e.scope];
    const last=e.assertions.at(-1);
    return gate?.status!=='PASS'||gate.oracleSha256!==coverage.oracleSha256||
      last?.status!=='passed'||!['direct','composite'].includes(last.strength)||
      !gate.attempts.includes(last.attempt)||!last.evidenceSha256||
      !last.evidence?.replaceAll('\\','/').startsWith('attempts/'+last.attempt+'/');
  }).map(e=>e.id);
}

export function oracleDiff(before,after){
  const old=new Map(before.expectations.map(e=>[e.id,e]));
  const added=[],changed=[];
  for(const e of after.expectations){
    const prior=old.get(e.id);
    if(!prior)added.push(e.id);
    else {
      const fields=['scope','when','then','confidence','sources'].filter(k=>JSON.stringify(prior[k])!==JSON.stringify(e[k]));
      if(fields.length)changed.push({id:e.id,fields,before:prior,after:e});
    }
    old.delete(e.id);
  }
  const removed=[...old.keys()];
  return {added,removed,changed,potentialCoverageLoss:[...removed,...changed.map(e=>e.id)]};
}
