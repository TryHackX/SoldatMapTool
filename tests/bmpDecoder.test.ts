import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBmpToRgba } from '../src/server/bmpDecoder';

function bmpHeader(width: number, height: number, bpp: number, compression: number, paletteColors: number, pixelBytes: number): Buffer {
  const paletteSize = paletteColors * 4;
  const offset = 14 + 40 + paletteSize;
  const buf = Buffer.alloc(offset + pixelBytes);
  buf.write('BM', 0, 'ascii');
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(offset, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(bpp, 28);
  buf.writeUInt32LE(compression, 30);
  buf.writeUInt32LE(paletteColors, 46);
  return buf;
}

test('BMP decoder: 24-bit bottom-up', () => {
  // 2x2: bottom row stored first; rows padded to 4 bytes (2*3=6 -> 8)
  const buf = bmpHeader(2, 2, 24, 0, 0, 16);
  const px = 54;
  // bottom row: blue, green
  buf.set([255, 0, 0, 0, 255, 0], px);
  // top row: red, white
  buf.set([0, 0, 255, 255, 255, 255], px + 8);
  const d = decodeBmpToRgba(buf);
  assert.equal(d.width, 2);
  assert.deepEqual([...d.rgba.subarray(0, 4)], [255, 0, 0, 255]); // top-left red
  assert.deepEqual([...d.rgba.subarray(4, 8)], [255, 255, 255, 255]); // top-right white
  assert.deepEqual([...d.rgba.subarray(8, 12)], [0, 0, 255, 255]); // bottom-left blue
  assert.deepEqual([...d.rgba.subarray(12, 16)], [0, 255, 0, 255]); // bottom-right green (color key)
});

test('BMP decoder: 8-bit RLE8 with palette', () => {
  const pixelData = [3, 1, 0, 0, 0, 1]; // run of 3 x index1, end of line, end of bitmap
  const buf = bmpHeader(3, 1, 8, 1, 2, pixelData.length);
  buf.set([0, 0, 0, 0, 0, 255, 0, 0], 54); // palette: 0 black, 1 green (BGRA)
  buf.set(pixelData, 54 + 8);
  const d = decodeBmpToRgba(buf);
  for (let x = 0; x < 3; x++) {
    assert.deepEqual([...d.rgba.subarray(x * 4, x * 4 + 4)], [0, 255, 0, 255]);
  }
});
