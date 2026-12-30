import './fixtures/history-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../taphound-flash/scripts/feedback.mjs', import.meta.url));
const json = async path => JSON.parse(await readFile(path, 'utf8'));

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'field-result-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  const out = join(cwd, 'Application Support', '验收 42');
  const review = join(out, 'review.md');
  await mkdir(out, {recursive: true});
  await writeFile(review, 'Verify this change.');
  const home = join(cwd, 'journal');
  async function run(command, ...args) {
    // Preserve the JSON error returned by the real journal CLI.
    const {stdout} = await execute(process.execPath, [cli, command, '--dir', home, ...args], {cwd})
      .catch(error => { if (!error.stdout) throw error; return error; });
    return JSON.parse(stdout);
  }
  async function start(skill = 'tap-fix') {
    assert.equal((await run('start', '--skill', skill, '--task', 'Recheck submit')).status, 'started');
  }
  const finish = (status, summary = 'Verified trigger') => run('finish', '--status', status, '--summary', summary);
  const publish = (path = review) => run('write-check-result', '--review-file', path);
  const attempt = (code = 0) => run('exec', '--', process.execPath, '-e', 'console.log("submit observed");process.exit(' + code + ')');
  const claim = (type, id) => run('event', '--type', type, '--attempt', id, '--evidence', 'attempts/' + id + '/stdout.txt', '--summary', 'Observed the reported trigger');
  return {cwd, out, home, review, run, start, finish, publish, attempt, claim};
}

async function fingerprint(dir) {
  const result = [];
  for (const rel of (await readdir(dir, {recursive: true})).sort()) {
    const path = join(dir, rel);
    const info = await stat(path);
    if (info.isFile()) result.push([rel, info.mtimeMs, createHash('sha256').update(await readFile(path)).digest('hex')]);
  }
  return result;
}

test('a sealed blocked case publishes the snapshot, exact artifacts and finish timestamp without modifying its journal', async t => {
  const f = await fixture(t);
  await f.start('tap-check');
  const impact = join(f.cwd, 'impact.json');
  await writeFile(impact, JSON.stringify({version:1,changeIntent:'submit',target:{id:'submit',expected:'submitted'},scenarios:[],existingTests:[],risks:[]}));
  assert.equal((await f.run('impact', '--file', impact)).status, 'recorded');
  for (const [gate, state] of [['target','BLOCKED'], ['regression','INCONCLUSIVE']]) {
    const gateResult = await f.run('gate', '--gate', gate, '--status', state, '--evidence', 'impact/plan.json', '--summary', 'Device offline');
    assert.equal(gateResult.gate, gate, JSON.stringify(gateResult));
  }
  await writeFile(join(f.home,'logcat.txt'), 'unreferenced log');
  assert.equal((await f.finish('BLOCKED', 'Device offline\nfor this run')).status, 'BLOCKED');
  assert.equal((await json(join(f.home,'zip-manifest.json'))).archiveStatus, 'partial');
  const before = await fingerprint(f.home);
  const result = await f.publish();
  assert.equal(result.status, 'written', JSON.stringify(result));
  const data = await json(result.path);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.verdict, 'blocked');
  assert.deepEqual(data.gates, []);
  assert.equal(Object.hasOwn(data,'redReproduction'), false);
  assert.match(data.summary, /^Device offline for this run .*target=BLOCKED, existing_tests=NOT_RUN, regression=INCONCLUSIVE/);
  assert.equal(data.timestamp, (await json(join(f.home,'manifest.json'))).final.finishedAt);
  for (const [key, name] of [['feedbackZip','feedback.zip'], ['evidence','summary.md']]) {
    assert.equal(data[key], 'taphound-evidence/' + name);
    assert.deepEqual(await readFile(join(f.out,data[key])), await readFile(join(f.home,name)));
  }
  const published = await stat(result.path);
  assert.equal((await f.publish()).status, 'already_written');
  assert.equal((await stat(result.path)).mtimeMs, published.mtimeMs);
  assert.equal((await f.run('event','--type','note','--summary','too late')).code, 'ALREADY_FINISHED');
  assert.deepEqual(await fingerprint(f.home), before);
});

test('publishing requires a real explicit attachment outside the journal and a successfully finished case', async t => {
  const f = await fixture(t);
  await f.start();
  assert.equal((await f.publish()).code, 'CASE_OPEN');
  assert.equal((await f.run('finish','--status','INCONCLUSIVE','--summary','Device offline','--review-file',f.review)).code, 'USAGE');
  assert.equal((await f.finish('INCONCLUSIVE')).status, 'INCONCLUSIVE');
  assert.deepEqual(await readdir(f.out), ['review.md']);
  const inside = join(f.home,'review.md');
  await writeFile(inside,'not the host folder');
  for (const path of ['review.md', join(f.out,'review.json'), join(f.cwd,'pruned','review.md')]) {
    assert.equal((await f.publish(path)).code,'REVIEW_FILE_REQUIRED');
  }
  assert.equal((await f.run('write-check-result')).code, 'REVIEW_FILE_REQUIRED');
  assert.equal((await f.publish(inside)).code, 'PATH_UNSAFE');
  assert.deepEqual(await readdir(f.out), ['review.md']);
  assert.equal((await f.publish()).verdict, 'inconclusive');
});

test('NOT_REPRODUCED without attempts omits RED; a passing pre-fix observation may explicitly establish false', async t => {
  const untested = await fixture(t);
  await untested.start();
  assert.equal((await untested.finish('NOT_REPRODUCED')).status, 'NOT_REPRODUCED');
  const result = await untested.publish();
  assert.equal(result.verdict, 'not_reproduced');
  assert.equal(Object.hasOwn(result,'redReproduction'), false);
  const f = await fixture(t);
  await f.start();
  assert.equal((await f.attempt(1)).exitCode, 1);
  assert.equal((await f.claim('reproduction-not-observed','001')).code, 'INVALID_REPRO');
  assert.equal((await f.attempt()).exitCode, 0);
  assert.equal((await f.run('event','--type','reproduction-not-observed','--attempt','002','--evidence','attempts/002/stderr.txt','--summary','Empty capture')).code, 'REPRO_EVIDENCE_REQUIRED');
  assert.equal((await f.claim('reproduction-not-observed','002')).status, 'recorded');
  assert.equal((await f.run('event','--type','code-change','--summary','Changed product')).status, 'recorded');
  assert.equal((await f.attempt()).exitCode, 0);
  assert.equal((await f.claim('reproduction-not-observed','003')).code, 'INVALID_REPRO');
  assert.equal((await f.finish('NOT_REPRODUCED')).status, 'NOT_REPRODUCED');
  assert.equal((await f.publish()).redReproduction, false);
});

test('a post-change failure or conflicting NOT_REPRODUCED claim cannot establish RED in a result', async t => {
  for (const [changed, status] of [[true, 'FAIL'], [false, 'NOT_REPRODUCED']]) {
    const f = await fixture(t);
    await f.start('taphound-verify-change');
    if (changed) await f.run('event','--type','code-change','--summary','Changed product');
    await f.attempt(1);
    const claim=await f.claim('reproduction-confirmed','001');
    if(changed)assert.equal(claim.code,'INVALID_REPRO');
    else assert.equal(claim.status,'recorded');
    assert.equal((await f.finish(status)).status, status);
    const result = await f.publish();
    assert.equal(result.verdict, changed ? 'failed' : 'not_reproduced');
    assert.equal(Object.hasOwn(result,'redReproduction'), false);
  }
});

test('a stale or damaged ZIP, or a closed case missing essential reproduction evidence, never creates a host result', async t => {
  const f = await fixture(t);
  await f.start();
  const archive = join(f.home,'feedback.zip');
  const checkpoint = await readFile(archive);
  await f.finish('BLOCKED');
  const final = await readFile(archive);
  await writeFile(archive, checkpoint);
  assert.equal((await f.publish()).code, 'CHECK_RESULT_INCOMPLETE');
  final[final.length-1] ^= 1;
  await writeFile(archive, final);
  assert.equal((await f.publish()).code, 'CHECK_RESULT_INCOMPLETE');
  assert.deepEqual(await readdir(f.out), ['review.md']);

  const lost = await fixture(t);
  await lost.start();
  await lost.attempt();
  await lost.claim('reproduction-not-observed','001');
  await writeFile(join(lost.home,'attempts/001/stdout.txt'), 'changed after observation');
  assert.equal((await lost.finish('NOT_REPRODUCED')).code, 'FEEDBACK_CORE_OMITTED');
  assert.equal((await lost.publish()).code, 'CASE_OPEN');
  assert.equal((await json(join(lost.home,'manifest.json'))).final,undefined);
  await writeFile(join(lost.home,'attempts/001/stdout.txt'), 'submit observed\n');
  assert.equal((await lost.finish('NOT_REPRODUCED')).status,'NOT_REPRODUCED');
  assert.equal((await lost.publish()).redReproduction,false);
  assert.ok((await readdir(lost.out)).includes('check-result.json'));
});

test('older receipts without a whole-archive hash use the final metadata embedded in the ZIP', async t => {
  const f = await fixture(t);
  await f.start('taphound-bug-fix');
  await f.attempt(1);
  await f.finish('FAIL');
  const path = join(f.home,'export-metrics.json');
  const receipt = await json(path);
  delete receipt.archiveSha256;
  await writeFile(path, JSON.stringify(receipt));
  assert.equal((await f.publish()).verdict, 'not_fixed');
  const manifestPath = join(f.home,'manifest.json');
  const manifest = await json(manifestPath);
  manifest.final.summary = 'rewritten';
  await writeFile(manifestPath, JSON.stringify(manifest));
  assert.equal((await f.publish()).code,'CHECK_RESULT_INCOMPLETE');
});

test('a competing case cannot replace a published result or its evidence; interrupted publication is retryable', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  await a.start(); await b.start();
  await a.finish('BLOCKED','Offline');
  await b.finish('INCONCLUSIVE','Missing logs');
  const results = await Promise.all([a.publish(), b.publish(a.review)]);
  assert.deepEqual(results.map(x => x.code ?? x.status).sort(), ['OUTBOX_CONFLICT','written']);
  const winner = results[0].status === 'written' ? a : b;
  const loser = winner === a ? b : a;
  const snapshot = await fingerprint(a.out);
  assert.equal((await loser.publish(a.review)).code, 'OUTBOX_CONFLICT');
  assert.deepEqual(await fingerprint(a.out), snapshot);
  await rm(join(a.out,'check-result.json')); // Simulate stopping after installing evidence.
  assert.equal((await loser.publish(a.review)).code, 'OUTBOX_CONFLICT');
  const retries = await Promise.all([winner.publish(a.review), winner.publish(a.review)]);
  assert.ok(retries.every(r => ['written','already_written'].includes(r.status)));
  const doc = await json(join(a.out,'check-result.json'));
  assert.deepEqual(await readFile(join(a.out,doc.feedbackZip)), await readFile(join(winner.home,'feedback.zip')));
});

test('unrelated result files and linked evidence destinations are preserved', async t => {
  const f = await fixture(t);
  await f.start();
  await f.finish('BLOCKED');
  const target = join(f.out,'check-result.json');
  await writeFile(target,'another writer');
  assert.equal((await f.publish()).code,'OUTBOX_CONFLICT');
  assert.equal(await readFile(target,'utf8'),'another writer');
  await rm(target);
  await symlink(f.home, join(f.out,'taphound-evidence'), 'dir');
  assert.equal((await f.publish()).code,'OUTBOX_CONFLICT');
  assert.deepEqual((await readdir(f.out)).sort(), ['review.md','taphound-evidence']);
});
