# Phase 3 results

Software benchmark of 31 fixed crops with the common six-ink profile and a conservative **18,165 bytes / 15 pages** per slide. No image synthesized by a model was used.

| Engine | Mean proxy score | Mean bytes | Mean pages | Native 240 × 240 | Median time |
|---|---:|---:|---:|---:|---:|
| Old web RGB | 69.15 | 13,042 | 11.29 | 25 / 31 | 15 ms |
| V2 Photo HD | 71.87 | 14,994 | 12.81 | 31 / 31 | 72 ms |
| Upstream, matched palette and byte budget | 69.07 | 16,021 | 13.61 | 31 / 31 | 71 ms |
| V3 Auto | 75.33 | 13,551 | 11.61 | 31 / 31 | 1,232 ms |

V3 scored higher on 31 of 31 crops under its selection proxy, with 0 regressions and 0 ties. V2 was one of its scored candidates, so paired gains describe the value of searching this candidate set under the specified objective. The maximum V3 payload was 18,152 bytes. Each in-budget output passed complete XTEK preflight. Mean V3 runtime was 1.36 s, with the 30th of 31 runs at 2.68 s, in the local Node sweep. Marked regions require a second search for the unmarked control. Browser and mobile execution times vary.

| Separate software metric | V2 | V3 |
|---|---:|---:|
| Pooled Oklab error ↓ | 0.0782 | 0.0728 |
| Local luminance SSIM ↑ | 0.7799 | 0.8280 |
| Aligned-edge score ↑ | 0.6156 | 0.6702 |
| Region-weighted detail ↑ | 0.6256 | 0.6742 |
| Independent linear RGB MAE ↓ | 0.0720 | 0.0631 |

## Matching-space and diffusion comparison

Mean proxy score on 31 in-budget results per cell. This ablation held the filter at none.

| Matching space | Floyd–Steinberg | Atkinson | Burkes | Jarvis–Judice–Ninke | Ordered |
|---|---:|---:|---:|---:|---:|
| RGB | 70.60 | 69.28 | 69.54 | 67.60 | 71.59 |
| Linear RGB | 70.14 | 67.02 | 68.03 | 66.59 | 68.85 |
| Oklab | 72.84 | 72.35 | 71.81 | 69.98 | 73.84 |

Oklab/ordered had the highest fixed-pair proxy. Linear RGB/Floyd–Steinberg had the lowest independent linear RGB error among the fixed pairs (0.0519 versus 0.0686 for Oklab/ordered). Auto choices by matching space were Oklab 24, linear RGB 4, and RGB 3. Auto choices by dither were ordered 19, Floyd–Steinberg 8, Atkinson 3, Burkes 1, and JJN 0.

Holding Oklab/Floyd–Steinberg fixed, mean scores for no filter, edge-aware smoothing, sharpening and local contrast were 72.84, 72.97, 72.28, 72.89 respectively. V3 evaluates filters per image.

## Portrait and couple crops

| Crop | V2 | V3 unmarked control | V3 with manual regions available |
|---|---:|---:|---:|
| Astronaut portrait | 72.00 | 73.65 | 73.65 |
| Couple taking a selfie at a viewpoint | 69.36 | 71.29 | 71.29 |
| Couple taking a selfie at the waterfront | 76.88 | 80.61 | 81.08 |

Manual regions improved beyond the unmarked result in 1 of three annotated photos. The waterfront crop's aligned-edge score was 0.736 versus 0.675 in V2. Both couple photos are environmental compositions with small faces. The set cannot establish natural skin tones or facial-likeness performance across people and lighting.

In the software previews, the V3 astronaut image showed clearer contrast around the face and suit outline. The rocket crop showed a stronger green cast near the lit tower. The coffee crop showed broader flat dark areas than V2. The score can favor stronger structure even when a local hue or gradient looks less natural.

## Verification

Sixteen local automated tests passed, including all 15 metric/method pairs, visible fallback at 224 × 224, deterministic output, preview/payload parity, calibration patterns, malformed-deck rejection before any Bluetooth writes, slideshow command order, and worker cancellation, timeout and crash recovery. The Chrome smoke exercised image import, crop and zoom, original preview, cancellation rollback, manual ROI, custom calibration profile and a calibration-pattern slide. GitHub Actions is configured for regression tests.

[Per-image results](phase3-results.csv) · [Reproduction and physical test protocol](README.md)

The physical Kodak SlideTag and official Kodak Memory Link comparison are still pending.
