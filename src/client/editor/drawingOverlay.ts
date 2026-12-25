import { createEmptyMap } from '@shared/emptyMap';
import type { MapOverlay, OverlayPlace } from '@shared/mapOverlay';
import { serializePms, soldatCrc32, type PmsMapData } from '@shared/pmsParser';
import { canvasToBlob, drawClearPicture, SINGLE_PASS_LIMIT } from '../renderer/FullSizeExporter';
import { terrainOutline } from '../renderer/terrainOutline';
import { DEFAULT_RENDER_LAYERS } from '../renderer/types';
import { uint8ToBase64 } from '../utils/binary';
import { resized } from '../utils/pictureFile';
import { withUpdatedBounds } from './EditorDocument';

/** How strong an overlay is at first: a whole map lets what is built under it be seen, lines alone may be stronger */
const DRAWING_OPACITY = 0.5, LINES_OPACITY = 0.8;

const dataAddress = async (picture: Blob) => `data:${picture.type};base64,${uint8ToBase64(new Uint8Array(await picture.arrayBuffer()))}`;

/**
 * A drawing of the Map AI as an overlay, exactly where the drawing has everything, with the outline of its ground.
 * `marks` shows its starts, flags and kits in the picture, for a map that does not get them.
 */
export async function overlayOfDrawing(map: PmsMapData, name: string, marks: boolean): Promise<MapOverlay> {
  const { picture, world: { left, right, top, bottom } } = await drawClearPicture(map, { ...DEFAULT_RENDER_LAYERS, showFlags: marks, showSpawns: marks, showBonuses: marks });
  const home: OverlayPlace = { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top, angle: 0 };
  const outline = [...terrainOutline(map.polygons).values()].flat().map((n, i) => Math.round((n - (i % 2 ? home.y : home.x)) * 100) / 100);
  return { ...home, home, name, picture: await dataAddress(picture), opacity: DRAWING_OPACITY, behind: false, locked: true, snap: true, outline };
}

/** A new map with the sky, the texture and the settings of a drawing, but nothing built. `marks` puts its starts, flags and kits on it. */
export function emptyMapOf(drawing: PmsMapData, marks: boolean): PmsMapData {
  const { mapName: title, texture, bgColorTop, bgColorBtm, startJet, startJetGame, grenadePacks, medikits, weather, steps, spawnpoints } = drawing;
  const map = withUpdatedBounds({
    ...createEmptyMap({ title, texture }), bgColorTop, bgColorBtm, startJet, startJetGame, grenadePacks, medikits, weather, steps, spawnpoints: marks ? spawnpoints : [],
  });
  return { ...map, crc32: soldatCrc32(serializePms(map)) };
}

/** A picture of his own as an overlay at this place, compressed and no larger than an overlay may be. */
export async function overlayOfPicture(picture: HTMLCanvasElement, name: string, home: OverlayPlace): Promise<MapOverlay> {
  const { width, height } = picture, scale = SINGLE_PASS_LIMIT / Math.max(width, height);
  const drawn = scale < 1 ? resized(picture, width, height, Math.round(width * scale), Math.round(height * scale))!.canvas : picture;
  return { ...home, home, name, picture: await dataAddress(await canvasToBlob(drawn, 'image/webp', 0.9)), opacity: LINES_OPACITY, behind: false, locked: false, snap: false };
}
