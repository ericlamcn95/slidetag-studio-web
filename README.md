# slidetag-studio-web
## Renderer verification

See [Phase 3 benchmark results](benchmark/RESULTS.md), [reproduction and panel calibration](benchmark/README.md), and the [V2 validation record](RENDER-VALIDATION.md).

Run the automated regression suite with Node.js 24.

```sh
node --test test/*.test.mjs
```

The built-in portrait is a JPEG conversion of [scikit-image's Eileen Collins sample](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut), a public-domain NASA photograph.
