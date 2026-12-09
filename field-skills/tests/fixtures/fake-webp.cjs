// Copied to isolated PATH entries by screenshot-compression.test.mjs.
// Two real solid-color image pairs let CI exercise encode/decode without OS packages.
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { basename } = require('node:path');
const args = process.argv.slice(2);
const tool = basename(process.argv[1]);
const decode = tool === 'dwebp' || (tool === 'magick' && args[0].startsWith('webp:'));
const input = tool === 'cwebp' ? args.at(-1) : args[0].replace(/^(webp|png):/, '');
const output = tool === 'magick' ? args.at(-1).replace(/^(webp|PNG32):/, '') : args[args.indexOf('-o') + 1];
const probe = basename(input).startsWith('probe.');
const mode = process.env[tool === 'magick' ? 'MAGICK_MODE' : 'CWEBP_MODE'];
appendFileSync(
  process.env.CODEC_TRACE,
  [tool, decode ? 'decode' : 'encode', probe ? 'probe' : 'capture'].join(' ') + '\n'
);
if (mode === 'unavailable' || (!probe && mode === 'failure')) process.exit(1);
if (!probe && mode === 'timeout') {
  setInterval(() => {}, 1000);
  return;
}
const probeWebp = 'UklGRiYAAABXRUJQVlA4TBoAAAAvAkAAAAegEEAAFDQVIJC0xdv+/sdHRPQ/AA==';
const sampleWebp = 'UklGRh4AAABXRUJQVlA4TBEAAAAvH8AFAAdQhsYUsP+BiOh/AAA=';
const samplePng =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJklEQVR4nGM05GlgoCVgoqnpoxaMWjBqwagFoxaMWjBqwagFVAMAmLAA7XRzHFoAAAAASUVORK5CYII=';
const wrongPng =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJklEQVR4nGM04mlgoCVgoqnpoxaMWjBqwagFoxaMWjBqwagFVAMAoccA7urqYqoAAAAASUVORK5CYII=';
if (decode && probe) writeFileSync(output, readFileSync(input.replace(/\.webp$/, '.png')));
else if (decode) writeFileSync(output, Buffer.from(mode === 'wrong-pixels' ? wrongPng : samplePng, 'base64'));
else if (!probe && mode === 'larger') writeFileSync(output, Buffer.alloc(512));
else if (!probe && mode === 'corrupt') writeFileSync(output, 'RIFF');
else writeFileSync(output, Buffer.from(probe ? probeWebp : sampleWebp, 'base64'));
