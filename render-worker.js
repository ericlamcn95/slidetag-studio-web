import { renderSlide } from './render.js';

self.onmessage = ({ data: { rgba, settings } }) => {
  try {
    const result = renderSlide(rgba, settings);
    self.postMessage(result, [result.pixels.buffer, result.image.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
