// Publish a closed Field case to the directory of its triggering review attachment.
import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, sep} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {preChangeAttempts} from './attempt-policy.mjs';
import {prepareUploads} from './split-feedback.mjs';
import {inflateRawSync} from 'node:zlib';

const evidenceDir = 'taphound-evidence';
const gateNames = {target: 'target', 'existing-tests': 'existing_tests', regression: 'regression'};
const gateStates = {PASS: 'passed', FAIL: 'failed', NOT_APPLICABLE: 'skipped'};
const verdicts = {PASS: 'passed', FIXED: 'fixed', BLOCKED: 'blocked', INCONCLUSIVE: 'inconclusive', NOT_REPRODUCED: 'not_reproduced'};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function fault(code, message) { return Object.assign(new Error(message), {code}); }
function incomplete() { return fault('CHECK_RESULT_INCOMPLETE', 'A complete feedback ZIP from the successful final finish is required'); }

// Read only these records from the journal packer's own ZIP format. Older packages
// have a journal checksum and byte count but no checksum for the entire archive.
function archivedRecords(zip) {
  const wanted = new Set(['manifest.json', 'timeline.jsonl', 'summary.md', 'zip-manifest.json']);
  const records = {};
  let offset = 0;
  while (wanted.size && offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
    const nameEnd = offset + 30 + zip.readUInt16LE(offset + 26);
    const start = nameEnd + zip.readUInt16LE(offset + 28);
    const end = start + zip.readUInt32LE(offset + 18);
    if (end > zip.length) throw incomplete();
    const name = zip.toString('utf8', offset + 30, nameEnd);
    if (wanted.delete(name)) {
      if (zip.readUInt16LE(offset + 8) !== 8) throw incomplete();
      records[name] = inflateRawSync(zip.subarray(start, end), {maxOutputLength: 32 * 1024 * 1024});
    }
    offset = end;
  }
  if (wanted.size) throw incomplete();
  return records;
}

async function readFinishedCase(dir, manifest) {
  if (!manifest.final) throw fault('CASE_OPEN', 'Finish this verification case before writing check-result.json');
  const [zip, receipt, journal] = await Promise.all([
    readFile(join(dir, 'feedback.zip')),
    readFile(join(dir, 'export-metrics.json'), 'utf8').then(JSON.parse),
    readFile(join(dir, 'timeline.jsonl'))
  ]);
  if (receipt.archiveBytes !== zip.length || receipt.journalSha256 !== sha(journal) ||
      receipt.criticalMissing?.length !== 0 || (receipt.archiveSha256 && receipt.archiveSha256 !== sha(zip))) throw incomplete();

  const records = archivedRecords(zip);
  const pack = JSON.parse(records['zip-manifest.json']);
  const events = journal.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const last = events.at(-1);
  if (pack.verdictEvidenceStatus !== 'complete' || pack.criticalMissing?.length !== 0 ||
      pack.journalSha256 !== receipt.journalSha256 || !records['timeline.jsonl'].equals(journal) ||
      !isDeepStrictEqual(JSON.parse(records['manifest.json']), manifest) ||
      last?.type !== 'finish' || last.summary !== manifest.final.status + ': ' + manifest.final.summary) throw incomplete();

  return {zip, summary: records['summary.md'], events};
}

function project({skill, final}, events) {
  const fix = ['tap-fix', 'taphound-bug-fix'].includes(skill);
  const verdict = ['FAIL', 'FAILED'].includes(final.status) ? (fix ? 'not_fixed' : 'failed') : verdicts[final.status];
  if (!verdict) throw fault('UNSUPPORTED_VERDICT', 'Unsupported terminal verdict: ' + final.status);
  const gates = [];
  const unverified = [];
  for (const [key, name] of Object.entries(gateNames)) {
    const status = final.evidenceSnapshot?.gates?.[key]?.status;
    if (Object.hasOwn(gateStates, status)) gates.push({name, state: gateStates[status]});
    else unverified.push(name + '=' + (status ?? 'NOT_RUN'));
  }
  const summary = final.summary.trim().replace(/\s+/gu, ' ');
  const result = {schemaVersion: 1, verdict, gates,
    feedbackZip: evidenceDir + '/feedback.zip', evidence: evidenceDir + '/summary.md',
    summary: unverified.length ? summary + ' (Unverified gates: ' + unverified.join(', ') + ')' : summary,
    timestamp: final.finishedAt};
  const beforeFix = preChangeAttempts(events);
  const claims = events.filter(e => beforeFix.has(e.attempt) && e.evidence && e.evidenceSha256);
  const binding=final.evidenceSnapshot?.reproduction;
  const confirmed = claims.some(e => e.type === 'reproduction-confirmed' && (!binding || binding.red===e.attempt));
  const notObserved = claims.some(e => e.type === 'reproduction-not-observed');
  if (confirmed && final.status !== 'NOT_REPRODUCED') result.redReproduction = true;
  if (!confirmed && notObserved && final.status === 'NOT_REPRODUCED') result.redReproduction = false;
  return result;
}

async function entry(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function conflict() { return fault('OUTBOX_CONFLICT', 'This review folder already contains different evidence or a different check result'); }

async function checkEvidence(path, zip, summary) {
  if (!(await entry(path))?.isDirectory()) throw conflict();
  for (const [name, bytes] of [['feedback.zip', zip], ['summary.md', summary]]) {
    const file = join(path, name);
    const info = await entry(file);
    if (!info?.isFile() || info.size !== bytes.length || !(await readFile(file)).equals(bytes)) throw conflict();
  }
}

export async function writeCheckResult(dir, manifest, reviewFile) {
  if (!reviewFile || !isAbsolute(reviewFile) || basename(reviewFile) !== 'review.md' || !(await entry(reviewFile))?.isFile()) {
    throw fault('REVIEW_FILE_REQUIRED', 'Supply the absolute path to the triggering review.md file attachment');
  }
  const outbox = await realpath(dirname(reviewFile));
  const fromJournal = relative(await realpath(dir), outbox);
  if (!isAbsolute(fromJournal) && fromJournal !== '..' && !fromJournal.startsWith('..' + sep)) {
    throw fault('PATH_UNSAFE', 'The review outbox must be outside the feedback journal');
  }
  const {zip, summary, events} = await readFinishedCase(dir, manifest);
  const result = project(manifest, events);
  const dest = join(outbox, evidenceDir);
  const path = join(outbox, 'check-result.json');
  const existing = await entry(path);
  if (existing) {
    if (!existing.isFile()) throw conflict();
    const previous = await readFile(path, 'utf8');
    let parsed;
    try { parsed = JSON.parse(previous); } catch { throw conflict(); }
    if (!isDeepStrictEqual(parsed, result)) throw conflict();
    await checkEvidence(dest, zip, summary);
    return {status: 'already_written', path, ...result};
  }
  // Installing a nonempty directory atomically assigns the outbox to this case.
  // If interrupted before the final rename, a retry can reuse identical evidence.
  const temp = await mkdtemp(join(outbox, '.taphound-'));
  try {
    if (await entry(dest)) {
      await checkEvidence(dest, zip, summary);
    } else {
      const stage = join(temp, 'evidence');
      await mkdir(stage);
      await writeFile(join(stage, 'feedback.zip'), zip, {mode: 0o600});
      await writeFile(join(stage, 'summary.md'), summary, {mode: 0o600});
      await prepareUploads(join(stage,'feedback.zip'),stage);
      try { await rename(stage, dest); }
      catch (error) {
        if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code)) throw error;
        await checkEvidence(dest, zip, summary);
      }
    }
    const stagedResult = join(temp, 'check-result.json');
    await writeFile(stagedResult, JSON.stringify(result, null, 2) + '\n', {mode: 0o600});
    await rename(stagedResult, path);
    return {status: 'written', path, ...result};
  } finally { await rm(temp, {recursive: true, force: true}); }
}
