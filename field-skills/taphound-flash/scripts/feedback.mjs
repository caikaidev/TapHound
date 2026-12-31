#!/usr/bin/env node
/** TapHound append-only local feedback journal and evidence packager.
 * No npm dependencies. Does not transmit any data; ZIP is local and may contain secrets.
 */
import {sessionFlow,checkFlowBindings,isFlowCheckpointFailure} from './session-flow.mjs';
import {caseReport} from './case-report.mjs';
import {renderReport} from './report-html.mjs';
import {pruneMedia,startVideo,settleVideos} from './review-media.mjs';
import {searchHistory,remember} from './case-history.mjs';
import {validatePlan} from './plan-schema.mjs';
import {checkCapabilities} from './plan-v2.mjs';
import {timingReport,gateFailures,timingKeys,workPhases} from './timing.mjs';
import {probeSummary} from './feedback-diagnostics.mjs';
import {gradlePlan,reportStamp,protectPipeline} from './gradle-tests.mjs';
import {savePerformance,home} from './local-history.mjs';
import {startSession} from './ui-session.mjs';
import {backends} from './ui-backends.mjs';
import {appProcessState} from './adb-process.mjs';
import { optimizeScreenshot } from './screenshot-compression.mjs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, readFile, writeFile, readdir, stat, copyFile, open, rename, chmod } from 'node:fs/promises';
import { resolve, join, dirname, relative, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {isUploadPart,prepareUploads} from './split-feedback.mjs';
import {fileDigest,writeArchive} from './archive-writer.mjs';
import {internalEntry,checkPublication,sealJournal,withJournalWriter} from './journal-transaction.mjs';
import process from 'node:process';
import {captureTestReports,checkScenarioFiles, regressionHint, saveImpact, gate as recordGate, validateCompletion, readGates, testTotals, codeFingerprint} from './regression-gates.mjs';
import {discoverTests} from './test-discovery.mjs';
import {MAX_FILE_BYTES,selectForArchive,evidenceStatus} from './feedback-pack-policy.mjs';
import {isDeviceWrapper,priorApkBindings,validateArtifactAttempt} from './artifact-binding.mjs';
import {saveOracleReview,readOracleReview} from './oracle-review.mjs';
import {runtimeContext,feedbackMetrics,coverageProjection,missingLinks,oracleDiff} from './feedback-projections.mjs';
import {captureGit,sourceScope} from './source-snapshot.mjs';
import {eligibleRed,preChangeAttempts,setupAttempt,confirmedReproductions} from './attempt-policy.mjs';
import {writeCheckResult} from './check-result.mjs';

const execFileAsync = promisify(execFile);
const SELF = dirname(fileURLToPath(import.meta.url));
const JSONL = 'timeline.jsonl';
const MAX_ZIP_BYTES = 70 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_ORACLE_BYTES = 512 * 1024;
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const EVIDENCE_TIMEOUT_MS = 9500;
const ACCEPTED = new Set(['PASS','FAIL','INCONCLUSIVE','BLOCKED','FIXED','NOT_REPRODUCED','FAILED']);
const TYPES = new Set(['observation','diagnosis','code-change','plan-changed','assertion-changed','backend-changed','reproduction-confirmed','reproduction-not-observed','retry','environment','instrumentation','risk','note','build','install','verification-gap','oracle-error','impact-changed','test-discovery','regression-plan','regression-failure','test-failure','device-binding','requirement-resolved','retry-decision','phase-started','phase-finished','preflight-completed','scope-changed','scenario-state','assertion-evaluated']);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const errText = err => err instanceof Error ? err.message : String(err);
const now = () => new Date().toISOString();
function fault(code, message) { return Object.assign(new Error(message), { code }); }
function print(obj) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); }
function parse(argv) {
  const [command, ...args] = argv;
  if (!['history','start','phase','event','run','exec','finish','status','attach','impact','gate','discover','oracle','export','write-check-result'].includes(command)) throw fault('USAGE','Usage: feedback.mjs history|start|phase|event|run|exec|impact|oracle|discover|gate|finish|status|attach|export|write-check-result --dir PATH [options]');
  const o = { command, flags: {}, positional: [], oracleFiles: [], attempts: [], scenarios: [], tests: [], reports: [], evidence: [], sources: [], symbols: [], testSourceSets: [] };
  let afterDash = false;
  for (let i=0;i<args.length;i++) {
    if (!afterDash && args[i] === '--') { afterDash = true; continue; }
    if (afterDash) { o.positional.push(args[i]); continue; }
    if (!args[i].startsWith('--')) throw fault('USAGE',`Unexpected argument ${args[i]}; use -- to separate exec command`);
    const key = args[i].slice(2);
    if(command==='phase'&&key==='to'){
      if(o.flags.to||![...workPhases,'stop'].includes(args[i+1]))throw fault('USAGE','Use phase --to '+[...workPhases,'stop'].join('|'));
      o.flags.to=args[++i];
      continue;
    }
    if (['require-crash-check','require-logcat','reinstall-if-needed','check-only'].includes(key)) { o.flags[key] = true; continue; }
    if (!['flow','query','media','gradle-tests','dir','skill','skill-dir','task','type','summary','details','file','label','plan','device','backend','ui-backend','ui-profile','status','runner','oracle-file','apk','package','attempt','evidence','gate','scenario','test','test-report','project','source','symbol','test-source-set','phase','expectation','strength','mode','review-file'].includes(key)) throw fault('USAGE',`Unknown flag: ${args[i]}`);
    const v = args[++i];
    if (!v || v.startsWith('--')) throw fault('USAGE',`Missing value for --${key}`);
    if(key==='test-source-set'){
      if(command!=='discover' || !/^[A-Za-z][\w-]*$/.test(v))throw fault('USAGE','discover --test-source-set expects a source set name');
      o.testSourceSets.push(v);
      continue;
    }
    if(key === 'source') o.sources.push(v); else if(key === 'symbol') o.symbols.push(v); else if (key === 'oracle-file') o.oracleFiles.push(v); else if(key === 'attempt' && command==='gate') o.attempts.push(v); else if(key === 'scenario') o.scenarios.push(v); else if(key === 'test') o.tests.push(v); else if(key === 'test-report') o.reports.push(v); else if(key === 'evidence' && command==='gate') o.evidence.push(v); else o.flags[key] = v;
  }
  if(o.flags['gradle-tests']&&command!=='exec')throw fault('USAGE','--gradle-tests belongs to exec');
  if(o.flags['check-only']&&!['impact','gate'].includes(command)&&!o.flags['gradle-tests'])throw fault('USAGE','Use --check-only with impact, gate or exec --gradle-tests');
  if(o.flags['skill-dir']&&(command!=='start'||!['tap-check','tap-fix'].includes(o.flags.skill)))
    throw fault('USAGE','--skill-dir belongs to start --skill tap-check|tap-fix and points to the directory containing SKILL.md');
  if(command==='run'&&o.flags.backend&&!['auto',...backends].includes(o.flags.backend))
    throw fault('USAGE','Use --backend auto|mobile-mcp|android-cli|adb');
  if(o.flags['ui-profile']&&!o.flags['ui-backend'])o.flags['ui-backend']='auto';
  if(o.flags['ui-backend']&&(command!=='exec'||!o.flags.package||o.flags.backend||
    !['auto',...backends].includes(o.flags['ui-backend'])||(o.flags['ui-profile']&&o.flags['ui-backend']!=='auto')))
    throw fault('USAGE','exec --ui-backend auto|mobile-mcp|android-cli|adb requires --package. Use --ui-profile only with auto. Omit --backend.');
  if (o.flags['reinstall-if-needed'] && !['exec','run'].includes(command)) throw fault('USAGE','--reinstall-if-needed belongs to exec or run');
  if (o.flags['review-file'] && command !== 'write-check-result') throw fault('USAGE','--review-file belongs to write-check-result after finish');
  if(o.flags.flow&&(command!=='run'||o.flags.phase!=='regression'||o.flags.plan||o.flags.runner||o.flags['reinstall-if-needed']))
    throw fault('USAGE','Use run --flow FILE --phase regression without --plan, --runner or --reinstall-if-needed');
  if(o.flags.query&&command!=='history')throw fault('USAGE','--query belongs to history');
  if(o.flags.media&&(command!=='start'||!['lite','standard','video'].includes(o.flags.media)))
    throw fault('USAGE','start --media lite|standard|video');
  if(command==='history'){
    if(!o.flags.query?.trim())throw fault('USAGE','history --query TEXT from the project root');
    return o;
  }
  if (!o.flags.dir) throw fault('USAGE','--dir is required');
  if(command==='phase'&&!o.flags.to)throw fault('USAGE','Use phase --to NAME or phase --to stop');
  if(command==='start'&&o.flags.phase&&!workPhases.includes(o.flags.phase))throw fault('USAGE','Start with --phase '+workPhases.join('|'));
  o.dir = resolve(o.flags.dir);
  if(o.flags.phase&&!/^[a-z][a-z0-9-]{0,79}$/.test(o.flags.phase))throw fault('USAGE','--phase needs a stable lowercase phase identifier');
  if(o.flags.mode&&!['review','full'].includes(o.flags.mode))throw fault('USAGE','--mode must be review or full');
  return o;
}
function assertInside(root, path) {
  const rel = relative(root,path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('/') || rel.includes(`..${sep}`)) throw fault('PATH_UNSAFE','File is outside feedback directory');
  return rel;
}
async function atomicJson(path,value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value,null,2)+'\n', {flag:'wx',mode:0o600});
  await rename(temp,path);
}
async function readJson(path) { return JSON.parse(await readFile(path,'utf8')); }
async function loaded(dir) {
  try { const m = await readJson(join(dir,'manifest.json')); if (m.schemaVersion !== 1) throw fault('INVALID_FEEDBACK','Unsupported manifest'); return m; }
  catch(e) { if (e?.code === 'ENOENT') throw fault('NOT_STARTED','First run: feedback.mjs start --dir PATH --skill NAME --task DESCRIPTION'); throw e; }
}
async function requireOpen(dir) {
  const manifest=await loaded(dir);
  if(manifest.final)throw fault('ALREADY_FINISHED','Finished case is read-only; create a new linked case for further verification');
  return manifest;
}
async function timeline(dir, data) {
  const handle = await open(join(dir,JSONL),'a',0o600);
  try { await handle.write(JSON.stringify({at:now(),...data})+'\n'); await handle.sync(); }
  finally { await handle.close(); }
}
async function events(dir) {
  const content = await readFile(join(dir,JSONL),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e));
  return content.split('\n').filter(Boolean).map(row=>JSON.parse(row));
}
/** Snapshot execution oracles: command text alone is insufficient for a shell script. */
function invokedScriptPaths(command) {
  const ext = /\.(?:sh|bash|zsh|mjs|cjs|js|ts|py|rb|kts)$/i;
  const shell = /^(?:bash|sh|zsh|python3?|node|ruby)$/i;
  const result = [];
  for (let i=0; i<command.length; i++) {
    const arg = command[i];
    if (arg.startsWith('-') || /^[A-Za-z_][\w]*=/.test(arg)) continue;
    if (ext.test(arg) || /^\.\/?(?:gradlew|mvnw|[^/\s]+\.sh)$/.test(arg)) result.push(arg);
    else if (i>0 && shell.test(basename(command[i-1])) && !arg.startsWith('-')) result.push(arg);
  }
  return [...new Set(result)];
}
async function snapshotOracles(attempt, command, extraFiles=[]) {
  const candidates=[...new Set([...invokedScriptPaths(command),...extraFiles])];
  const snapshots=[];
  await mkdir(join(attempt,'oracles'),{recursive:true});
  for(const entry of candidates) {
    const file=resolve(entry);
    let bytes,info;
    try { info=await stat(file); if(!info.isFile() || info.size>MAX_ORACLE_BYTES) throw new Error('not a regular file or larger than 512 KiB'); bytes=await readFile(file); }
    catch(e) { snapshots.push({path:file,available:false,error:errText(e)});continue; }
    const saved=`oracles/${String(snapshots.length+1).padStart(3,'0')}-${basename(file).replace(/[^a-zA-Z0-9_.-]/g,'_')}`;
    await writeFile(join(attempt,saved),bytes,{flag:'wx',mode:0o600});
    snapshots.push({path:file,available:true,sha256:sha(bytes),size:bytes.length,snapshot:saved,explicit:extraFiles.some(x=>resolve(x)===file)});
  }
  const oracleSha256=sha(JSON.stringify({command,files:snapshots.map(({path,available,sha256,error})=>({path,available,sha256,error}))}));
  await atomicJson(join(attempt,'oracle-manifest.json'),{version:1,commandSha256:sha(JSON.stringify(command)),oracleSha256,files:snapshots});
  return {oracleSha256,oracleFiles:snapshots,explicitOracleCount:snapshots.filter(x=>x.explicit&&x.available).length};
}
async function commandBytes(executable,args,{timeoutMs=EVIDENCE_TIMEOUT_MS,maxBuffer=8*1024*1024}={}) {
  const result=await execFileAsync(executable,args,{timeout:timeoutMs,maxBuffer,encoding:'buffer'});
  return Buffer.isBuffer(result.stdout)?result.stdout:Buffer.from(result.stdout);
}
async function writeCaptured(path, bytes) { await writeFile(path,bytes,{flag:'wx',mode:0o600});return basename(path); }
/** Device evidence is best-effort and never changes the tested command's exit code. */
async function deviceEvidence(serial,packageName,out,phase,caseDir,ui) {
  if (!serial || !packageName) return {status:'notRequested'};
  const evidence={phase,serial,packageName};
  async function screenshot(){
    try {
      const png=join(out,`${phase}-screenshot.png`);
      await writeCaptured(png,await commandBytes(process.env.ADB||'adb',['-s',serial,'exec-out','screencap','-p']));
      evidence.screenshot=basename(png);
      evidence.screenshotAtMs=Date.now();
    }
    catch(e) { evidence.screenshotError=errText(e); }
    if(evidence.screenshot){
      const saved=await optimizeScreenshot(join(out,evidence.screenshot),caseDir);
      evidence.screenshot=basename(saved.path);
      if(saved.compression)evidence.screenshotCompression=saved.compression;
    }
  }
  async function windows(){
    try {
      const windows=await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','dumpsys','window','windows']);
      if(!/Window #\d+|Window\{/.test(windows.toString()))throw Error('No window entries returned by dumpsys window windows');
      evidence.windows=await writeCaptured(join(out,`${phase}-windows.txt`),windows);
      evidence.windowsAtMs=Date.now();
    } catch(e) { evidence.windowsError=errText(e); }
  }
  async function hierarchy(){
    if(ui){
      evidence.uiBackend=ui.stats.backend;
      try {
        const nodes=await ui.capture(phase);
        if(!nodes.length)throw Error('Empty UI capture');
        evidence.hierarchy=await writeCaptured(join(out,`${phase}-hierarchy.json`),JSON.stringify(nodes));
        evidence.hierarchyAtMs=Date.now();
      }catch(e){evidence.hierarchyError=errText(e);}
    }else{
      const remote=`/sdcard/taphound-feedback-${randomUUID()}.xml`;
      try {
        const dump=await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','uiautomator','dump',remote]);
        if(/ERROR:|null root node|FAILED/i.test(dump.toString()))throw Error(dump.toString().trim());
        evidence.hierarchy=await writeCaptured(join(out,`${phase}-hierarchy.xml`),await commandBytes(process.env.ADB||'adb',['-s',serial,'exec-out','cat',remote]));
        evidence.hierarchyAtMs=Date.now();
      } catch(e) { evidence.hierarchyError=errText(e); }
      finally { await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','rm','-f',remote],{timeoutMs:3000}).catch(()=>{}); }
    }
  }
  async function activity(){
    try { evidence.activity=(await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','dumpsys','activity','activities'],{maxBuffer:1024*1024})).toString('utf8').split('\n').filter(x=>/mResumedActivity|topResumedActivity/.test(x)).slice(0,3); }
    catch(e) { evidence.activityError=errText(e); }
  }
  // Finish all reads before the next mutation, even on an unexpected codec error.
  const captures=await Promise.allSettled([screenshot(),windows(),hierarchy(),activity()]);
  const failed=captures.find(result=>result.status==='rejected');
  if(failed)throw failed.reason;
  evidence.status=evidence.screenshot && evidence.hierarchy && evidence.windows?'complete':'partial';
  return evidence;
}
async function devicePackageIdentity(serial,packageName,apkPath,attempt) {
  const identity={serial:serial??null,packageName:packageName??null,at:now(),apk:null,installed:null,agreement:'unverified'};
  if(apkPath) {
    try { const file=resolve(apkPath);const info=await stat(file);if(!info.isFile()||info.size>300*1024*1024) throw new Error('APK must be a regular file no larger than 300 MiB');const sha256=await fileDigest(file);
      const after=await stat(file);
      if(['ino','dev','size','mtimeMs','ctimeMs'].some(k=>info[k]!==after[k]))throw Error('APK changed while hashing');
      identity.apk={path:file,sha256,bytes:info.size}; }
    catch(e) { identity.apk={path:resolve(apkPath),error:errText(e)}; }
  }
  if(serial && packageName) {
    try {
      const paths=(await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','pm','path',packageName])).toString('utf8').trim().split(/\r?\n/).filter(x=>x.startsWith('package:')).map(x=>x.slice(8));
      const dumpsys=(await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','dumpsys','package',packageName],{maxBuffer:3*1024*1024})).toString('utf8');
      const versionName=dumpsys.match(/\bversionName=([^\s]+)/)?.[1];
      const versionCode=dumpsys.match(/\bversionCode=(\d+)/)?.[1];
      identity.installed={apkPaths:paths,versionName:versionName??null,versionCode:versionCode??null};
      if(paths.length===1 && identity.apk?.sha256) {
        try { const raw=(await commandBytes(process.env.ADB||'adb',['-s',serial,'shell','sha256sum',paths[0]],{timeoutMs:5500})).toString('utf8');const digest=raw.match(/\b[a-fA-F0-9]{64}\b/)?.[0]?.toLowerCase();if(digest){identity.installed.sha256=digest;identity.agreement=digest===identity.apk.sha256?'matched':'mismatched';} }
        catch(e) {identity.installed.hashError=errText(e);}
      }
    } catch(e) {identity.installed={error:errText(e)};}
  }
  await atomicJson(join(attempt,'apk-identity.json'),identity);
  return identity;
}
/** Keep ADB logcat within the execution interval, without clearing device buffers. */
async function startExecLogcat(serial,out) {
  if(!serial) return null;
  const lines=[];let size=0,truncated=false,error;
  const adb = process.env.ADB || 'adb';
  let child, since;
  try {
    // Use the device clock. A host timestamp can silently select the wrong interval.
    since = (await commandBytes(adb, ['-s', serial, 'shell', 'date', '+%s.%N'])).toString().trim();
    if (!/^\d+\.\d{9}$/.test(since)) throw new Error('Invalid device timestamp for Logcat window');
    child = spawn(adb, ['-s', serial, 'logcat', '-v', 'threadtime', '-T', since], {stdio:['ignore','pipe','pipe']});
  } catch (e) {
    const result = {status:'unavailable', bytes:0, truncated:false, error:errText(e)};
    await atomicJson(join(out,'logcat-meta.json'), result);
    return {stop:async()=>result};
  }
  child.stdout.on('data',chunk=>{ if(size>=MAX_LOG_BYTES){truncated=true;return;}const data=Buffer.from(chunk);if(size+data.length>MAX_LOG_BYTES){lines.push(data.subarray(0,MAX_LOG_BYTES-size));size=MAX_LOG_BYTES;truncated=true;}else{lines.push(data);size+=data.length;} });
  child.stderr.on('data',chunk=>{error=((error??'')+String(chunk)).slice(0,1000);});
  child.on('error',e=>{error=errText(e)});
  let stopping = false;
  const closed = new Promise(resolveClose => child.once('close', (code, signal) => {
    if (!stopping || (code !== 0 && signal !== 'SIGTERM')) error ??= `logcat exited (${code ?? signal})`;
    resolveClose();
  }));
  // Short bounded startup grace; no logcat -c, no destructive buffer changes.
  await new Promise(r=>setTimeout(r,200));
  return {stop:async()=>{
    stopping = true;
    child.kill('SIGTERM');
    let timer;
    await Promise.race([closed, new Promise(r=>{timer=setTimeout(r,1500);})]);
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      error ??= 'Timed out stopping Logcat';
      child.kill('SIGKILL');
    }
    if(size>0) await writeCaptured(join(out,'logcat.txt'),Buffer.concat(lines));
    const result={status:error?'unavailable':size?'captured':'unavailable',bytes:size,truncated,deviceStartEpoch:since,...(error?{error:error.slice(0,1000)}:{})};
    await atomicJson(join(out,'logcat-meta.json'),result);return result;
  }};
}
async function snapshotPatch(attempt) {
  try {const {stdout}=await execFileAsync('git',['diff','--binary','HEAD'],{cwd:process.cwd(),encoding:'utf8',timeout:5500,maxBuffer:1024*1024});
    await writeFile(join(attempt,'changes.patch'),stdout,{flag:'wx',mode:0o600});return {path:'changes.patch',sha256:sha(stdout)};
  }catch(e){return {error:errText(e)};}
}

async function takeLog(dir) { return await events(dir); }
async function loadAttempts(dir) {
  const folder = join(dir,'attempts');
  const names = (await readdir(folder).catch(e=>e.code==='ENOENT'?[]:Promise.reject(e))).filter(n=>/^\d{3,}$/.test(n)).sort();
  return Promise.all(names.map(async name=>({name,...await readJson(join(folder,name,'attempt.json')).catch(()=>({status:'interrupted',type:'unknown'}))})));
}
function mdEsc(value) { return String(value??'').replaceAll('|','\\|').replaceAll('\n',' ').slice(0,500); }
async function summary(dir,output=dir,checkpoint=false) {
  const manifest = await loaded(output);
  const runs = await loadAttempts(dir);
  const ev = await takeLog(output);
  const gateState=await readGates(dir);
  const impact=await readJson(join(dir,'impact','plan.json')).catch(()=>undefined);
  const oracle=await readJson(join(dir,'oracle','current.json')).catch(()=>undefined);
  const timing=timingReport(manifest,runs,ev);
  const metrics=feedbackMetrics(manifest,runs,ev,timing);
  const review=await readJson(join(dir,'oracle','plan.json')).catch(()=>null);
  const totals=manifest.final?.testTotals??testTotals(gateState['existing-tests']?.reports);
  metrics.testTotals=totals;
  // A profile summary only describes the most recent reader selection.
  const latest=runs.findLast(r=>r.ui?.candidates);
  metrics.benchmark=latest?.ui.benchmark??null;
  metrics.benchmarkAttempt=metrics.benchmark?latest.name:null;
  await atomicJson(join(output,'timing.json'),timing);
  metrics.gateFailures=gateFailures(ev);
  const coverage=coverageProjection(review,oracle?.sha256,ev);
  coverage.missingLinks=missingLinks(coverage,gateState);
  coverage.linkageRequired=true;
  await atomicJson(join(output,'metrics.json'),metrics);
  await atomicJson(join(output,'coverage.json'),coverage);
  const report = [
    '# TapHound local feedback',
    '',
    `- Skill: ${manifest.skill}`,
    `- Task: ${manifest.task}`,
    `- Started: ${manifest.createdAt}`,
    `- Final verdict: **${manifest.final?.status ?? 'OPEN'}**`,
    `- Latest automated attempt: **${runs.at(-1)?.status ?? 'none'}**`,
    `- Existing tests (saved reports): ${totals.reports ? totalsText(totals) : 'no reports'}`,
    `- Missing expectation links: ${coverage.missingLinks.join(', ')||'none'}`,
    `- Total attempts: **${runs.length}**`,
    `- Bound device: **${manifest.deviceBinding?.serial??'not bound'}**`,
    `- Intermediate failures: **${runs.filter(x=>x.status!=='passed').length}**`,
    '',
    `- Incomplete attempts (no terminal record): ${metrics.incompleteAttemptCount}`,
    `- Recorded attempt duration: ${metrics.attemptDurationSumMs} ms (cumulative; not exclusive wall time)`,
    `- Runtime version and measurements: runtime-context.json, metrics.json, coverage.json (Agent attestations, not machine-certified coverage)`,
    '',
    '## Every attempt (not only the latest)',
    '',
    '| # | Type | Backend | Status | Classification | Exit | Oracle hash | Evidence | APK |',
    '|---|---|---|---|---|---:|---|---|---|',
    ...runs.map(r=>`| ${mdEsc(r.name)} | ${mdEsc(r.type)} | ${mdEsc(r.backend??'?')} | ${mdEsc(r.status)} | ${mdEsc(r.classification??'?')} | ${mdEsc(r.exitCode??'?')} | ${mdEsc((r.oracleSha256??r.planSha256??r.commandSha256??'').slice(0,12))} | ${mdEsc(r.deviceEvidence??'notRequested')} | ${mdEsc(r.apkAgreement??'unverified')} |`),
    '',
    '## Completion gates and oracle provenance',
    '',
    `- Oracle review: ${oracle?.sha256??'NOT_RECORDED'} (versioned evidence; no routine user approval)`,
    '',
    ...['target','existing-tests','regression'].map(k=>`- ${k}: **${gateState[k]?.status??'NOT_RUN'}** ${gateState[k]?.summary??''}`),
    `- Planned existing tests: ${impact?.existingTests?.length??'unknown'}`,
    `- Planned regression scenarios: ${impact?.scenarios?.length??'unknown'}`,
    `- Blocking risks: ${impact?.risks?.filter(r=>r.blocking)?.length??'unknown'}`,
    '',
    '## Known risks and verification gaps',
    '',
    ...(impact?.risks??[]).map(r=>`- Risk ${mdEsc(r.id)} [${mdEsc(r.severity)}${r.blocking?', blocking':''}]: ${mdEsc(r.reason)}`),
    ...ev.filter(e=>e.type==='verification-gap').map(e=>`- Verification gap: ${mdEsc(e.summary)}`),
    ...(!impact?.risks?.length&&!ev.some(e=>e.type==='verification-gap')?['- None recorded.']:[]),
    '',
    '## Events and self-repairs',
    '',
    ...ev.map(e=>`- ${e.at} **${e.type??'event'}**: ${e.summary??e.attempt??''}${e.details?` — ${e.details}`:''}`),
    '',
    '## Review checks',
    '',
    '- Inspect each attempt’s `evidence/field-result.json` (or `result.json`), screenshots, hierarchy, and Logcat artifacts.',
    '- Compare `oracle-manifest.json` and file snapshots: identical command strings do not establish identical tests.',
    '- Check `apk-identity.json` for installed package and APK digests; unverified does not mean matched.',
    '- A `reproduction-confirmed` claim needs a linked failed attempt and an evidence file; incorrect or unrelated failures do not qualify.',
    '- `changes.patch` includes tracked changes, not all ignored/untracked source files. Do not treat it as a complete repository snapshot.',
    '- Compare every failure with its subsequent retry; check whether the test oracle changed.',
    '- Confirm that app changes, backend switches, and instrumentation were recorded in the timeline.',
    '- A runner exit code alone cannot establish that a reported bug was reproduced; validate the failure identity.',
    '- This archive is local only. **Review/redact secrets, personal data, logs, plans and screenshots before sharing.**',
    '',
    ...(manifest.final?.summary ? ['## Agent final analysis','',manifest.final.summary,''] : [])
  ];
  await atomicJson(join(output,'index.json'),{schemaVersion:1,final:manifest.final??null,attempts:runs.map(({name,type,status,classification,exitCode,backend,planSha256,commandSha256,oracleSha256,deviceEvidence,apkAgreement})=>({name,type,status,classification,exitCode,backend,planSha256,commandSha256,oracleSha256,deviceEvidence,apkAgreement})),events:ev.length,deviceBinding:manifest.deviceBinding??null,gates:gateState,impact:impact?{target:impact.target,scenarios:impact.scenarios,existingTests:impact.existingTests,risks:impact.risks}:null});
  await writeFile(join(output,'summary.md'),report.join('\n')+'\n', {mode:0o600});
  if(checkpoint){
    const {warning}=await publishTiming(manifest,timing);
    const latest=runs.at(-1);
    const hints={
      UI_PREFLIGHT_FAILED:'Check the requested reader, profile and bound device before retrying.',
      NO_BACKEND:'Check probe codes, device visibility and reader availability before retrying. Keep the bound device.',
      EXPECT_FAILED:'Check the last screen, transition and expected state before extending the wait. Preserve the frozen oracle.',
      TAP_POINT_AMBIGUOUS:'Inspect window overlap and competing targets before another tap. Do not bypass the point check.'
    };
    const code=latest?.failureCode;
    const diagnostic={};
    if(Object.hasOwn(hints,code)){
      diagnostic.hint=hints[code];
      const probes=latest.ui?.probes??latest.probes;
      if(Array.isArray(probes)&&probes.length)diagnostic.probes=probes.map(probeSummary);
    }
    return {...(warning?{performanceWarning:warning}:{}),...diagnostic};
  }
  return timing;
}
async function listFiles(dir, relativeDir='') {
  const entries=await readdir(join(dir,relativeDir),{withFileTypes:true});let files=[];
  for(const entry of entries){
    if (!relativeDir && (['report.html','report.json'].includes(entry.name)||entry.name==='.screenshot-cache'||isUploadPart(entry.name)||internalEntry(entry.name))) continue;
    const rel=join(relativeDir,entry.name);
    if(entry.isSymbolicLink()) continue;
    if(entry.isDirectory()) files.push(...await listFiles(dir,rel));
    else if(entry.isFile() && !['feedback.zip'].includes(entry.name) && !entry.name.includes('.tmp')) files.push(rel);
  }
  return files;
}
async function zipFeedback(dir,mode='review',output=dir) {
  const staged=new Set(output===dir?[]:await readdir(output));
  const source=path=>{
    const base=staged.has(path)?output:dir;
    const file=join(base,path);
    assertInside(base,file);
    return file;
  };
  const packStarted=performance.now();
  // Mandatory records always win over bulk logcat/screenshot material.
  // An archive with missing core metadata is never reported as complete.
  const paths=[...new Set([...await listFiles(dir),...staged])].filter(name=>!['zip-omissions.txt','zip-manifest.json','export-metrics.json'].includes(name));
  const candidates=await Promise.all(paths.map(async path=>({path,size:(await stat(source(path))).size})));
  // Reserve space for the pack report, and keep the original evidence locally.
  const currentGates=await readGates(dir);
  const requiredPaths=new Set();
  const selectedAttempts=new Set();
  const expectedHashes=new Map();
  const expectHash=(path,digest)=>{if(digest){const values=expectedHashes.get(path)??new Set();values.add(digest);expectedHashes.set(path,values);}};
  for(const g of Object.values(currentGates).filter(Boolean)){
    for(const e of g.evidence??[]){requiredPaths.add(e.path);expectHash(e.path,e.sha256);}
    for(const r of g.reports??[]){requiredPaths.add(r.saved);expectHash(r.saved,r.sha256);}
    for(const id of g.attempts??[])selectedAttempts.add(id);
  }
  for(const e of await events(output)){
    if(['reproduction-confirmed','reproduction-not-observed','assertion-evaluated'].includes(e.type)&&e.attempt&&e.evidence){
      const rel=e.evidence.split(sep).join('/');
      selectedAttempts.add(e.attempt);requiredPaths.add(rel);expectHash(rel,e.evidenceSha256);
    }
  }
  for(const id of selectedAttempts){
      // Runner result files refer to actual device artifacts, sometimes via absolute paths.
      // Preserve their concrete dependencies instead of treating all raw logs as historical.
      const evidenceRoot=join(dir,'attempts',id,'evidence');
      for(const name of ['field-result.json','result.json']){
        const result=await readJson(join(evidenceRoot,name)).catch(()=>null);
        for(const [key,value] of Object.entries({...result?.evidence,...(result?.logcat?.path?{logcat:result.logcat.path}:{})})){
          if(!['screenshot','hierarchy','crashLog','logcat'].includes(key)||typeof value!=='string')continue;
          const target=resolve(evidenceRoot,value);
          const rel=relative(evidenceRoot,target);
          if(!rel||rel==='..'||rel.startsWith('..'+sep)||resolve(evidenceRoot,rel)!==target)continue;
          const exists=await stat(target).then(x=>x.isFile()).catch(()=>false);
          if(exists||key==='logcat'||(key==='screenshot'&&result.status==='passed'))requiredPaths.add(relative(dir,target).split(sep).join('/'));
        }
      }
      for(const name of ['attempt.json','apk-identity.json','git-before.json','git-after.json','oracle-manifest.json'])requiredPaths.add('attempts/'+id+'/'+name);
      for(const path of paths){
        const p=path.split(sep).join('/');
        if(p==='attempts/'+id+'/plan.snapshot.json'||p.startsWith('attempts/'+id+'/oracles/')||['field-result.json','result.json','scenario-results.json','capture-manifest.json','logcat-meta.json'].some(name=>p==='attempts/'+id+'/evidence/'+name))requiredPaths.add(p);
      }
      const attempt=await readJson(join(dir,'attempts',id,'attempt.json')).catch(()=>null);
      if(attempt?.flow){
        const base='attempts/'+attempt.flow.sourceAttempt+'/';
        for(const [path,hash] of [[base+'plan.snapshot.json',attempt.flow.sourcePlanSha256],
          [base+'evidence/field-result.json',attempt.flow.sourceResultSha256],
          ['attempts/'+id+'/plan.snapshot.json',attempt.planSha256],
          ['attempts/'+id+'/evidence/field-result.json',attempt.resultSha256]]){
          if(hash){requiredPaths.add(path);expectHash(path,hash);}
        }
      }
      if(attempt?.requiredCrashCheck && attempt.type==='command' && attempt.status==='passed')
        requiredPaths.add('attempts/'+id+'/evidence/crash.log');
      if(attempt?.oracleReview?.versionPath)requiredPaths.add(attempt.oracleReview.versionPath);
  }
  for(const kind of ['impact','oracle']){
    const current=await readJson(join(dir,kind,'current.json')).catch(()=>null);
    if(current?.versionPath)requiredPaths.add(current.versionPath);
  }
  const policy=selectForArchive(candidates,{maxFile:MAX_FILE_BYTES,maxTotal:MAX_ZIP_BYTES-128*1024,requiredPaths:[...requiredPaths],mode});
  const completeness=evidenceStatus(await loadAttempts(dir),policy,await readJson(source('timing.json')));
  const omissions=policy.omitted.map(e=>`${e.path} (${e.reason}, ${e.size} bytes)`);
  await writeFile(join(output,'zip-omissions.txt'),omissions.length
    ? `Excluded from feedback.zip; files remain on disk:\n${omissions.join('\n')}\n`
    : 'No files omitted from feedback.zip.\n',{mode:0o600});
  const required=['manifest.json','summary.md','timeline.jsonl','index.json','metrics.json','timing.json','coverage.json'];
  const journalSha256=sha(await readFile(join(output,JSONL)));
  const criticalChanged=[];
  for(const [rel,digests] of expectedHashes){
    if(!policy.included.some(e=>e.path.split(sep).join('/')===rel))continue;
    const actual=await fileDigest(source(rel));if(digests.size!==1||!digests.has(actual))criticalChanged.push(rel);
  }
  const criticalMissing=[...new Set([...policy.criticalOmitted,...required.filter(name=>!policy.included.some(e=>e.path===name)),...criticalChanged])];
  await writeFile(join(output,'zip-manifest.json'),JSON.stringify({version:1,createdAt:now(),journalSha256,mode,...completeness,status:criticalMissing.length?'incomplete':'complete',archiveStatus:policy.omitted.length||criticalMissing.length?'partial':'complete',verdictEvidenceStatus:criticalMissing.length?'incomplete':'complete',selection:'critical-first',included:policy.included.map(e=>e.path),omitted:policy.omitted,criticalMissing,criticalChanged,uncompressedBytes:policy.bytes},null,2)+'\n',{mode:0o600});
  const files=[...policy.included.map(x=>x.path),'zip-omissions.txt','zip-manifest.json'].sort();
  staged.add('zip-omissions.txt');
  staged.add('zip-manifest.json');
  if(output!==dir && criticalMissing.length)throw fault('FEEDBACK_CORE_OMITTED',
    'Required evidence missing, changed or over budget: '+criticalMissing.join(', '));
  const archive=await writeArchive(join(output,'feedback.zip'),files,source);
  const uploadParts=await prepareUploads(join(output,'feedback.zip'),output);
  const exportMetrics={schemaVersion:1,mode,journalSha256,uploadParts,packagingDurationMs:Math.round(performance.now()-packStarted),...archive,criticalMissing};
  await atomicJson(join(output,'export-metrics.json'),exportMetrics);
  if(criticalMissing.length)throw fault('FEEDBACK_CORE_OMITTED',`Archive incomplete: mandatory evidence missing, changed or did not fit: ${criticalMissing.join(', ')}. Full evidence stays on disk.`);
  return exportMetrics;
}
async function refresh(dir) { await summary(dir); }
async function exportFeedback(dir,mode='review') { await refresh(dir);return zipFeedback(dir,mode); }
function totalsText(t){
  return `${t.tests} tests, ${t.passed} passed, ${t.failures} failures, ${t.skipped} skipped (${t.reports} reports)`;
}
async function checkedRuntime(skill,skillDir){
  const current=await runtimeContext(SELF,skill,skillDir);
  if(current.flashName!=='taphound-flash'||current.flashVersion!==current.feedbackRevision+'-copy-ready')
    throw fault('RUNTIME_MISMATCH','Shared Flash skill and journal versions differ. Reinstall Field Skills together.');
  if(['tap-check','tap-fix'].includes(skill)){
    if(!current.skillSha256)throw fault('RUNTIME_MISMATCH',`Missing ${skill}/SKILL.md. Use the standalone ${skill} package or pass --skill-dir /path/to/${skill} at start.`);
    if(current.skillName!==skill)throw fault('RUNTIME_MISMATCH',`Expected skill ${skill}, got ${current.skillName??'unknown'}`);
    if(current.skillVersion!==current.feedbackRevision+'-copy-ready')
      throw fault('RUNTIME_MISMATCH',`Expected ${current.feedbackRevision}-copy-ready, got ${current.skillVersion??'missing version'}`);
  }
  return current;
}
async function start(o) {
  const skill=o.flags.skill,task=o.flags.task;
  if(!['tap-check','tap-fix','taphound-verify-change','taphound-bug-fix'].includes(skill)||!task)throw fault('USAGE','start requires --skill tap-check|tap-fix --task DESCRIPTION');
  await mkdir(o.dir,{recursive:true});await mkdir(join(o.dir,'attempts'),{recursive:true});await mkdir(join(o.dir,'attachments'),{recursive:true});
  const runtime=await checkedRuntime(skill,o.flags['skill-dir']);
  const scope=await sourceScope(process.cwd()).catch(()=>({kind:'unavailable'}));
  const media=o.flags.media??'standard';
  const manifest={schemaVersion:1,skill,task,media,sourceScope:scope,createdAt:now(),runId:randomUUID(),...(o.flags.device?{deviceBinding:{serial:o.flags.device,selectionMode:'explicit',boundAt:now()}}:{})};
  await writeFile(join(o.dir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600}).catch(e=>{if(e.code==='EEXIST')throw fault('ALREADY_STARTED','Feedback already exists; use a new --dir per case/run');throw e;});
  await timeline(o.dir,{type:'start',summary:task});
  await atomicJson(join(o.dir,'runtime-context.json'),runtime);
  await timeline(o.dir,{type:'runtime-context',summary:'Recorded installed Skill and shared script identity',evidence:'runtime-context.json'});
  if(o.flags.phase)await timeline(o.dir,{type:'phase-started',phase:o.flags.phase,summary:'Begin '+o.flags.phase});
  const exported=await exportFeedback(o.dir);
  const matches=await searchHistory(scope,task).catch(()=>null);
  return {status:'started',media,history:matches?.map(({runId,verdict,finishedAt,cases})=>({runId,verdict,finishedAt,cases}))??null,dir:o.dir,zip:join(o.dir,'feedback.zip'),zipCurrent:true,exportMetrics:exported};
}
// The caller explicitly marks a change of work. Never infer a phase from a failed attempt.
async function switchPhase(o){
  const active=new Set();
  for(const e of await events(o.dir)){
    if(!workPhases.includes(e.phase))continue;
    if(e.type==='phase-started')active.add(e.phase);
    if(e.type==='phase-finished')active.delete(e.phase);
  }
  if(active.size>1)throw fault('PHASE_OVERLAP','Close overlapping phases with explicit phase-finished events first');
  const previous=[...active][0]??null;
  const current=o.flags.to==='stop'?null:o.flags.to;
  if(previous!==current){
    const at=now();
    if(previous)await timeline(o.dir,{at,type:'phase-finished',phase:previous,summary:'End '+previous});
    if(current)await timeline(o.dir,{at,type:'phase-started',phase:current,summary:'Begin '+current});
    await refresh(o.dir);
  }
  return {status:previous===current?'unchanged':'recorded',previous,current};
}
async function event(o) {
  await loaded(o.dir);
  if(!TYPES.has(o.flags.type)||!o.flags.summary)throw fault('USAGE','event requires --type observation|diagnosis|code-change|plan-changed|assertion-changed|backend-changed|reproduction-confirmed|retry|environment|instrumentation|risk|note and --summary TEXT');
  if(['reproduction-confirmed','reproduction-not-observed'].includes(o.flags.type)) {
    if(!/^\d{3,}$/.test(o.flags.attempt??'')||!o.flags.evidence) throw fault('REPRO_EVIDENCE_REQUIRED',o.flags.type+' requires --attempt NNN --evidence attempts/NNN/<file>');
    const r=await readJson(join(o.dir,'attempts',o.flags.attempt,'attempt.json'));
    if(o.flags.type==='reproduction-confirmed' && (!eligibleRed(r)||!preChangeAttempts(await events(o.dir)).has(o.flags.attempt))) throw fault('INVALID_REPRO','RED requires a completed pre-change application or test failure with a stable oracle');
    if(o.flags.type==='reproduction-not-observed') {
      if(r.flow||r.status!=='passed'||r.exitCode!==0||r.spawnError||setupAttempt(r)||r.oracleChangedDuringRun) throw fault('INVALID_REPRO','An unobserved defect needs a passing pre-fix reproduction attempt with an unchanged oracle');
      await validateArtifactAttempt(o.dir,o.flags.attempt,r);
      const history=await events(o.dir);
      if(history.some(e=>e.type==='code-change')) throw fault('INVALID_REPRO','Record the negative observation before changing product code');
    }
    const source=resolve(o.dir,o.flags.evidence);assertInside(o.dir,source);
    try { assertInside(join(o.dir,'attempts',o.flags.attempt),source); if(!(await stat(source)).isFile()) throw Error('not a file'); }
    catch { throw fault('REPRO_EVIDENCE_REQUIRED','Evidence must be a file in the specified attempt'); }
    const {size}=await stat(source);
    if(size>MAX_FILE_BYTES)throw fault('FEEDBACK_CORE_OMITTED','Required reproduction evidence exceeds 32 MiB');
    if(!size) throw fault('REPRO_EVIDENCE_REQUIRED','Reproduction requires nonempty evidence from its attempt');
    await timeline(o.dir,{type:o.flags.type,summary:o.flags.summary,attempt:o.flags.attempt,evidence:relative(o.dir,source),evidenceSha256:await fileDigest(source),...(o.flags.details?{details:o.flags.details}:{})});
  } else if(o.flags.type==='assertion-evaluated'){
    const {review,current}=await readOracleReview(o.dir);
    const id=o.flags.attempt;
    if(!review.expectations.some(e=>e.id===o.flags.expectation)||!/^\d{3,}$/.test(id??'')||!o.flags.evidence||!['direct','composite','proxy'].includes(o.flags.strength)||!['passed','failed','unverified'].includes(o.flags.status))throw fault('ASSERTION_EVENT_INVALID','Specify --expectation, --attempt, --evidence, --strength direct|composite|proxy, --status passed|failed|unverified');
    const executed=await readJson(join(o.dir,'attempts',id,'attempt.json'));
    if(executed.flow&&!review.expectations.some(e=>e.id===o.flags.expectation&&e.scope==='regression'))
      throw fault('FLOW_REGRESSION_ONLY','Flow evidence belongs to regression expectations only');
    if(executed.oracleReview?.sha256!==current.sha256)throw fault('ASSERTION_EVENT_INVALID','Assertion requires an attempt recorded under the current Oracle review');
    const source=resolve(o.dir,o.flags.evidence);assertInside(join(o.dir,'attempts',id),source);
    const info=await stat(source);
    if(info.size>MAX_FILE_BYTES)throw fault('FEEDBACK_CORE_OMITTED','Required assertion evidence exceeds 32 MiB');
    if(!info.size||!info.isFile())throw fault('ASSERTION_EVENT_INVALID','Assertion evidence must be a nonempty file inside its attempt');
    assertInside(await realpath(join(o.dir,'attempts',id)),await realpath(source));
    await timeline(o.dir,{type:o.flags.type,expectation:o.flags.expectation,attempt:id,evidence:relative(o.dir,source),evidenceSha256:await fileDigest(source),oracleSha256:current.sha256,strength:o.flags.strength,assertionStatus:o.flags.status,summary:o.flags.summary});
  }else{
    if(['phase-started','phase-finished'].includes(o.flags.type)&&!o.flags.phase)throw fault('USAGE','Phase event requires --phase ID');
    if(o.flags.attempt){
      const id=o.flags.attempt;
      if(!/^\d{3,}$/.test(id))throw fault('USAGE','Invalid attempt');
      // A killed writer may have recorded allocation only. Proof events above still require completion.
      await readJson(join(o.dir,'attempts',id,'attempt.json')).catch(async e=>{
        if(e.code!=='ENOENT'||!(await events(o.dir)).some(x=>x.type==='attempt-allocated'&&x.attempt===id))throw e;
      });
    }
    await timeline(o.dir,{type:o.flags.type,summary:o.flags.summary,...(o.flags.attempt?{attempt:o.flags.attempt}:{}),...(o.flags.phase?{phase:o.flags.phase}:{}),...(o.flags.details?{details:o.flags.details}:{})});
  }
  await refresh(o.dir);
  return {status:'recorded',zip:join(o.dir,'feedback.zip')};
}
async function attach(o) {
  await loaded(o.dir);
  const file=o.flags.file;if(!file)throw fault('USAGE','attach requires --file PATH [--label NAME]');
  const source=resolve(file);const info=await stat(source);if(!info.isFile()||info.size>MAX_FILE_BYTES)throw fault('ATTACHMENT_INVALID','Attachment not a regular file or too large');
  const out=join(o.dir,'attachments',`${Date.now()}-${randomUUID().slice(0,8)}-${basename(file).replace(/[^\w.-]/g,'_')}`);
  await copyFile(source,out);await timeline(o.dir,{type:'attachment',summary:o.flags.label??basename(file),path:relative(o.dir,out)});await refresh(o.dir);
  return {status:'attached',path:out,zip:join(o.dir,'feedback.zip')};
}
/** Do not confuse a detached tool's successful launch with task completion.
 * Only recognize explicit structured status metadata; arbitrary stdout remains opaque.
 */
export function structuredCommandLifecycle(text) {
  let parsed;
  try {parsed=JSON.parse(text.trim());}catch{return null;}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return null;
  const state=parsed.state??parsed.status;
  const terminal=['completed','complete','finished','succeeded','success','passed','failed','error','cancelled'];
  const pending=['running','pending','queued','started','in_progress','in-progress','submitted'];
  const normalized=typeof state==='string'?state.toLowerCase():null;
  const reportedExit=parsed.exit_code??parsed.exitCode;
  if(pending.includes(normalized)||((parsed.task_id||parsed.job_id)&&!terminal.includes(normalized)))return {complete:false,state:normalized??'detached',reportedExitCode:reportedExit??null};
  if(terminal.includes(normalized)&&['failed','error','cancelled'].includes(normalized))return {complete:true,state:normalized,reportedExitCode:reportedExit??null,failed:true};
  if(terminal.includes(normalized)&&reportedExit!==undefined&&reportedExit!==null&&reportedExit!==0)return {complete:true,state:normalized,reportedExitCode:reportedExit,failed:true};
  return terminal.includes(normalized)?{complete:true,state:normalized,reportedExitCode:reportedExit??null}:null;
}
/**
 * Failure domains describe what the evidence says failed, not who caused it.
 * In particular, a script assertion is not proof of a product defect.
 */
export function classifyExecution({type,status,code,spawnError,stderr='',stdout='',runnerFailure,commandLifecycle,requireLogcat=false}) {
  const known=(classification,failureDomain,classificationBasis,failureCode=null)=>({classification,failureDomain,classificationBasis,failureCode});
  if(commandLifecycle?.complete===false)return known('ASYNC_NOT_COMPLETED','execution','reported-nonterminal');
  if(spawnError||code===126||code===127)return known('INFRA_ERROR','infrastructure','command-launch');
  if(status==='passed')return known('PASS','none','completed-success');
  if(runnerFailure?.code==='APP_CRASHED')return known('APP_CRASHED','product','runner-process-check',runnerFailure.code);
  if(runnerFailure?.code==='EXPECT_FAILED')return known('ASSERTION_FAILURE','test-assertion','runner-expectation',runnerFailure.code);
  if(status==='inconclusive')return known(requireLogcat?'LOGCAT_EVIDENCE_UNAVAILABLE':'INCONCLUSIVE','verification','missing-positive-evidence',runnerFailure?.code??null);
  if(status==='error')return known('ENVIRONMENT_ERROR','environment','runner-error',runnerFailure?.code??null);
  if(/TapHound device guard/.test(stderr))return known('DEVICE_GUARD_ERROR','infrastructure','device-guard');
  if(type==='command'&&/device (?:offline|unauthorized)|no devices\/emulators found|EMFILE:|ENOSPC:|SDK location not found/i.test(stderr))
    return known('ENVIRONMENT_ERROR','environment','tool-environment');
  if(/SyntaxError:|ModuleNotFoundError:|ReferenceError:|syntax error|command not found|declare: -A|No such file or directory/i.test(stderr))return known('SCRIPT_ERROR','test-script','command-stderr');
  const output=`${stderr}\n${stdout}`;
  if(type==='command'&&/(?:^|\n)\s*AssertionError[: (]|"type"\s*:\s*"AssertionError"/.test(output))
    return known('ASSERTION_FAILURE','test-assertion','script-assertion');
  if(type==='command'&&/There were failing tests|\d+ tests? completed, [1-9]\d* failed/i.test(output))
    return known('ASSERTION_FAILURE','test-assertion','gradle-tests-failed');
  if(type==='command'&&/FAILURE: Build failed with an exception|Execution failed for task|Could not resolve all files|Plugin .* was not found|Compilation failed/i.test(output))
    return known('BUILD_ERROR','build','build-tool-output');
  if(type==='command'&&/(?:^|\n)\s*\[failed\]|(?:^|\n)\s*not ok\b/i.test(output))
    return known('ASSERTION_FAILURE','test-assertion','external-script-output');
  if(runnerFailure?.code)return known('TEST_RUNNER_FAILURE','test-runner','runner-reported',runnerFailure.code);
  return known('UNDETERMINED_FAILURE','undetermined','insufficient-evidence');
}
async function commandRun(o) {
  const manifest=await loaded(o.dir);if(manifest.final)throw fault('ALREADY_FINISHED','This feedback run has a final status; create another run');
  const type=o.command==='run'?'device':'command';
  if(type==='device'&&!o.flags.plan&&!o.flags.flow)throw fault('USAGE','run requires --plan PATH or --flow FILE --phase regression');
  const session=o.flags.flow?await sessionFlow(o.dir,manifest,await readJson(resolve(o.flags.flow))):null;
  const flow=session?.flow;
  if(session?.crashCheck)o.flags['require-crash-check']=true;
  const input=session?Buffer.from(JSON.stringify(session.plan,null,2)+'\n'):
    type==='device'?await readFile(resolve(o.flags.plan)):undefined;
  const inputPlan = input ? JSON.parse(input.toString('utf8')) : undefined;
  if(inputPlan?.version===2){
    validatePlan(inputPlan);
    checkCapabilities(inputPlan,o.flags.backend??'auto');
  }
  const selected=o.flags.device??inputPlan?.device??manifest.deviceBinding?.serial;
  if(inputPlan?.device && selected!==inputPlan.device)throw fault('DEVICE_CONFLICT','Plan device differs from the fixed verification device');
  if(manifest.deviceBinding && selected && manifest.deviceBinding.serial!==selected)throw fault('DEVICE_CONFLICT','This feedback case is already bound to a different device');
  if(type==='device'&&o.flags['require-logcat'])throw fault('USAGE','For journal run, declare source-derived logChecks in the frozen plan; --require-logcat is only for exec');
  let expected;
  if(o.flags['gradle-tests']){
    const file=o.flags['gradle-tests'];
    if(o.reports.length||o.flags.phase&&o.flags.phase!=='existing-tests')throw fault('USAGE','Gradle plan supplies its own reports and existing-tests phase');
    const plan=await gradlePlan(file,o.positional);
    expected=plan.expected;
    o.positional=plan.command;
    o.reports=[...expected.keys()];
    o.oracleFiles.push(file);
    o.flags.phase='existing-tests';
    if(o.flags['check-only'])return {status:'valid',exitCode:0,command:o.positional,reports:o.reports};
  }
  const raw=o.command==='exec'?o.positional:[];
  protectPipeline(raw);
  const stamps=new Map();
  for(const path of o.reports)stamps.set(resolve(path),await reportStamp(path));
  // Direct ADB calls and arbitrary shell/Gradle commands are not trustworthy without a serial.
  const deviceLike=type==='device'||o.flags.device||o.flags.package||raw.some(x=>/^(adb|.*\/adb)$/.test(x)||/connected.*AndroidTest/i.test(x));
  const deviceVerification=!!(deviceLike || (selected && isDeviceWrapper(raw,o.flags.backend)));
  if(deviceLike&&!selected&&type!=='device')throw fault('DEVICE_REQUIRED','Choose a device explicitly with --device SERIAL or start --device SERIAL. Never select another device implicitly');
  if(raw.some(x=>/connected(?:\w*)AndroidTest/i.test(x)))throw fault('UNSCOPED_INSTRUMENTATION','Gradle connectedAndroidTest may run on multiple devices. Use an explicitly scoped adb -s SERIAL shell am instrument invocation or isolated Gradle device configuration');
  const declaredSerials=raw.flatMap((word,i)=> word==='-s'&&raw[i+1]&&basename(raw[i-1]??'')==='adb'?[raw[i+1]]:/^(?:SERIAL|ANDROID_SERIAL|TAPHOUND_DEVICE_SERIAL)=(.*)$/.test(word)?[word.split('=').slice(1).join('=')]:[]);
  if(selected&&declaredSerials.some(x=>x!==selected))throw fault('DEVICE_CONFLICT','External command references a serial different from the bound device');
  if(selected&&!manifest.deviceBinding) {
    manifest.deviceBinding={serial:selected,selectionMode:o.flags.device?'explicit':'plan',boundAt:now()};
    await atomicJson(join(o.dir,'manifest.json'),manifest);
    await timeline(o.dir,{type:'device-binding',summary:`Locked verification to ${selected}`});
  }
  if(type==='command'&&!o.positional.length)throw fault('USAGE','exec requires -- COMMAND [ARGS...]');
  const setupCommand = type === 'command' && setupAttempt(o.flags);
  if (inputPlan?.packageName && o.flags.package && inputPlan.packageName !== o.flags.package) {
    throw fault('PACKAGE_CONFLICT','Verification package differs from the frozen plan');
  }
  const packageName = o.flags.package ?? inputPlan?.packageName;
  if (o.flags['reinstall-if-needed'] && (setupCommand || !selected || !packageName || !o.flags.apk)) {
    throw fault('USAGE','--reinstall-if-needed requires a verification attempt, bound device, package and explicit --apk');
  }
  if(type==='command' && o.flags['require-logcat'] && (!selected || !packageName))
    throw fault('LOGCAT_SCOPE_REQUIRED','--require-logcat on exec requires a bound --device and --package');
  if(type==='command' && o.flags['require-crash-check'] && (!selected || !packageName))
    throw fault('CRASH_SCOPE_REQUIRED','exec --require-crash-check needs a bound device and package');
  const attemptRoot=join(o.dir,'attempts');let attempt,number;
  for(let i=1;i<=9999;i++){
    number=String(i).padStart(3,'0');attempt=join(attemptRoot,number);
    try{await mkdir(attempt);break;}catch(e){if(e.code!=='EEXIST')throw e;attempt=undefined;}
  }
  if(!attempt)throw fault('TOO_MANY_ATTEMPTS','Exhausted attempt ids');
  const allocatedAt=now();
  const timingsMs={};
  const timed=async (key,work)=>{
    const start=performance.now();
    try{return await work();}
    finally{timingsMs[key]=(timingsMs[key]??0)+Math.round(performance.now()-start);}
  };
  await timeline(o.dir,{type:'attempt-allocated',attempt:number,summary:'Allocated attempt before preflight and evidence capture',...(o.flags.phase?{phase:o.flags.phase}:{})});
  const oracleReview=await readJson(join(o.dir,'oracle','current.json')).catch(()=>null);
  let planSha256;
  if(input){await writeFile(join(attempt,'plan.snapshot.json'),input,{flag:'wx'});planSha256=sha(input);}
  const command=type==='device'?[process.execPath,o.flags.runner?resolve(o.flags.runner):join(SELF,'field-runner.mjs'),'run',join(attempt,'plan.snapshot.json'),'--out',join(attempt,'evidence'),...(selected?['--device',selected]:[]),...(o.flags.backend?['--backend',o.flags.backend]:[]),...(o.flags['require-crash-check']?['--require-crash-check']:[])]:o.positional;
  const commandSha256=sha(JSON.stringify(command));
  const oracle=type==='command'?await snapshotOracles(attempt,command,o.oracleFiles):await snapshotOracles(attempt,command,[]);
  let oracleSha256=type==='device'?sha(JSON.stringify({planSha256,runner:basename(command[1]),oracleFiles:oracle.oracleFiles.map(x=>({sha256:x.sha256,path:x.path}))})):oracle.oracleSha256;
  const evidenceDir=join(attempt,'evidence');await mkdir(evidenceDir,{recursive:true});
  const serial=selected || undefined;
  const bindings=await priorApkBindings(o.dir,number,serial,packageName);
  const verifiesApk = !setupCommand && (deviceVerification || o.flags.apk);
  const prior=bindings.size===1 ? bindings.values().next().value : undefined;
  const apkPackage=packageName ?? (verifiesApk ? prior?.packageName : undefined);
  const inheritedApk=apkPackage ? prior?.apk?.path : undefined;
  let apk=await timed('apkCheck',()=>devicePackageIdentity(serial,apkPackage,o.flags.apk??inheritedApk,attempt));
  if(apk.apk&&(apk.agreement!==prior?.agreement||apk.apk.sha256!==prior?.apk?.sha256||apk.installed?.sha256!==prior?.installed?.sha256))await timeline(o.dir,{type:'artifact-bound',attempt:number,summary:'Local APK identity observed: '+apk.agreement,evidence:'attempts/'+number+'/apk-identity.json'});
  let ui;
  const uiRequest=o.flags['ui-backend'];
  const apkBlocked=verifiesApk && (apk.apk || bindings.size) && apk.agreement !== 'matched';
  if (apkBlocked) {
    let message;
    if (!apkPackage && bindings.size>1) {
      message = 'Multiple packages have local APK bindings on this device. Supply --package and rerun verification.';
    } else if (o.flags['reinstall-if-needed'] && apk.agreement === 'mismatched') {
      const expectedDigest = apk.apk.sha256;
      await atomicJson(join(attempt,'apk-before-install.json'), apk);
      try {
        await commandBytes(process.env.ADB || 'adb', ['-s',serial,'install','-r','--pkg',packageName,apk.apk.path], {timeoutMs:120000});
      } catch (error) {
        message = 'APK reinstall failed: ' + errText(error);
      }
      apk = await timed('apkCheck',()=>devicePackageIdentity(serial, packageName, apk.apk.path, attempt));
      if (apk.apk?.sha256 !== expectedDigest) message ??= 'Local APK changed during reinstall. Rerun verification.';
      if (apk.agreement !== 'matched') message ??= 'APK digest agreement could not be verified after reinstall.';
      await timeline(o.dir,{type:'install',attempt:number,summary:message ?? 'Reinstalled APK and verified digest',evidence:`attempts/${number}/apk-identity.json`});
    } else {
      message = `APK identity is ${apk.agreement}. Supply the bound device, package and matching APK, then rerun verification.`;
    }
    if(message)return preflightFailure('APK_IDENTITY_REQUIRED',message,'apk-preflight');
  }
  async function preflightFailure(code,message,basis,cause){
      const failure = {code,message};
      await atomicJson(join(attempt,'attempt.json'), {
        schemaVersion:3,type,...(flow?{flow,planSha256}:{}),status:'inconclusive',exitCode:4,allocatedAt,timingsMs,finishedAt:now(),phase:o.flags.phase??null,
        label:o.flags.label??null,device:serial??null,deviceVerification:true,command,commandSha256,oracleSha256,
        classification:'INCONCLUSIVE',failureDomain:'verification',classificationBasis:basis,
        ...(cause?{requestedBackend:uiRequest,backend:null,probes:cause.probes??[],
          ui:{requestedBackend:uiRequest,backend:null,probes:cause.probes??[],...cause.selection}}:{}),
        failureCode:failure.code,failure,apkAgreement:apk.agreement,deviceEvidence:'notRequested'
      });
      await timeline(o.dir,{type:'verification-gap',attempt:number,summary:message,evidence:`attempts/${number}/${basis==='apk-preflight'?'apk-identity':'attempt'}.json`});
      await timeline(o.dir,{type:'attempt-finished',attempt:number,summary:basis+' inconclusive; verification did not start'});
      const checkpoint=await summary(o.dir,o.dir,true);
      return {...checkpoint,status:'inconclusive',attempt:number,exitCode:4,failure,evidenceDir,zip:join(o.dir,'feedback.zip')};
  }
  const gitPatch=await timed('git',()=>snapshotPatch(attempt));
  const startedAt=now();const before=await timed('git',()=>captureGit(process.cwd(),o.dir));await atomicJson(join(attempt,'git-before.json'),before);
  if(session){
    try{await checkFlowBindings(o.dir,session,manifest,before,apk,oracleReview);}
    catch(error){return preflightFailure(error.code??'FLOW_STALE',errText(error),'flow-preflight');}
  }
  const captureDevice=type==='command' && !!serial && !!packageName;

  if(uiRequest){
    try{
      ui=await timed('uiPreflight',()=>startSession(serial,packageName,uiRequest,o.flags['ui-profile'],evidenceDir));
    }catch(e){return preflightFailure('UI_PREFLIGHT_FAILED',errText(e),'ui-preflight',e);}
  }
  try{
  if(ui){
    oracleSha256=sha(JSON.stringify({oracleSha256,uiBackend:ui.stats.backend}));
    const path=join(attempt,'oracle-manifest.json');
    await atomicJson(path,{...await readJson(path),uiBackend:ui.stats.backend,oracleSha256});
  }
  const preEvidence=captureDevice?await timed('deviceCapture',()=>deviceEvidence(serial,packageName,evidenceDir,'before',o.dir,ui)):undefined;
  if(number!=='001') {
    const previous=String(Number(number)-1).padStart(3,'0');
    const previousGit=await readJson(join(attemptRoot,previous,'git-after.json')).catch(()=>undefined);
    if(previousGit?.diffSha256 && before.diffSha256 && (previousGit.diffSha256!==before.diffSha256 || previousGit.stagedDiffSha256!==before.stagedDiffSha256 || previousGit.head!==before.head || previousGit.status!==before.status)) {
      await timeline(o.dir,{type:'workspace-changed-between-attempts',summary:`Git workspace differed before attempt ${number}; review git snapshots for what changed`,attempt:number});
    }
  }

  await timeline(o.dir,{type:'attempt-started',attempt:number,summary:type==='device'?`Device run; planSHA=${planSha256}`:`Command run; label=${o.flags.label??''}`,command:command.map((arg,i)=>i===0?basename(arg):arg).slice(0,50)});
  let stdout='',stderr='',code=1,spawnError;
  let executionEnv={...process.env,TAPHOUND_EVIDENCE_DIR:evidenceDir,TAPHOUND_ATTEMPT:number};
  if (type==='device') executionEnv.TAPHOUND_SCREENSHOT_CASE=o.dir;
  delete executionEnv.TAPHOUND_FRAME_PREFIX;
  if(type==='device'&&manifest.media!=='lite'&&inputPlan?.version===2)
    executionEnv.TAPHOUND_FRAME_PREFIX=manifest.runId+'-'+number;
  let isolation='notRequested';
  // An opaque host wrapper can first reveal device use when it invokes the scoped adb.
  const scopeMarker=bindings.size>0 && !verifiesApk && !setupCommand ? join(attempt,'adb-scope-required') : undefined;
  if(type==='command'&&serial){
    // PATH guard covers adb invoked by custom shell scripts, including unqualified adb.
    // It cannot intercept absolute ADB paths or independently managed Gradle devices.
    const binary=process.env.ADB||'adb';
    try {
      const {stdout:pathOut}=await execFileAsync('which',[binary],{timeout:2000});
      const guardDir=join(attempt,'bin');await mkdir(guardDir,{recursive:true});
      const helper=join(SELF,'device-guard.mjs');
      const wrapper=join(guardDir,'adb');
      const quote=path=>"'"+path.replaceAll("'","'\\''")+"'";
      await writeFile(wrapper,`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(helper)} "$@"\n`,{mode:0o700});
      await chmod(wrapper,0o700);
      executionEnv={...executionEnv,TAPHOUND_REAL_ADB:pathOut.trim(),TAPHOUND_DEVICE_SERIAL:serial,ANDROID_SERIAL:serial,SERIAL:serial,ADB:wrapper,PATH:`${guardDir}:${process.env.PATH??''}`};
      if(scopeMarker)executionEnv.TAPHOUND_APK_SCOPE_MARKER=scopeMarker;
      else delete executionEnv.TAPHOUND_APK_SCOPE_MARKER;
      isolation='path-guarded-not-sandboxed';
    }catch{executionEnv={...executionEnv,TAPHOUND_DEVICE_SERIAL:serial,ANDROID_SERIAL:serial,SERIAL:serial};isolation='unverified-adb-guard-unavailable';}
  }
  if(ui){
    const bin=join(attempt,'bin');
    await mkdir(bin,{recursive:true});
    const launcher=join(bin,'th-ui');
    await writeFile(launcher,'#!/bin/sh\nexec "$TAPHOUND_NODE" "$TAPHOUND_UI" "$@"\n',{mode:0o700,flag:'wx'});
    executionEnv={...executionEnv,TAPHOUND_UI_SOCKET:ui.path,TAPHOUND_UI:join(SELF,'th-ui.mjs'),
      TAPHOUND_NODE:process.execPath,PATH:bin+':'+executionEnv.PATH};
  }
  const logcat=captureDevice?await timed('logcatStart',()=>startExecLogcat(serial,evidenceDir)):undefined;
  const out=await open(join(attempt,'stdout.txt'),'wx',0o600);
  const err=await open(join(attempt,'stderr.txt'),'wx',0o600).catch(async e=>{await out.close();throw e;});
  async function capture(stream,file){
    let remaining=MAX_OUTPUT_BYTES;
    const chunks=[];
    for await(const chunk of stream){
      await file.writeFile(chunk);
      if(!remaining)continue;
      const bytes=chunk.subarray(0,remaining);

      chunks.push(bytes);
      remaining-=bytes.length;
    }
    return Buffer.concat(chunks).toString();
  }
  let video,stopVideo;
  if(manifest.media==='video'&&!setupAttempt(o.flags)&&o.flags.phase!=='existing-tests'&&(type==='device'||uiRequest)){
    video={status:'unavailable'};
    if(serial)stopVideo=await timed('recordStart',()=>startVideo(serial,manifest.runId+'-'+number).catch(()=>null));
  }
  const commandStart=performance.now();
  try {
    const child=spawn(command[0],command.slice(1),{cwd:process.cwd(),env:executionEnv,stdio:['ignore','pipe','pipe'],shell:false});
    const closed=new Promise(resolveClose=>{
      child.on('error',e=>{spawnError=errText(e);});
      child.on('close',x=>resolveClose(spawnError?127:x??1));
    });
    const results=await Promise.allSettled([closed,capture(child.stdout,out),capture(child.stderr,err)]);
    for(const result of results)if(result.status==='rejected')throw result.reason;
    [code,stdout,stderr]=results.map(r=>r.value);
  } catch(e){spawnError=errText(e);}
  finally {
    timingsMs.command=Math.round(performance.now()-commandStart);
    if(stopVideo)video=await timed('recordStop',()=>stopVideo().catch(()=>({status:'unavailable'})));
    await Promise.all([out.close(),err.close()]);
  }
  const logcatResult=logcat?await timed('logcatStop',()=>logcat.stop()):undefined;
  await ui?.finishCommands();
  const crashState=captureDevice && o.flags['require-crash-check'] ? await appProcessState(serial,packageName) : undefined;
  const postEvidence=captureDevice?await timed('deviceCapture',()=>deviceEvidence(serial,packageName,evidenceDir,'after',o.dir,ui)):undefined;
  let crashArtifact;
  if(captureDevice){try {crashArtifact=await writeCaptured(join(evidenceDir,'crash.log'),await commandBytes(process.env.ADB||'adb',['-s',serial,'logcat','-d','-b','crash','-t','250'],{timeoutMs:5000}));}catch{/* Optional crash log. Missing evidence is checked below. */}}
  await atomicJson(join(evidenceDir,'capture-manifest.json'),{before:preEvidence??null,after:postEvidence??null,logcat:logcatResult??null,crashArtifact:crashArtifact??null,crashState});
  const after=await timed('git',()=>captureGit(process.cwd(),o.dir));await atomicJson(join(attempt,'git-after.json'),after);
  let runnerResult;
  if(type==='device') {
    for(const p of ['field-result.json','result.json']){
      try {runnerResult=await readJson(join(attempt,'evidence',p));break;}catch{ /* stdout fallback */ }
    }
    if(!runnerResult){try{runnerResult=JSON.parse(stdout.trim());}catch{/* error status below */}}
  }
  const commandLifecycle=type==='command'?structuredCommandLifecycle(stdout):null;
  let status=type==='device'?(runnerResult?.status??'error'):(code===0?'passed':'failed');
  if(status==='passed'&&code!==0)status='failed';
  if(type==='command'&&status==='passed'&&commandLifecycle?.complete===false){status='inconclusive';code=4;}
  if(type==='command'&&status==='passed'&&commandLifecycle?.failed){status='failed';code=1;}
  if(type==='command' && status==='passed' && o.flags['require-logcat'] && (logcatResult?.status!=='captured'||logcatResult?.truncated||logcatResult?.error)){status='inconclusive';code=4;}
  if(serial && runnerResult?.device && runnerResult.device!==serial){status='error';code=3;spawnError=`Runner used ${runnerResult.device}, expected bound device ${serial}`;}
  if(type==='device'&&!manifest.deviceBinding&&runnerResult?.device){
    manifest.deviceBinding={serial:runnerResult.device,selectionMode:'uniquelyDiscovered',boundAt:now()};
    await atomicJson(join(o.dir,'manifest.json'),manifest);
    await timeline(o.dir,{type:'device-binding',summary:`Auto-selected only available device: ${runnerResult.device}`});
  }
  const undeclaredDevice=scopeMarker && await stat(scopeMarker).catch(e=>{if(e.code!=='ENOENT')throw e;});
  let scopeFailure;
  const failedStep=runnerResult?.failure?.stepIndex;
  if(flow&&isFlowCheckpointFailure(flow,runnerResult?.failure)){
    scopeFailure={code:'FLOW_CHECKPOINT_MISMATCH',stepIndex:failedStep,basis:'flow-checkpoint',
      message:'Shared setup could not be verified. Check the current screen and data before another attempt.'};
    status='inconclusive';code=4;
  }
  if(ui?.stats.failed){
    scopeFailure={code:'UI_STEP_FAILED',message:'Managed UI step failed. Inspect evidence/ui-steps.jsonl and stdout.txt.',basis:'ui-session'};
    status='inconclusive';code=4;
  }
  if(undeclaredDevice){
    scopeFailure={code:'APK_IDENTITY_REQUIRED',message:'The wrapper used adb without APK preflight. Rerun exec with --package for the bound app.'};
    status='inconclusive';code=4;
  }
  if(status==='passed' && type==='command' && o.flags['require-crash-check'] && (!crashArtifact || crashState!=='running')){
    status='inconclusive';code=4;
    scopeFailure={code:'CRASH_CHECK_UNAVAILABLE',message:'Required process or crash-buffer evidence is unavailable'};
  }
  let testReports;
  if(type==='command'&&status==='passed'&&o.reports.length){
    try{
      testReports=await captureTestReports(o.dir,o.reports,Date.parse(startedAt),{expected,stamps});
      testTotals(testReports);
      if(testReports.some(r=>r.failures||!r.passed))throw fault('TEST_REPORT_EMPTY','Expected passing tests in each selected report');
    }catch(e){
      testReports=undefined;
      scopeFailure={code:e.code??'TEST_REPORT_INVALID',message:errText(e),basis:'test-reports'};
      status='inconclusive';code=4;
    }
  }
  if(type==='command'&&status==='passed'){
    try {
      const covered=await checkScenarioFiles(o.dir,number);
      const missing=o.scenarios.filter(id=>!covered.includes(id));
      if(missing.length)throw fault('GATE_SCENARIO_EVIDENCE','Missing measured scenarios: '+missing.join(', '));
    }
    catch(e){
      scopeFailure={code:e.code??'CUSTOM_ASSERTION_UNVERIFIED',message:errText(e),basis:'scenario-results'};
      status='inconclusive';code=4;
    }
  }
  // Bind the exact built-in evidence before later calls can reuse a route.
  const resultSha256=inputPlan?.version===2&&!o.flags.runner&&status==='passed'&&apk.agreement==='matched'
    ?await fileDigest(join(evidenceDir,'field-result.json')).catch(()=>null):null;
  const flowSource=resultSha256&&!flow&&!setupAttempt(o.flags)&&!inputPlan.logChecks&&inputPlan.verificationMode!=='full'
    ?{runId:manifest.runId,apkSha256:apk.apk.sha256,resultSha256}:null;
  if(flow&&status==='passed'&&!resultSha256){
    scopeFailure={code:'FLOW_STALE',basis:'flow-result',message:'Cannot verify the saved Flow result'};
    status='inconclusive';code=4;
  }
  if(command[0]==='gradlew'&&code===127)spawnError=(spawnError??'gradlew unavailable')+'. Use ./gradlew from the project root.';
  const {classification,failureDomain,classificationBasis,failureCode}=scopeFailure
    ? {classification:'INCONCLUSIVE',failureDomain:'verification',classificationBasis:scopeFailure.basis??(scopeFailure.code==='CRASH_CHECK_UNAVAILABLE'?'crash-check':'apk-preflight'),failureCode:scopeFailure.code}
    : classifyExecution({type,status,code,spawnError,stderr,stdout,runnerFailure:runnerResult?.failure,commandLifecycle,requireLogcat:!!o.flags['require-logcat']});
  const oracleFilesAfter=type==='command'?await Promise.all(oracle.oracleFiles.filter(x=>x.available).map(async x=>{try{return {path:x.path,sha256:sha(await readFile(x.path))};}catch{return {path:x.path,sha256:null};}})):[];
  const oracleChangedDuringRun=oracleFilesAfter.some(x=>oracle.oracleFiles.find(y=>y.path===x.path)?.sha256!==x.sha256);
  const deviceEvidenceStatus=captureDevice?(preEvidence?.status==='complete'&&postEvidence?.status==='complete'&&logcatResult?.status==='captured'?'complete':'partial'):(type==='device'?'runner-managed':'notRequested');
  const failure=scopeFailure??runnerResult?.failure;
  const uiStats=ui?.stats??runnerResult?.ui;
  for(const key of timingKeys){
    const value=runnerResult?.timingsMs?.[key]??uiStats?.timingsMs?.[key];
    if(timingsMs[key]===undefined&&Number.isSafeInteger(value)&&value>=0)timingsMs[key]=value;
  }
  if(type==='device' && Array.isArray(runnerResult?.steps)){
    for(const step of runnerResult.steps){
      if(Number.isFinite(step.dispatchedAtMs)){
        timingsMs.beforeInput=(timingsMs.beforeInput??0)+Math.max(0,step.dispatchedAtMs-step.startedAtMs);
      }else if(['expect','expectActivity','waitAll'].includes(step.action)){
        timingsMs.expect=(timingsMs.expect??0)+(step.durationMs??0);
      }
    }
  }
  const effectiveBackend=uiStats?.backend===null?null:runnerResult?.backend??uiStats?.backend??
    (type==='command'?(o.flags.backend?`${o.flags.backend} (declared)`:'external-command (unverified)'):'unknown');
  const detail={
    ...(flowSource?{flowSource}:{}),...(flow?{flow,resultSha256}:{}),
    schemaVersion:3,type,status,...(video?{video}:{}),allocatedAt,startedAt,finishedAt:now(),timingsMs,exitCode:code,
    phase:o.flags.phase??null,label:o.flags.label??null,requiredCrashCheck:!!o.flags['require-crash-check'],
    deviceVerification:deviceVerification||!!undeclaredDevice,device:serial??runnerResult?.device??null,
    deviceIsolation:isolation,deviceEvidence:deviceEvidenceStatus,apkAgreement:apk.agreement,
    classification,failureDomain,classificationBasis,failureCode,
    command:command.map((arg,i)=>i===0?basename(arg):arg),commandSha256,gitPatch,
    oracleReview:oracleReview?{sha256:oracleReview.sha256,versionPath:oracleReview.versionPath}:null,
    explicitOracleCount:oracle.explicitOracleCount,oracleChangedDuringRun,oracleSha256,
    oracleFiles:oracle.oracleFiles.map(({path,sha256,available})=>({path,sha256,available})),
    requestedBackend:uiRequest??o.flags.backend??(type==='device'?'auto':null),backend:effectiveBackend,
    ...(inputPlan?.version===2?{
      forceStopped:runnerResult?.evidence?.forceStopped===true,
      uiPreflightStarted:runnerResult?.uiPreflightStarted
    }:{}),
    ...(uiStats?{ui:uiStats}:{}),...(runnerResult?.probes?{probes:runnerResult.probes}:{}),
    ...(planSha256?{planSha256}:{}),...(testReports?{testReports}:{}),
    ...(commandLifecycle?{commandLifecycle}:{}),...(failure?{failure}:{}),...(spawnError?{spawnError}:{})
  };
  await writeFile(join(attempt,'attempt.json'),JSON.stringify(detail,null,2)+'\n',{flag:'wx'});
  await timeline(o.dir,{type:'attempt-finished',attempt:number,summary:`${status} (exit ${code})`,...(detail.failure?{details:detail.failure.code??errText(detail.failure)}:{})});
  if(classification==='UNDETERMINED_FAILURE'||classification==='INCONCLUSIVE'||classification==='LOGCAT_EVIDENCE_UNAVAILABLE')
    await timeline(o.dir,{type:'verification-gap',attempt:number,summary:`Attempt ${number}: ${classification}; failure cause or required evidence not established`,details:'Inspect saved stdout/stderr and device artifacts before attributing a product defect'});
  const checkpoint=await summary(o.dir,o.dir,true);
  return {...checkpoint,status,...(flow?{flow}:{}),...(video?{video}:{}),...(testReports?{testTotals:testTotals(testReports)}:{}),attempt:number,exitCode:code,...(ui?{ui:ui.stats}:runnerResult?.ui?{ui:runnerResult.ui}:{}),...(spawnError?{spawnError}:{}),...(detail.failure?{failure:detail.failure}:{}),evidenceDir:join(attempt,'evidence'),zip:join(o.dir,'feedback.zip')};
  }finally{await ui?.close();}
}
async function recordImpactPlan(o) {
  await loaded(o.dir);
  if(!o.flags.file)throw fault('USAGE','impact requires --file impact-plan.json');
  if(o.flags['check-only'])return saveImpact(o.dir,o.flags.file,null,true);
  const result=await saveImpact(o.dir,o.flags.file,await captureGit(process.cwd(),o.dir));
  await timeline(o.dir,{type:'impact-changed',summary:`Impact plan sha256=${result.sha256}; required scenarios=${result.requiredScenarios.join(',')}; required tests=${result.requiredTests.join(',')}`});
  const plan=await readJson(join(o.dir,'impact','plan.json'));
  for(const risk of plan.risks??[])
    await timeline(o.dir,{type:'risk',riskId:risk.id,severity:risk.severity,blocking:risk.blocking,summary:risk.reason});
  await refresh(o.dir);
  return {status:'recorded',gateHint:'Target and regression must use distinct attempts. Use exec --scenario ID for each measured custom scenario. Observation JSON must contain {measurements:{assertionId:actual}}.',...result,...(result.requiredScenarios?.length?{regressionHint:regressionHint(result.requiredScenarios)}:{}),zip:join(o.dir,'feedback.zip')};
}
async function recordOracleReview(o) {
  await loaded(o.dir);
  if(!o.flags.file)throw fault('USAGE','oracle requires --file oracle-review.json');
  const previous=await readOracleReview(o.dir).catch(e=>{if(e.code!=='ENOENT')throw e;});
  const result=await saveOracleReview(o.dir,o.flags.file);
  if(previous&&previous.current.sha256!==result.sha256){
    const diff=oracleDiff(previous.review,(await readOracleReview(o.dir)).review);
    await timeline(o.dir,{type:'oracle-diff',from:previous.current.sha256,to:result.sha256,diff,
      summary:`Added: ${diff.added.join(', ')||'none'}. Removed: ${diff.removed.join(', ')||'none'}. Review possible coverage loss: ${diff.potentialCoverageLoss.join(', ')||'none'}`});
  }
  await timeline(o.dir,{type:'oracle-review',summary:`Oracle review sha256=${result.sha256}; expectations=${result.expectations}; uncertain=${result.uncertain.join(',')}; blocking=${result.blocking.join(',')}`});
  await refresh(o.dir);
  return {status:'recorded',...result,zip:join(o.dir,'feedback.zip')};
}
async function recordDiscovery(o) {
  await loaded(o.dir);
  const git=await captureGit(process.cwd(),o.dir);
  const plan=await readJson(join(o.dir,'impact','plan.json')).catch(()=>undefined);
  const sources=o.sources.length?o.sources:(plan?.changedSymbols??[]).map(s=>s.file).filter(Boolean);
  const symbols=o.symbols.length?o.symbols:(plan?.changedSymbols??[]).map(s=>s.symbol).filter(Boolean);
  if(!o.flags.project)throw fault('USAGE','discover requires --project ANDROID_PROJECT; provide --source path or record impact.changedSymbols[].file');
  const result=await discoverTests(o.flags.project,sources,symbols,o.testSourceSets);
  const snapshot={...result,gitFingerprint:codeFingerprint(git)};
  await mkdir(join(o.dir,'tests'),{recursive:true});
  const version=`discovery-${Date.now()}-${randomUUID().slice(0,8)}.json`;
  await atomicJson(join(o.dir,'tests',version),snapshot);
  await atomicJson(join(o.dir,'tests','discovery.json'),snapshot);
  await timeline(o.dir,{type:'test-discovery',summary:`Discovered ${result.inventory.testFiles} test files, ${result.candidateTests.length} candidate related tests; complete=${result.scanComplete}`,evidence:`tests/${version}`});
  await refresh(o.dir);
  return {status:'recorded',testFiles:result.inventory.testFiles,candidateTests:result.candidateTests.map(t=>t.path),scanComplete:result.scanComplete,zip:join(o.dir,'feedback.zip')};
}
async function recordVerificationGate(o) {
  const m=await loaded(o.dir);if(m.final)throw fault('ALREADY_FINISHED','Cannot change gates after finish');
  const result=await recordGate(o.dir,{checkOnly:o.flags['check-only'],gate:o.flags.gate,status:o.flags.status,summary:o.flags.summary,attempts:o.attempts,scenarios:o.scenarios,tests:o.tests,reports:o.reports,evidence:o.evidence},await captureGit(process.cwd(),o.dir),m.deviceBinding?.serial,m.sourceScope);
  if(o.flags['check-only'])return {status:'valid',preview:result};
  await timeline(o.dir,{type:'gate-recorded',gate:result.gate,summary:`${result.status}: ${o.flags.summary}`,attempts:o.attempts,scenarios:o.scenarios,tests:o.tests});
  await refresh(o.dir);
  return {status:'recorded',...result,zip:join(o.dir,'feedback.zip')};
}
async function publishTiming(manifest,report){
  const {attempts,...summary}=report;
  try{return {...summary,path:await savePerformance(manifest.runId,report)};}
  catch(error){return {...summary,warning:'Performance report unavailable: '+(error.code??'write error')};}
}
async function finish(o) {
  const m=await loaded(o.dir);
  if(m.final)throw fault('ALREADY_FINISHED','Feedback already finalized; history is immutable');
  const status=o.flags.status,summaryText=o.flags.summary;
  if(!ACCEPTED.has(status)||!summaryText)throw fault('USAGE','finish requires --status PASS|FAIL|INCONCLUSIVE|BLOCKED|FIXED|NOT_REPRODUCED|FAILED and --summary TEXT');
  const attempts=await loadAttempts(o.dir);
  const existingEvents=await events(o.dir);
  for(const a of attempts.filter(x=>x.status==='interrupted')){
    if(!existingEvents.some(e=>e.type==='attempt-interrupted'&&e.attempt===a.name))await timeline(o.dir,{type:'attempt-interrupted',attempt:a.name,summary:'No terminal attempt record at finish; cause not established'});
  }
  if(!attempts.length && !['BLOCKED','INCONCLUSIVE','NOT_REPRODUCED'].includes(status))throw fault('VERDICT_UNSUPPORTED','No attempts recorded for this verdict');
  let verified;
  if(status==='PASS'||status==='FIXED') {
    const oracle=await readOracleReview(o.dir).catch(error=>{if(error?.code==='ENOENT')throw fault('ORACLE_REQUIRED','Record source-backed oracle expectations before a successful finish');throw error;});
    if(oracle.review.expectations.some(e=>e.confidence==='uncertain')||oracle.review.uncertainties.some(e=>e.blocking))throw fault('ORACLE_UNRESOLVED','Unresolved essential expectations must not yield PASS/FIXED');
    if(!oracle.review.expectations.some(e=>e.scope==='target'&&e.confidence==='supported'))throw fault('ORACLE_UNSUPPORTED','No source-backed supported target expectation');
    verified=await validateCompletion(o.dir,status,await captureGit(process.cwd(),o.dir),attempts,existingEvents,m.deviceBinding?.serial,m.sourceScope);
    const coverage=coverageProjection(oracle.review,oracle.current.sha256,existingEvents);
    const missing=missingLinks(coverage,verified.gates);
    if(missing.length)throw fault('ASSERTION_COVERAGE_MISSING','Record passed direct/composite assertions from the current scoped gate for: '+missing.join(', '));
    for(const expectation of coverage.expectations){
      const link=expectation.assertions.at(-1);
      const path=resolve(o.dir,link.evidence);
      assertInside(join(o.dir,'attempts',link.attempt),path);
      const info=await stat(path).catch(()=>null);
      if(info)assertInside(await realpath(join(o.dir,'attempts',link.attempt)),await realpath(path));
      if(!info?.isFile()||!info.size||info.size>MAX_FILE_BYTES||await fileDigest(path)!==link.evidenceSha256)
        throw fault('ASSERTION_EVIDENCE_CHANGED','Missing or changed evidence for '+expectation.id);
    }
  }
  const [impact,oracle,gatesAtFinish]=await Promise.all([
    readJson(join(o.dir,'impact','current.json')).catch(()=>null),
    readJson(join(o.dir,'oracle','current.json')).catch(()=>null),
    readGates(o.dir)
  ]);
  const confirmed=confirmedReproductions(existingEvents,attempts);
  const red=verified?.red??confirmed.at(-1)?.attempt;
  const totals=testTotals(gatesAtFinish['existing-tests']?.reports);
  const finalSummary=totals.reports?totalsText(totals)+' — Agent note: '+summaryText:summaryText;
  m.final={status,testTotals:totals,summary:finalSummary,finishedAt:now(),evidenceSnapshot:{
    reproduction:{red:red??null,green:verified?.green??null},
    impactSha256:impact?.sha256??null,oracleSha256:oracle?.sha256??null,
    gates:Object.fromEntries(Object.entries(gatesAtFinish).map(([key,g])=>[key,g?{status:g.status,impactSha256:g.impactSha256,oracleSha256:g.oracleSha256??null,codeFingerprint:g.codeFingerprint}:null]))
  }};
  let finalTiming,report;
  const exported=await sealJournal(o.dir,async stage=>{
    await atomicJson(join(stage,'manifest.json'),m);
    await timeline(stage,{type:'finish',summary:status+': '+finalSummary});
    finalTiming=await summary(o.dir,stage);
    const archive=await zipFeedback(o.dir,o.flags.mode??'review',stage);
    // Keep the local review and cache URLs out of every upload, including full mode.
    report=await caseReport(o.dir,m,attempts,gatesAtFinish,
      await readJson(join(o.dir,'impact','plan.json')).catch(()=>null),
      await readJson(join(stage,'coverage.json')),finalTiming,existingEvents);
    await atomicJson(join(stage,'report.json'),report);
    await writeFile(join(stage,'report.html'),renderReport(report),{flag:'wx',mode:0o600});
    return archive;
  });
  const performance=await publishTiming(m,finalTiming);
  const warnings=await settleVideos(report);
  await pruneMedia().catch(()=>warnings.push('MEDIA_PRUNE_FAILED'));
  const history=await remember(m.sourceScope,report).catch(()=>'unavailable');
  return {status,performance,history,warnings,report:join(o.dir,'report.html'),reportJson:join(o.dir,'report.json'),testTotals:totals,attempts:attempts.length,zip:join(o.dir,'feedback.zip'),zipCurrent:true,exportMetrics:exported};
}
// Resolve aliases such as macOS /var even before the cache directory exists.
async function cacheLocation(path){
  try{return await realpath(path);}
  catch{
    const parent=dirname(path);
    return parent===path?path:join(await cacheLocation(parent),basename(path));
  }
}
async function main(){
  const o=parse(process.argv.slice(2));
  if(o.command==='history'){
    const rows=await searchHistory(await sourceScope(process.cwd()),o.flags.query);
    return print({status:'ready',advisoryOnly:true,matches:rows});
  }
  if(['status','write-check-result'].includes(o.command))return execute(o);
  if(o.command==='start')await mkdir(o.dir,{recursive:true});
  else await requireOpen(o.dir);
  const root=await realpath(o.dir);
  const cache=await cacheLocation(home);
  if(cache===root||cache.startsWith(root+sep))throw fault('USAGE','Keep TAPHOUND_HOME outside the feedback directory');
  return withJournalWriter(o.dir,async()=>{
    if(!['start','export'].includes(o.command)){
      const manifest=await requireOpen(o.dir);
      const saved=await readJson(join(o.dir,'runtime-context.json')).catch(()=>null);
      const current=await checkedRuntime(manifest.skill,saved?.skillDir);
      if(['feedbackRevision','layout','flashVersion','flashSha256','scriptsSha256','skillSha256'].some(k=>saved?.[k]!==current[k]))
        throw fault('RUNTIME_MISMATCH','Runtime differs from case start. Export this case and start a new one with matching Field Skills.');
    }
    return execute(o);
  });
}
async function execute(o){
  const operationStart=performance.now();
  let result;
  try {
    if(!['start','status','write-check-result'].includes(o.command))await requireOpen(o.dir);
    switch(o.command){
      case 'phase':result=await switchPhase(o);break;
      case 'write-check-result': result=await writeCheckResult(o.dir,await loaded(o.dir),o.flags['review-file']);break;
      case 'start':result=await start(o);break;case 'event':result=await event(o);break;case 'run':case 'exec':result=await commandRun(o);break;case 'impact':result=await recordImpactPlan(o);break;case 'oracle':result=await recordOracleReview(o);break;case 'discover':result=await recordDiscovery(o);break;case 'gate':result=await recordVerificationGate(o);break;case 'finish':result=await finish(o);break;case 'attach':result=await attach(o);break;case 'export':{const exported=await exportFeedback(o.dir,o.flags.mode??'review');result={status:'exported',dir:o.dir,zip:join(o.dir,'feedback.zip'),zipCurrent:true,exportMetrics:exported};break;}
      case 'status':{
        const m=await loaded(o.dir);
        if(!m.final)await checkPublication(o.dir);
        const pack=await readJson(join(o.dir,'zip-manifest.json')).catch(()=>null);
        const current=pack?.journalSha256===sha(await readFile(join(o.dir,JSONL)));
        const index=await readJson(join(o.dir,'index.json'));
        const metrics=feedbackMetrics(m,await loadAttempts(o.dir),await events(o.dir));
        if(!m.final && index.final)throw fault('CASE_BUSY','The case is closing. Retry status.');
        result={status:'ready',dir:o.dir,...(m.final?{report:join(o.dir,'report.html'),reportJson:join(o.dir,'report.json')}:{}),zip:join(o.dir,'feedback.zip'),zipCurrent:current,
          archiveStatus:pack?.archiveStatus??null,index,metrics};
        break;
      }
    }
  } catch(error){
    // Save even rejected completion claims for independent review: a failed
    // finish must not silently disappear from the user-facing feedback ZIP.
    if(!o.flags['check-only']&&o.command!=='start'&&['finish','gate','impact','oracle','discover','exec','run'].includes(o.command)){
      try {const m=await loaded(o.dir);if(!m.final){await timeline(o.dir,{type:'operation-rejected',command:o.command,gate:o.flags.gate,code:error.code??'ERROR',durationMs:Math.round(performance.now()-operationStart),summary:`${error.code??'ERROR'}: ${errText(error)}`});await refresh(o.dir);}}catch{/* preserve original exception */}
    }
    throw error;
  }
  if(result.zipCurrent){
    const receipt=result.exportMetrics??await readJson(join(o.dir,'export-metrics.json')).catch(()=>null);
    const parts=receipt?.uploadParts??[];
    result.uploadFiles=parts.length?parts.map(p=>join(o.dir,p.name)):[result.zip];
  }
  if(result.zipCurrent===undefined&&result.zip)result.zipCurrent=false;
  print(result);
  if(o.command==='run'||o.command==='exec')process.exitCode=result.exitCode===0?0:result.exitCode===4?4:1;
}
try{await main();}catch(e){print({status:'error',code:e.code??'FEEDBACK_ERROR',message:errText(e)});process.exitCode=2;}
