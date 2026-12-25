/** Where a picture lies: its middle, its size in map units, and how far it is turned, in degrees to the right */
export interface OverlayPlace { x: number; y: number; width: number; height: number; angle: number }

/**
 * A picture over the open map, or behind its ground, to draw after. The editor shows it, a project file and a recovery
 * draft keep it, and a .pms never has it.
 */
export interface MapOverlay extends OverlayPlace {
  name: string;
  /** The compressed picture as a data address */
  picture: string;
  /** Where it was laid first */
  home: OverlayPlace;
  opacity: number;
  behind: boolean;
  /** Clicks go through it to the map */
  locked: boolean;
  /** Corners that are drawn near its lines jump to them */
  snap: boolean;
  /** The outline of the ground on it, x0, y0, x1, y1 one after another, from the middle and in the size of `home`. A drawing of his own has none. */
  outline?: number[];
}

type Point = { x: number; y: number };

const turned = (x: number, y: number, degrees: number): Point => {
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
};

/** A place on the map as seen from the middle of the picture, along its sides */
export const toOverlay = ({ x, y, angle }: OverlayPlace, at: Point): Point => turned(at.x - x, at.y - y, -angle);
/** The place on the map of a point given from the middle of the picture, along its sides */
export function fromOverlay({ x, y, angle }: OverlayPlace, at: Point): Point {
  const { x: dx, y: dy } = turned(at.x, at.y, angle);
  return { x: x + dx, y: y + dy };
}

/** The corners on the map: upper left, upper right, lower left, lower right */
export const overlayCorners = (place: OverlayPlace): Point[] =>
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([kx, ky]) => fromOverlay(place, { x: kx * place.width / 2, y: ky * place.height / 2 }));

/** What has to be in view to see the map with its overlay */
export function withOverlay(box: { left: number; right: number; top: number; bottom: number }, map: { editorOverlay?: MapOverlay; polygons: readonly unknown[] }) {
  if (!map.editorOverlay) return box;
  const corners = overlayCorners(map.editorOverlay), xs = corners.map(({ x }) => x), ys = corners.map(({ y }) => y);
  const seen = map.polygons.length ? box : { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  return { left: Math.min(seen.left, ...xs), right: Math.max(seen.right, ...xs), top: Math.min(seen.top, ...ys), bottom: Math.max(seen.bottom, ...ys) };
}

const MOST_CHARACTERS = 24 * 1024 * 1024;
const MOST_LINES = 50000;
const FARTHEST = 1e6;

function readPlace(value: unknown): OverlayPlace | undefined {
  const { x, y, width, height, angle } = (value ?? {}) as Partial<Record<keyof OverlayPlace, unknown>>;
  const usable = (n: unknown): n is number => typeof n === 'number' && Math.abs(n) <= FARTHEST;
  return usable(x) && usable(y) && usable(width) && usable(height) && usable(angle) && width > 0 && height > 0 ? { x, y, width, height, angle } : undefined;
}

/** The overlay of a stored project. One that cannot be used is left out: the map is worth more than the picture over it. */
export function readMapOverlay(value: unknown): MapOverlay | undefined {
  const raw = value as Partial<Record<keyof MapOverlay, unknown>> | null | undefined, place = readPlace(raw), home = readPlace(raw?.home);
  if (!raw || !place || !home) return;
  const { name, picture, opacity, outline } = raw;
  if (typeof picture !== 'string' || picture.length > MOST_CHARACTERS || !/^data:image\/(webp|png);base64,/.test(picture)) return;
  const lines = Array.isArray(outline) && outline.length % 4 === 0 && outline.length <= 4 * MOST_LINES && outline.every((n) => typeof n === 'number' && Math.abs(n) <= FARTHEST);
  return {
    ...place, home, picture, name: typeof name === 'string' ? name.slice(0, 200) : '',
    opacity: typeof opacity === 'number' ? Math.max(0.05, Math.min(1, opacity)) : 0.5,
    behind: raw.behind === true, locked: raw.locked !== false, snap: raw.snap === true, ...(lines ? { outline: outline as number[] } : {}),
  };
}
