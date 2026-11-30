import {
  IMAGE_SERVICE, MAX_SLIDES, MAX_SLIDE_BYTES, SIZE, encodeImage, makeTestPixels,
  openImageInterface, sendSlideshow,
} from './protocol.js';

const inks = [
  [0, 39, 33, 45], [1, 225, 230, 223], [2, 232, 196, 48],
  [3, 169, 53, 52], [5, 70, 92, 165], [6, 66, 130, 88],
];
const displayInk = new Map(inks.map(([code, ...rgb]) => [code, rgb]));
const sampleSizes = [240, 180, 144, 120, 96, 80, 64, 48, 32];
const setupLabels = {
  'Image service discovery': '搵傳相服務',
  'Image write characteristic discovery': '搵傳相功能',
  'Image reply characteristic discovery': '搵回覆功能',
  'Image characteristic validation': '檢查傳相功能',
  'Reply subscription': '設定接收回覆',
};
const el = (id) => document.getElementById(id);
const controls = {
  photos: el('photos'), pattern: el('pattern'), earlier: el('earlier'), later: el('later'), remove: el('remove'),
  choose: el('choose'), chooseOriginal: el('choose-original'), check: el('check'), disconnect: el('disconnect'),
  replacement: el('replacement'), chunk: el('chunk'), send: el('send'),
};
const preview = el('preview').getContext('2d');
const scanAvailable = window.isSecureContext && typeof navigator.bluetooth?.requestDevice === 'function';
const slides = [];
let selected = -1;
let device;
let imageLink;
let controller;
let busy = false;

function updateControls() {
  const full = slides.length >= MAX_SLIDES;
  const ready = Boolean(imageLink && device?.gatt?.connected);
  controls.photos.disabled = busy || full;
  controls.pattern.disabled = busy || full;
  controls.earlier.disabled = busy || selected <= 0;
  controls.later.disabled = busy || selected < 0 || selected >= slides.length - 1;
  controls.remove.disabled = busy || selected < 0;
  controls.choose.disabled = !scanAvailable || busy || Boolean(device);
  controls.choose.hidden = Boolean(device);
  controls.chooseOriginal.disabled = controls.choose.disabled;
  controls.check.disabled = busy || !device || ready;
  controls.check.hidden = !device || ready;
  controls.disconnect.disabled = !device;
  controls.disconnect.hidden = !device;
  controls.disconnect.textContent = device && !device.gatt?.connected ? '取消選擇' : '斷開連線';
  controls.replacement.disabled = busy || !ready || slides.length === 0;
  el('approval').hidden = !ready || slides.length === 0;
  controls.chunk.disabled = busy;
  controls.send.disabled = controls.replacement.disabled || !controls.replacement.checked;
  for (const button of el('slides').querySelectorAll('button')) button.disabled = busy;
}

function renderSlides() {
  el('slide-count').textContent = `${slides.length} / ${MAX_SLIDES} 張`;
  el('slides').replaceChildren(...slides.map((slide, index) => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    if (index === selected) button.setAttribute('aria-current', 'true');
    button.textContent = slide.name;
    button.addEventListener('click', () => {
      selected = index;
      renderSlides();
      el('slides').children[index].firstElementChild.focus();
    });
    row.append(button);
    return row;
  }));
  const current = slides[selected];
  el('empty').hidden = Boolean(current);
  el('slide-actions').hidden = !current;
  el('preview-name').textContent = current?.name ?? '';
  el('preview-name').hidden = !current;
  if (current) {
    const frame = preview.createImageData(SIZE, SIZE);
    current.pixels.forEach((code, index) => {
      frame.data.set(displayInk.get(code), index * 4);
      frame.data[index * 4 + 3] = 255;
    });
    preview.putImageData(frame, 0, 0);
  }
  updateControls();
}

function deckChanged() {
  controls.replacement.checked = false;
  renderSlides();
}

function chooseInk(red, green, blue) {
  let closest = 0;
  let best = Infinity;
  for (const [code, r, g, b] of inks) {
    const distance = (red - r) ** 2 + (green - g) ** 2 + (blue - b) ** 2;
    if (distance < best) {
      closest = code;
      best = distance;
    }
  }
  return closest;
}

async function preparePhoto(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const side = Math.min(bitmap.width, bitmap.height);
    const left = (bitmap.width - side) / 2;
    const top = (bitmap.height - side) / 2;
    for (const size of sampleSizes) {
      canvas.width = canvas.height = size;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.fillStyle = '#fff';
      context.fillRect(0, 0, size, size);
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, left, top, side, side, 0, 0, size, size);
      const colors = context.getImageData(0, 0, size, size).data;
      const indexed = Uint8Array.from({ length: size * size }, (_, index) => {
        const offset = index * 4;
        return chooseInk(colors[offset], colors[offset + 1], colors[offset + 2]);
      });
      const pixels = Uint8Array.from({ length: SIZE * SIZE }, (_, index) => {
        const x = Math.floor((index % SIZE) * size / SIZE);
        const y = Math.floor(Math.floor(index / SIZE) * size / SIZE);
        return indexed[y * size + x];
      });
      const image = encodeImage(pixels, 4096);
      if (image.length <= MAX_SLIDE_BYTES) return { name: file.name, pixels, image, reduced: size < SIZE };
    }
    throw new Error('相片太大，未能縮到 SlideTag 可接收嘅大小。');
  } finally {
    bitmap.close();
  }
}

controls.photos.addEventListener('change', async () => {
  if (busy) return;
  const files = Array.from(controls.photos.files);
  controls.photos.value = '';
  if (!files.length) return;
  busy = true;
  updateControls();
  el('photo-status').textContent = '處理相片中…';
  const firstAdded = slides.length;
  let failed = 0;
  let reduced = 0;
  let skipped = 0;
  try {
    for (const file of files) {
      if (slides.length >= MAX_SLIDES) {
        skipped++;
        continue;
      }
      try {
        const slide = await preparePhoto(file);
        slides.push(slide);
        if (slide.reduced) reduced++;
      } catch {
        failed++;
      }
    }
  } finally {
    const imported = slides.length - firstAdded;
    if (imported) selected = firstAdded;
    const notes = [`已加入 ${imported} 張相。`];
    if (reduced) notes.push(`有 ${reduced} 張已縮細。`);
    if (failed) notes.push(`有 ${failed} 張未能開啟或轉換。`);
    if (skipped) notes.push(`已滿 ${MAX_SLIDES} 張，有 ${skipped} 張未加。`);
    el('photo-status').textContent = notes.join(' ');
    busy = false;
    deckChanged();
  }
});

controls.pattern.addEventListener('click', () => {
  if (controls.pattern.disabled) return;
  const pixels = makeTestPixels();
  slides.push({ name: '棋盤測試圖', pixels, image: encodeImage(pixels, 4096) });
  selected = slides.length - 1;
  el('photo-status').textContent = '已加入棋盤測試圖。';
  deckChanged();
});

function moveSlide(offset) {
  const destination = selected + offset;
  [slides[selected], slides[destination]] = [slides[destination], slides[selected]];
  selected = destination;
  deckChanged();
}

controls.earlier.addEventListener('click', () => { if (!controls.earlier.disabled) moveSlide(-1); });
controls.later.addEventListener('click', () => { if (!controls.later.disabled) moveSlide(1); });
controls.remove.addEventListener('click', () => {
  if (controls.remove.disabled) return;
  slides.splice(selected, 1);
  selected = Math.min(selected, slides.length - 1);
  el('photo-status').textContent = '已移除相片。';
  deckChanged();
});

function releaseDevice(message) {
  const old = device;
  device = undefined;
  imageLink = undefined;
  controls.replacement.checked = false;
  old?.removeEventListener('gattserverdisconnected', linkLost);
  if (old?.gatt?.connected) old.gatt.disconnect();
  el('connection-status').textContent = message;
  updateControls();
}

function linkLost() {
  controller?.abort(new Error('SlideTag 已斷開連線。'));
  releaseDevice('藍牙已斷開。');
}

async function chooseDevice(event) {
  if (event.currentTarget.disabled) return;
  const original = event.currentTarget === controls.chooseOriginal;
  busy = true;
  el('connection-status').textContent = '喺藍牙清單揀你部 SlideTag。';
  updateControls();
  try {
    const scan = original ? { filters: [{ namePrefix: 'MS01' }] } : { acceptAllDevices: true };
    device = await navigator.bluetooth.requestDevice({ ...scan, optionalServices: [IMAGE_SERVICE] });
    el('connection-status').textContent = `已揀 ${device.name || '未命名裝置'}。確認係你部 SlideTag，再撳連接。`;
  } catch (error) {
    if (error.name === 'NotFoundError') {
      el('connection-status').textContent = original
        ? '未揀到 MS01 裝置。可以撳「揀裝置」睇完整清單。'
        : '未揀裝置。按一下 SlideTag 嘅掣，再打開清單。';
    } else {
      el('connection-status').textContent = `開唔到藍牙清單（${error.name}）。`;
    }
  } finally {
    busy = false;
    updateControls();
  }
}

controls.choose.addEventListener('click', chooseDevice);
controls.chooseOriginal.addEventListener('click', chooseDevice);

controls.check.addEventListener('click', async () => {
  if (controls.check.disabled) return;
  const target = device;
  busy = true;
  let step = '連接藍牙';
  target.addEventListener('gattserverdisconnected', linkLost);
  el('connection-status').textContent = '連接中…';
  updateControls();
  try {
    const server = await target.gatt.connect();
    if (device !== target) {
      server.disconnect();
      return;
    }
    const link = await openImageInterface(server, (nextStep) => { step = setupLabels[nextStep]; });
    if (device !== target) return;
    imageLink = link;
    el('connection-status').textContent = `已連接 ${target.name || 'SlideTag'}，可以傳相。`;
  } catch (error) {
    if (device === target) releaseDevice(`${step}失敗（${error.name}）。請確認揀中你部 SlideTag。`);
  } finally {
    busy = false;
    updateControls();
  }
});

controls.disconnect.addEventListener('click', () => {
  controller?.abort(new Error('已取消傳相。'));
  releaseDevice(device?.gatt?.connected ? '已斷開連線。' : '已取消選擇。');
});

function transferErrorMessage(error, signal) {
  if (signal.aborted) return signal.reason.message;
  const message = error?.message ?? '';
  const code = message.match(/status (0x[\da-f]{2})/i)?.[1];
  if (code) return `SlideTag 未能完成傳相（${code}）。`;
  if (message.startsWith('No matching')) return '等唔到 SlideTag 回覆。';
  if (message.includes('checksum')) return 'SlideTag 嘅回覆驗證失敗。';
  return '傳相失敗。';
}

controls.replacement.addEventListener('change', updateControls);
controls.send.addEventListener('click', async () => {
  if (controls.send.disabled || !imageLink || !device?.gatt?.connected || !controls.replacement.checked) return;
  const output = el('transfer-status');
  const progress = el('transfer-progress');
  const { writer, notifier } = imageLink;
  const count = slides.length;
  let saved = 0;
  let replacementStarted = false;
  busy = true;
  controller = new AbortController();
  const { signal } = controller;
  const interrupted = new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const deadline = setTimeout(() => controller.abort(new Error('傳相逾時。')), 180_000);
  output.textContent = '準備傳相…';
  progress.hidden = true;
  updateControls();
  try {
    await Promise.race([interrupted, sendSlideshow(writer, notifier, slides.map((slide) => slide.image), {
      signal, chunkSize: Number(controls.chunk.value),
      onProgress({ stage, slot, missing, completedPages, totalPages }) {
        if (signal.aborted) return;
        if (stage === 'replace') {
          replacementStarted = true;
          output.textContent = '更換機內相片…';
          progress.max = totalPages;
          progress.value = 0;
          progress.hidden = false;
        } else if (stage === 'page') {
          progress.value = completedPages;
          output.textContent = `傳送第 ${slot}／${count} 張…`;
        } else if (stage === 'retry') {
          output.textContent = `重傳第 ${slot} 張相嘅 ${missing} 段資料…`;
        } else if (stage === 'saved') {
          saved = slot;
          output.textContent = `SlideTag 已確認接收 ${saved}／${count} 張。`;
        }
      },
    })]);
    output.textContent = `SlideTag 已確認接收全部 ${count} 張相。請睇實體屏幕。`;
  } catch (error) {
    const detail = replacementStarted ? `已確認接收 ${saved}／${count} 張。重試前請先睇 SlideTag。` : '';
    output.textContent = `${transferErrorMessage(error, signal)}${detail}`;
    if (!signal.aborted) controller.abort(error);
  } finally {
    clearTimeout(deadline);
    controller = undefined;
    busy = false;
    releaseDevice('已斷開連線。');
  }
});

el('connection-status').textContent = scanAvailable
  ? '按一下 SlideTag 嘅掣，再揀裝置。'
  : '呢個瀏覽器用唔到藍牙。Windows 可以用 Chrome。';
renderSlides();
