import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SLIDE_BYTES, SIZE, encodeImage, makeTestImage, sendSlideshow } from '../protocol.js';

const timestamp = 1700000000;

function fakeTag(replyFor = () => ({})) {
  const notifier = new EventTarget();
  const commands = [];
  const packets = [];
  const pauses = [];
  const writer = {
    async writeValueWithoutResponse(chunk) {
      assert.ok(chunk.byteLength <= 180);
      assert.equal(chunk.buffer.byteLength, chunk.byteLength);
      assert.equal(chunk.byteOffset, 0);
      packets.push(Buffer.from(chunk.buffer));
      if (!Buffer.from(chunk.subarray(0, 4)).equals(Buffer.from([0x58, 0x54, 0x45, 1]))) return;
      const command = chunk[6];
      const fields = [...chunk.subarray(7)];
      const { status = 0xff, bitmap = [] } = replyFor(command, fields);
      commands.push({ command, fields });
      const checksum = bitmap.reduce((total, byte) => total + byte, command + status) & 255;
      notifier.value = new DataView(Uint8Array.of(0x58, 0x54, 0x45, 4, 8 + bitmap.length, checksum, command, status, ...bitmap).buffer);
      notifier.dispatchEvent(new Event('characteristicvaluechanged'));
    },
  };
  return {
    commands, packets, pauses,
    send(images, onProgress) {
      return sendSlideshow(writer, notifier, images, {
        signal: new AbortController().signal, timestamp, onProgress, replyTimeout: 20,
        pause: async (milliseconds) => { pauses.push(milliseconds); },
      });
    },
  };
}

test('encodes color pixels and keeps the padded slot length separate from the image length', () => {
  const image = encodeImage(new Uint8Array(SIZE * SIZE).fill(5), 4096);
  const header = new DataView(image.buffer);
  assert.equal(image.length, 4096);
  assert.ok(header.getUint32(8) < image.length);
  assert.equal(image[39], 0x55);
  assert.throws(() => encodeImage(new Uint8Array(SIZE * SIZE).fill(4)), /six-color/);
});

test('sends the reference batch setup and saves the final slide in display mode', async () => {
  const tag = fakeTag();
  const stages = [];
  const images = [makeTestImage(), encodeImage(new Uint8Array(SIZE * SIZE).fill(1), 4096)];
  await tag.send(images, (progress) => stages.push(progress));
  assert.deepEqual(tag.commands.map(({ command }) => command), [7, 0x1c, 0x1b, 1, 0x1b, 1, 0x1b]);
  assert.deepEqual(tag.commands[2].fields.slice(0, 4), [3, 5, 0, 0]);
  assert.deepEqual(tag.commands[4].fields.slice(0, 4), [3, 2, 1, 1]);
  assert.deepEqual(tag.commands[6].fields.slice(0, 4), [3, 1, 2, 1]);
  assert.deepEqual(tag.pauses.filter((delay) => delay === 75), [75, 75]);
  assert.ok(tag.pauses.includes(8));
  assert.equal(stages[0].stage, 'replace');
  assert.deepEqual(stages.at(-1), { stage: 'saved', slot: 2, completedPages: 11, totalPages: 11 });

  const stream = Buffer.concat(tag.packets);
  const received = [];
  for (let offset = 0; offset < stream.length;) {
    const type = stream[offset + 3];
    const length = type === 2 ? stream.readUInt16BE(offset + 4) : stream[offset + 4];
    assert.ok(length >= 7);
    if (type === 2) received.push(stream.subarray(offset + 9, offset + length));
    offset += length;
  }
  assert.deepEqual(Buffer.concat(received), Buffer.concat(images.map((image) => Buffer.from(image))));
});

test('checks both the selected deck and the setup replies before clearing stored photos', async () => {
  const tag = fakeTag((command) => command === 0x1c ? { status: 0x68 } : {});
  const tooLarge = new Uint8Array(MAX_SLIDE_BYTES + 1);
  tooLarge.set(makeTestImage());
  await assert.rejects(tag.send([tooLarge]), /exceeds 15 image pages/);
  assert.equal(tag.commands.length, 0);
  await assert.rejects(tag.send([makeTestImage()]), /playback order command \(status 0x68\)/);
  assert.deepEqual(tag.commands.map(({ command }) => command), [7, 0x1c]);
});

test('retries only explicitly missing image pages and stops on a reply without a bitmap', async () => {
  let saveAttempts = 0;
  const tag = fakeTag((command, fields) => {
    if (command === 0x1b && fields[1] === 1 && ++saveAttempts === 1) return { status: 0x68, bitmap: [0xdf] };
    return {};
  });
  await tag.send([makeTestImage()]);
  const pageStarts = tag.packets.filter((chunk) => chunk.subarray(0, 4).equals(Buffer.from([0x58, 0x54, 0x45, 2])));
  assert.deepEqual(pageStarts.map((page) => page[8]), [0, 1, 2, 3, 4, 5, 6, 2]);
  assert.equal(saveAttempts, 2);

  const unresolved = fakeTag((command, fields) => command === 0x1b && fields[1] === 1 ? { status: 0x68 } : {});
  await assert.rejects(unresolved.send([makeTestImage()]), /slide 1 save command \(status 0x68\)/);
  assert.equal(unresolved.commands.filter(({ command }) => command === 0x1b).length, 2);
});
