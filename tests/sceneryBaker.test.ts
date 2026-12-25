import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySeamCrossFade, sampleFidelityWindows, sharpenForDisplay } from '../src/client/renderer/SceneryLayerBaker';

test('fidelity verification samples occupied regions of sparse maps and caps work on wide sceneries', () => {
  const first = {left:0,top:0,right:30,bottom:20};
  const distant = {left:3e9,top:-2e9,right:3e9+18,bottom:-2e9+50};
  assert.deepEqual(sampleFidelityWindows([first,first,distant]), [
    {left:0,top:0,width:30,height:20}, {left:3e9,top:-2e9,width:18,height:50}
  ]);
  const wide = sampleFidelityWindows([{left:0,top:0,right:1e8,bottom:90}]);
  assert.equal(wide.length,24);
  assert.equal(wide.at(-1)!.left + wide.at(-1)!.width,1e8);
});

/**
 * Two tiles overlap in a band; after the cross-fade, drawing tile A then tile B ("over", same color)
 * must reproduce the original alpha in the band, and both outermost band texels must be transparent.
 */
test('seam cross-fade reproduces the original alpha exactly when tiles are composited', () => {
  const band = 6;
  const width = 10;
  const alphas = [255, 200, 128, 64, 10, 1];
  for (const a0 of alphas) {
    const tileA = new Uint8ClampedArray(width * 1 * 4);
    const tileB = new Uint8ClampedArray(width * 1 * 4);
    for (let x = 0; x < width; x++) {
      tileA.set([200, 100, 50, a0], x * 4);
      tileB.set([200, 100, 50, a0], x * 4);
    }
    // A is the left tile (band on its right edge), B the right tile (band on its left edge)
    applySeamCrossFade(tileA, width, 1, band, { left: false, right: true, top: false, bottom: false });
    applySeamCrossFade(tileB, width, 1, band, { left: true, right: false, top: false, bottom: false });
    assert.equal(tileA[(width - 1) * 4 + 3], 0, 'outermost texel of A must be transparent');
    assert.equal(tileB[3], 0, 'outermost texel of B must be transparent');
    for (let i = 0; i < band; i++) {
      const aA = tileA[(width - band + i) * 4 + 3] / 255;
      const aB = tileB[i * 4 + 3] / 255;
      const combined = aB + aA * (1 - aB);
      assert.ok(Math.abs(combined * 255 - a0) <= 1.5, `alpha ${a0}: band texel ${i} gives ${(combined * 255).toFixed(2)}`);
    }
  }
});

test('pre-sharpening raises edge contrast, keeps flat areas and transparency, and avoids the color key', () => {
  const w = 6;
  const h = 5;
  const img = new Uint8ClampedArray(w * h * 4);
  const px = (x: number, y: number) => (y * w + x) * 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Left: dark grey, right: light grey, last column fully transparent
      if (x === w - 1) img.set([0, 0, 0, 0], px(x, y));
      else img.set(x < 2 ? [50, 50, 50, 255] : [200, 200, 200, 255], px(x, y));
    }
  }
  sharpenForDisplay(img, w, h, 0.1);
  assert.equal(img[px(0, 2)], 50, 'flat area away from the edge is unchanged');
  assert.ok(img[px(1, 2)] < 50 && img[px(2, 2)] > 200, 'both sides of the edge move apart');
  assert.equal(img[px(w - 2, 2)], 200, 'no bright rim where the content meets transparency');
  for (let y = 0; y < h; y++) assert.deepEqual([...img.slice(px(w - 1, y), px(w - 1, y) + 4)], [0, 0, 0, 0]);

  // A bright green pixel among darker greens would clip to exactly #00FF00, which Soldat keys out
  const green = new Uint8ClampedArray(3 * 3 * 4);
  for (let i = 0; i < 9; i++) green.set([0, i === 4 ? 250 : 200, 0, 255], i * 4);
  sharpenForDisplay(green, 3, 3, 0.1);
  assert.deepEqual([...green.slice(16, 20)], [0, 254, 0, 255]);
});
