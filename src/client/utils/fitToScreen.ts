/** The largest side of a picture in pixels, as in the main preview */
const MAX_PICTURE = 4096;

/**
 * Gives a canvas one pixel for every pixel of the screen it covers, so its picture is as sharp as the main preview.
 * A new size empties the canvas: call this right before drawing.
 */
export function fitToScreen(canvas: HTMLCanvasElement, { w, h }: { w: number; h: number }): void {
  const ratio = Math.min(window.devicePixelRatio || 1, MAX_PICTURE / w, MAX_PICTURE / h);
  const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio));
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
}
