import './fixtures/history-home.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { pngSamples, verifyWebpContainer } from '../taphound-flash/scripts/screenshot-pixels.mjs';

const scripts = join(import.meta.dirname, '../taphound-flash/scripts');
const fixtures = join(import.meta.dirname, 'fixtures');
const moduleUrl = new URL('../taphound-flash/scripts/screenshot-compression.mjs', import.meta.url).href;
const sample = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJklEQVR4nGM05GlgoCVgoqnpoxaMWjBqwagFoxaMWjBqwagFVAMAmLAA7XRzHFoAAAAASUVORK5CYII=',
  'base64'
);
const worker = `import {optimizeScreenshot} from ${JSON.stringify(moduleUrl)};
  for (const file of process.argv.slice(2)) console.log(JSON.stringify(await optimizeScreenshot(file,process.argv[1])));`;

async function setup(t, tools = ['cwebp', 'dwebp', 'magick']) {
  const root = await mkdtemp(join(tmpdir(), 'taphound codec test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const trace = join(root, 'trace');
  await mkdir(bin);
  await writeFile(trace, '');
  await symlink(process.execPath, join(bin, 'node'));
  const stub = await readFile(join(fixtures, 'fake-webp.cjs'), 'utf8');
  for (const tool of tools)
    await writeFile(join(bin, tool), '#!' + process.execPath + '\n' + stub, { mode: 0o700 });
  return {
    root,
    env: { ...process.env, PATH: bin, CODEC_TRACE: trace },
    trace: () => readFile(trace, 'utf8'),
    async png(id, bytes = sample) {
      const file = join(root, 'attempts', id, 'evidence', 'screenshot.png');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, bytes);
      return file;
    }
  };
}
function optimize(ctx, files, env = {}) {
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', worker, ctx.root, ...files], {
    env: { ...ctx.env, ...env },
    encoding: 'utf8',
    timeout: 20000
  });
  return stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

test('uses the first smaller verified codec, reuses identical captures across attempts and repairs a corrupt cache', async (t) => {
  const ctx = await setup(t);
  const first = await ctx.png('001'),
    second = await ctx.png('002');
  const [a, b] = optimize(ctx, [first, second]);
  const stored = await readFile(a.path);
  assert.equal(basename(a.path), 'screenshot.webp');
  assert.deepEqual(a.compression, {
    encoder: 'cwebp',
    sourceBytes: sample.length,
    storedBytes: stored.length,
    reused: false
  });
  assert.ok(stored.length < sample.length);
  assert.deepEqual(await readFile(b.path), stored);
  assert.equal(b.compression.reused, true);
  assert.deepEqual(await readdir(dirname(first)), ['screenshot.webp']);
  assert.equal((await ctx.trace()).match(/cwebp encode probe/g).length, 1);
  assert.doesNotMatch(await ctx.trace(), /magick/);
  const [c] = optimize(ctx, [await ctx.png('003')]);
  assert.equal(c.compression.reused, true);
  assert.equal((await ctx.trace()).match(/cwebp encode capture/g).length, 1);
  await writeFile(a.path, 'damaged');
  const [d] = optimize(ctx, [await ctx.png('004')]);
  assert.equal(d.compression.reused, false);
  assert.deepEqual(await readFile(d.path), stored);
});

for (const condition of ['no cwebp', 'no dwebp', 'failure', 'timeout', 'larger', 'wrong-pixels', 'corrupt']) {
  test('falls back to magick when the first codec has ' + condition, async (t) => {
    const tools = condition.startsWith('no ')
      ? ['cwebp', 'dwebp', 'magick'].filter((x) => x !== condition.slice(3))
      : undefined;
    const ctx = await setup(t, tools);
    const [result] = optimize(ctx, [await ctx.png('001')], { CWEBP_MODE: condition });
    assert.equal(result.compression.encoder, 'magick');
    assert.ok(result.compression.storedBytes < result.compression.sourceBytes);
  });
}

test('preserves original PNG bytes if both tools are absent or all candidates fail', async (t) => {
  for (const [tools, env] of [
    [[], {}],
    [['magick'], { MAGICK_MODE: 'unavailable' }],
    [['cwebp', 'dwebp', 'magick'], { CWEBP_MODE: 'larger', MAGICK_MODE: 'corrupt' }]
  ]) {
    const ctx = await setup(t, tools);
    const png = await ctx.png('001');
    assert.deepEqual(optimize(ctx, [png], env), [{ path: png }]);
    assert.deepEqual(await readFile(png), sample);
    assert.deepEqual(await readdir(dirname(png)), ['screenshot.png']);
  }
});

test('journal exports mixed PNG/WebP references, leaves older captures intact and omits the cache', async (t) => {
  const ctx = await setup(t);
  const home = join(ctx.root, 'feedback');
  const input = join(ctx.root, 'device.png');
  await writeFile(input, sample);
  const env = { ...ctx.env, ADB: join(fixtures, 'fake-feedback-adb.mjs'), FAKE_SCREENSHOT_FILE: input };
  const feedback = (args, flags = {}) =>
    execFileSync(process.execPath, [join(scripts, 'feedback.mjs'), ...args], {
      env: { ...env, ...flags },
      cwd: ctx.root,
      encoding: 'utf8',
      timeout: 20000
    });
  feedback(['start', '--dir', home, '--skill', 'tap-check', '--task', 'Verify the screenshot export']);
  const args = [
    'exec',
    '--dir',
    home,
    '--device',
    'FAKE123',
    '--package',
    'dev.example.app',
    '--',
    process.execPath,
    '-e',
    'console.log("ok")'
  ];
  feedback(args, { CWEBP_MODE: 'failure', MAGICK_MODE: 'unavailable' });
  feedback(args);
  feedback(['export', '--dir', home]);
  const zip = await readFile(join(home, 'feedback.zip'));
  for (const [id, ext] of [
    ['001', 'png'],
    ['002', 'webp']
  ]) {
    const dir = 'attempts/' + id + '/evidence/';
    const manifest = JSON.parse(await readFile(join(home, dir, 'capture-manifest.json'), 'utf8'));
    for (const phase of ['before', 'after']) {
      const evidence = manifest[phase];
      assert.equal(evidence.status, 'complete');
      assert.equal(evidence.screenshot, phase + '-screenshot.' + ext);
      assert.ok(zip.includes(Buffer.from(dir + evidence.screenshot)));
      if (ext === 'png') assert.deepEqual(await readFile(join(home, dir, evidence.screenshot)), sample);
      else assert.equal(evidence.screenshotCompression.reused, phase === 'after');
    }
  }
  assert.equal(zip.includes(Buffer.from('.screenshot-cache')), false);
});

test('checks hidden RGB, ICC bytes, and unsupported screenshot metadata', () => {
  function chunk(tag, bytes) {
    const value = Buffer.alloc(12 + bytes.length);
    value.writeUInt32BE(bytes.length);
    value.write(tag, 4);
    bytes.copy(value, 8);
    value.writeUInt32BE(crc32(value.subarray(4, -4)), value.length - 4);
    return value;
  }
  const header = Buffer.from('00000002000000010806000000', 'hex');
  const transparent = Buffer.from([0, 1, 2, 3, 0, 4, 5, 6, 255]);
  const profile = Buffer.from('fixture ICC profile');
  const iccp = Buffer.concat([Buffer.from('profile\0\0'), deflateSync(profile)]);
  const png = Buffer.concat([
    sample.subarray(0, 8),
    chunk('IHDR', header),
    chunk('iCCP', iccp),
    chunk('IDAT', deflateSync(transparent)),
    chunk('IEND', Buffer.alloc(0))
  ]);
  const source = pngSamples(png);
  assert.deepEqual(source.rgba, transparent.subarray(1));
  assert.deepEqual(source.icc, profile);
  const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvH8AFAAdQhsYUsP+BiOh/AAA=', 'base64');
  const rgb = pngSamples(sample);
  assert.doesNotThrow(() => verifyWebpContainer(webp, rgb));
  assert.throws(() => verifyWebpContainer(webp, { ...rgb, icc: profile }));
  const embedded = Buffer.concat([
    webp,
    Buffer.from('ICCP'),
    Buffer.alloc(4),
    profile,
    Buffer.alloc(profile.length % 2)
  ]);
  embedded.writeUInt32LE(embedded.length - 8, 4);
  embedded.writeUInt32LE(profile.length, webp.length + 4);
  assert.doesNotThrow(() => verifyWebpContainer(embedded, { ...rgb, icc: profile }));
  embedded[webp.length + 8] ^= 1;
  assert.throws(() => verifyWebpContainer(embedded, { ...rgb, icc: profile }));
  for (const tag of ['acTL', 'tRNS', 'cICP', 'eXIf']) {
    const unsupported = Buffer.concat([png.subarray(0, 33), chunk(tag, Buffer.alloc(1)), png.subarray(33)]);
    assert.throws(() => pngSamples(unsupported));
  }
});

test('runner returns the selected screenshot path for ADB Flash and Mobile MCP', async (t) => {
  const ctx = await setup(t);
  const input = join(ctx.root, 'device.png');
  const plan = join(ctx.root, 'plan.json');
  const mcp = join(ctx.root, 'mobile.mjs');
  await writeFile(input, sample);
  await writeFile(
    plan,
    JSON.stringify({
      version: 1,
      packageName: 'dev.taphound.demo',
      verificationMode: 'smoke',
      steps: [{ action: 'expect', target: { text: 'Hello' } }]
    })
  );
  await writeFile(mcp, await readFile(join(fixtures, 'fake-mobile-mcp.mjs')), { mode: 0o700 });
  await writeFile(join(ctx.root, 'mcp-config.json'), JSON.stringify({ devices: ['FAKE123'] }));
  for (const backend of ['adb', 'mobile-mcp']) {
    const out = join(ctx.root, backend);
    const env = {
      ...ctx.env,
      FAKE_SCREENSHOT_FILE: input,
      ADB: join(fixtures, 'fake-adb.mjs'),
      TAPHOUND_MCP_COMMAND: mcp,
      FAKE_UI_XML: '<hierarchy><node text="Hello" bounds="[0,0][10,10]" /></hierarchy>'
    };
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [
          join(scripts, 'field-runner.mjs'),
          'run',
          plan,
          '--backend',
          backend,
          '--device',
          'FAKE123',
          '--out',
          out
        ],
        { env, encoding: 'utf8', timeout: 20000 }
      )
    );
    assert.equal(result.status, 'passed');
    assert.equal(
      result.evidence.screenshot,
      backend === 'adb' ? join(out, 'screenshot.webp') : 'screenshot.webp'
    );
    const stored = await readFile(join(out, 'screenshot.webp'));
    assert.equal(stored.length, result.evidence.screenshotCompression.storedBytes);
  }
});
