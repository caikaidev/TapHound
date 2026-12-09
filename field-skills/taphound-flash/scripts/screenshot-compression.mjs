// Capture writes the original PNG first. Optional encoders run only before evidence is recorded.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { MAX_FILE, pngSamples, verifyWebpContainer } from './screenshot-pixels.mjs';

const exec = promisify(execFile);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const probePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGNkYmZhYGBgYGBgYoABAADcAA0u2OSfAAAAAElFTkSuQmCC',
  'base64'
);
const availability = new Map();
const codecs = [
  {
    name: 'cwebp',
    encode: (input, out) =>
      run('cwebp', ['-quiet', '-lossless', '-exact', '-q', '100', '-metadata', 'icc', '-o', out, '--', input]),
    decode: (input, out) => run('dwebp', [input, '-quiet', '-o', out])
  },
  {
    name: 'magick',
    encode: (input, out) =>
      run('magick', [
        'png:' + input,
        '-quality',
        '100',
        '-define',
        'webp:lossless=true',
        '-define',
        'webp:exact=true',
        'webp:' + out
      ]),
    decode: (input, out) => run('magick', ['webp:' + input, 'PNG32:' + out])
  }
];
function run(program, args) {
  return exec(program, args, { timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, windowsHide: true });
}
async function readBounded(path, limit = MAX_FILE) {
  const info = await stat(path);
  if (!info.isFile() || !info.size || info.size > limit) throw new Error('Image exceeds capture limits');
  return readFile(path);
}
async function verify(codec, dir, candidate, source) {
  const bytes = await readBounded(candidate);
  verifyWebpContainer(bytes, source);
  const decoded = join(dir, 'decoded.png');
  await rm(decoded, { force: true });
  await codec.decode(candidate, decoded);
  const pixels = pngSamples(await readBounded(decoded));
  if (pixels.width !== source.width || pixels.height !== source.height || !pixels.rgba.equals(source.rgba)) {
    throw new Error('WebP pixel verification failed');
  }
  return bytes;
}
async function probe(codec) {
  const dir = await mkdtemp(join(tmpdir(), 'taphound-webp-probe-'));
  try {
    const input = join(dir, 'probe.png'),
      output = join(dir, 'probe.webp');
    await writeFile(input, probePng);
    await codec.encode(input, output);
    await verify(codec, dir, output, pngSamples(probePng));
    return true;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
function available(codec) {
  if (!availability.has(codec))
    availability.set(
      codec,
      probe(codec).catch(() => false)
    );
  return availability.get(codec);
}

const evidencePath = /^attempts\/\d+\/evidence\/(?:before-|after-)?screenshot\.webp$/;
// Only a pointer is cached. Read its bytes into our private candidate and verify against this PNG.
async function cachedCandidate(index, caseDir, destination, limit) {
  if (!index) return false;
  try {
    const ref = (await readBounded(index, 256)).toString('utf8');
    if (!evidencePath.test(ref)) return false;
    await writeFile(destination, await readBounded(join(caseDir, ref), limit));
    return true;
  } catch {
    return false;
  }
}
async function atomicWrite(path, data) {
  const staged = path + '.tmp-' + randomUUID();
  try {
    await writeFile(staged, data, { mode: 0o600, flag: 'wx' });
    await rename(staged, path);
  } finally {
    await rm(staged, { force: true }).catch(() => {});
  }
}

export async function optimizeScreenshot(png, caseDir = process.env.TAPHOUND_SCREENSHOT_CASE) {
  const webp = png.replace(/\.png$/, '.webp');
  if (webp === png) return { path: png };
  let dir;
  try {
    const original = await readBounded(png);
    if (!original.subarray(0, 8).equals(probePng.subarray(0, 8))) return { path: png };
    const ref = caseDir && relative(caseDir, webp).split(sep).join('/');
    const cache = ref && evidencePath.test(ref) ? join(caseDir, '.screenshot-cache') : undefined;
    let source;
    for (const codec of codecs) {
      if (!(await available(codec))) continue;
      source ??= pngSamples(original);
      dir ??= await mkdtemp(join(tmpdir(), 'taphound-screenshot-'));
      const candidate = join(dir, codec.name + '.webp');
      const index = cache && join(cache, sha(original) + '-' + codec.name);
      let bytes;
      let reused = false;
      if (await cachedCandidate(index, caseDir, candidate, original.length - 1)) {
        bytes = await verify(codec, dir, candidate, source).catch(() => undefined);
        reused = !!bytes;
      }
      if (!bytes) {
        try {
          await rm(candidate, { force: true });
          await codec.encode(png, candidate);
          if ((await stat(candidate)).size >= original.length) continue;
          bytes = await verify(codec, dir, candidate, source);
        } catch {
          continue;
        }
      }
      await atomicWrite(webp, bytes);
      await unlink(png).catch(() => {}); // The verified WebP is already published.
      if (index && !reused) {
        try {
          await mkdir(cache, { recursive: true, mode: 0o700 });
          await atomicWrite(index, ref);
        } catch {
          /* cache is optional */
        }
      }
      return {
        path: webp,
        compression: { encoder: codec.name, sourceBytes: original.length, storedBytes: bytes.length, reused }
      };
    }
  } catch {
    /* The captured PNG remains the fallback. */
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  return { path: png };
}
