import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { encodeImage, imagePageCount, MAX_SLIDE_BYTES, estimateImageSize, validateXtek, SIZE } from '../protocol.js';
import { makeQualityScorer } from '../quality.js';
import { INKS, processedRgba } from '../render.js';
import { renderBest as renderSlide } from '../best-render.js';

const [fixtures, upstreamCheckout, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: node benchmark/run.mjs <BGRA fixtures> <upstream checkout> <output CSV>');
const palette = [...INKS.values()];
const codes = [...INKS.keys()];
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const v2Code = git(['show', '5757cb4:render.js']).replace("'./protocol.js'", JSON.stringify(new URL('../protocol.js', import.meta.url).href));
const { renderSlide: v2 } = await import('data:text/javascript;base64,' + Buffer.from(v2Code).toString('base64'));
const oldCode = git(['show', '7a982ba:studio.js']);
const chooseInk = new Function('inks', oldCode.slice(oldCode.indexOf('function chooseInk'), oldCode.indexOf('function sampleCrop')) + 'return chooseInk;')(
  [...INKS].map(([code, ink]) => [code, ...ink]));
const upstreamCode = git(['show', '33fc7fe:js/render.js'], upstreamCheckout);
const controlledFit = new Function('PANEL', 'SIZE', 'SLOT_BUDGET', 'encodedSize',
  upstreamCode.replace(/^import .*;$/m, '').replaceAll('export ', '') + '\nreturn fit;')(
  palette, SIZE, MAX_SLIDE_BYTES, idx => estimateImageSize(idx.map(i => codes[i]), 4096));
const regionsByFixture = JSON.parse(readFileSync(new URL('./regions.json', import.meta.url), 'utf8'));

function legacy(rgba) {
  // Source crops are identical at 240. Smaller legacy samples use area averages
  // of that crop, which approximates the browser's different-scale canvas draws.
  for (const size of [240, 180, 144, 120, 96, 80, 64, 48, 32]) {
    const scale = SIZE / size;
    const sample = new Uint8Array(size * size);
    for (let sy = 0; sy < size; sy++) for (let sx = 0; sx < size; sx++) {
      const x = sx * scale, y = sy * scale;
      let r = 0, g = 0, b = 0;
      for (let yy = Math.floor(y); yy < Math.min(SIZE, Math.ceil(y + scale)); yy++) {
        for (let xx = Math.floor(x); xx < Math.min(SIZE, Math.ceil(x + scale)); xx++) {
          const weight = (Math.min(xx + 1, x + scale) - Math.max(xx, x)) *
            (Math.min(yy + 1, y + scale) - Math.max(yy, y)) / (scale * scale);
          const i = (yy * SIZE + xx) * 4;
          r += rgba[i] * weight; g += rgba[i + 1] * weight; b += rgba[i + 2] * weight;
        }
      }
      sample[sy * size + sx] = chooseInk(r, g, b);
    }
    const pixels = Uint8Array.from({ length: SIZE * SIZE }, (_, i) =>
      sample[Math.floor(Math.floor(i / SIZE) / scale) * size + Math.floor((i % SIZE) / scale)]);
    if (estimateImageSize(pixels, 4096) <= MAX_SLIDE_BYTES) return pack(pixels, size);
  }
  throw new Error('Legacy fitting failed.');
}

function pack(pixels, resolution) {
  const image = encodeImage(pixels, 4096);
  return { pixels, resolution, image };
}

function illustrated(i, variant) {
  const x = Math.floor(i / 4) % SIZE / SIZE, y = Math.floor(i / SIZE / 4) / SIZE;
  const color = variant ? Math.floor(x * 29 + y * 13) % 4 : (x - .5) ** 2 + (y - .45) ** 2 < .09 ? 1 : y > .7 ? 2 : x < .2 ? 0 : 3;
  return i % 4 === 3 ? 255 : [[207, 221, 239], [241, 171, 30], [58, 111, 79], [61, 81, 165]][color][i % 4];
}
const sources = readdirSync(fixtures).filter(file => file.endsWith('.bgra')).map(file => {
  const data = readFileSync(join(fixtures, file));
  if (data.length !== SIZE * SIZE * 4) throw new Error(file);
  for (let i = 0; i < data.length; i += 4) [data[i], data[i + 2]] = [data[i + 2], data[i]];
  return [file.slice(0, -5), data];
});
for (const [i, name] of ['illustration-shapes', 'illustration-stripes'].entries()) {
  sources.push([name, Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, offset) => illustrated(offset, i))]);
}
if (sources.length < 30) throw new Error('At least 30 fixtures required.');
const rows = ['fixture,rgba_sha256,engine,valid,bytes,pages,resolution,ms,score,color_error,ssim,edge,detail,linear_rgb_mae,metric,dither,filter'];
const aggregate = new Map();
for (const [name, rgba] of sources) {
  const regions = regionsByFixture[name] ?? [];
  const score = makeQualityScorer(rgba, SIZE, regions);
  const sha = createHash('sha256').update(rgba).digest('hex');
  const engines = [
    ['legacy', () => legacy(rgba)],
    ['v2', () => v2(rgba)],
    ['upstream-controlled', () => pack(controlledFit(rgba, null).idx.map(i => codes[i]), SIZE)],
    ...(process.env.SLIDETAG_BASELINE_ONLY ? [] : [
      ['v3', () => renderSlide(rgba, { regions })],
      ['v3-unweighted', () => renderSlide(rgba)],
      ...(process.env.SLIDETAG_SWEEP ? ['rgb', 'linear', 'oklab'].flatMap(metric =>
        ['floyd', 'atkinson', 'burkes', 'jjn', 'ordered'].map(method =>
          [metric + '-' + method, () => renderSlide(rgba, { regions, metric, method, filter: 'none' })])) : []),
      ...(process.env.SLIDETAG_SWEEP ? ['smooth', 'sharpen', 'local'].map(filter =>
        ['filter-' + filter, () => renderSlide(rgba, { regions, metric: 'oklab', method: 'floyd', filter })]) : []),
    ]),
  ];
  for (const [engine, run] of engines) {
    const start = performance.now();
    const item = run();
    const elapsed = performance.now() - start;
    const quality = score(processedRgba(item.pixels));
    const { length: bytes } = item.image;
    const valid = bytes <= MAX_SLIDE_BYTES;
    if (valid) validateXtek(item.image);
    rows.push([name, sha, engine, valid, bytes, imagePageCount(bytes), item.resolution, elapsed.toFixed(3),
      quality.score.toFixed(5), quality.color.toFixed(5), quality.ssim.toFixed(5), quality.edge.toFixed(5),
      quality.detail.toFixed(5), quality.linearError.toFixed(5), item.metric ?? '', item.method ?? '', item.filter ?? ''].join(','));
    const a = aggregate.get(engine) ?? { valid: 0, quality: 0, bytes: 0, ms: 0, native: 0 };
    if (valid) {
      a.valid++; a.quality += quality.score; a.bytes += bytes;
      a.native += Number(item.resolution === SIZE);
    }
    a.ms += elapsed;
    aggregate.set(engine, a);
  }
}
writeFileSync(output, rows.join('\n') + '\n');
for (const [engine, a] of aggregate) console.log(engine, {
  valid: a.valid, images: sources.length, native: a.native,
  score: (a.quality / a.valid).toFixed(2), bytes: Math.round(a.bytes / a.valid),
  ms: (a.ms / sources.length).toFixed(1),
});
