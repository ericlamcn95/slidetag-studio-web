import {
  IMAGE_SERVICE, MAX_SLIDES, MAX_SLIDE_BYTES, SIZE, encodeImage, imagePageCount, makeTestPixels,
  openImageInterface, sendSlideshow,
} from './protocol.js';

import { PRESETS, processedRgba } from './render.js';
import { calibrationPixels, readPanelProfile } from './best-render.js';
import { createRenderClient } from './render-client.js';

const setupLabels = {
  'Image service discovery': '搵傳相服務',
  'Image write characteristic discovery': '搵傳相功能',
  'Image reply characteristic discovery': '搵回覆功能',
  'Image characteristic validation': '檢查傳相功能',
  'Reply subscription': '設定接收回覆',
};
const el = (id) => document.getElementById(id);
const controls = {
  photos: el('photos'), testing: el('testing'), earlier: el('earlier'), later: el('later'), remove: el('remove'),
  choose: el('choose'), chooseAll: el('choose-all'), check: el('check'), disconnect: el('disconnect'),
  replacement: el('replacement'), chunk: el('chunk'), send: el('send'),
};
const previewCanvas = el('preview');
const preview = previewCanvas.getContext('2d');
const overview = el('crop-overview').getContext('2d');
const cropCenter = el('crop-center');
const editForm = el('photo-edit');
const compare = el('compare');
const zoom = el('zoom');
const zoomOut = el('zoom-out');
const zoomIn = el('zoom-in');
const panDirections = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
const panButtons = el('crop-position').querySelectorAll('[data-pan]');
const testDialog = el('test-dialog');
const renderPhoto = createRenderClient();
const cancelRender = el('cancel-render');
const regionMode = el('region-mode');
const regionOverlay = el('region-overlay');
const clearRegions = el('clear-regions');
const profileInput = el('panel-profile');
const clearProfile = el('clear-profile');
let renderJob;
let activeProfile;

const sampleCanvas = document.createElement('canvas');
sampleCanvas.width = sampleCanvas.height = SIZE;
const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
function bluetoothInterface() {
  if (!window.isSecureContext) return undefined;
  try {
    const bluetooth = navigator.bluetooth;
    return typeof bluetooth?.requestDevice === 'function' ? bluetooth : undefined;
  } catch {
    return undefined;
  }
}

let scanAvailable = Boolean(bluetoothInterface());
const slides = [];
let selected = -1;
let cropSource;
let drag;
let device;
let imageLink;
let controller;
let busy = false;

function updateControls() {
  const full = slides.length >= MAX_SLIDES;
  const ready = Boolean(imageLink && device?.gatt?.connected);
  controls.photos.disabled = busy || full;
  controls.testing.disabled = busy || full;
  const current = slides[selected];
  profileInput.disabled = busy || Boolean(drag) || Boolean(current?.source && !cropSource?.bitmap);
  clearProfile.disabled = profileInput.disabled || !(activeProfile || current?.profile);
  cancelRender.hidden = !renderJob;
  cancelRender.disabled = Boolean(renderJob?.signal.aborted);
  controls.earlier.disabled = busy || selected <= 0;
  controls.later.disabled = busy || selected < 0 || selected >= slides.length - 1;
  controls.remove.disabled = busy || selected < 0;
  controls.choose.disabled = !scanAvailable || busy || Boolean(device);
  controls.choose.hidden = Boolean(device);
  controls.chooseAll.disabled = controls.choose.disabled;
  controls.check.disabled = busy || !device || ready;
  controls.check.hidden = !device || ready;
  controls.disconnect.disabled = !device;
  controls.disconnect.hidden = !device;
  controls.disconnect.textContent = device && !device.gatt?.connected ? '取消選擇' : '斷開連線';
  controls.replacement.disabled = busy || !ready || slides.length === 0;
  el('approval').hidden = !ready || slides.length === 0;
  controls.chunk.disabled = busy;
  controls.send.disabled = controls.replacement.disabled || !controls.replacement.checked || Boolean(drag);
  const editable = Boolean(cropSource?.bitmap) && !busy;
  previewCanvas.classList.toggle('is-editable', editable);
  previewCanvas.tabIndex = editable ? 0 : -1;
  const crop = cropSource?.slide.crop;
  const canAdjust = editable && !drag;
  zoomOut.disabled = !canAdjust || crop.zoom <= crop.minZoom;
  zoomIn.disabled = !canAdjust || crop.zoom >= Number(zoom.max);
  cropCenter.disabled = !canAdjust || (crop.x === crop.maxX / 2 && crop.y === crop.maxY / 2);
  for (const button of panButtons) {
    if (!canAdjust) {
      button.disabled = true;
      continue;
    }
    const next = panCrop(crop, button.dataset.pan);
    button.disabled = next.x === crop.x && next.y === crop.y;
  }
  editForm.disabled = !editable || Boolean(drag);
  compare.disabled = !editable || Boolean(drag);
  regionMode.disabled = !editable || Boolean(drag) || (cropSource?.slide.settings.regions?.length ?? 0) >= 2;
  clearRegions.disabled = !editable || Boolean(drag) || !cropSource?.slide.settings.regions?.length;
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
  compare.checked = false;
  regionMode.setAttribute('aria-pressed', 'false');
  drawRegions(current?.settings?.regions);
  el('render-info').hidden = !current;
  if (current) {
    showSelected(current);
    if (current.source) syncEditors(current);
  }
  syncCropSource(current);
  updateControls();
}

function drawPreview(pixels, profile) {
  previewCanvas.setAttribute('aria-label', '所選相片嘅六色電子紙預覽');
  preview.putImageData(new ImageData(processedRgba(pixels, profile?.inks), SIZE, SIZE), 0, 0);
}

function showSelected(slide) {
  if (compare.checked && cropSource?.bitmap && cropSource.slide === slide) {
    drawOriginal(cropSource.bitmap, slide.crop);
  } else {
    drawPreview(slide.pixels, slide.profile);
  }
  const metricNames = { oklab: 'Oklab', rgb: 'RGB', linear: '線性 RGB' };
  const methods = { floyd: 'Floyd–Steinberg', atkinson: 'Atkinson', burkes: 'Burkes', jjn: 'JJN', ordered: '有序抖色' };
  const filters = { none: '', smooth: ' · 邊緣保留平滑', sharpen: ' · 銳化', local: ' · 局部對比' };
  const detail = slide.source
    ? ' · ' + metricNames[slide.metric] + ' · ' + methods[slide.method] + (filters[slide.filter] ?? '') +
      ' · RLE 權重 ' + slide.lambda + ' · 抖色 ' + Math.round(slide.strength * 100) + '% · 比較 ' + slide.candidates + ' 個合規結果'
    : '';
  const status = slide.resolution < SIZE ? ' · 已降低處理解像度' : '';
  const profile = slide.profile ? ' · 色盤 ' + slide.profile.name : '';
  el('render-info').textContent = slide.image.length.toLocaleString() + ' / ' + MAX_SLIDE_BYTES.toLocaleString() +
    ' bytes · ' + imagePageCount(slide.image.length) + ' 頁 · ' + slide.resolution + ' × ' + slide.resolution + status + detail + profile;
}

function presetSettings(name, profile) {
  const preset = PRESETS[name];
  return { ...preset, metric: name === 'graphic' ? preset.metric : 'auto', profile, regions: [] };
}

function syncEditors(slide) {
  const { settings, preset, crop } = slide;
  editForm.querySelector('#preset').value = preset;
  for (const key of ['brightness', 'contrast', 'saturation', 'gamma', 'strength', 'metric']) el(key).value = settings[key];
  zoom.min = crop.minZoom;
  zoom.value = crop.zoom;
  updateValues();
}

function updateValues() {
  for (const input of editForm.querySelectorAll('input[type="range"]')) {
    el(input.id + '-value').value = input === zoom ? Math.round(Number(input.value) * 100) + '%' : input.value;
  }
}

function deckChanged() {
  controls.replacement.checked = false;
  renderSlides();
}

function sampleCrop(bitmap, { x, y, side }) {
  sampleContext.fillStyle = '#fff';
  sampleContext.fillRect(0, 0, SIZE, SIZE);
  sampleContext.imageSmoothingQuality = 'high';
  sampleContext.drawImage(bitmap, x, y, side, side, 0, 0, SIZE, SIZE);
  return sampleContext.getImageData(0, 0, SIZE, SIZE);
}

function drawOriginal(bitmap, crop) {
  previewCanvas.setAttribute('aria-label', '原相裁切預覽');
  preview.putImageData(sampleCrop(bitmap, crop), 0, 0);
}

function encodeCrop(bitmap, crop, settings, signal) {
  return renderPhoto(sampleCrop(bitmap, crop).data, settings, signal);
}

cancelRender.addEventListener('click', () => {
  renderJob?.abort(new DOMException('已取消處理相片。', 'AbortError'));
  updateControls();
});

function resizeCrop(bitmap, zoomLevel, previous) {
  const shortest = Math.min(bitmap.width, bitmap.height);
  const minZoom = Math.min(.5, shortest / Math.max(bitmap.width, bitmap.height));
  const side = shortest / zoomLevel;
  const maxX = bitmap.width - side;
  const maxY = bitmap.height - side;
  const x = previous ? previous.x + (previous.side - side) / 2 : maxX / 2;
  const y = previous ? previous.y + (previous.side - side) / 2 : maxY / 2;
  return moveCrop({ x, y, side, maxX, maxY, minZoom, zoom: zoomLevel }, 0, 0);
}

async function preparePhoto(source, signal, name = source.name, preset = 'portrait') {
  const bitmap = await createImageBitmap(source);
  try {
    const crop = resizeCrop(bitmap, 1);
    signal.throwIfAborted();
    const settings = presetSettings(preset, activeProfile);
    return { name, source, crop, settings, preset, ...await encodeCrop(bitmap, crop, settings, signal) };
  } finally {
    bitmap.close();
  }
}

async function syncCropSource(slide) {
  if (slide === cropSource?.slide) return;
  drag = undefined;
  cropSource?.bitmap?.close();
  cropSource = undefined;
  el('crop-controls').hidden = true;
  if (!slide?.source) return;

  const source = { slide };
  cropSource = source;
  try {
    // Keep only the selected photo decoded. The deck retains the original files for later edits.
    const bitmap = await createImageBitmap(slide.source);
    if (source !== cropSource) {
      bitmap.close();
      return;
    }
    source.bitmap = bitmap;
    el('crop-hint').textContent = '可以拖拉預覽，或者用方向掣移動。縮細後嘅留白會保留。';
    drawCropOverview(source, slide.crop);
    el('crop-controls').hidden = false;
  } catch {
    if (source === cropSource) el('photo-status').textContent = '未能開啟原相調整位置，已保留現有裁相。';
  }
  updateControls();
}

function drawCropOverview({ bitmap }, { x, y, side }) {
  const { width, height } = overview.canvas;
  const scale = Math.min(width / bitmap.width, height / bitmap.height);
  const imageWidth = bitmap.width * scale;
  const imageHeight = bitmap.height * scale;
  const left = (width - imageWidth) / 2;
  const top = (height - imageHeight) / 2;
  const cropLeft = left + x * scale;
  const cropTop = top + y * scale;
  const cropSize = side * scale;
  overview.clearRect(0, 0, width, height);
  overview.fillStyle = '#fff';
  overview.fillRect(left, top, imageWidth, imageHeight);
  overview.drawImage(bitmap, left, top, imageWidth, imageHeight);
  overview.save();
  overview.beginPath();
  overview.rect(left, top, imageWidth, imageHeight);
  overview.clip();
  overview.beginPath();
  overview.rect(left, top, imageWidth, imageHeight);
  overview.rect(cropLeft, cropTop, cropSize, cropSize);
  overview.fillStyle = 'rgba(17, 23, 35, .65)';
  overview.fill('evenodd');
  overview.restore();
  overview.strokeStyle = '#fff';
  overview.strokeRect(cropLeft, cropTop, cropSize, cropSize);
}

function moveCrop(crop, dx, dy) {
  const bound = (value, remaining) => Math.min(Math.max(0, remaining), Math.max(Math.min(0, remaining), value));
  return { ...crop, x: bound(crop.x + dx, crop.maxX), y: bound(crop.y + dy, crop.maxY) };
}

async function saveCrop(crop, settings = cropSource.slide.settings, preset = cropSource.slide.preset) {
  const { slide, bitmap } = cropSource;
  if (settings === slide.settings && (crop.x !== slide.crop.x || crop.y !== slide.crop.y || crop.side !== slide.crop.side)) {
    // Regions belong to the previous crop. Project through original-image coordinates.
    const prior = slide.crop;
    const regions = settings.regions?.map(region => {
      const x = Math.max(0, (prior.x + region.x * prior.side - crop.x) / crop.side);
      const y = Math.max(0, (prior.y + region.y * prior.side - crop.y) / crop.side);
      const right = Math.min(1, (prior.x + (region.x + region.width) * prior.side - crop.x) / crop.side);
      const bottom = Math.min(1, (prior.y + (region.y + region.height) * prior.side - crop.y) / crop.side);
      return { x, y, width: right - x, height: bottom - y };
    }).filter(region => region.width >= .03 && region.height >= .03);
    settings = { ...settings, regions };
  }
  const changed = crop.x !== slide.crop.x || crop.y !== slide.crop.y ||
    crop.side !== slide.crop.side || settings !== slide.settings;
  if (changed) {
    busy = true;
    renderJob = new AbortController();
    updateControls();
    el('photo-status').textContent = '比較處理效果中…';
    try {
      Object.assign(slide, await encodeCrop(bitmap, crop, settings, renderJob.signal), { crop, settings, preset });
      controls.replacement.checked = false;
      el('photo-status').textContent = slide.resolution < SIZE ? '已降低處理解像度以符合容量上限。' : '';
    } catch (error) {
      el('photo-status').textContent = renderMessage(error, '未能套用新設定，已保留之前嘅預覽同設定。');
    } finally {
      renderJob = undefined;
      busy = false;
    }
  }
  syncEditors(slide);
  showSelected(slide);
  drawCropOverview(cropSource, slide.crop);
  drawRegions(slide.settings.regions);
  updateControls();
}

compare.addEventListener('change', () => {
  if (cropSource?.bitmap) showSelected(cropSource.slide);
});
editForm.addEventListener('input', updateValues);
editForm.addEventListener('change', ({ target }) => {
  if (busy || drag || !cropSource?.bitmap) return;
  const { slide, bitmap } = cropSource;
  if (target === zoom) {
    saveCrop(resizeCrop(bitmap, Number(zoom.value), slide.crop));
  } else if (target.id === 'preset') {
    saveCrop(slide.crop, { ...presetSettings(target.value, slide.settings.profile), regions: slide.settings.regions }, target.value);
  } else {
    const value = target.id === 'metric' ? target.value : Number(target.value);
    saveCrop(slide.crop, { ...slide.settings, [target.id]: value }, 'custom');
  }
});

function draggedCrop(event, start) {
  const { width, height } = previewCanvas.getBoundingClientRect();
  return moveCrop(start.crop,
    (start.x - event.clientX) * start.crop.side / width,
    (start.y - event.clientY) * start.crop.side / height);
}

function regionRect(start, event) {
  const bounds = previewCanvas.getBoundingClientRect();
  const unit = value => Math.min(1, Math.max(0, value));
  const x = unit((start.x - bounds.left) / bounds.width);
  const y = unit((start.y - bounds.top) / bounds.height);
  const endX = unit((event.clientX - bounds.left) / bounds.width);
  const endY = unit((event.clientY - bounds.top) / bounds.height);
  return { x: Math.min(x, endX), y: Math.min(y, endY), width: Math.abs(endX - x), height: Math.abs(endY - y) };
}

function drawRegions(regions = [], pending) {
  const visible = pending ? [...regions, pending] : regions;
  regionOverlay.replaceChildren(...visible.map(region => {
    const box = document.createElement('span');
    box.style.left = region.x * 100 + '%';
    box.style.top = region.y * 100 + '%';
    box.style.width = region.width * 100 + '%';
    box.style.height = region.height * 100 + '%';
    return box;
  }));
}

regionMode.addEventListener('click', () => {
  const enabled = regionMode.getAttribute('aria-pressed') !== 'true';
  regionMode.setAttribute('aria-pressed', String(enabled));
  if (enabled) el('photo-status').textContent = '喺預覽上拖出一個重點框，最多兩個框。';
});

clearRegions.addEventListener('click', () => {
  const { slide } = cropSource;
  regionMode.setAttribute('aria-pressed', 'false');
  saveCrop(slide.crop, { ...slide.settings, regions: [] });
});

previewCanvas.addEventListener('pointerdown', (event) => {
  if (busy || !cropSource?.bitmap || drag || event.button !== 0) return;
  previewCanvas.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, crop: cropSource.slide.crop,
    region: regionMode.getAttribute('aria-pressed') === 'true' };
  updateControls();
});

previewCanvas.addEventListener('pointermove', (event) => {
  if (drag?.id !== event.pointerId || busy) return;
  const active = drag;
  if (active.region) {
    drawRegions(cropSource.slide.settings.regions, regionRect(active, event));
    return;
  }
  active.next = draggedCrop(event, active);
  if (active.framePending) return;
  active.framePending = true;
  requestAnimationFrame(() => {
    if (drag !== active || busy) return;
    active.framePending = false;
    drawOriginal(cropSource.bitmap, active.next);
    drawCropOverview(cropSource, active.next);
  });
});

function endDrag(event) {
  if (drag?.id !== event.pointerId) return;
  const active = drag;
  drag = undefined;
  if (active.region) {
    const { slide } = cropSource;
    const region = regionRect(active, event);
    const regions = slide.settings.regions ?? [];
    regionMode.setAttribute('aria-pressed', 'false');
    if (!busy && event.type === 'pointerup' && region.width >= .03 && region.height >= .03) {
      saveCrop(slide.crop, { ...slide.settings, regions: [...regions, region] });
    } else {
      drawRegions(regions);
      updateControls();
    }
    return;
  }
  saveCrop(event.type === 'pointerup' && !busy ? draggedCrop(event, active) : active.crop);
}

previewCanvas.addEventListener('pointerup', endDrag);
previewCanvas.addEventListener('pointercancel', endDrag);
previewCanvas.addEventListener('lostpointercapture', endDrag);
function panCrop(crop, direction) {
  const [dx, dy] = panDirections[direction];
  const step = crop.side / 24;
  return moveCrop(crop, dx * step, dy * step);
}

previewCanvas.addEventListener('keydown', (event) => {
  if (busy || drag || !cropSource?.bitmap || !Object.hasOwn(panDirections, event.key)) return;
  const { crop } = cropSource.slide;
  const next = panCrop(crop, event.key);
  if (next.x === crop.x && next.y === crop.y) return;
  event.preventDefault();
  saveCrop(next);
});

for (const button of panButtons) {
  button.addEventListener('click', () => {
    if (button.disabled) return;
    saveCrop(panCrop(cropSource.slide.crop, button.dataset.pan));
  });
}

function stepZoom(button, factor) {
  button.addEventListener('click', () => {
    if (button.disabled) return;
    const { bitmap, slide: { crop } } = cropSource;
    const target = Math.min(Number(zoom.max), Math.max(crop.minZoom, crop.zoom * factor));
    saveCrop(resizeCrop(bitmap, target, crop));
  });
}

stepZoom(zoomOut, 1 / 1.25);
stepZoom(zoomIn, 1.25);

cropCenter.addEventListener('click', () => {
  if (busy || drag || !cropSource?.bitmap) return;
  const { crop } = cropSource.slide;
  saveCrop({ ...crop, x: crop.maxX / 2, y: crop.maxY / 2 });
});

function renderMessage(error, fallback) {
  if (error?.name === 'AbortError') return '已取消處理，已保留現有相片。';
  if (error?.name === 'TimeoutError') return '處理相片逾時，已保留現有相片，可以再試。';
  return fallback;
}

controls.photos.addEventListener('change', async () => {
  if (busy) return;
  const files = Array.from(controls.photos.files);
  controls.photos.value = '';
  if (!files.length) return;
  busy = true;
  renderJob = new AbortController();
  updateControls();
  el('photo-status').textContent = '比較處理效果中…';
  const firstAdded = slides.length;
  let failed = 0;
  let timedOut = 0;
  let reduced = 0;
  let skipped = 0;
  try {
    for (const file of files) {
      if (slides.length >= MAX_SLIDES) {
        skipped++;
        continue;
      }
      if (renderJob.signal.aborted) break;
      try {
        const slide = await preparePhoto(file, renderJob.signal);
        slides.push(slide);
        if (slide.resolution < SIZE) reduced++;
      } catch (error) {
        if (error.name === 'AbortError') break;
        if (error.name === 'TimeoutError') timedOut++;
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
    if (timedOut) notes.push('有 ' + timedOut + ' 張處理逾時。');
    if (renderJob.signal.aborted) notes.push('已取消餘下相片。');
    el('photo-status').textContent = notes.join(' ');
    renderJob = undefined;
    busy = false;
    deckChanged();
  }
});

async function addPhotoSample({ url, name, preset }) {
  busy = true;
  renderJob = new AbortController();
  updateControls();
  el('photo-status').textContent = '比較測試相處理效果中…';
  try {
    const source = new Image();
    source.src = url;
    await source.decode();
    const slide = await preparePhoto(source, renderJob.signal, name, preset);
    selected = slides.push(slide) - 1;
    el('photo-status').textContent = slide.resolution < SIZE
      ? '已加入測試相，處理解像度已降低以符合容量上限。'
      : '已加入' + name + '。';
    deckChanged();
  } catch (error) {
    el('photo-status').textContent = renderMessage(error, '未能開啟或轉換測試相。');
  } finally {
    renderJob = undefined;
    busy = false;
    updateControls();
  }
}

async function applyProfile(profile) {
  activeProfile = profile;
  el('profile-name').textContent = profile?.name ?? '預設六色估算';
  const slide = slides[selected];
  if (slide?.source && cropSource?.bitmap && cropSource.slide === slide) {
    await saveCrop(slide.crop, { ...slide.settings, profile });
  } else if (slide?.calibration) {
    slide.profile = profile;
    showSelected(slide);
  }
  updateControls();
}

profileInput.addEventListener('change', async () => {
  const file = profileInput.files[0];
  profileInput.value = '';
  if (busy || !file) return;
  try {
    if (file.size > 4096) throw new Error('Invalid profile size.');
    const profile = readPanelProfile(JSON.parse(await file.text()));
    if (!busy) await applyProfile(profile);
  } catch {
    el('photo-status').textContent = '色盤設定檔無效，請檢查六個顏色嘅 RGB 數值。';
  }
});

clearProfile.addEventListener('click', () => { if (!busy) applyProfile(undefined); });

controls.testing.addEventListener('click', () => {
  if (controls.testing.disabled) return;
  testDialog.returnValue = '';
  testDialog.showModal();
});

testDialog.addEventListener('close', () => {
  if (testDialog.returnValue !== 'add' || controls.testing.disabled) return;
  const sample = el('test-image').value;
  if (sample === 'detail' || sample === 'portrait') {
    addPhotoSample(sample === 'portrait'
      ? { url: './portrait-test.jpg', name: '人像測試相（Eileen Collins）', preset: 'portrait' }
      : { url: './coffee-test.png', name: '高細節測試相（咖啡杯）', preset: 'photo' });
    return;
  }
  const calibration = sample === 'calibration';
  const pixels = calibration ? calibrationPixels() : makeTestPixels();
  const name = calibration ? '六色校色圖' : '棋盤測試圖';
  slides.push({ name, pixels, image: encodeImage(pixels, 4096), resolution: SIZE,
    calibration, profile: calibration ? activeProfile : undefined });
  selected = slides.length - 1;
  el('photo-status').textContent = '已加入' + name + '。';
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
  const searchAll = event.currentTarget === controls.chooseAll;
  busy = true;
  el('connection-status').textContent = '喺藍牙清單揀你部 SlideTag。';
  updateControls();
  try {
    const scan = searchAll ? { acceptAllDevices: true } : { filters: [{ namePrefix: 'MS01' }] };
    const bluetooth = bluetoothInterface();
    if (!bluetooth) {
      scanAvailable = false;
      showBluetoothSupport();
      return;
    }
    device = await bluetooth.requestDevice({ ...scan, optionalServices: [IMAGE_SERVICE] });
    el('connection-status').textContent = `已揀 ${device.name || '未命名裝置'}。確認係你部 SlideTag，再撳連接。`;
  } catch (error) {
    if (error.name === 'NotFoundError') {
      el('connection-status').textContent = searchAll
        ? '未揀裝置。按一下 SlideTag 嘅掣，再打開清單。'
        : '未揀到 MS01 裝置。可以喺進階設定撳「顯示所有裝置」。';
    } else {
      el('connection-status').textContent = `開唔到藍牙清單（${error.name}）。`;
    }
  } finally {
    busy = false;
    updateControls();
  }
}

controls.choose.addEventListener('click', chooseDevice);
controls.chooseAll.addEventListener('click', chooseDevice);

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
  if (message.includes('XTEK')) return '相片檔案驗證失敗，未有更換機內相片。';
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

function showBluetoothSupport() {
  el('connection-status').textContent = scanAvailable
    ? '按一下 SlideTag 嘅掣，再揀裝置。'
    : '讀唔到瀏覽器嘅藍牙介面。用 Bluefy 嘅話，請檢查 App 嘅藍牙權限。';
}

function refreshBluetoothSupport() {
  if (device || busy) return;
  const available = Boolean(bluetoothInterface());
  if (available === scanAvailable) return;
  scanAvailable = available;
  showBluetoothSupport();
  updateControls();
}

window.addEventListener('pageshow', refreshBluetoothSupport);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshBluetoothSupport();
});
if (!scanAvailable) setTimeout(refreshBluetoothSupport, 1000);
showBluetoothSupport();
renderSlides();
