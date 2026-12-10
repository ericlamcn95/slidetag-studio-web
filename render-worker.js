import { renderBest } from './best-render.js';

self.onmessage = ({ data: { rgba, settings } }) => {
  try {
    const result = renderBest(rgba, settings);
    self.postMessage(result, [result.pixels.buffer, result.image.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
