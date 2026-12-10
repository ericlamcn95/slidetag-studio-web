import assert from 'node:assert/strict';
import test from 'node:test';
import { INKS, PRESETS, processedRgba, renderSlide } from '../render.js';
import { encodeImage, estimateImageSize, imagePageCount, MAX_SLIDE_BYTES, sendSlideshow, SIZE } from '../protocol.js';

function decode(image) {
  const header = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const end = header.getUint32(8);
  assert.equal(end, 38 + header.getUint32(34));
  assert.equal(header.getUint32(25), SIZE);
  assert.equal(header.getUint32(29), SIZE);
  assert.equal(header.getUint32(4), image.subarray(12).reduce((sum, byte) => sum + byte, 0));
  const pixels = new Uint8Array(SIZE * SIZE);
  let index = 0;
  for (let offset = 38; offset < end; offset += 2) {
    const [count, packed] = image.subarray(offset, offset + 2);
    assert.ok(count > 0);
    const halfEnd = index < pixels.length / 2 ? pixels.length / 2 : pixels.length;
    assert.ok(index + count * 2 <= halfEnd);
    for (let i = 0; i < count; i++) {
      pixels[index++] = packed >>> 4;
      pixels[index++] = packed & 15;
    }
  }
  assert.equal(index, pixels.length);
  return pixels;
}

test('size estimator matches encoder with padding, run caps and half boundaries', () => {
  const codes = [...INKS.keys()];
  const samples = [
    new Uint8Array(SIZE * SIZE).fill(1),
    Uint8Array.from({ length: SIZE * SIZE }, (_, i) => codes[(i + Math.floor(i / 515)) % codes.length]),
    Uint8Array.from({ length: SIZE * SIZE }, (_, i) => codes[Math.floor(i / 1030) % codes.length]),
  ];
  for (const sample of samples) {
    for (const minimum of [0, 4096]) {
      const image = encodeImage(sample, minimum);
      assert.equal(estimateImageSize(sample, minimum), image.length);
      assert.deepEqual(decode(image), sample);
    }
  }
});

test('every preset and RGB mode produce valid, budgeted payloads and identical preview pixels', () => {
  const rgba = Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, i) => {
    const pixel = Math.floor(i / 4);
    return i % 4 === 3 ? 255 : (Math.imul(pixel, 137) ^ Math.floor(pixel / 240) * 83 ^ i * 71) & 255;
  });
  for (const settings of [...Object.values(PRESETS), { ...PRESETS.photo, metric: 'rgb' }]) {
    const result = renderSlide(rgba, settings);
    const decoded = decode(result.image);
    assert.ok(result.image.length <= MAX_SLIDE_BYTES);
    assert.equal(result.bytes, result.image.length);
    assert.equal(result.pages, imagePageCount(result.bytes));
    assert.ok(result.pages <= 15);
    assert.ok(decoded.every(code => INKS.has(code)));
    assert.deepEqual(result.pixels, decoded);
    const preview = processedRgba(result.pixels);
    for (let i = 0; i < decoded.length; i++) {
      const [r, g, b] = INKS.get(decoded[i]);
      const offset = i * 4;
      assert.ok(preview[offset] === r && preview[offset + 1] === g && preview[offset + 2] === b &&
        preview[offset + 3] === 255);
    }
  }
});

test('transparent pixels composite to white at native resolution', () => {
  const result = renderSlide(new Uint8Array(SIZE * SIZE * 4));
  assert.equal(result.resolution, SIZE);
  assert.ok(result.pixels.every(code => code === 1));
  assert.equal(result.bytes, 4096);
});

test('oversized slide is rejected before any Bluetooth writes or replacement event', async () => {
  const image = new Uint8Array(MAX_SLIDE_BYTES + 1);
  image.set([0x58, 0x54, 0x45, 0x4b]);
  const writer = { writeValueWithoutResponse: () => assert.fail('unexpected write') };
  await assert.rejects(sendSlideshow(writer, null, [image], {
    signal: new AbortController().signal,
    onProgress: () => assert.fail('unexpected progress'),
  }), /exceeds 15 image pages/);
});

test('a high-entropy crop that exceeds native capacity uses a bounded fallback', () => {
  let state = 11;
  const rgba = Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, i) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return i % 4 === 3 ? 255 : state >>> 24;
  });
  const result = renderSlide(rgba);
  assert.ok(result.resolution < SIZE);
  assert.ok(result.bytes <= MAX_SLIDE_BYTES);
  assert.deepEqual(decode(result.image), result.pixels);
});
