import { MAX_TRACE_DIM, traceWithin, type ImageTraceMode, type ImageTraceResult } from '@shared/imageTracer';
import { createPolygonFromPoints, polygonSignedArea2 } from '@shared/pmsCompiler';
import type { PmsPolygon, PmsVertex } from '@shared/pmsParser';
import type { RgbaColor } from '@shared/soldatConstants';
import { resized } from '../utils/pictureFile';

type Point = { x: number; y: number };

/** A picture that becomes polygons, with a copy small enough to be traced */
export interface PictureSource {
  name: string;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  traceRgba: Uint8ClampedArray;
  traceWidth: number;
  traceHeight: number;
}

export interface TraceSettings {
  mode: ImageTraceMode;
  threshold: number;
  /** How far the outline may stray from the picture, in pixels */
  coarseness: number;
  smoothPasses: number;
  minIslandPixels: number;
  /** Polygons at most */
  most: number;
  pictureColors: boolean;
  color: RgbaColor;
  polyType: number;
}

export const DEFAULT_TRACE: TraceSettings = {
  mode: 'alpha', threshold: 96, coarseness: 1.6, smoothPasses: 1, minIslandPixels: 12, most: 800, pictureColors: true,
  color: { r: 220, g: 226, b: 234, a: 255 }, polyType: 0,
};

/** Where the picture lies on the map: its middle and its size in map units */
export interface PicturePlace { x: number; y: number; width: number; height: number }

/** `set`: it was put down and no longer follows the pointer */
export interface PlacedPicture extends PicturePlace { source: PictureSource; set: boolean }

/** The corner held, as signs from the middle; null holds the whole */
export interface PlaceDrag<T extends PicturePlace> { start: T; fromX: number; fromY: number; corner: [number, number] | null }
export type PictureDrag = PlaceDrag<PlacedPicture> & { kind: 'picture' };

export const PICTURE_CORNERS: ReadonlyArray<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const MIN_SIZE = 8;
/** As near to a corner, in pixels on the screen, a press takes hold of it */
const CORNER_REACH_PX = 10;
/** The trace is made in quarters of a pixel, so that slivers are told from polygons by the size they have on the map */
const FINE = 4;

export function pictureSource(picture: CanvasImageSource, width: number, height: number, name: string): PictureSource | null {
  if (width <= 0 || height <= 0) return null;
  const scale = Math.min(1, MAX_TRACE_DIM / Math.max(width, height));
  const traceWidth = Math.max(2, Math.round(width * scale)), traceHeight = Math.max(2, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const large = canvas.getContext('2d'), small = resized(picture, width, height, traceWidth, traceHeight);
  large?.drawImage(picture, 0, 0, width, height);
  return large && small && { name, canvas, width, height, traceWidth, traceHeight, traceRgba: small.getImageData(0, 0, traceWidth, traceHeight).data };
}

/** The polygons of a picture around its middle, not on the map yet (see `cornerOnMap`) */
export function tracePicture({ traceRgba, traceWidth, traceHeight }: PictureSource, s: TraceSettings): ImageTraceResult {
  return traceWithin(traceRgba, traceWidth, traceHeight, {
    mode: s.mode, threshold: s.threshold, simplifyEpsilonPx: s.coarseness, smoothPasses: s.smoothPasses, minIslandPixels: s.minIslandPixels,
    worldScale: FINE, sampleImageColors: s.pictureColors, flatColor: s.color,
  }, s.most);
}

/** Where a corner of the trace lies on the map */
export function cornerOnMap({ source, x, y, width, height }: PlacedPicture): (corner: Point) => Point {
  const kx = width / (source.traceWidth * FINE), ky = height / (source.traceHeight * FINE);
  return (corner) => ({ x: x + corner.x * kx, y: y + corner.y * ky });
}

export function polygonsOnMap(traced: readonly PmsPolygon[], picture: PlacedPicture, polyType: number, texture: { w: number; h: number }): PmsPolygon[] {
  const place = cornerOnMap(picture);
  return traced.flatMap((polygon) => {
    const points = polygon.vertices.map(place) as [Point, Point, Point];
    if (Math.abs(polygonSignedArea2(...points)) < 1) return [];
    const made = createPolygonFromPoints(points, { polyType, texWidth: texture.w, texHeight: texture.h });
    return [{ ...made, vertices: made.vertices.map((vertex, i) => ({ ...vertex, color: polygon.vertices[i].color })) as [PmsVertex, PmsVertex, PmsVertex] }];
  });
}

/** What a press on the map takes hold of; undefined beside the picture, or whatever else has such a place */
export function grabPlace<T extends PicturePlace>(picture: T, x: number, y: number, zoom: number): PlaceDrag<T> | undefined {
  const corner = PICTURE_CORNERS.find(([cx, cy]) =>
    Math.max(Math.abs(x - picture.x - cx * picture.width / 2), Math.abs(y - picture.y - cy * picture.height / 2)) * zoom <= CORNER_REACH_PX);
  const inside = Math.abs(x - picture.x) <= picture.width / 2 && Math.abs(y - picture.y) <= picture.height / 2;
  return corner || inside ? { start: picture, fromX: x, fromY: y, corner: corner ?? null } : undefined;
}

/** The place while it is dragged. A corner moves against the opposite one, which stays; the proportions stay unless it is `free`. */
export function dragPlace<T extends PicturePlace>({ start, fromX, fromY, corner }: PlaceDrag<T>, x: number, y: number, free: boolean): T {
  if (!corner) return { ...start, x: start.x + x - fromX, y: start.y + y - fromY };
  const [cx, cy] = corner;
  let width = Math.max(MIN_SIZE, start.width + cx * (x - fromX)), height = Math.max(MIN_SIZE, start.height + cy * (y - fromY));
  if (!free) {
    // The side that is pulled farther counts, outwards as inwards. One pulled out and one in take from each other
    const a = width / start.width - 1, b = height / start.height - 1, farther = Math.abs(a) > Math.abs(b) ? a : b;
    const k = Math.max(1 + (a * b > 0 ? farther : a + b), MIN_SIZE / Math.min(start.width, start.height));
    width = start.width * k;
    height = start.height * k;
  }
  return { ...start, width, height, x: start.x + cx * (width - start.width) / 2, y: start.y + cy * (height - start.height) / 2 };
}

export function resizePicture(picture: PlacedPicture, factor: number): PlacedPicture {
  const k = Math.max(factor, MIN_SIZE / Math.min(picture.width, picture.height));
  return { ...picture, width: picture.width * k, height: picture.height * k };
}
