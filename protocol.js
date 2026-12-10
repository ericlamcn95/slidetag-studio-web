export const IMAGE_SERVICE = '00002760-08c2-11e1-9073-0e8ac72e1001';
export const IMAGE_WRITE = '00002760-08c2-11e1-9073-0e8ac72e0001';
export const IMAGE_REPLY = '00002760-08c2-11e1-9073-0e8ac72e0002';
export const SIZE = 240;

const PAGE_BYTES = 1211;
const WRITE_BYTES = 20;
const HEADER_BYTES = 38;
const XTE = [0x58, 0x54, 0x45];
const sum = (bytes) => bytes.reduce((total, byte) => total + byte, 0);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PALETTE_CODES = new Set([0, 1, 2, 3, 5, 6]);
export const MAX_SLIDES = 12;
export const MAX_SLIDE_BYTES = 15 * PAGE_BYTES;

export function patternPixel(x, y) {
  if (36 <= x && x < 204 && 33 <= y && y < 200) return (Math.floor(x / 8) + Math.floor(y / 8)) % 2;
  return x < 62 && y < 22 ? 0 : 1;
}

export function makeTestPixels() {
  return Uint8Array.from({ length: SIZE * SIZE }, (_, index) => patternPixel(index % SIZE, Math.floor(index / SIZE)));
}

export function imagePageCount(bytes) {
  return Math.ceil(bytes / PAGE_BYTES);
}

// The encoder starts a new run at the midpoint and after 255 packed bytes.
export function estimateImageSize(pixels, minimumSize = 0) {
  let runs = 0;
  for (let start = 0; start < pixels.length; start += pixels.length / 2) {
    let previous = -1;
    let length = 0;
    for (let i = start; i < start + pixels.length / 2; i += 2) {
      const packed = (pixels[i] << 4) | pixels[i + 1];
      if (packed !== previous || length === 255) {
        runs++;
        previous = packed;
        length = 0;
      }
      length++;
    }
  }
  return Math.max(minimumSize, HEADER_BYTES + 2 * runs);
}

export function encodeImage(pixels, minimumSize = 0) {
  if (pixels.length !== SIZE * SIZE || pixels.some((pixel) => !PALETTE_CODES.has(pixel))) {
    throw new RangeError('Expected 240 × 240 pixels in the six-color SlideTag palette.');
  }
  const packed = new Uint8Array(SIZE * SIZE / 2);
  for (let i = 0; i < packed.length; i++) {
    packed[i] = (pixels[i * 2] << 4) | pixels[i * 2 + 1];
  }
  const body = [];
  for (const half of [packed.subarray(0, packed.length / 2), packed.subarray(packed.length / 2)]) {
    for (let i = 0; i < half.length;) {
      let end = i + 1;
      while (end < half.length && end - i < 255 && half[end] === half[i]) end++;
      body.push(end - i, half[i]);
      i = end;
    }
  }
  const imageSize = HEADER_BYTES + body.length;
  const image = new Uint8Array(Math.max(minimumSize, imageSize));
  const header = new DataView(image.buffer);
  image.set([...XTE, 0x4b]);
  header.setUint32(8, imageSize);
  image[12] = 1;
  header.setUint32(13, 17);
  header.setUint32(25, SIZE);
  header.setUint32(29, SIZE);
  image[33] = 1;
  header.setUint32(34, body.length);
  image.set(body, HEADER_BYTES);
  header.setUint32(4, sum(image.subarray(12)));
  return image;
}

export function validateXtek(image) {
  const invalid = () => new RangeError('A slide has an invalid XTEK payload or exceeds 15 image pages.');
  if (!(image instanceof Uint8Array) || image.length < HEADER_BYTES + 4 || image.length > MAX_SLIDE_BYTES ||
      !XTE.every((byte, i) => image[i] === byte) || image[3] !== 0x4b) throw invalid();
  const header = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const end = header.getUint32(8);
  const body = header.getUint32(34);
  if (end > image.length || end !== HEADER_BYTES + body || body < 4 || body % 2 ||
      image[12] !== 1 || header.getUint32(13) !== 17 ||
      image.subarray(17, 25).some(Boolean) || header.getUint32(25) !== SIZE ||
      header.getUint32(29) !== SIZE || image[33] !== 1 || image.subarray(end).some(Boolean) ||
      header.getUint32(4) !== sum(image.subarray(12))) throw invalid();

  const half = SIZE * SIZE / 4;
  let packed = 0, halves = 0;
  for (let i = HEADER_BYTES; i < end; i += 2) {
    const count = image[i], pair = image[i + 1];
    if (!count || !PALETTE_CODES.has(pair >>> 4) || !PALETTE_CODES.has(pair & 15)) throw invalid();
    packed += count;
    if (packed > half) throw invalid();
    if (packed === half) {
      halves++;
      packed = 0;
    }
  }
  if (halves !== 2 || packed !== 0) throw invalid();
  return image;
}

export function makeTestImage() {
  return encodeImage(makeTestPixels());
}

function command(id, fields) {
  return Uint8Array.of(...XTE, 1, 7 + fields.length, (id + sum(fields)) & 255, id, ...fields);
}

function timeField(timestamp) {
  if (!Number.isInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffff) throw new RangeError('Invalid upload time.');
  return uint32(timestamp);
}

function uint32(value) {
  const field = new Uint8Array(4);
  new DataView(field.buffer).setUint32(0, value);
  return field;
}

function imagePages(image) {
  const total = imagePageCount(image.length);
  return Array.from({ length: total }, (_, index) => {
    const data = image.subarray(index * PAGE_BYTES, (index + 1) * PAGE_BYTES);
    const page = new Uint8Array(9 + data.length);
    page.set([...XTE, 2, 0, 0, (total + index + sum(data)) & 255, total, index]);
    new DataView(page.buffer).setUint16(4, page.length);
    page.set(data, 9);
    return page;
  });
}

export function makeTransfer(timestamp) {
  const clock = timeField(timestamp);
  const image = makeTestImage();
  const startFields = new Uint8Array(13);
  startFields.set(uint32(image.length));
  const finishFields = new Uint8Array(12);
  finishFields.set([1, 0, 1, 0]);
  finishFields.set(clock, 4);
  return { begin: command(0x01, startFields), pages: imagePages(image), finish: command(0x1b, finishFields) };
}

export async function openImageInterface(server, onStep = () => {}) {
  onStep('Image service discovery');
  const service = await server.getPrimaryService(IMAGE_SERVICE);
  onStep('Image write characteristic discovery');
  const writer = await service.getCharacteristic(IMAGE_WRITE);
  onStep('Image reply characteristic discovery');
  const notifier = await service.getCharacteristic(IMAGE_REPLY);
  onStep('Image characteristic validation');
  if (!writer.properties.writeWithoutResponse || !notifier.properties.notify ||
      typeof writer.writeValueWithoutResponse !== 'function') {
    throw new DOMException('Required image operations are unavailable.', 'NotSupportedError');
  }
  onStep('Reply subscription');
  await notifier.startNotifications();
  return { writer, notifier };
}

function rejectedCommand(phase, status) {
  return new Error(`The device rejected the ${phase} command (status 0x${status.toString(16).padStart(2, '0')}).`);
}

function waitForReply(characteristic, id, signal, timeout, onReply, phase, allowRejection) {
  let dispose = () => {};
  const reply = new Promise((resolve, reject) => {
    const ended = () => reject(signal.reason);
    const receive = ({ target }) => {
      const view = target?.value;
      if (!view) return;
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      const isReply = bytes.length >= 8 && XTE.every((byte, index) => bytes[index] === byte) && bytes[3] === 4;
      const command = isReply ? bytes[6] : undefined;
      const status = isReply ? bytes[7] : undefined;
      const checksumOK = isReply && bytes[5] === (sum(bytes.subarray(6)) & 255);
      onReply({ expectedCommand: id, command, status, bytes: bytes.length, checksumOK });
      if (command !== id) return;
      if (!checksumOK) reject(new Error('The device reply failed checksum validation.'));
      else if (status === 0xff || allowRejection) resolve({ status, bitmap: bytes.slice(8) });
      else reject(rejectedCommand(phase, status));
    };
    const timer = setTimeout(() => reject(new Error(`No matching ${phase} reply arrived.`)), timeout);
    dispose = () => {
      clearTimeout(timer);
      characteristic.removeEventListener('characteristicvaluechanged', receive);
      signal.removeEventListener('abort', ended);
    };
    characteristic.addEventListener('characteristicvaluechanged', receive);
    signal.addEventListener('abort', ended, { once: true });
    if (signal.aborted) ended();
  });
  return { reply, dispose };
}

function transferLink(writer, notifier, { signal, chunkSize, writeGap = 0, onReply, replyTimeout, pause }) {
  async function write(frame, gap = 0) {
    for (let offset = 0; offset < frame.length; offset += chunkSize) {
      if (offset && gap) await pause(gap);
      signal.throwIfAborted();
      // Give the browser bridge a buffer that contains only this fragment.
      await writer.writeValueWithoutResponse(frame.slice(offset, offset + chunkSize));
    }
  }

  async function exchange(frame, phase, allowRejection = false) {
    const { reply, dispose } = waitForReply(notifier, frame[6], signal, replyTimeout, onReply, phase, allowRejection);
    try {
      const [response] = await Promise.all([reply, write(frame)]);
      return response;
    } finally {
      dispose();
    }
  }

  return { writePage: (frame) => write(frame, writeGap), exchange };
}

export async function sendTestImage(writer, notifier, { signal, timestamp = Math.floor(Date.now() / 1000),
  onProgress = () => {}, onReply = () => {}, replyTimeout = 10_000, pause = sleep }) {
  const { begin, pages, finish } = makeTransfer(timestamp);
  signal.throwIfAborted();
  const link = transferLink(writer, notifier, { signal, chunkSize: WRITE_BYTES, onReply, replyTimeout, pause });

  await link.exchange(begin, 'start');
  onProgress({ stage: 'start-confirmed', total: pages.length });
  for (const [index, page] of pages.entries()) {
    await link.writePage(page);
    await pause(20);
    onProgress({ stage: 'page', completed: index + 1, total: pages.length });
  }
  onProgress({ stage: 'finish-command', total: pages.length });
  await link.exchange(finish, 'completion');
  onProgress({ stage: 'finish-confirmed', total: pages.length });
}

export async function sendSlideshow(writer, notifier, images, { signal, chunkSize = 180,
  timestamp = Math.floor(Date.now() / 1000), onProgress = () => {}, onReply = () => {},
  replyTimeout = 10_000, pause = sleep }) {
  if (images.length < 1 || images.length > MAX_SLIDES) throw new RangeError('Choose between 1 and 12 slides.');
  if (![20, 100, 180].includes(chunkSize)) throw new RangeError('Unsupported Bluetooth write size.');
  const clock = timeField(timestamp);
  const slides = images.map((image) => {
    validateXtek(image);
    return { size: image.length, pages: imagePages(image) };
  });
  signal.throwIfAborted();

  // Batch command fields follow the referenced slideshow uploader. The pauses use its PR #1 timings.
  const link = transferLink(writer, notifier, { signal, chunkSize, writeGap: 8, onReply, replyTimeout, pause });
  const commit = (action, slot, days) => command(0x1b, [3, action, slot, days, ...clock, 0, 0, 0, 0]);
  const totalPages = slides.reduce((total, slide) => total + slide.pages.length, 0);
  let completedPages = 0;
  await link.exchange(command(0x07, clock), 'clock sync');
  await link.exchange(command(0x1c, [0]), 'playback order');
  onProgress({ stage: 'replace', totalPages });
  await link.exchange(commit(5, 0, 0), 'clear slideshow');
  for (const [index, { size, pages }] of slides.entries()) {
    const slot = index + 1;
    await link.exchange(command(0x01, uint32(size)), `slide ${slot} preparation`);
    for (const page of pages) {
      await link.writePage(page);
      await pause(30);
      onProgress({ stage: 'page', slot, completedPages: ++completedPages, totalPages });
    }
    await pause(75);
    const action = slot === slides.length ? 1 : 2;
    const save = commit(action, slot, 1);
    const phase = `slide ${slot} save`;
    let reply = await link.exchange(save, phase, true);
    for (let attempt = 0; reply.status !== 0xff && attempt < 2; attempt++) {
      if (reply.bitmap.length < Math.ceil(pages.length / 8)) break;
      const missing = pages.filter((_, index) => !(reply.bitmap[index >> 3] & (0x80 >> (index % 8))));
      if (!missing.length) break;
      onProgress({ stage: 'retry', slot, missing: missing.length, completedPages, totalPages });
      for (const page of missing) {
        await link.writePage(page);
        await pause(30);
      }
      await pause(75);
      reply = await link.exchange(save, phase, true);
    }
    if (reply.status !== 0xff) throw rejectedCommand(phase, reply.status);
    onProgress({ stage: 'saved', slot, completedPages, totalPages });
  }
}
