import type { PmsBounds } from './pmsParser';

export type ScreenshotFormat = 'png' | 'jpeg' | 'webp';

/** What becomes of a new picture when its name is taken: it replaces the old one, is left out, or gets the next free number */
export type IfExists = 'replace' | 'skip' | 'number';

/** The longest side of a picture in pixels. WebP files cannot hold more. */
export const screenshotSideLimit = (format: ScreenshotFormat): number => (format === 'webp' ? 16383 : 65000);

/** Bytes per pixel, measured on pictures of maps at 100 % */
const BYTES_PER_PIXEL: Record<ScreenshotFormat, number> = { png: 0.75, jpeg: 0.15, webp: 0.12 };

/** What is in the output folder already, asked before a batch starts */
export interface ScreenshotFolderCheck {
  folder: string;
  /** The places in the asked list of the pictures that are there */
  existing: number[];
  freeBytes: number | null;
}

/** The part of the world a picture shows, on whole units, and the size of that picture in pixels. With a `pictureWidth` the scale follows from it. */
export function screenshotFrame(bounds: Pick<PmsBounds, 'left' | 'right' | 'top' | 'bottom'>, paddingPx: number, givenScale: number, pictureWidth?: number) {
  const pad = Math.max(0, paddingPx);
  const left = Math.floor(bounds.left - pad), right = Math.ceil(bounds.right + pad);
  const top = Math.floor(bounds.top - pad), bottom = Math.ceil(bounds.bottom + pad);
  const worldWidth = Math.max(16, right - left), worldHeight = Math.max(16, bottom - top);
  const scale = pictureWidth ? pictureWidth / worldWidth : givenScale;
  return {
    world: { left, right, top, bottom },
    worldWidth,
    worldHeight,
    width: Math.max(16, Math.round(worldWidth * scale)),
    height: Math.max(16, Math.round(worldHeight * scale)),
  };
}

export interface PictureSettings {
  scale: number;
  /** The width of the picture in pixels, whatever the size of the map; it goes before `scale` */
  width?: number;
  boundsMode: 'poly' | 'full';
  paddingPx: number;
  format: ScreenshotFormat;
}

/** Size and weight of the picture of a map before it is drawn. `fits` is false when the file format allows no such size. */
export function plannedPicture(map: { polyBounds: PmsBounds; fullBounds: PmsBounds }, settings: PictureSettings) {
  const bounds = settings.boundsMode === 'full' ? map.fullBounds : map.polyBounds;
  const { width, height } = screenshotFrame(bounds, settings.paddingPx, settings.scale, settings.width);
  const limit = screenshotSideLimit(settings.format);
  return { width, height, limit, fits: width <= limit && height <= limit, bytes: width * height * BYTES_PER_PIXEL[settings.format] };
}
