# Phase 3 benchmark and device test procedure

## Reproduce the comparison

Use Node.js 24, Git, and PowerShell on Windows. From the web checkout:

```powershell
git clone https://github.com/umsie121/slidetag-studio.git ../slidetag-upstream
./benchmark/fetch.ps1 ../slidetag-fixtures
./benchmark/prepare.ps1 ../slidetag-fixtures ../slidetag-crops
$env:SLIDETAG_SWEEP = '1'
node benchmark/run.mjs ../slidetag-crops ../slidetag-upstream benchmark/phase3-results.csv
```

The fetch script checks SHA-256 for 29 source files. Two generated illustration fixtures complete the 31-image corpus. The rasterizer creates one opaque centered 240 × 240 sRGB crop per source and the runner passes those same bytes to every engine. The CSV records the SHA-256 of the resulting RGBA, so rasterizer differences are detectable. The legacy renderer's smaller samples use area integration on that crop in this benchmark. The web application never uses the fixture downloader.

The runner reads original code at `7a982ba`, V2 at `5757cb4`, and upstream at `33fc7fe`. The upstream comparison substitutes the common palette, app encoder and 18,165-byte limit while retaining upstream's own fitter. Historical web V2 retains its defaults. Fixed method rows use identical enhancements and no prefilter. Filter rows hold Oklab and Floyd–Steinberg constant. `v3-unweighted` removes the manual regions from generation and selection. All outputs for a fixture are evaluated with the same region annotations. Timing includes candidate generation, scoring and encoding when the engine does those operations. It excludes decoding, UI, worker transfer and Bluetooth. `SLIDETAG_BASELINE_ONLY=1` runs only the historical engines.

Sources include the [Kodak lossless suite](https://r0k.us/graphics/kodak/), [scikit-image sample data](https://scikit-image.org/docs/stable/api/skimage.data.html), and two [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) Wikimedia Commons sources listed with attribution in [fixtures.json](fixtures.json). The benchmark applies center cropping and downsampling to those originals. Its manual regions are marked on the resulting square, including two areas in each couple scene.

## Score and selection

Source and predicted display RGB are pooled in linear light at 2, 4, and 8 pixel scales, with weights of 50%, 30%, and 20%. The weighted sum uses 45% exponential Oklab color similarity, 30% local luminance SSIM, 15% aligned local gradients, and 10% region-weighted detail. Region masks triple the weight of covered cells for color, SSIM and edges. The detail term also weights gradients inside regions. A separate pooled linear RGB MAE is reported in the CSV and does not affect selection. The SSIM implementation applies the local formula on pooled windows and is not a standard MS-SSIM score. [SSIM paper](https://www.ece.uwaterloo.ca/~z70wang/research/ssim/index.html) · [Oklab definition](https://bottosson.github.io/posts/oklab/)

V3 tries each permitted pairing of matching space and dithering method with two RLE penalties, then stronger compression and reduced diffusion where needed. The adaptive penalty favors repeating a packed byte's same nibble on smoother backgrounds. It gives detected gradients and manually marked subjects more latitude. The leading method also gets edge-aware smoothing, limited sharpening and local contrast trials. The V2 result joins the standard-profile Auto candidate set. When regions are marked, the winner of the unmarked run is also scored with the region weights as a control. The search keeps the highest score among evaluated valid candidates, using encoded size to break equal scores. When more compression still cannot produce a suitable native candidate, area resampling tests 224, 208, 192 and further stages. The editor shows the actual processing resolution, matching space, dither, prefilter, compression penalty and resulting strength.

The score depends on estimated panel RGB and uses Oklab as one evaluation component, which can favor an Oklab-based candidate. The benchmark reports separate metrics, and the three annotated portrait/couple fixtures are too few to establish general facial-likeness performance.

## Screen calibration

1. In SlideTag Studio, open **測試**, choose **六色校色圖**, and add it as a slide. The top row contains pure black, white, yellow, red, blue, and green, ordered by hardware code **0, 1, 2, 3, 5, 6**, left to right. The lower rows show equal-area two-ink patches. The column uses the same order as the top row, and the other ink follows that order from top to bottom.
2. Transfer the pattern after confirming slideshow replacement, let the panel finish refreshing, and measure the center of each solid patch under fixed illumination and geometry. Use a colorimeter where available or a calibrated RAW capture with a neutral reference and fixed exposure and white balance. Convert measurements to display-referred sRGB and enter values in [the profile template](panel-profile.example.json). Its sample values are estimates.
3. Load the JSON via **載入色盤 JSON**. The six hardware codes stay the same. The profile controls matching and the software preview colors. Compare lower mixed patches separately to see where a linear area mixture mispredicts the physical panel.
4. Send identical source crops through V2, V3 and the official Kodak Memory Link app in separate runs. Record app and device firmware versions, final payload pages where observable, refresh state, lighting and measured patch colors. Inspect faces at normal viewing distance for expression, eyes, skin highlights and texture. Include blinded A/B rankings across several skin tones and portrait lighting conditions.

No panel calibration measurements, official app A/B captures, or physical quality results are included.
