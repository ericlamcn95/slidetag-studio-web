export function createRenderClient({
  start = () => new Worker(new URL('./render-worker.js', import.meta.url), { type: 'module' }),
  timeout = 15_000,
} = {}) {
  let worker;
  let inProgress = false;

  function discard() {
    worker?.terminate();
    worker = undefined;
  }

  function request(rgba, settings, signal) {
    signal.throwIfAborted();
    worker ??= start();
    const current = worker;
    return new Promise((resolve, reject) => {
      const finish = (callback, result, reset = false) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        current.onmessage = current.onerror = current.onmessageerror = null;
        if (reset) discard();
        callback(result);
      };
      const abort = () => finish(reject, signal.reason, true);
      const crash = () => finish(reject, new DOMException('Render worker failed.', 'NetworkError'), true);
      const timer = setTimeout(() => finish(reject, new DOMException('Render timed out.', 'TimeoutError'), true), timeout);
      signal.addEventListener('abort', abort, { once: true });
      current.onmessage = ({ data }) => {
        if (data?.error) finish(reject, new Error(data.error));
        else if (data?.pixels && data?.image) finish(resolve, data);
        else crash();
      };
      current.onerror = event => { event.preventDefault?.(); crash(); };
      current.onmessageerror = crash;
      try {
        current.postMessage({ rgba, settings });
      } catch (error) {
        finish(reject, error, true);
      }
    });
  }

  return async (rgba, settings, signal) => {
    if (inProgress) throw new DOMException('A render is already in progress.', 'InvalidStateError');
    inProgress = true;
    try {
      return await request(rgba, settings, signal);
    } catch (error) {
      if (error.name !== 'NetworkError' || signal.aborted) throw error;
      return await request(rgba, settings, signal);
    } finally {
      inProgress = false;
    }
  };
}
