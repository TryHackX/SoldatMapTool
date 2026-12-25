/** Reads a picture from a file, or from what was pasted or dropped. */
export function openPicture(file: Blob): Promise<HTMLImageElement> {
  const address = URL.createObjectURL(file), image = new Image();
  return new Promise<HTMLImageElement>((done, failed) => {
    image.onload = () => (image.naturalWidth && image.naturalHeight ? done(image) : failed(new Error('Empty picture')));
    image.onerror = () => failed(new Error('No picture'));
    image.src = address;
  }).finally(() => URL.revokeObjectURL(address));
}

/** The first picture among pasted or dropped files */
export const pictureAmong = (files: Iterable<File>): File | undefined => [...files].find(({ type }) => type.startsWith('image/'));

/**
 * A copy of a picture in another size, on a canvas whose pixels are read. A browser that shrinks to less than half at once looks
 * only at some of the pixels and loses thin lines, so it goes there in halves.
 */
export function resized(picture: CanvasImageSource, width: number, height: number, toWidth: number, toHeight: number): CanvasRenderingContext2D | null {
  let from = picture, w = width, h = height;
  for (;;) {
    w = Math.max(toWidth, Math.ceil(w / 2));
    h = Math.max(toHeight, Math.ceil(h / 2));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(from, 0, 0, w, h);
    if (w === toWidth && h === toHeight) return ctx;
    from = canvas;
  }
}

/** Asks for a picture from the disk. */
export function choosePicture(chosen: (file: File) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = () => { if (input.files?.[0]) chosen(input.files[0]); };
  input.click();
}
