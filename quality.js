/**
 * Software proxy for six-ink appearance. Scale 1 is deliberately omitted:
 * individual halftone dots are not the feature we want to reward.
 */
const linear = Float64Array.from({ length: 256 }, (_, v) =>
  v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);

function cells(rgba, size, scale, regions) {
  const side = size / scale;
  const data = new Float32Array(side * side * 8);
  const area = scale * scale;
  for (let by = 0; by < side; by++) {
    for (let bx = 0; bx < side; bx++) {
      let r = 0, g = 0, b = 0;
      for (let y = by * scale; y < (by + 1) * scale; y++) {
        for (let x = bx * scale; x < (bx + 1) * scale; x++) {
          const i = (y * size + x) * 4;
          const alpha = rgba[i + 3] / 255;
          r += 1 + (linear[rgba[i]] - 1) * alpha;
          g += 1 + (linear[rgba[i + 1]] - 1) * alpha;
          b += 1 + (linear[rgba[i + 2]] - 1) * alpha;
        }
      }
      r /= area;
      g /= area;
      b /= area;
      const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
      const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
      const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
      const x = (bx + .5) / side;
      const y = (by + .5) / side;
      const weight = regions.some(region => x >= region.x && x < region.x + region.width &&
        y >= region.y && y < region.y + region.height) ? 3 : 1;
      data.set([
        .2104542553 * l + .793617785 * m - .0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + .4505937099 * s,
        .0259040371 * l + .7827717662 * m - .808675766 * s,
        weight - 1, Math.sqrt(.2126 * r + .7152 * g + .0722 * b), r, g, b,
      ], (by * side + bx) * 8);
    }
  }
  return { data, side };
}

function compare(reference, output) {
  const { data: a, side } = reference;
  const { data: b } = output;
  let color = 0, structural = 0, edge = 0, detail = 0, linearError = 0;
  let total = 0, windows = 0, gradientTotal = 0, detailTotal = 0;
  for (let i = 0; i < a.length; i += 8) {
    const weight = 1 + a[i + 3];
    color += weight * Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]);
    linearError += weight * (Math.abs(a[i + 5] - b[i + 5]) + Math.abs(a[i + 6] - b[i + 6]) +
      Math.abs(a[i + 7] - b[i + 7])) / 3;
    total += weight;
    const x = (i / 8) % side;
    if (x + 1 === side || i + side * 8 >= a.length) continue;
    const yNext = i + side * 8 + 4;
    const ax = a[i + 12] - a[i + 4], ay = a[yNext] - a[i + 4];
    const bx = b[i + 12] - b[i + 4], by = b[yNext] - b[i + 4];
    const match = 1 - Math.min(1, Math.hypot(ax - bx, ay - by) / (.045 + Math.hypot(ax, ay)));
    // Weight aligned gradients, including a floor that penalizes false edges in flat fields.
    const edgeWeight = .04 + Math.hypot(ax, ay);
    edge += match * edgeWeight * weight;
    gradientTotal += edgeWeight * weight;
    const regionWeight = (a[i + 3] || 1) * (.02 + Math.hypot(ax, ay));
    detail += match * regionWeight;
    detailTotal += regionWeight;
  }
  for (let y = 0; y < side; y += 4) {
    for (let x = 0; x < side; x += 4) {
      let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0, n = 0;
      for (let yy = y; yy < Math.min(y + 4, side); yy++) {
        for (let xx = x; xx < Math.min(x + 4, side); xx++) {
          const i = (yy * side + xx) * 8;
          const w = 1 + a[i + 3], v = a[i + 4], u = b[i + 4];
          sa += w * v; sb += w * u; aa += w * v * v; bb += w * u * u; ab += w * v * u; n += w;
        }
      }
      const ma = sa / n, mb = sb / n;
      const ssim = ((2 * ma * mb + .0001) * (2 * (ab / n - ma * mb) + .0009)) /
        ((ma * ma + mb * mb + .0001) * (aa / n - ma * ma + bb / n - mb * mb + .0009));
      structural += n * ssim;
      windows += n;
    }
  }
  return { color: color / total, ssim: structural / windows, edge: edge / gradientTotal, detail: detail / detailTotal, linearError: linearError / total };
}

export function makeQualityScorer(rgba, size, regions = []) {
  const scales = [2, 4, 8];
  const reference = scales.map(scale => cells(rgba, size, scale, regions));
  return image => {
    const result = { color: 0, ssim: 0, edge: 0, detail: 0, linearError: 0 };
    for (let i = 0; i < scales.length; i++) {
      const measured = compare(reference[i], cells(image, size, scales[i], []));
      for (const key of Object.keys(result)) result[key] += measured[key] * [.5, .3, .2][i];
    }
    const score = 100 * (.45 * Math.exp(-4 * result.color) + .3 * result.ssim +
      .15 * result.edge + .1 * result.detail);
    return { ...result, score };
  };
}
