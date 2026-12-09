// Verify the 8-bit, non-interlaced RGB(A) PNGs emitted by Android capture tools.
// An unsupported format stays PNG. Compare native samples (including hidden RGB).
import { crc32, inflateSync } from 'node:zlib';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
export const MAX_FILE = 32 * 1024 * 1024;
const MAX_PIXELS = 12 * 1024 * 1024;
const srgbChromaticity = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];
function invalid() {
  throw new Error('Unsupported screenshot');
}
function paeth(a, b, c) {
  const p = a + b - c;
  const da = Math.abs(p - a),
    db = Math.abs(p - b),
    dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

export function pngSamples(png) {
  if (!png.subarray(0, 8).equals(PNG) || png.length > MAX_FILE) invalid();
  let width,
    height,
    channels,
    icc,
    ended = false;
  const data = [];
  for (let p = 8; p < png.length; ) {
    const size = png.readUInt32BE(p);
    const tag = png.toString('ascii', p + 4, p + 8);
    const end = p + 8 + size;
    if (end + 4 > png.length || crc32(png.subarray(p + 4, end)) !== png.readUInt32BE(end)) invalid();
    const bytes = png.subarray(p + 8, end);
    if (tag === 'IHDR') {
      if (p !== 8 || size !== 13) invalid();
      width = bytes.readUInt32BE(0);
      height = bytes.readUInt32BE(4);
      channels = bytes[9] === 2 ? 3 : bytes[9] === 6 ? 4 : 0;
      if (
        !width ||
        !height ||
        width * height > MAX_PIXELS ||
        !channels ||
        bytes[8] !== 8 ||
        bytes[10] ||
        bytes[11] ||
        bytes[12]
      )
        invalid();
    } else if (tag === 'IDAT') data.push(bytes);
    else if (tag === 'iCCP') {
      const zero = bytes.indexOf(0);
      if (zero < 1 || zero > 79 || bytes[zero + 1] !== 0 || icc) invalid();
      icc = inflateSync(bytes.subarray(zero + 2), { maxOutputLength: 4 * 1024 * 1024 });
    } else if (tag === 'IEND') {
      if (size || end + 4 !== png.length) invalid();
      ended = true;
    } else if (tag === 'gAMA') {
      if (size !== 4 || bytes.readUInt32BE(0) !== 45455) invalid();
    } else if (tag === 'cHRM') {
      if (size !== 32 || srgbChromaticity.some((value, i) => bytes.readUInt32BE(i * 4) !== value)) invalid();
    } else if (['tRNS', 'acTL', 'cICP', 'mDCV', 'cLLI', 'eXIf'].includes(tag)) invalid();
    else if (tag !== 'PLTE' && (png[p + 4] & 32) === 0) invalid();
    p = end + 4;
  }
  if (!ended || !channels) invalid();
  const stride = width * channels;
  const expected = (stride + 1) * height;
  const rows = inflateSync(Buffer.concat(data), { maxOutputLength: expected });
  if (rows.length !== expected) invalid();
  const rgba = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0, dst = 0; y < height; y++) {
    const start = y * (stride + 1) + 1,
      filter = rows[start - 1];
    if (filter > 4) invalid();
    for (let x = 0; x < stride; x++) {
      const i = start + x;
      if (filter) {
        const a = x < channels ? 0 : rows[i - channels];
        const b = y === 0 ? 0 : rows[i - stride - 1];
        const c = y === 0 || x < channels ? 0 : rows[i - stride - 1 - channels];
        rows[i] += filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >>> 1 : paeth(a, b, c);
      }
      rgba[dst++] = rows[i];
      if (channels === 3 && x % 3 === 2) rgba[dst++] = 255;
    }
  }
  return { width, height, rgba, icc };
}

export function verifyWebpContainer(webp, source) {
  if (
    webp.toString('ascii', 0, 4) !== 'RIFF' ||
    webp.readUInt32LE(4) + 8 !== webp.length ||
    webp.toString('ascii', 8, 12) !== 'WEBP'
  )
    invalid();
  let lossless = false,
    icc;
  for (let p = 12; p < webp.length; ) {
    const tag = webp.toString('ascii', p, p + 4),
      size = webp.readUInt32LE(p + 4);
    const end = p + 8 + size;
    if (end + (size % 2) > webp.length) invalid();
    if (tag === 'VP8L') {
      if (lossless || size < 5 || webp[p + 8] !== 0x2f) invalid();
      const bits = webp.readUInt32LE(p + 9);
      if ((bits & 0x3fff) + 1 !== source.width || ((bits >>> 14) & 0x3fff) + 1 !== source.height) invalid();
      lossless = true;
    } else if (tag === 'ICCP') {
      if (icc) invalid();
      icc = webp.subarray(p + 8, end);
    } else if (['ANIM', 'ANMF', 'VP8 '].includes(tag)) invalid();
    p = end + (size % 2);
  }
  if (!lossless || ((icc || source.icc) && !(icc && source.icc && icc.equals(source.icc)))) invalid();
}
