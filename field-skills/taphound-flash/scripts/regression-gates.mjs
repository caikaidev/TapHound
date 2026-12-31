import {scenarioChecks} from './plan-schema.mjs';
/** v3.6 feedback gates: immutable impact plans, machine-supported test results and scoped coverage.
 * Gate declarations describe Agent decisions; a PASS is only mechanically admissible when
 * it references actual passing attempts, a stable source snapshot and saved evidence.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, stat, rename, realpath, lstat } from 'node:fs/promises';
import { join, relative, resolve, sep, basename } from 'node:path';
import {readOracleReview} from './oracle-review.mjs';
import {MAX_FILE_BYTES} from './feedback-pack-policy.mjs';
import {fileDigest} from './archive-writer.mjs';
import {requireSource} from './source-snapshot.mjs';
import {reportStamp} from './gradle-tests.mjs';
import {junitCounts} from './junit-counts.mjs';
import {requirePassingAttempt,requireSeparateAttempts,confirmedReproductions,bindReleaseArtifact} from './attempt-policy.mjs';
import {validateArtifactAttempt} from './artifact-binding.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const error = (code, message) => Object.assign(new Error(message), { code });
const safeName = x => typeof x === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(x);
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
async function writeJsonAtomic(path, value) {
  await mkdir(resolve(path,'..'), {recursive:true});
  const tmp=`${path}.${randomUUID()}.tmp`;
  await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
  await rename(tmp,path);
}
function requireInside(root, path) {
  const rel=relative(root,path);
  if(!rel||rel==='..'||rel.startsWith(`..${sep}`)||rel.startsWith('/')||rel.startsWith('\\')) throw error('EVIDENCE_PATH_UNSAFE','Gate evidence must be inside the feedback directory');
  return rel.split(sep).join('/');
}
async function evidencePaths(dir, paths) {
  const found=[];
  for(const entry of paths){
    const path=resolve(dir,entry); const rel=requireInside(dir,path);
    const s=await stat(path).catch(()=>undefined);
    if(!s?.isFile())throw error('GATE_EVIDENCE_MISSING',`Evidence file is missing: ${rel}`);
    if(s.size>MAX_FILE_BYTES)throw error('FEEDBACK_CORE_OMITTED','Gate evidence exceeds 32 MiB: '+rel);
    found.push({path:rel,sha256:await fileDigest(path)});
  }
  return found;
}
const statuses=new Set(['PASS','FAIL','BLOCKED','INCONCLUSIVE','NOT_APPLICABLE']);
const gates=new Set(['target','existing-tests','regression']);
const risks=new Set(['critical','high','medium','low']);
/** Custom scripts attest to their own observations, not independent UI facts. */
export function verifyCustomScenarioReport(report,attempt,attached,observationsByPath={}) {
  if(report?.version!==2||!Array.isArray(report.scenarios)||!report.scenarios.length)
    throw error('CUSTOM_ASSERTION_UNVERIFIED','Custom scenario-results.json must use version 2 with measured assertions; v1 status strings cannot prove PASS');
  const covered=[];
  const refs=new Set(attached.map(x=>x.path));
  for(const scenario of report.scenarios){
    if(!safeName(scenario?.id)||scenario.status!=='passed'||!Array.isArray(scenario.assertions)||!scenario.assertions.length)
      throw error('CUSTOM_ASSERTION_UNVERIFIED','Custom scenario requires id, passed status, and nonempty measured assertions');
    for(const [index,a] of scenario.assertions.entries()){
      const primitive=x=>['string','number','boolean'].includes(typeof x)&&x!==null&&(typeof x!=='number'||Number.isFinite(x));
      const path=a?.evidence;
      if(!safeName(a?.id)||a?.operator!=='equals'||!primitive(a?.expected)||!primitive(a?.actual)||a.actual!==a.expected||
        typeof path!=='string'||!path.startsWith(`attempts/${attempt}/evidence/`)||!refs.has(path))
        throw error('CUSTOM_ASSERTION_UNVERIFIED',`Scenario ${scenario.id} assertions[${index}] requires a matching measured equals assertion and a separate attached evidence file from Attempt ${attempt}`);
      const measurements=observationsByPath[path]?.measurements;
      if(!measurements||Array.isArray(measurements)||typeof measurements!=='object'||
        !Object.prototype.hasOwnProperty.call(measurements,a.id)||
        !primitive(measurements[a.id])||measurements[a.id]!==a.actual)
        throw error('CUSTOM_OBSERVATION_MISMATCH',`Scenario ${scenario.id} assertion ${a.id} does not match the separately captured JSON measurements at ${path}. Expected {"measurements":{"${a.id}":<actual>}}`);
    }
    covered.push(scenario.id);
  }
  return covered;
}
// Exec checks local evidence early. Gate additionally requires explicit attachments.
export async function checkScenarioFiles(dir,attempt,attached){
  const prefix=`attempts/${attempt}/evidence/`;
  const reportPath=prefix+'scenario-results.json';
  const root=join(dir,prefix);
  const info=await lstat(join(dir,reportPath)).catch(e=>{
    if(!attached && e.code==='ENOENT')return null;
    throw e;
  });
  if(!info)return [];
  const base=await realpath(root);
  if(base!==join(await realpath(dir),'attempts',attempt,'evidence'))
    throw error('EVIDENCE_PATH_UNSAFE','Custom evidence directory must stay inside its attempt');
  async function load(path){
    const file=join(dir,path);
    const metadata=await lstat(file).catch(()=>null);
    if(!metadata?.isFile()||metadata.size>MAX_FILE_BYTES||!((await realpath(file)).startsWith(base+sep)))
      throw error('CUSTOM_ASSERTION_UNVERIFIED',`Missing, unsafe or oversized evidence: ${path}`);
    return readJson(file).catch(()=>{throw error('CUSTOM_ASSERTION_UNVERIFIED',`Invalid JSON: ${path}`);});
  }
  const data=await load(reportPath);
  const observations=Object.create(null);
  for(const scenario of Array.isArray(data?.scenarios)?data.scenarios:[]){
    for(const a of Array.isArray(scenario?.assertions)?scenario.assertions:[]){
      const path=a?.evidence;
      if(typeof path!=='string'||Object.hasOwn(observations,path))continue;
      if(!path.startsWith(prefix)||path===reportPath||requireInside(dir,resolve(dir,path))!==path)
        throw error('CUSTOM_ASSERTION_UNVERIFIED',`Expected a separate observation under ${prefix}: ${path}`);
      if(attached&&!attached.some(entry=>entry.path===path))
        throw error('CUSTOM_ASSERTION_UNVERIFIED',`Attach measurement with --evidence ${path}`);
      observations[path]=await load(path);
    }
  }
  return verifyCustomScenarioReport(data,attempt,attached??Object.keys(observations).map(path=>({path})),observations);
}
const gradleHint=' For Gradle, use exec --gradle-tests PLAN.json or ./gradlew <testTask> --rerun (Gradle 7.6+). For older Gradle only, use ./gradlew <testTask> --rerun-tasks --no-build-cache.';
export function regressionHint(ids){
  return `Include all ${ids.length} required scenarios in ONE regression gate: ${ids.map(id=>'--scenario '+id).join(' ')}. Repeat --attempt and --evidence for separate passing runs with unchanged source, Oracle and APK, or use one chained run.`;
}
function uniq(arr){return [...new Set(arr)];}
export async function saveImpact(dir, file, git, checkOnly=false) {
  const plan=await readJson(resolve(file));
  if(plan?.version!==1||typeof plan.changeIntent!=='string'||!plan.changeIntent.trim()||typeof plan.target?.id!=='string'||!safeName(plan.target.id)||typeof plan.target?.expected!=='string'||!plan.target.expected.trim()||!Array.isArray(plan.scenarios)||!Array.isArray(plan.existingTests)||!Array.isArray(plan.risks)) throw error('IMPACT_INVALID','Impact plan requires version=1, changeIntent, target{id,expected}, scenarios[], existingTests[], risks[]');
  const ids=new Set();
  for(const s of plan.scenarios){
    if(!safeName(s?.id)||ids.has(s.id)||!['preserve','changed'].includes(s.intent)||!risks.has(s.risk)||typeof s.description!=='string'||!s.description.trim()||typeof s.required!=='boolean') throw error('IMPACT_INVALID','Scenario needs unique id, intent, risk, description and explicit required boolean');
    ids.add(s.id);
  }
  if(ids.has(plan.target.id))throw error('IMPACT_INVALID','target must be separate from regression scenarios');
  const testIds=new Set();
  for(const t of plan.existingTests){
    if(!safeName(t?.id)||testIds.has(t.id)||typeof t.command!=='string'||!t.command.trim()||typeof t.required!=='boolean')throw error('IMPACT_INVALID','Existing test needs unique id, command and required boolean');
    testIds.add(t.id);
  }
  for(const r of plan.risks){
    if(!safeName(r?.id)||!risks.has(r.severity)||typeof r.reason!=='string'||typeof r.blocking!=='boolean')throw error('IMPACT_INVALID','Risk needs id, severity, reason, blocking');
  }
  if(checkOnly)return {status:'valid',requiredScenarios:plan.scenarios.filter(x=>x.required).map(x=>x.id),requiredTests:plan.existingTests.filter(x=>x.required).map(x=>x.id)};
  const raw=Buffer.from(JSON.stringify(plan,null,2)+'\n');
  const digest=sha(raw);
  const dirPath=join(dir,'impact'); await mkdir(join(dirPath,'versions'),{recursive:true});
  const version=`versions/${Date.now()}-${digest.slice(0,10)}.json`;
  await writeFile(join(dirPath,version),raw,{flag:'wx',mode:0o600});
  await writeJsonAtomic(join(dirPath,'current.json'),{version:1,sha256:digest,versionPath:`impact/${version}`,registeredAt:new Date().toISOString(),gitFingerprint:codeFingerprint(git)});
  await writeJsonAtomic(join(dirPath,'plan.json'),plan);
  return {sha256:digest,versionPath:`impact/${version}`,requiredScenarios:plan.scenarios.filter(s=>s.required).map(s=>s.id),requiredTests:plan.existingTests.filter(t=>t.required).map(t=>t.id)};
}
export async function currentImpact(dir) {
  const index=await readJson(join(dir,'impact','current.json')).catch(()=>undefined);
  if(!index)throw error('IMPACT_REQUIRED','Record an impact plan before any PASS/FIXED gate');
  const plan=await readJson(join(dir,'impact','plan.json'));
  if(sha(Buffer.from(JSON.stringify(plan,null,2)+'\n'))!==index.sha256)throw error('IMPACT_MUTATED','Current impact plan changed outside the versioned recorder');
  return {index,plan};
}
export function codeFingerprint(git){
  if(git?.available===false||!git?.head)return null;
  return sha(JSON.stringify({head:git.head,diffSha256:git.diffSha256,stagedDiffSha256:git.stagedDiffSha256,
    // Content changes are covered by diff hashes; status is retained for untracked files.
    untrackedContentSha256:git.untrackedContentSha256,untracked:(git.status??'').split('\n').filter(line=>line.startsWith('?? ')).sort()}));
}
export function parseTestReport(text, path){
  const counts=junitCounts(text);
  if(counts)return {format:'junit',...counts,source:path};
  // node --test TAP summary. Ignore subtest summaries; final aggregate is last match.
  const matches={tests:[...text.matchAll(/^# tests (\d+)\s*$/gm)],pass:[...text.matchAll(/^# pass (\d+)\s*$/gm)],fail:[...text.matchAll(/^# fail (\d+)\s*$/gm)],skip:[...text.matchAll(/^# skipped (\d+)\s*$/gm)]};
  if(matches.tests.length && matches.pass.length && matches.fail.length){
    const last=k=>Number(matches[k].at(-1)[1]);return {format:'node-tap',tests:last('tests'),passed:last('pass'),failures:last('fail'),skipped:matches.skip.length?last('skip'):0,source:path};
  }
  throw error('TEST_REPORT_UNRECOGNIZED',`Cannot parse actual test counts from ${path}; supply JUnit XML or Node TAP output`);
}
export async function captureTestReports(dir, list, firstAttemptAt, {checkOnly,stamps,expected}={}){
  const results=[];
  if(!checkOnly)await mkdir(join(dir,'tests','reports'),{recursive:true});
  for(const path of list){
    const source=resolve(path), info=await stat(source).catch(()=>undefined);
    if(!info?.isFile()||info.size>4*1024*1024)throw error('TEST_REPORT_MISSING',`Test report missing or too large: ${source}`);
    if(stamps&&stamps.get(source)===await reportStamp(source))
      throw error('TEST_REPORT_STALE','Report unchanged during execution: '+source+gradleHint);
    if(firstAttemptAt && info.mtimeMs < firstAttemptAt-1500)throw error('TEST_REPORT_STALE',`Test report predates the recorded test attempt: ${source}`+gradleHint);
    const bytes=await readFile(source), digest=sha(bytes);
    const text=bytes.toString('utf8');
    const parsed=parseTestReport(text,source);
    // A restored Gradle cache can have a fresh mtime but an old suite timestamp.
    // Only compare unambiguous offset-bearing timestamps; other formats retain the mtime check.
    if(parsed.format==='junit'&&firstAttemptAt){
      for(const tag of text.matchAll(/<testsuite\b[^>]*>/g)){
        const stamp=tag[0].match(/\btimestamp=["']([^"']+)["']/)?.[1];
        if(stamp&&/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp)&&Date.parse(stamp)<firstAttemptAt-1500)
          throw error('TEST_REPORT_STALE', 'JUnit suite timestamp predates the recorded test attempt: '+source+gradleHint);
      }
    }
    if(expected){
      const name=expected.get(source);
      const suite=text.replace(/<!--[\s\S]*?-->/g,'').match(/<testsuite\b[^>]*\sname=["']([^"']+)["']/)?.[1];
      if(parsed.format!=='junit'||suite!==name)
        throw error('TEST_REPORT_MISMATCH','Expected JUnit class '+name+' in '+source);
    }
    if(checkOnly){results.push({...parsed,sha256:digest});continue;}
    const file=join(dir,'tests','reports',`${Date.now()}-${randomUUID().slice(0,8)}-${basename(path).replace(/[^\w.-]/g,'_')}`);
    await writeFile(file,bytes,{flag:'wx',mode:0o600});
    results.push({...parsed,sha256:digest,saved:requireInside(dir,file)});
  }
  return results;
}
async function readAttempt(dir,id){
  if(!/^\d{3,}$/.test(id))throw error('ATTEMPT_INVALID',`Invalid attempt id ${id}`);
  const value=await readJson(join(dir,'attempts',id,'attempt.json')).catch(()=>undefined);
  if(!value)throw error('ATTEMPT_INVALID',`Attempt ${id} was not recorded`);
  return value;
}
async function saveGateSnapshot(dir,gate,record){
  const root=join(dir,'gates');await mkdir(join(root,'history'),{recursive:true});
  await writeFile(join(root,'history',`${Date.now()}-${gate}-${randomUUID().slice(0,8)}.json`),JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
  await writeJsonAtomic(join(root,`${gate}.json`),record);
}
async function checkFlowGate(dir,id,attempt,key){
  if(!attempt.flow)return;
  if(key!=='regression')throw error('FLOW_REGRESSION_ONLY','Shared flows can only prove regressions');
  const root=join(dir,'attempts',id);
  for(const [file,hash] of [['plan.snapshot.json',attempt.planSha256],['evidence/field-result.json',attempt.resultSha256]]){
    if(!hash||await fileDigest(join(root,file)).catch(()=>null)!==hash)
      throw error('FLOW_STALE','Missing or changed regression flow evidence');
  }
}
export async function gate(dir,input,git,deviceBinding,scope){
  if(!gates.has(input.gate)||!statuses.has(input.status))throw error('GATE_INVALID','gate needs --gate target|existing-tests|regression and --status PASS|FAIL|INCONCLUSIVE|BLOCKED|NOT_APPLICABLE');
  const {index,plan}=await currentImpact(dir);
  const selected=uniq(input.attempts??[]);
  if(input.status==='PASS'&&['target','regression'].includes(input.gate)){
    const next={...await readGates(dir),[input.gate]:{status:'PASS',attempts:selected}};
    requireSeparateAttempts(next.target,next.regression);
  }
  const attached=await evidencePaths(dir,input.evidence??[]);
  if(!input.summary?.trim())throw error('GATE_INVALID','Each gate requires --summary');
  if(!attached.length)throw error('GATE_EVIDENCE_MISSING','Each gate needs evidence files saved inside the feedback directory');
  const attempts=await Promise.all(selected.map(id=>readAttempt(dir,id)));
  const fingerprint=codeFingerprint(git);
  const isPass=input.status==='PASS';
  if(isPass||input.status==='NOT_APPLICABLE')requireSource(git,scope);
  let oracleHash=null;
  if(isPass && (input.gate==='target'||input.gate==='regression')) {
    const saved=await readOracleReview(dir).catch(e=>{if(e?.code==='ENOENT')throw error('ORACLE_REQUIRED','Record oracle review with source-backed expectations before target/regression PASS');throw e;});
    const scope=input.gate==='target'?'target':'regression';
    if(saved.review.expectations.some(x=>x.scope===scope&&x.confidence==='uncertain')||saved.review.uncertainties.some(x=>x.blocking))throw error('ORACLE_UNRESOLVED','Essential expectation provenance is uncertain; cannot mark gate PASS');
    if(!saved.review.expectations.some(x=>x.scope===scope&&x.confidence==='supported'))throw error('ORACLE_UNSUPPORTED',`No supported ${scope} expectation with provenance`);
    oracleHash=saved.current.sha256;
  }
  if(isPass&&selected.length===0)throw error('GATE_ATTEMPT_MISSING','PASS gate requires --attempt NNN');
  if(isPass&&!attached.some(e=>selected.some(id=>e.path.startsWith(`attempts/${id}/`))))throw error('GATE_EVIDENCE_MISSING','PASS gate needs evidence from the referenced passing attempt, not just a plan or agent note');
  if(isPass)for(const a of attempts)requirePassingAttempt(a,oracleHash);
  if(isPass&&deviceBinding && attempts.some(a=>a.device && a.device!==deviceBinding))throw error('DEVICE_CONFLICT','Gate attempt used a different device');
  if(isPass){
    for(let i=0;i<selected.length;i++){
      await checkFlowGate(dir,selected[i],attempts[i],input.gate);
      await validateArtifactAttempt(dir,selected[i],attempts[i]);
      await verifySourceAtAttempt(dir,selected[i],fingerprint,scope);
    }
  }
  if(input.status==='NOT_APPLICABLE'&&input.gate==='target')throw error('GATE_INVALID','Target verification cannot be not-applicable');
  let reports=[];
  const verificationSources=[];
  // One validator for machine test evidence regardless of the logical gate.
  if(isPass&&(input.gate==='existing-tests'||input.reports?.length||attempts.some(a=>a.testReports?.length))){
    const saved=attempts.flatMap(a=>a.testReports??[]);
    for(const report of saved){
      const path=resolve(dir,report.saved);
      requireInside(dir,path);
      if(!report.saved.startsWith('tests/reports/')||await fileDigest(path).catch(()=>null)!==report.sha256)
        throw error('GATE_EVIDENCE_CHANGED','Saved execution report changed: '+report.saved);
    }
    const extra=(input.reports??[]).filter(file=>!saved.some(r=>r.source===resolve(file)));
    reports=saved.concat(await captureTestReports(dir,extra,Math.min(...attempts.map(x=>Date.parse(x.startedAt))),{checkOnly:input.checkOnly}));
    const totals=testTotals(reports);
    if(!totals.tests||reports.some(r=>r.failures>0||r.passed===0))
      throw error('TEST_REPORT_EMPTY','PASS needs a nonempty machine report with no failures and at least one passed test');
  }
  if(isPass&&input.gate==='regression'&&!reports.length){
    for(const id of selected){
      const stdout=await readFile(join(dir,'attempts',id,'stdout.txt'),'utf8').catch(()=>'');
      if(/^\s*> Task :[^\r\n]*:?(?:test\w*UnitTest|test\w*AndroidTest|test)(?:\s|$)/mi.test(stdout))
        throw error('TEST_REPORT_REQUIRED','Gradle test-backed regression requires actual --test-report evidence');
    }
  }
  if(input.gate==='existing-tests'){
    const relevant=plan.existingTests.filter(t=>t.required).map(t=>t.id);
    if(input.status==='NOT_APPLICABLE'){
      if(relevant.length)throw error('GATE_INVALID','Cannot skip required existing tests');
      const discovery=await readJson(join(dir,'tests','discovery.json')).catch(()=>undefined);
      if(!discovery||discovery.version!==1||!discovery.scanComplete||!discovery.affectedSources?.length)
        throw error('TEST_DISCOVERY_REQUIRED','Existing tests N/A requires a complete source-scoped test discovery snapshot; run feedback discover');
      if(discovery.candidateTests?.length)
        throw error('TEST_CANDIDATES_UNREVIEWED',`Existing tests N/A refused: ${discovery.candidateTests.length} potential related tests were found`);
      if(!attached.some(e=>e.path==='tests/discovery.json'))
        throw error('TEST_DISCOVERY_EVIDENCE','Attach --evidence tests/discovery.json for NOT_APPLICABLE');
      if(fingerprint!==null&&discovery.gitFingerprint!==fingerprint)
        throw error('STALE_DISCOVERY','Tests were discovered before the current source changes; rerun feedback discover');
      const plannedSources=(plan.changedSymbols??[]).map(x=>x.file).filter(Boolean);
      const missing=plannedSources.filter(file=>!discovery.affectedSources.includes(file.replaceAll('\\','/')));
      if(missing.length)throw error('TEST_DISCOVERY_INCOMPLETE',`Test discovery did not cover changed source files: ${missing.join(', ')}`);
    }else if(isPass){
      if(relevant.some(id=>!(input.tests??[]).includes(id)))throw error('GATE_COVERAGE_MISSING',`Required existing tests not covered: ${relevant.filter(id=>!(input.tests??[]).includes(id)).join(', ')}`);

    }
  }
  if(input.gate==='regression'){
    const required=plan.scenarios.filter(s=>s.required).map(s=>s.id);
    if(input.status==='NOT_APPLICABLE'&&required.length)throw error('GATE_INVALID','Cannot skip required regressions');
    if(isPass&&required.some(id=>!(input.scenarios??[]).includes(id)))throw error('GATE_COVERAGE_MISSING',`Required regression scenarios not covered: ${required.filter(id=>!(input.scenarios??[]).includes(id)).join(', ')}. ${regressionHint(required)}`);
    if((input.scenarios??[]).some(id=>!plan.scenarios.some(s=>s.id===id)))throw error('GATE_INVALID','Unknown regression scenario');
    if(isPass){
      const declared=new Set();
      for(const id of selected){
        const runPlan=await readJson(join(dir,'attempts',id,'plan.snapshot.json')).catch(()=>undefined);
        if(!runPlan)continue;
        const result=await readJson(join(dir,'attempts',id,'evidence','field-result.json')).catch(async()=>await readJson(join(dir,'attempts',id,'evidence','result.json')).catch(()=>undefined));
        for(const check of scenarioChecks(runPlan)){
          if(!Array.isArray(check.assertionSteps)||!check.assertionSteps.length)continue;
          if(check.assertionSteps.every(index=>Number.isInteger(index)&&['expect','expectActivity','waitAll'].includes(runPlan.steps?.[index]?.action)&&result?.steps?.some(step=>step.index===index&&step.status==='passed'&&step.action===runPlan.steps[index].action))){
            declared.add(check.id);
            verificationSources.push({scenarioId:check.id,attempt:id,method:'runner-step'});
          }
        }
      }
      for(const entry of attached){
        if(!/^attempts\/\d+\/evidence\/scenario-results\.json$/.test(entry.path))continue;
        const attempt=entry.path.split('/')[1];if(!selected.includes(attempt))continue;
        for(const scenarioId of await checkScenarioFiles(dir,attempt,attached)){
          declared.add(scenarioId);
          verificationSources.push({scenarioId,attempt,method:'external-measurements',attestation:'custom-script'});
        }
      }
      if((input.scenarios??[]).some(id=>!declared.has(id)))throw error('GATE_SCENARIO_EVIDENCE','Regression scenario IDs must be present in a frozen Plan v2 assertion step (scenario), a v1 plan scenarioIds[] or a passing attempt evidence/scenario-results.json with positive assertions');
    }
  }
  if(input.gate==='target'&&isPass && (input.scenarios?.length||input.tests?.length))throw error('GATE_INVALID','Target gate does not accept regression scenarios or test ids');
  const result={version:1,gate:input.gate,status:input.status,summary:input.summary,recordedAt:new Date().toISOString(),impactSha256:index.sha256,codeFingerprint:fingerprint,attempts:selected,evidence:attached,reports,scenarios:uniq(input.scenarios??[]),tests:uniq(input.tests??[]),verificationSources,device:deviceBinding??null,...(oracleHash?{oracleSha256:oracleHash}:{})};
  if(!input.checkOnly)await saveGateSnapshot(dir,input.gate,result);
  return {gate:input.gate,status:input.status,attempts:selected,reports:reports.map(x=>({tests:x.tests,passed:x.passed,failures:x.failures})),impactSha256:index.sha256};
}
export async function readGates(dir){
  const result={};for(const key of gates)result[key]=await readJson(join(dir,'gates',`${key}.json`)).catch(()=>null);return result;
}
export async function verifySourceAtAttempt(dir,id,fingerprint,scope){
  for(const name of ['git-before.json','git-after.json']){
    const snapshot=await readJson(join(dir,'attempts',id,name)).catch(()=>null);
    requireSource(snapshot,scope);
    if(codeFingerprint(snapshot)!==fingerprint)
      throw error('STALE_ATTEMPT','Attempt '+id+' did not execute against the current source snapshot');
  }
}

export async function validateCompletion(dir,mode,git,attempts,events,deviceBinding,scope){
  const {index,plan}=await currentImpact(dir);
  const list=await readGates(dir);
  const fingerprint=codeFingerprint(git);
  const oracle=await readOracleReview(dir).catch(e=>{if(e?.code==='ENOENT')throw error('ORACLE_REQUIRED','Record source-backed oracle review before successful completion');throw e;});
  requireSource(git,scope);
  requireSeparateAttempts(list.target,list.regression);
  const artifacts=new Map();
  for(const key of gates){
    const g=list[key];
    if(!g||!['PASS','NOT_APPLICABLE'].includes(g.status))throw error('GATE_INCOMPLETE',`Cannot ${mode}; ${key} gate has not passed`);
    if(g.impactSha256!==index.sha256)throw error('STALE_GATE',`${key} gate belongs to an older impact plan`);
    if((key==='target'||key==='regression')&&g.status==='PASS'&&g.oracleSha256!==oracle.current.sha256)throw error('STALE_ORACLE','Oracle source or expectation changed after the gate; rerun affected tests');
    if(g.codeFingerprint!==fingerprint)throw error('STALE_GATE',`${key} gate was recorded before source changes; rerun tests`);
    if(deviceBinding && g.device!==deviceBinding && !(g.status==='NOT_APPLICABLE' && g.device===null))throw error('DEVICE_CONFLICT',`${key} gate device binding changed`);
    for(const e of g.evidence){
      const file=resolve(dir,e.path);requireInside(dir,file);
      const digest=await fileDigest(file).catch(()=>undefined);
      if(!digest||digest!==e.sha256)throw error('GATE_EVIDENCE_CHANGED',`${key} gate evidence was deleted or modified`);
    }
    for(const r of g.reports??[]){
      const file=resolve(dir,r.saved);requireInside(dir,file);
      const info=await stat(file).catch(()=>null);
      if(!info?.isFile()||info.size>4*1024*1024)throw error('GATE_EVIDENCE_CHANGED','Missing or oversized saved report');
      const bytes=await readFile(file).catch(()=>null);
      if(!bytes||sha(bytes)!==r.sha256)throw error('GATE_EVIDENCE_CHANGED',key+' gate test report was deleted or modified');
      const parsed=parseTestReport(bytes.toString('utf8'),r.source);
      if(Object.keys(parsed).some(k=>parsed[k]!==r[k]))
        throw error('TEST_REPORT_CHANGED','Saved counts disagree with the original report');
    }
    if(key==='existing-tests' && g.status==='PASS'){
      const totals=testTotals(g.reports);
      if(!totals.passed||totals.failures)throw error('TEST_REPORT_CHANGED','Missing or failing test reports');
    }
    if(g.status==='PASS'){
      for(const a of g.attempts){
        const actual=await readAttempt(dir,a);
        await checkFlowGate(dir,a,actual,key);
        requirePassingAttempt(actual,key==='existing-tests'?null:oracle.current.sha256);
        await verifySourceAtAttempt(dir,a,fingerprint,scope);
        const identity=await validateArtifactAttempt(dir,a,actual);
        if(key!=='existing-tests' || actual.deviceVerification)bindReleaseArtifact(artifacts,identity,a);
      }
    }
  }
  if(plan.risks.some(r=>r.blocking))throw error('BLOCKING_RISK','Impact plan contains blocking unverified risks');
  const requiredTests=plan.existingTests.filter(t=>t.required).map(t=>t.id);
  const requiredRegressions=plan.scenarios.filter(s=>s.required).map(s=>s.id);
  if(requiredTests.some(t=>!list['existing-tests'].tests.includes(t)))throw error('GATE_COVERAGE_MISSING','Not all required existing tests are covered');
  if(requiredRegressions.some(s=>!list.regression.scenarios.includes(s)))throw error('GATE_COVERAGE_MISSING','Not all required regression scenarios are covered');
  if(mode==='FIXED'){
    const claims=confirmedReproductions(events,attempts);
    const greenId=list.target.attempts.at(-1),green=await readAttempt(dir,greenId);
    if(!claims.length)throw error('VERDICT_UNSUPPORTED','FIXED requires a confirmed RED reproduction');
    const red=attempts.findLast(a=>Number(a.name)<Number(greenId) && claims.some(e=>e.attempt===a.name) &&
      a.type===green.type && a.oracleSha256===green.oracleSha256 && a.oracleReview?.sha256===green.oracleReview.sha256);
    if(!red||Number(red.name)>=Number(greenId))throw error('VERDICT_UNSUPPORTED','FIXED requires preceding confirmed RED and target GREEN using the exact same frozen oracle');
    const redClaims=claims.filter(e=>e.attempt===red.name);
    let redEvidenceValid=false;
    for(const claim of redClaims){
      const path=resolve(dir,claim.evidence);requireInside(join(dir,'attempts',red.name),path);
      const digest=await fileDigest(path).catch(()=>null);
      if(digest===claim.evidenceSha256)redEvidenceValid=true;
    }
    if(!redEvidenceValid)throw error('GATE_EVIDENCE_CHANGED','Confirmed RED evidence was deleted or modified');
    if(red.oracleChangedDuringRun||green.oracleChangedDuringRun)throw error('VERDICT_UNSUPPORTED','RED/GREEN test oracle changed during execution');
    if(green.type==='command'&&!green.oracleFiles?.some(f=>f.available))throw error('VERDICT_UNSUPPORTED','FIXED via exec requires a saved script or explicit test source');
    if(green.type==='command'&&/gradlew|mvnw|npm|pnpm|yarn/i.test(green.command.join(' '))&&green.explicitOracleCount<1)throw error('VERDICT_UNSUPPORTED','Test wrapper requires explicit --oracle-file');
    return {impactSha256:index.sha256,gates:list,red:red.name,green:greenId};
  }
  return {impactSha256:index.sha256,gates:list};
}

// Count only the current existing-tests gate, never stale copies from gate history.
export function testTotals(reports=[]){
  const result={reports:0,tests:0,passed:0,failures:0,skipped:0};
  const sources=new Set();
  for(const report of reports){
    if(sources.has(report.source))throw error('TEST_REPORT_DUPLICATE','Repeated test report: '+report.source);
    sources.add(report.source);
    result.reports++;
    for(const key of ['tests','passed','failures','skipped'])result[key]+=report[key];
  }
  return result;
}
