import test from 'node:test';
import assert from 'node:assert/strict';
import { areaResample, calibrationPixels, readPanelProfile, renderBest, METHODS, METRICS } from '../best-render.js';
import { INKS, processedRgba, renderSlide } from '../render.js';
import { makeQualityScorer } from '../quality.js';
import { createRenderClient } from '../render-client.js';
import { encodeImage, estimateImageSize, validateXtek, sendSlideshow, SIZE, MAX_SLIDE_BYTES } from '../protocol.js';

function fixture() {
  return Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, i) => {
    const x = Math.floor(i / 4) % SIZE, y = Math.floor(i / 4 / SIZE);
    const face = Math.hypot(x - 100, (y - 100) * .8) < 52;
    const eye = y > 79 && y < 91 && (Math.abs(x - 81) < 9 || Math.abs(x - 117) < 9);
    const rgb = face ? eye ? [49, 26, 33] : [230 - y / 5, 151 + x / 12, 127 + y / 12] :
      [30 + x * .28 + y % 13, 42 + y * .33, 60 + x * .45];
    return i % 4 === 3 ? 255 : rgb[i % 4];
  });
}

function decode(image) {
  validateXtek(image);
  const header = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const pixels = new Uint8Array(SIZE * SIZE);
  let offset = 0;
  for (let i = 38; i < header.getUint32(8); i += 2) {
    for (let n = 0; n < image[i]; n++) {
      pixels[offset++] = image[i + 1] >>> 4;
      pixels[offset++] = image[i + 1] & 15;
    }
  }
  return pixels;
}

test('non-integer resampling covers fractional boundaries, preserves constants and mean', () => {
  const input = Float32Array.of(0, 10, 20, 0, 10, 20, 0, 10, 20);
  assert.ok(areaResample(input, 3, 2, 1).every((x, i) => Math.abs(x - [10 / 3, 50 / 3][i % 2]) < 1e-5));
  const flat = new Float32Array(240 * 240).fill(73);
  assert.ok(areaResample(flat, 240, 224, 1).every(v => Math.abs(73 - v) < 1e-4));
  const ramp = Float32Array.from(flat, (_, i) => (i % 240) / 240);
  const resized = areaResample(ramp, 240, 208, 1);
  const mean = a => a.reduce((a, b) => a + b, 0) / a.length;
  assert.ok(Math.abs(mean(ramp) - mean(resized)) < 1e-6);
});

test('auto chooses a deterministic feasible result at least as good as the V2 seed', () => {
  const rgba = fixture();
  const regions = [{ x: .2, y: .2, width: .4, height: .45 }];
  const score = makeQualityScorer(rgba, SIZE, regions);
  const old = renderSlide(rgba);
  const winner = renderBest(rgba, { regions });
  const again = renderBest(rgba, { regions });
  assert.deepEqual(winner.image, again.image);
  assert.deepEqual(winner.quality, again.quality);
  assert.ok(winner.candidates > 5);
  assert.ok(winner.quality.score >= score(processedRgba(old.pixels)).score);
  assert.equal(winner.resolution, SIZE);
  assert.ok(winner.bytes <= MAX_SLIDE_BYTES);
  assert.equal(winner.bytes, estimateImageSize(winner.pixels, 4096));
  assert.deepEqual(winner.pixels, decode(winner.image));
});

test('an over-budget native crop can fall back to 224 instead of 120', () => {
  let state = 19;
  const rgba = Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return i % 4 === 3 ? 255 : Math.round(128 + ((state >>> 24) / 255 - .5) * 180);
  });
  const result = renderBest(rgba, { metric: 'rgb', method: 'floyd', filter: 'none' });
  assert.equal(result.resolution, 224);
  assert.deepEqual(result.pixels, decode(result.image));
});

test('all 15 match-space and dithering pairs produce valid images', () => {
  const rgba = fixture();
  for (const metric of METRICS) for (const method of METHODS) {
    const result = renderBest(rgba, { metric, method, filter: 'none' });
    assert.equal(result.metric, metric);
    assert.equal(result.method, method);
    assert.deepEqual(result.pixels, decode(result.image));
  }
});

test('panel profile preserves codes and calibration has six pure patches plus mixtures', () => {
  const profile = readPanelProfile({ name: 'Lab profile', inks: { ...Object.fromEntries(INKS), 1: [240, 242, 238] } });
  assert.throws(() => readPanelProfile({ ...profile, inks: { ...profile.inks, 1: [999, 240, 240] } }));
  const pixels = calibrationPixels();
  assert.deepEqual([...pixels.slice(0, 240).filter((_, i) => i % 40 === 0)], [0, 1, 2, 3, 5, 6]);
  assert.deepEqual([...new Set(pixels.slice(120 * SIZE, 121 * SIZE))], [0, 1, 2, 3, 5, 6]);
  assert.deepEqual(pixels, decode(encodeImage(pixels, 4096)));
  assert.deepEqual([...processedRgba(Uint8Array.of(1), profile.inks)], [240, 242, 238, 255]);
});

test('XTEK preflight rejects malformed headers, checksum, runs, codes, lengths and padding before any device IO', async () => {
  const valid = encodeImage(new Uint8Array(SIZE * SIZE).fill(1), 4096);
  const shifted = new Uint8Array(valid.length + 3);
  shifted.set(valid, 3);
  assert.equal(validateXtek(shifted.subarray(3)).length, valid.length);
  const repair = image => new DataView(image.buffer).setUint32(4, image.subarray(12).reduce((a, b) => a + b, 0));
  const mutations = [
    image => { image[0] = 0; }, image => { image[4] ^= 1; }, image => { image[11] ^= 1; },
    image => { image[12] = 2; }, image => { image[16] = 18; }, image => { image[18] = 1; },
    image => { image[28] = 239; }, image => { image[33] = 2; }, image => { image[37] ^= 1; },
    image => { image[38] = 0; }, image => { image[39] = 0x44; },
    // A 255-byte run shortened before the midpoint makes the second half cross it.
    image => { image[38] = 254; },
    image => { image[image.length - 1] = 1; },
  ];
  for (const [index, mutate] of mutations.entries()) {
    const payload = valid.slice();
    mutate(payload);
    if (index !== 1) repair(payload);
    assert.throws(() => validateXtek(payload), /invalid XTEK payload/);
    await assert.rejects(sendSlideshow({ writeValueWithoutResponse: () => assert.fail('unexpected device IO') }, null,
      [valid, payload], { signal: new AbortController().signal, onProgress: () => assert.fail('unexpected progress') }),
    /invalid XTEK payload/);
  }
});

test('worker timeout, cancellation and crash recovery start a fresh worker', async () => {
  let starts = 0, stops = 0, behavior = 'hang';
  const start = () => {
    starts++;
    return {
      terminate() { stops++; },
      postMessage() {
        if (behavior === 'crash') {
          behavior = 'ok';
          queueMicrotask(() => this.onerror?.({ preventDefault() {} }));
        } else if (behavior === 'ok') {
          queueMicrotask(() => this.onmessage?.({ data: { pixels: [], image: [] } }));
        }
      },
    };
  };
  const request = createRenderClient({ start, timeout: 20 });
  const input = new Uint8Array(4);
  const controller = new AbortController();
  await assert.rejects(request(input, {}, controller.signal), { name: 'TimeoutError' });
  const cancelled = request(input, {}, controller.signal);
  await assert.rejects(request(input, {}, controller.signal), { name: 'InvalidStateError' });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  behavior = 'crash';
  assert.deepEqual(await request(input, {}, new AbortController().signal), { pixels: [], image: [] });
  assert.equal(starts, 4);
  assert.equal(stops, 3);
});

test('portrait tone reduces warm cast while retaining facial edge structure', () => {
  const rgba = fixture();
  const regions = [{ x: .2, y: .2, width: .45, height: .47 }];
  const settings = { regions, metric: 'oklab', method: 'floyd', filter: 'none' };
  const original = renderBest(rgba, settings);
  const tuned = renderBest(rgba, { ...settings, portraitTone: true });
  const baseline = processedRgba(original.pixels);
  const updated = processedRgba(tuned.pixels);
  const greenBlue = image => {
    let total = 0;
    for (let y = 106; y < 129; y++) for (let x = 80; x < 120; x++) {
      const i = (y * SIZE + x) * 4;
      total += image[i + 1] - image[i + 2];
    }
    return total;
  };
  assert.ok(greenBlue(updated) < greenBlue(baseline));
  const score = makeQualityScorer(rgba, SIZE, regions);
  assert.ok(score(updated).edge >= .94 * score(baseline).edge);
  assert.equal(tuned.resolution, SIZE);
  assert.deepEqual(tuned.pixels, decode(tuned.image));
});
