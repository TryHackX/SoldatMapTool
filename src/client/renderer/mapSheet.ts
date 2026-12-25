import type { MapCompactEntry } from '@shared/apiTypes';
import type { PmsMapData } from '@shared/pmsParser';
import { t } from '../i18n';
import { SINGLE_PASS_LIMIT, wholeMap } from './FullSizeExporter';
import { SoldatWebGLRenderer } from './SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS } from './types';

export const MOST_ON_SHEET = 100;

const GAP = 12;
const CAPTION = 34;
/** Width to height of the picture of one map, as in the list of maps */
const ASPECT = 5 / 3;
const LARGEST_PICTURE = 640;

/** Where the pictures of so many maps stand: as many columns as rows or one more, never wider than a picture that can be copied whole */
export function sheetLayout(count: number) {
  const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns);
  const w = Math.min(LARGEST_PICTURE, Math.floor((SINGLE_PASS_LIMIT - GAP) / columns) - GAP), h = Math.round(w / ASPECT);
  return {
    columns, rows, w, h,
    width: GAP + columns * (w + GAP),
    height: GAP + rows * (h + CAPTION + GAP),
    at: (i: number) => ({ x: GAP + (i % columns) * (w + GAP), y: GAP + Math.floor(i / columns) * (h + CAPTION + GAP) }),
  };
}

/** The text, cut off with three dots where the space ends */
function fitted(ctx: CanvasRenderingContext2D, text: string, room: number): string {
  if (ctx.measureText(text).width <= room) return text;
  let length = text.length - 1;
  while (length > 1 && ctx.measureText(text.slice(0, length) + '…').width > room) length--;
  return text.slice(0, length) + '…';
}

/** Draws the maps one after another into one picture with their names. A map that cannot be drawn leaves its place empty and is named in `failed`. */
export async function drawMapSheet(
  maps: ReadonlyArray<Pick<MapCompactEntry, 'id' | 'baseName'>>,
  { load, note, signal, onMap }: {
    load: (id: string) => Promise<PmsMapData>;
    /** What stands on the right below a map, for example its stars */
    note?: (index: number) => string;
    signal: AbortSignal;
    onMap?: (index: number) => void;
  }
): Promise<{ canvas: HTMLCanvasElement; failed: string[] }> {
  const sheet = sheetLayout(maps.length), failed: string[] = [];
  const canvas = document.createElement('canvas');
  canvas.width = sheet.width;
  canvas.height = sheet.height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#18181b';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.textBaseline = 'middle';

  let renderer: SoldatWebGLRenderer | undefined;
  try {
    for (const [i, { id, baseName }] of maps.entries()) {
      onMap?.(i);
      const { x, y } = sheet.at(i);
      try {
        const map = await load(id);
        if (!renderer || renderer.isContextLost()) {
          renderer?.destroy(true);
          renderer = new SoldatWebGLRenderer(document.createElement('canvas'), { textureCacheBudgetMB: 48 });
        }
        const picture = renderer.getCanvas();
        picture.width = sheet.w;
        picture.height = sheet.h;
        const loaded = await renderer.loadMap(map);
        if (loaded) renderer.render(wholeMap(map, sheet.w / sheet.h), DEFAULT_RENDER_LAYERS);
        if (!loaded || renderer.isContextLost()) throw new Error(t('Could not load the map onto the GPU (WebGL2 context lost).'));
        ctx.drawImage(picture, x, y);
      } catch (err) {
        console.warn(`Could not draw map ${baseName} for the sheet:`, err);
        failed.push(baseName);
      }
      if (signal.aborted) throw new DOMException(t('Export cancelled.'), 'AbortError');

      const line = y + sheet.h + CAPTION / 2, right = note?.(i) ?? '';
      ctx.font = '600 18px "Inter", sans-serif';
      const taken = right ? ctx.measureText(right).width + GAP : 0;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#f4f4f5';
      ctx.fillText(fitted(ctx, baseName, sheet.w - taken), x, line);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#fcd34d';
      if (right) ctx.fillText(right, x + sheet.w, line);
    }
  } finally {
    renderer?.destroy(true);
  }
  return { canvas, failed };
}
