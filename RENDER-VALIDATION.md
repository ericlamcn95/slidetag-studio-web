# SlideTag renderer validation

The web app keeps the 18,165-byte cap, 1,211 data bytes per page and the original hardware palette codes. The renderer starts at 240 × 240. It increases the packed-byte reuse penalty and then tries less error diffusion before lowering the processing resolution. A reduced-resolution render expands to 240 × 240 indexed pixels for encoding and preview.

## Baseline and upgraded engine

Compared web commit `7a982ba`, upstream commit `33fc7fe` and the upgraded Photo HD preset with only the matching metric changed. Each engine got identical centered source crops rasterized with Windows high-quality bicubic interpolation. The original web renderer had access to its usual smaller samples, though it used 240 × 240 on every fixture. The upstream output uses its own panel colors and 19,500-byte budget. Times are mean renderer-plus-encoder times from five warmed runs on local Windows Node.js 24.18.0. They exclude source decoding, crop rasterization, worker messaging and Bluetooth. Byte counts include minimum 4,096-byte padding.

All rows ran at **240 × 240**. Cells give **bytes / pages / milliseconds**.

| Fixture | Original web RGB | Upstream RGB diffusion | Photo HD, Oklab | Photo HD, RGB |
|---|---:|---:|---:|---:|
| Astronaut portrait | 17,632 / 15 / 4.9 | 19,120 / 16 / 33.9 | 17,172 / 15 / 44.9 | 14,708 / 13 / 40.9 |
| Rocket night landscape | 8,996 / 8 / 3.2 | 19,028 / 16 / 20.8 | 16,422 / 14 / 28.6 | 13,446 / 12 / 25.2 |
| Geometric illustration | 4,096 / 4 / 3.1 | 16,018 / 14 / 20.9 | 11,334 / 10 / 20.9 | 12,388 / 11 / 23.0 |
| Detailed coffee photo | 8,874 / 8 / 3.4 | 18,664 / 16 / 26.3 | 14,396 / 12 / 29.4 | 15,512 / 13 / 24.0 |

Photo fixtures came from [scikit-image's sample data](https://github.com/scikit-image/scikit-image/tree/main/src/_skimage2/data). The illustration was generated locally from flat shapes.

## Software preview observations

- In the astronaut portrait, diffusion retained more intermediate shading around the eyes, cheeks and smile. Both upgraded variants showed visible halftone texture and warm highlights. RGB scored slightly closer on average block color and needed fewer pages.
- In the rocket crop, the original renderer divided the sky into large bands. Both upgraded metrics retained more of the gradient and tower silhouettes. Upstream produced the closest average block colors for this scene and required 16 pages.
- The original illustration had clean flat fills. Both Photo HD variants added texture to those fills. The Graphic preset sets diffusion to zero for this kind of input.
- In the coffee crop, the two upgraded variants retained gradients on the cup and saucer as well as more visible wood grain. The blue and red dots introduced by the six-ink palette remained visible.

The mean Oklab distance between 4 × 4 block averages was lower for Photo HD Oklab than Photo HD RGB on the landscape (0.0730 vs 0.0752). RGB was lower on the portrait (0.0732 vs 0.0776), illustration (0.0518 vs 0.0526) and coffee photo (0.0583 vs 0.0599). This small comparison measures averaged software colors. It does not measure face likeness, edge fidelity or the physical panel.

## Verification

- Run `node --test --test-isolation=none test/render.test.mjs` from this checkout. Tests cover encoder size parity, run and half boundaries, XTEK header/checksum, palette and preview parity, white alpha compositing, native and reduced-resolution output, and rejection above the cap before any transport writes.
- Four existing local slideshow regression cases also passed against this checkout's protocol. They cover padding, batch command order, clear preflight and missing-page retries.
- Headless Chrome smoke-tested the actual studio and worker, original and processed preview, zoom and pan on a square photo, zoom on a landscape photo, presets, per-slide settings, and the send guard with no device connected.

Physical SlideTag image quality and end-to-end Bluetooth transfer of the new renders still require hardware testing.

The built-in high-detail test photo is [scikit-image's coffee sample](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee), by Rachel Michetti (CC0), courtesy of Pikolo Espresso Bar.
