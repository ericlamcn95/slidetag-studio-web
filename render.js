/*
 * Serpentine dithering and packed-byte reuse penalty adapted from SlideTag Studio
 * https://github.com/umsie121/slidetag-studio/blob/33fc7fe/js/render.js
 * Copyright (c) 2026 Umayair. MIT license: LICENSE-render-upstream.txt.
 */
import { SIZE, MAX_SLIDE_BYTES, encodeImage, estimateImageSize, imagePageCount } from './protocol.js';

export const INKS = new Map([
  [0, [39, 33, 45]], [1, [225, 230, 223]], [2, [232, 196, 48]],
  [3, [169, 53, 52]], [5, [70, 92, 165]], [6, [66, 130, 88]],
]);
const codes = [...INKS.keys()];
const palette = [...INKS.values()];
const low = palette[0].map((_, c) => Math.min(...palette.map(p => p[c])));
const high = palette[0].map((_, c) => Math.max(...palette.map(p => p[c])));
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const PRESETS = {
  photo: { brightness: 0, contrast: 1, saturation: 1, gamma: 1, strength: 0.85, metric: 'oklab' },
  portrait: { brightness: 0, contrast: 0.95, saturation: 0.9, gamma: 1.05, strength: 0.75, metric: 'oklab', portraitTone: true },
  vivid: { brightness: 0, contrast: 1.1, saturation: 1.25, gamma: 1, strength: 0.85, metric: 'oklab' },
  graphic: { brightness: 0, contrast: 1, saturation: 1, gamma: 1, strength: 0, metric: 'rgb' },
};

const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
// Interpolate the sRGB transfer curve for the fractional values produced by diffusion.
const linearTable = Float32Array.from({ length: 256 }, (_, i) => linear(i / 255));
function channel(v) {
  const i = Math.floor(v);
  return linearTable[i] + (linearTable[Math.min(255, i + 1)] - linearTable[i]) * (v - i);
}

export function oklab(r, g, b) {
  const red = channel(r), green = channel(g), blue = channel(b);
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const labPalette = palette.map(p => oklab(...p));

function prepare(rgba, options) {
  const { brightness, contrast, saturation, gamma } = options;
  const colors = new Float32Array(rgba.length / 4 * 3);
  for (let i = 0; i < rgba.length / 4; i++) {
    const alpha = rgba[i * 4 + 3] / 255;
    const white = 255 * (1 - alpha);
    const r = rgba[i * 4] * alpha + white;
    const g = rgba[i * 4 + 1] * alpha + white;
    const b = rgba[i * 4 + 2] * alpha + white;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    for (let c = 0; c < 3; c++) {
      const saturated = y + ([r, g, b][c] - y) * saturation;
      const value = clamp(((saturated - 128) * contrast + 128 + brightness * 255) / 255, 0, 1);
      colors[i * 3 + c] = palette[0][c] + value ** (1 / gamma) * (palette[1][c] - palette[0][c]);
    }
  }
  return colors;
}

function dither(colors, size, strength, lambda, metric) {
  const work = colors.slice();
  const out = new Uint8Array(size * size);
  const perceptual = metric === 'oklab';
  const matchPalette = perceptual ? labPalette : palette;
  const penalty = lambda * (perceptual ? 0.035 : 6000);
  for (let y = 0; y < size; y++) {
    const step = y % 2 ? -1 : 1;
    for (let x = step === 1 ? 0 : size - 1; x >= 0 && x < size; x += step) {
      const i = y * size + x;
      const r = clamp(work[3 * i], low[0], high[0]);
      const g = clamp(work[3 * i + 1], low[1], high[1]);
      const b = clamp(work[3 * i + 2], low[2], high[2]);
      const [a, c, d] = perceptual ? oklab(r, g, b) : [r, g, b];
      const ref = x - 2 * step;
      const previous = ref >= 0 && ref < size ? out[i - 2 * step] : -1;
      let best = 0;
      let distance = Infinity;
      for (let j = 0; j < codes.length; j++) {
        const p = matchPalette[j];
        const change = previous >= 0 && previous !== codes[j] ? penalty : 0;
        const score = (a - p[0]) ** 2 + (c - p[1]) ** 2 + (d - p[2]) ** 2 + change;
        if (score < distance) {
          distance = score;
          best = j;
        }
      }
      out[i] = codes[best];
      if (strength === 0) continue;
      const er = (r - palette[best][0]) * strength / 16;
      const eg = (g - palette[best][1]) * strength / 16;
      const eb = (b - palette[best][2]) * strength / 16;
      const spread = (xx, yy, weight) => {
        if (xx < 0 || xx >= size || yy >= size) return;
        const offset = (yy * size + xx) * 3;
        work[offset] += er * weight;
        work[offset + 1] += eg * weight;
        work[offset + 2] += eb * weight;
      };
      spread(x + step, y, 7);
      spread(x - step, y + 1, 3);
      spread(x, y + 1, 5);
      spread(x + step, y + 1, 1);
    }
  }
  return out;
}

function downsample(colors, size) {
  const smaller = new Float32Array(size * size * 3);
  const scale = SIZE / size;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const index = (y * SIZE + x) * 3;
      const target = (Math.floor(y / scale) * size + Math.floor(x / scale)) * 3;
      for (let c = 0; c < 3; c++) smaller[target + c] += colors[index + c] / (scale * scale);
    }
  }
  return smaller;
}

export function processedRgba(pixels, palette) {
  const rgba = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    rgba.set(palette?.[pixels[i]] ?? INKS.get(pixels[i]), i * 4);
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

export function renderSlide(rgba, options = {}) {
  if (rgba.length !== SIZE * SIZE * 4) throw new RangeError('Expected a 240 × 240 RGBA crop.');
  const settings = { ...PRESETS.photo, ...options };
  const colors = prepare(rgba, settings);
  const attempts = [
    [0, 1], [0.15, 1], [0.35, 1], [0.65, 1], [1, 1], [1.5, 1],
    [1.5, 0.75], [1.5, 0.5], [1.5, 0],
  ];
  for (const resolution of [SIZE, 120, 80, 60, 48, 40, 30]) {
    const samples = resolution === SIZE ? colors : downsample(colors, resolution);
    for (const [lambda, factor] of attempts) {
      const strength = settings.strength * factor;
      const indexed = dither(samples, resolution, strength, lambda, settings.metric);
      const scale = SIZE / resolution;
      const pixels = resolution === SIZE ? indexed : Uint8Array.from({ length: SIZE * SIZE }, (_, i) =>
        indexed[Math.floor(i / SIZE / scale) * resolution + Math.floor((i % SIZE) / scale)]);
      const bytes = estimateImageSize(pixels, 4096);
      if (bytes > MAX_SLIDE_BYTES) continue;
      const image = encodeImage(pixels, 4096);
      if (image.length !== bytes || image.length > MAX_SLIDE_BYTES) throw new Error('Invalid encoded size.');
      return { pixels, image, bytes, pages: imagePageCount(bytes), resolution, lambda, strength, metric: settings.metric };
    }
  }
  throw new RangeError('Image exceeds the SlideTag budget.');
}
