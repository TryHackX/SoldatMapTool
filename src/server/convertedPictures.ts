import fs from 'node:fs';
import sharp from 'sharp';
import { decodeBmpToRgba, isBufferBmpMagic } from './bmpDecoder';

/** Pictures that were converted for the page, the latest ones up to a number of bytes. Requests for a picture that is
 *  being converted wait for it. */
export class ConvertedPictures {
  private readonly kept = new Map<string, Buffer>();
  private readonly running = new Map<string, Promise<Buffer>>();
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  async get(key: string, convert: () => Promise<Buffer>): Promise<Buffer> {
    const png = this.kept.get(key);
    if (png) {
      this.kept.delete(key);
      this.kept.set(key, png);
      return png;
    }
    let work = this.running.get(key);
    if (!work) {
      work = convert().then((made) => { this.keep(key, made); return made; }).finally(() => this.running.delete(key));
      this.running.set(key, work);
    }
    return work;
  }

  private keep(key: string, png: Buffer): void {
    if (png.length > this.maxBytes / 4) return;
    this.kept.set(key, png);
    this.bytes += png.length;
    for (const [oldKey, oldPng] of this.kept) {
      if (this.bytes <= this.maxBytes) break;
      this.kept.delete(oldKey);
      this.bytes -= oldPng.length;
    }
  }
}

/** Any picture of the game as PNG. With `colorKey` the green of the game becomes transparent. */
export async function pictureAsPng(file: string, colorKey: boolean): Promise<Buffer> {
  const raw = fs.readFileSync(file);
  let rgba: Buffer, width: number, height: number;
  if (file.toLowerCase().endsWith('.bmp') || isBufferBmpMagic(raw)) {
    ({ rgba, width, height } = decodeBmpToRgba(raw));
  } else {
    const out = await sharp(raw).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    rgba = out.data;
    ({ width, height } = out.info);
  }
  if (colorKey) {
    // Same rule as OpenSoldat Gfx.pas: only fully opaque pure #00FF00 becomes transparent
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] === 0 && rgba[i + 1] === 255 && rgba[i + 2] === 0 && rgba[i + 3] === 255) rgba[i + 3] = 0;
    }
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
