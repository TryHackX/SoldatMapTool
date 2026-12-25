import { computePropCorners, type PmsMapData } from '@shared/pmsParser';
import { sceneryPictureAtHand, type ProcessedImageAsset } from './assetLoader';
import { mapAssetSource } from './mapAssetSource';

// A scenery counts as visible at a point when its pixel there (times the prop's alpha) reaches this opacity:
// below ~16% a fog or cloud is barely visible and should not hide what is behind it from a click
export const SEE_THROUGH_ALPHA = 40;

/**
 * Opacity (0-255) of a prop's image at a world point: the point is mapped into the image through the prop's quad
 * (corner 0 = image top-left, 1 = top-right, 3 = bottom-left) and the most opaque pixel within ~3 screen pixels
 * counts, so thin lines stay clickable.
 */
export function propImageAlphaAt(outline: ArrayLike<number>, x: number, y: number, img: ProcessedImageAsset, zoom: number): number {
  const ex = outline[2] - outline[0];
  const ey = outline[3] - outline[1];
  const fx = outline[6] - outline[0];
  const fy = outline[7] - outline[1];
  const det = ex * fy - ey * fx;
  if (Math.abs(det) < 1e-9) return 255;
  const dx = x - outline[0];
  const dy = y - outline[1];
  const u = (dx * fy - dy * fx) / det;
  const v = (ex * dy - ey * dx) / det;
  const reach = 3 / Math.max(0.02, zoom);
  const du = reach / Math.max(1e-6, Math.hypot(ex, ey));
  const dv = reach / Math.max(1e-6, Math.hypot(fx, fy));
  let best = 0;
  for (const ou of [-du, 0, du]) {
    for (const ov of [-dv, 0, dv]) {
      const su = Math.min(1, Math.max(0, u + ou));
      const sv = Math.min(1, Math.max(0, v + ov));
      const px = Math.min(img.width - 1, Math.floor(su * img.width));
      const py = Math.min(img.height - 1, Math.floor(sv * img.height));
      const a = img.premultipliedData[(py * img.width + px) * 4 + 3];
      if (a > best) best = a;
    }
  }
  return best;
}

/** Whether the picture of this scenery is empty at the point. A picture that is not in memory yet counts as filled. */
export function isSceneryEmptyAt(map: PmsMapData, index: number, x: number, y: number, zoom: number, preferClassicBmp: boolean): boolean {
  const prop = map.props[index], name = map.scenery[prop?.style - 1]?.filename;
  const picture = name && sceneryPictureAtHand(name, preferClassicBmp, mapAssetSource(map));
  if (!picture) return false;
  const outline = computePropCorners(prop.x, prop.y, prop.width, prop.height, prop.scaleX, prop.scaleY, prop.rotation);
  return (propImageAlphaAt(outline, x, y, picture, zoom) * prop.alpha) / 255 < SEE_THROUGH_ALPHA;
}
