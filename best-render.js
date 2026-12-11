import { INKS, PRESETS, oklab, processedRgba, renderSlide as renderV2 } from './render.js';
import { SIZE, MAX_SLIDE_BYTES, encodeImage, estimateImageSize, imagePageCount, validateXtek } from './protocol.js';
import { makeQualityScorer } from './quality.js';

export const METHODS = ['floyd', 'atkinson', 'burkes', 'jjn', 'ordered'];
export const METRICS = ['rgb', 'linear', 'oklab'];
export const FILTERS = ['none', 'smooth', 'sharpen', 'local'];
const kernels = {
  floyd: [[1, 0, 7/16], [-1, 1, 3/16], [0, 1, 5/16], [1, 1, 1/16]],
  atkinson: [[1, 0, .125], [2, 0, .125], [-1, 1, .125], [0, 1, .125], [1, 1, .125], [0, 2, .125]],
  burkes: [[1, 0, 8/32], [2, 0, 4/32], [-2, 1, 2/32], [-1, 1, 4/32],
    [0, 1, 8/32], [1, 1, 4/32], [2, 1, 2/32]],
  jjn: [[1, 0, 7/48], [2, 0, 5/48], [-2, 1, 3/48], [-1, 1, 5/48],
    [0, 1, 7/48], [1, 1, 5/48], [2, 1, 3/48], [-2, 2, 1/48],
    [-1, 2, 3/48], [0, 2, 5/48], [1, 2, 3/48], [2, 2, 1/48]],
};
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const codes = [...INKS.keys()];
const clamp = (v, lo = 0, hi = 255) => Math.min(hi, Math.max(lo, v));
const luma = (r, g, b) => .2126 * r + .7152 * g + .0722 * b;
const linearTable = Float32Array.from({ length: 256 }, (_, v) =>
  v <= 10 ? v / 3294.6 : ((v / 255 + .055) / 1.055) ** 2.4);
const linear = v => {
  const i = Math.floor(v);
  return linearTable[i] + (v - i) * (linearTable[Math.min(i + 1, 255)] - linearTable[i]);
};

export function readPanelProfile(value) {
  if (typeof value?.name !== 'string' || !value.name.trim() || value.name.length > 60 ||
      !value.inks || Object.keys(value.inks).length !== codes.length) {
    throw new RangeError('Invalid panel profile.');
  }
  const inks = new Map(codes.map(code => {
    const rgb = value.inks[code];
    if (!Array.isArray(rgb) || rgb.length !== 3 ||
        !rgb.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) throw new RangeError('Invalid panel ink.');
    return [code, [...rgb]];
  }));
  if (luma(...inks.get(0)) >= luma(...inks.get(1)) ||
      new Set([...inks.values()].map(rgb => rgb.join(','))).size !== codes.length) {
    throw new RangeError('Panel profile requires distinct colors and white brighter than black.');
  }
  return { name: value.name.trim(), inks: Object.fromEntries(inks) };
}

export function calibrationPixels() {
  return Uint8Array.from({ length: SIZE * SIZE }, (_, i) => {
    const x = i % SIZE, y = Math.floor(i / SIZE);
    const first = Math.floor(x / 40);
    if (y < 112) return codes[first];
    if (y < 120) return 1;
    const second = Math.floor((y - 120) / 20);
    return codes[(Math.floor(x / 8) + Math.floor(y / 4)) % 2 ? first : second];
  });
}

// Each destination pixel integrates the exact overlapping area of source pixels.
export function areaResample(input, from, to, channels = 3) {
  if (from === to) return input;
  const output = new Float32Array(to * to * channels);
  const scale = from / to;
  for (let y = 0; y < to; y++) {
    const top = y * scale, bottom = Math.min(from, (y + 1) * scale);
    for (let x = 0; x < to; x++) {
      const left = x * scale, right = Math.min(from, (x + 1) * scale);
      const target = (y * to + x) * channels;
      for (let row = Math.floor(top); row < Math.ceil(bottom); row++) {
        const wy = Math.min(row + 1, bottom) - Math.max(row, top);
        for (let col = Math.floor(left); col < Math.ceil(right); col++) {
          const wx = Math.min(col + 1, right) - Math.max(col, left);
          const source = (row * from + col) * channels;
          const weight = wx * wy / ((right - left) * (bottom - top));
          for (let c = 0; c < channels; c++) output[target + c] += input[source + c] * weight;
        }
      }
    }
  }
  return output;
}

function prepare(rgba, settings, palette) {
  const rgb = new Float32Array(SIZE * SIZE * 3);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const a = rgba[i * 4 + 3] / 255;
    const r = 255 + a * (rgba[i * 4] - 255);
    const g = 255 + a * (rgba[i * 4 + 1] - 255);
    const b = 255 + a * (rgba[i * 4 + 2] - 255);
    const light = luma(r, g, b);
    const source = [r, g, b];
    for (let c = 0; c < 3; c++) {
      const saturated = light + settings.saturation * (source[c] - light);
      const value = clamp((saturated - 128) * settings.contrast + 128 + 255 * settings.brightness) / 255;
      rgb[i * 3 + c] = palette[0][c] + value ** (1 / settings.gamma) * (palette[1][c] - palette[0][c]);
    }
  }
  return rgb;
}

function getLuma(rgb) {
  const light = new Float32Array(rgb.length / 3);
  for (let i = 0; i < light.length; i++) light[i] = luma(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
  return light;
}

function filtered(rgb, light, size, mode) {
  if (mode === 'none') return rgb;
  const result = rgb.slice();
  const radius = mode === 'local' ? 3 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const sum = [0, 0, 0];
      let total = 0;
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        const neighbor = clamp(y + dy, 0, size - 1) * size + clamp(x + dx, 0, size - 1);
        const diff = Math.abs(light[i] - light[neighbor]);
        const weight = mode === 'smooth' ? 1 / (1 + (diff / 14) ** 4 + dx * dx + dy * dy) : 1;
        total += weight;
        for (let c = 0; c < 3; c++) sum[c] += weight * rgb[neighbor * 3 + c];
      }
      const local = clamp(.4 * (light[i] - luma(...sum) / total), -11, 11);
      for (let c = 0; c < 3; c++) {
        const offset = i * 3 + c;
        const diff = rgb[offset] - sum[c] / total;
        result[offset] = clamp(rgb[offset] + (mode === 'local' ? local : diff * (mode === 'smooth' ? -.65 : .32)));
      }
    }
  }
  return result;
}

function adaptation(light, size, regions) {
  return Float32Array.from(light, (value, i) => {
    const x = i % size, y = Math.floor(i / size);
    const deltaX = light[y * size + Math.min(size - 1, x + 1)] - light[y * size + Math.max(0, x - 1)];
    const deltaY = light[Math.min(size - 1, y + 1) * size + x] - light[Math.max(0, y - 1) * size + x];
    const priority = regions.some(r => (x + .5) / size >= r.x && (x + .5) / size < r.x + r.width &&
      (y + .5) / size >= r.y && (y + .5) / size < r.y + r.height);
    return (priority ? .45 : 1) / (1 + Math.hypot(deltaX, deltaY) / 32);
  });
}

function portraitReference(rgba, regions) {
  const reference = new Uint8ClampedArray(rgba);
  const mask = new Float32Array(SIZE * SIZE);
  const ramp = (value, low, high) => clamp((value - low) / (high - low), 0, 1);
  const lightAt = i => luma(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  for (let i = 0; i < mask.length; i++) {
    const offset = i * 4;
    const r = rgba[offset], g = rgba[offset + 1], b = rgba[offset + 2], alpha = rgba[offset + 3];
    const light = luma(r, g, b);
    const x = (i % SIZE + .5) / SIZE;
    const y = (Math.floor(i / SIZE) + .5) / SIZE;
    // Soft color-based weighting only. Marking a face limits stronger correction to that area.
    const marked = regions.some(box => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
    const dx = i % SIZE > 0 && i % SIZE < SIZE - 1 ? lightAt(i + 1) - lightAt(i - 1) : 0;
    const dy = i >= SIZE && i < mask.length - SIZE ? lightAt(i + SIZE) - lightAt(i - SIZE) : 0;
    // Back off around high-contrast features such as pupils, glasses and lip outlines.
    const detail = 1 - .65 * ramp(Math.hypot(dx, dy), 15, 60);
    const weight = detail * ramp(r - g, 3, 17) * ramp(g - b, 3, 17) * ramp(light, 75, 140) *
      (1 - ramp(r - b, 78, 115)) * (marked || !regions.length ? 1 : .2) * alpha / 255;
    mask[i] = weight;
    // Keep the original luminance and some warm red chroma while removing excess yellow.
    const tint = Math.min(10, (r - g) * .35);
    reference[offset] = r + weight * (.65 * (light - r) + tint);
    reference[offset + 1] = g + weight * (.65 * (light - g) - tint * .2126 / .7152);
    reference[offset + 2] = b + weight * .65 * (light - b);
  }
  return { reference, mask };
}

function quantize(rgb, size, palette, spatial, portraitMask, { metric, method, strength, lambda }) {
  const linearMode = metric === 'linear';
  const perceptual = metric === 'oklab';
  const work = linearMode ? rgb.map(linear) : rgb.slice();
  const diffusionPalette = linearMode ? palette.map(p => p.map(linear)) : palette;
  const matchPalette = perceptual ? palette.map(p => oklab(...p)) : diffusionPalette;
  const lower = [0, 1, 2].map(c => Math.min(...diffusionPalette.map(p => p[c])));
  const higher = [0, 1, 2].map(c => Math.max(...diffusionPalette.map(p => p[c])));
  const penalty = lambda * (linearMode ? .085 : perceptual ? .035 : 6000);
  const pigmentPenalty = linearMode ? .034 : perceptual ? .014 : 2500;
  const kernel = kernels[method] ?? [];
  const out = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const step = y % 2 ? -1 : 1;
    for (let x = step === 1 ? 0 : size - 1; x >= 0 && x < size; x += step) {
      const i = y * size + x;
      const local = spatial[i];
      const avoidCast = (portraitMask?.[i] ?? 0) * pigmentPenalty;
      const amount = strength * (1 - .18 * local);
      const threshold = method === 'ordered' ? (bayer[(y % 4) * 4 + x % 4] - 7.5) * amount * (linearMode ? .026 : 5.2) : 0;
      const r = clamp(work[i * 3] + threshold, lower[0], higher[0]);
      const g = clamp(work[i * 3 + 1] + threshold, lower[1], higher[1]);
      const b = clamp(work[i * 3 + 2] + threshold, lower[2], higher[2]);
      const [a, c, d] = perceptual ? oklab(r, g, b) : [r, g, b];
      const reuse = x - 2 * step;
      const previous = reuse >= 0 && reuse < size ? out[i - 2 * step] : -1;
      let best = 0, bestScore = Infinity;
      for (let j = 0; j < codes.length; j++) {
        const p = matchPalette[j];
        const score = (a - p[0]) ** 2 + (c - p[1]) ** 2 + (d - p[2]) ** 2 +
          (previous >= 0 && previous !== codes[j] ? penalty * local : 0) +
          (codes[j] === 2 || codes[j] === 6 ? avoidCast : 0);
        if (score < bestScore) { best = j; bestScore = score; }
      }
      out[i] = codes[best];
      if (!amount || !kernel.length) continue;
      const color = diffusionPalette[best];
      const er = (r - color[0]) * amount, eg = (g - color[1]) * amount, eb = (b - color[2]) * amount;
      for (const [dx, dy, weight] of kernel) {
        const xx = x + step * dx, yy = y + dy;
        if (xx < 0 || xx >= size || yy >= size) continue;
        const offset = 3 * (yy * size + xx);
        work[offset] += er * weight;
        work[offset + 1] += eg * weight;
        work[offset + 2] += eb * weight;
      }
    }
  }
  return out;
}

function expand(indices, resolution) {
  if (resolution === SIZE) return indices;
  return Uint8Array.from({ length: SIZE * SIZE }, (_, i) => {
    const x = Math.floor(((i % SIZE) + .5) * resolution / SIZE);
    const y = Math.floor((Math.floor(i / SIZE) + .5) * resolution / SIZE);
    return indices[y * resolution + x];
  });
}

export function renderBest(rgba, options = {}) {
  if (rgba.length !== SIZE * SIZE * 4) throw new RangeError('Expected a 240 × 240 RGBA crop.');
  const settings = { ...PRESETS.photo, ...options };
  const profile = settings.profile ? readPanelProfile(settings.profile) : undefined;
  const palette = profile ? codes.map(code => profile.inks[code]) : [...INKS.values()];
  const regions = settings.regions ?? [];
  const metrics = METRICS.includes(settings.metric) && options.metric ? [settings.metric] : METRICS;
  const methods = settings.method ? METHODS.filter(m => m === settings.method) :
    settings.strength === 0 ? ['floyd'] : METHODS;
  const filters = settings.filter ? FILTERS.filter(f => f === settings.filter) : FILTERS;
  if (!methods.length || !filters.length) throw new RangeError('Invalid rendering option.');
  const portrait = settings.portraitTone ? portraitReference(rgba, regions) : undefined;
  const reference = portrait?.reference ?? rgba;
  const adjusted = prepare(reference, settings, palette);
  const score = makeQualityScorer(reference, SIZE, regions);
  let winner;
  let candidates = 0;
  const evaluate = ({ pixels, ...metadata }) => {
    const bytes = estimateImageSize(pixels, 4096);
    if (bytes > MAX_SLIDE_BYTES) return false;
    candidates++;
    const quality = score(processedRgba(pixels, profile?.inks));
    if (!winner || quality.score > winner.quality.score ||
        (quality.score === winner.quality.score && bytes < winner.bytes)) {
      winner = { ...metadata, pixels, bytes, quality };
    }
    return true;
  };

  // Score the best general-purpose result against the same reference, with the selected
  // regions weighted. A region is allowed to steer the result only if it earns the score.
  if (regions.length && !settings.method && !settings.filter) {
    const general = renderBest(rgba, { ...options, regions: [] });
    const { pixels, resolution, strength, metric, method, filter, lambda, seed } = general;
    evaluate({ pixels, resolution, strength, metric, method, filter, lambda, seed });
  }

  // Keep the previous result in the comparison. Forced method runs isolate that method.
  if (!profile && !settings.method && !settings.filter) {
    const metricsForSeed = metrics.includes('oklab') ? 'oklab' : metrics[0];
    if (metricsForSeed !== 'linear') {
      const seed = renderV2(reference, { ...settings, metric: metricsForSeed });
      evaluate({ pixels: seed.pixels, resolution: seed.resolution, strength: seed.strength,
        metric: metricsForSeed, method: 'floyd', filter: 'none', lambda: seed.lambda, seed: true });
    }
  }
  for (const resolution of [SIZE, 224, 208, 192, 176, 160, 144, 128, 112, 96, 80, 64, 48, 32, 24]) {
    const input = areaResample(adjusted, SIZE, resolution);
    const light = getLuma(input);
    const spatial = adaptation(light, resolution, regions);
    const portraitMask = portrait ? areaResample(portrait.mask, SIZE, resolution, 1) : undefined;
    const native = resolution === SIZE;
    let feasible = false;
    const sample = (rgb, metric, method, filter, lambda, strength) =>
      evaluate({ pixels: expand(quantize(rgb, resolution, palette, spatial, portraitMask, { metric, method, strength, lambda }), resolution),
        resolution, metric, method, filter, lambda, strength });

    for (const metric of metrics) for (const method of methods) {
      const filter = filters[0];
      const rgb = filter === 'none' ? input : filtered(input, light, resolution, filter);
      const strength = settings.strength;
      const fits = sample(rgb, metric, method, filter, .25, strength);
      const firmer = sample(rgb, metric, method, filter, 1.05, strength);
      const reducedDiffusion = !fits && !firmer && sample(rgb, metric, method, filter, 1.7, strength * .55);
      feasible ||= fits || firmer || reducedDiffusion;
    }
    if (!feasible && (!winner || winner.resolution < resolution)) {
      const filter = filters[0];
      const rgb = filter === 'none' ? input : filtered(input, light, resolution, filter);
      for (const metric of metrics) sample(rgb, metric, methods[0], filter, 2.6, 0);
      if (filters.includes('smooth') && filter !== 'smooth') {
        const smoothed = filtered(input, light, resolution, 'smooth');
        for (const metric of metrics) sample(smoothed, metric, methods[0], 'smooth', 2.6, 0);
      }
    }
    if (winner?.resolution === resolution) {
      const { metric, method, lambda, strength } = winner;
      for (const filter of filters.slice(1)) {
        sample(filtered(input, light, resolution, filter), metric, method, filter, lambda, strength);
      }
      break;
    }
    if (winner && !native && resolution <= winner.resolution) break;
  }
  if (!winner) throw new RangeError('Image exceeds the SlideTag budget.');
  const image = validateXtek(encodeImage(winner.pixels, 4096));
  if (image.length !== winner.bytes) throw new Error('Encoded size mismatch.');
  return { ...winner, image, pages: imagePageCount(image.length), candidates, profile };
}
