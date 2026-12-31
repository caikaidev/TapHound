import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const source = join(import.meta.dirname, '../taphound-flash/scripts/doctor.mjs');
const entry = join(import.meta.dirname, '../../scripts/doctor.mjs');

async function sandbox(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'doctor alone-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await copyFile(source, join(cwd, 'doctor.mjs'));
  const adb = join(cwd, 'custom adb');
  await writeFile(adb, `#!/bin/sh
echo "$@" >> trace
case "$*" in
  version) echo 'Android Debug Bridge version 1.0.41' ;;
  devices) echo 'List of devices attached'; echo "$DEVICES"; exit "$LIST_EXIT" ;;
  "-s A shell getprop ro.build.version.sdk") echo "$SDK" ;;
  "-s A shell pm path com.example.app") echo 'package:/private/base.apk' ;;
  "-s A shell pm path com.example.missing") exit 1 ;;
  *) echo 'probe failed' >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (args = [], env = {}, script = 'doctor.mjs') => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd, encoding: 'utf8', timeout: 10000,
      env: { PATH: cwd, ADB: adb, DEVICES: 'A\tdevice', LIST_EXIT: '0', SDK: '35', ...env }
    });
    assert.equal(result.stderr, '');
    return { status: result.status, output: result.stdout };
  };
  const json = (expected, args, env) => {
    const { status, output } = run(['--json', ...args], env);
    assert.equal(status, expected, output);
    return JSON.parse(output);
  };
  return { run, json, adb, trace: () => readFile(join(cwd, 'trace'), 'utf8') };
}

test('single file and repo entry work without npm, CLI or optional backends', async t => {
  const { json, run, trace } = await sandbox(t);
  const report = json(0, ['--package', 'com.example.app']);
  assert.equal(report.status, 'passed');
  assert.equal(report.deviceSerial, 'A');
  assert.equal(report.checks.find(c => c.name === 'app').status, 'passed');
  assert.deepEqual(report.checks.filter(c => c.status === 'warning').map(c => c.name), ['mobile-mcp', 'android-cli']);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.equal(await trace(), 'version\ndevices\n-s A shell getprop ro.build.version.sdk\n-s A shell pm path com.example.app\n');
  const text = run([], {}, entry);
  assert.equal(text.status, 0);
  assert.match(text.output, /Android API 35/);
  assert.match(text.output, /自动读屏至少需要 Mobile MCP 或 Android CLI/);
  assert.match(text.output, /--package/);
});

test('requires a unique online device and respects explicit and bound selectors', async t => {
  const { json, trace, adb } = await sandbox(t);
  for (const DEVICES of ['', 'A offline', 'A unauthorized', 'A device\nB device']) {
    const report = json(3, [], { DEVICES });
    assert.equal(report.failureCode, 'DEVICE_UNAVAILABLE');
    if (DEVICES.includes('unauthorized')) assert.match(JSON.stringify(report), /USB/);
  }
  assert.equal(json(3, ['--device', 'B']).failureCode, 'DEVICE_UNAVAILABLE');
  assert.equal(json(2, ['--device', 'B'], { TAPHOUND_DEVICE_SERIAL: 'A' }).failureCode, 'USAGE');
  assert.doesNotMatch(await trace(), /shell/);
  const env = { DEVICES: 'B device\nA device', TAPHOUND_MCP_COMMAND: adb, TAPHOUND_ANDROID_COMMAND: adb };
  const report = json(0, ['--device', 'A'], env);
  assert.equal(report.checks.some(c => c.status === 'warning'), false);
  assert.equal(json(0, [], { ...env, TAPHOUND_DEVICE_SERIAL: 'A' }).deviceSerial, 'A');
});

test('failed tools and shell probes do not pass or imply a missing APK', async t => {
  const { json } = await sandbox(t);
  assert.equal(json(3, [], { ADB: 'missing' }).failureCode, 'ENVIRONMENT_MISSING_TOOL');
  assert.equal(json(3, [], { LIST_EXIT: '1' }).failureCode, 'DEVICE_UNAVAILABLE');
  assert.equal(json(3, [], { SDK: 'denied' }).failureCode, 'DEVICE_UNAVAILABLE');
  assert.equal(json(3, ['--package', 'com.example.missing']).failureCode, 'APP_NOT_INSTALLED');
  assert.equal(json(3, ['--package', 'com.example.error']).failureCode, 'APP_CHECK_FAILED');
});

test('rejects invalid input before invoking adb', async t => {
  const { json, trace } = await sandbox(t);
  for (const args of [['--package', 'com.example;id'], ['--device'], ['--device', ''], ['--unknown']])
    assert.equal(json(2, args).failureCode, 'USAGE');
  await assert.rejects(trace, { code: 'ENOENT' });
});
