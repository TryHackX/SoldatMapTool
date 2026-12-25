import { act } from './dom';
import type { TestContext } from 'node:test';

/** Turns the wheel over the first map of the page. The events of this page know no place, so it is given to them. */
export const turnWheel = (deltaY: number, clientX: number, clientY: number) => act(() => {
  document.querySelector('canvas[role=img]')!.dispatchEvent(Object.assign(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY }), { clientX, clientY }));
});

/**
 * A page whose graphics card is a stand-in; `card.lost` takes every context away, `card.lostContexts` single ones, `card.onRead` and `card.onDraw` see its
 * work, `card.contexts` counts the contexts and `card.colours` holds the colours of all lines.
 */
export function graphics(t: TestContext) {
  const card = { lost: false, reads: 0, contexts: 0, lostContexts: new Set<number>(), colours: new Set<unknown>(), onRead() {}, onDraw(_context: number) {} };
  const context = (number: number) => new Proxy<Record<string, unknown>>({
    getProgramParameter: () => true, getShaderParameter: () => true, isContextLost: () => card.lost || card.lostContexts.has(number),
    createTexture: () => ({}), createFramebuffer: () => ({}), FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1,
    getExtension: () => ({ loseContext() {} }), drawArrays: () => card.onDraw(number),
    readPixels: (...a: unknown[]) => { card.reads++; card.onRead(); if (!card.lost) (a[6] as Float32Array).fill(1); },
  }, { get: (obj, key) => obj[String(key)] ?? (() => {}) });
  const flat = new Proxy<Record<string, unknown>>({
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    measureText: () => ({ width: 10 }),
  }, {
    get: (obj, key) => obj[String(key)] ?? (() => {}),
    set: (obj, key, value) => { if (key === 'strokeStyle') card.colours.add(value); obj[String(key)] = value; return true; },
  });
  const { getContext, toBlob } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.getContext = ((kind: string) => {
    if (kind !== 'webgl2') return flat;
    return context(++card.contexts);
  }) as unknown as typeof getContext;
  HTMLCanvasElement.prototype.toBlob = (done, type) => { setTimeout(() => done(new Blob(['picture'], { type }))); };
  globalThis.createImageBitmap = (async () => ({ width: 32, height: 32, close() {} })) as unknown as typeof createImageBitmap;
  t.after(() => { Object.assign(HTMLCanvasElement.prototype, { getContext, toBlob }); Reflect.deleteProperty(globalThis, 'createImageBitmap'); });
  return card;
}
