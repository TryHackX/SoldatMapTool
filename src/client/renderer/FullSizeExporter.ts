import { categoryFolder, folderName } from '@shared/folderNames';
import type { PmsMapData } from '@shared/pmsParser';
import { screenshotFrame, type IfExists, type ScreenshotFolderCheck } from '@shared/screenshots';
import { speaker, t } from '../i18n';
import type { CopiedPicture } from '../utils/copyPicture';
import { loadSoldatObjectSprites } from './assetLoader';
import { mapAssetSource, thumbnailUrl } from './mapAssetSource';
import { renderMapOverlays } from './OverlayRenderer';
import { SoldatWebGLRenderer } from './SoldatWebGLRenderer';
import { anyOverlay, DEFAULT_RENDER_LAYERS, FullSizeExportSettings } from './types';

export interface ExportResultInfo {
  fileName: string;
  width: number;
  height: number;
  sizeBytes: number;
  outputPath: string;
  downloadUrl?: string;
  skipped?: boolean;
}

export interface ExportMapContext {
  prefix: string;
  modeGroupId: string;
  modeGroupName: string;
  signal?: AbortSignal;
  /** The pictures of a batch are drawn in one graphics context, kept here and thrown away by the batch */
  card?: { renderer?: SoldatWebGLRenderer };
}

export const SINGLE_PASS_LIMIT = 4096;
const TILE_SIZE = 2048;
/** Of a JPG or WEBP picture, 1 to 100 */
const PICTURE_QUALITY = 92;

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error(t('could_not_write_the_picture_to_a_file')));
        else resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

export function resolveScreenshotSubfolder(
  settings: Pick<FullSizeExportSettings, 'subfolderMode'>,
  map: Pick<ExportMapContext, 'prefix' | 'modeGroupId' | 'modeGroupName'>
): string | undefined {
  const { language } = speaker();
  if (settings.subfolderMode === 'prefix' && map.prefix) {
    if (map.prefix === '__none__') return folderName('no_prefix', language);
    return map.prefix.replace(/_+$/, '') || folderName('other_prefix', language);
  }
  if (settings.subfolderMode === 'mode' && map.modeGroupId) {
    return categoryFolder({ id: map.modeGroupId, name: map.modeGroupName }, language);
  }
  return undefined;
}

export function buildScreenshotFileName(mapBaseName: string, settings: Pick<FullSizeExportSettings, 'scale' | 'width' | 'format'>): string {
  const scaleTag = settings.width ? `${settings.width}px` : `${Math.round(settings.scale * 100)}pct`;
  const ext = settings.format === 'jpeg' ? 'jpg' : settings.format;
  return `${mapBaseName}_${scaleTag}.${ext}`;
}

/** Asks once for a whole batch which of its pictures exist, and how much room there is for the others. */
export async function checkScreenshotFolder(
  files: Array<{ fileName: string; subfolder?: string }>,
  customFolder: string | undefined
): Promise<ScreenshotFolderCheck> {
  const resp = await fetch('/api/screenshots/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files, customFolder }),
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok || !Array.isArray(data?.existing)) {
    throw new Error(data?.error || t('could_not_look_into_the_folder', { status: resp.status }));
  }
  return data;
}

/** Puts a finished picture or film into the folder for screenshots. */
export async function saveToScreenshots(
  file: Blob,
  { fileName, subfolder, customFolder, ifExists, signal }: {
    fileName: string; subfolder?: string; customFolder?: string; ifExists: IfExists; signal?: AbortSignal;
  }
): Promise<Omit<ExportResultInfo, 'width' | 'height'>> {
  const q = new URLSearchParams({ fileName, ifExists });
  if (subfolder) q.set('subfolder', subfolder);
  if (customFolder) q.set('customFolder', customFolder);
  const resp = await fetch(`/api/screenshots/save-direct?${q.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type.split(';')[0] },
    body: file,
    signal,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(
      data.error || t('could_not_save_the_screenshot_to_disk', { status: resp.status })
    );
  }
  return data;
}

type PictureLook = Pick<FullSizeExportSettings, 'layers' | 'format' | 'outlineColor' | 'includeWatermark'>;

/** A map without its background can be laid over anything, in a file format that knows see-through places */
export const hasClearBackground = ({ layers, format }: Pick<PictureLook, 'layers' | 'format'>): boolean =>
  !layers.showBackground && format !== 'jpeg';

/** Puts a map on the graphics card. Without a `card` in the context the caller destroys the renderer. */
async function prepare(map: PmsMapData, settings: PictureLook, { card, signal }: Pick<ExportMapContext, 'card' | 'signal'>) {
  if (card?.renderer?.isContextLost()) {
    card.renderer.destroy(true);
    card.renderer = undefined;
  }
  const glRenderer = card?.renderer ??
    new SoldatWebGLRenderer(document.createElement('canvas'), { transparentCanvas: hasClearBackground(settings), antialias: true });
  if (card) card.renderer = glRenderer;
  try {
    const sprites = anyOverlay(settings.layers) ? await loadSoldatObjectSprites() : null;
    if (!(await glRenderer.loadMap(map, { preferClassicBmp: settings.layers.preferClassicBmp }))) {
      throw new Error(t('could_not_load_the_map_onto_the_graphics'));
    }
    if (signal?.aborted) {
      throw new DOMException(t('export_cancelled'), 'AbortError');
    }
    return {
      glRenderer,
      sprites,
      // Asked after a picture was encoded too: a browser may report a lost context only after the running work has ended
      requireContext: () => {
        if (glRenderer.isContextLost()) {
          throw new Error(t('the_graphics_card_stopped_while'));
        }
      },
    };
  } catch (err) {
    if (!card) glRenderer.destroy(true);
    throw err;
  }
}

/** Draws a picture of at most SINGLE_PASS_LIMIT pixels a side in one piece. */
function drawWhole(
  { glRenderer, sprites, requireContext }: Awaited<ReturnType<typeof prepare>>,
  map: PmsMapData,
  mapBaseName: string,
  { world, width, height }: Pick<ReturnType<typeof screenshotFrame>, 'world' | 'width' | 'height'>,
  settings: PictureLook
): HTMLCanvasElement {
  const glCanvas = glRenderer.getCanvas();
  glCanvas.width = width;
  glCanvas.height = height;
  glRenderer.render(world, settings.layers);
  requireContext();
  if (!anyOverlay(settings.layers) && !settings.includeWatermark) return glCanvas;

  const compCanvas = document.createElement('canvas');
  compCanvas.width = width;
  compCanvas.height = height;
  const ctx = compCanvas.getContext('2d')!;
  ctx.drawImage(glCanvas, 0, 0);

  if (anyOverlay(settings.layers)) {
    const ovCanvas = document.createElement('canvas');
    ovCanvas.width = width;
    ovCanvas.height = height;
    const ovCtx = ovCanvas.getContext('2d')!;
    renderMapOverlays(ovCtx, width, height, map, {
      bounds: world,
      layers: settings.layers,
      sprites,
      fixedWorldScale: true,
      outlineColor: settings.outlineColor,
    });
    ctx.drawImage(ovCanvas, 0, 0);
  }

  if (settings.includeWatermark) {
    drawMapWatermark(ctx, width, height, mapBaseName, map.mapName);
  }
  return compCanvas;
}

/** The picture these settings give, for the clipboard: drawn anew and smaller when it has more than SINGLE_PASS_LIMIT pixels a side. */
export async function drawPictureToCopy(map: PmsMapData, mapBaseName: string, settings: FullSizeExportSettings): Promise<CopiedPicture> {
  const bounds = settings.boundsMode === 'full' ? map.fullBounds : map.polyBounds;
  let frame = screenshotFrame(bounds, settings.paddingPx, settings.scale, settings.width);
  const smaller = Math.max(frame.width, frame.height) > SINGLE_PASS_LIMIT;
  if (smaller) frame = screenshotFrame(bounds, settings.paddingPx, SINGLE_PASS_LIMIT / Math.max(frame.worldWidth, frame.worldHeight));
  const easel = await prepare(map, settings, {});
  try {
    const picture = await canvasToBlob(drawWhole(easel, map, mapBaseName, frame, settings), 'image/png');
    easel.requireContext();
    return { picture, width: frame.width, height: frame.height, smaller };
  } finally {
    easel.glRenderer.destroy(true);
  }
}

/** The whole map on a clear ground, to lie over another one, and the part of the world it shows. A map unit is a pixel as long as the picture may be that large. */
export async function drawClearPicture(map: PmsMapData, layers: PictureLook['layers']) {
  const { left, right, top, bottom } = map.fullBounds, look: PictureLook = { layers: { ...layers, showBackground: false }, format: 'webp', includeWatermark: false };
  const frame = screenshotFrame(map.fullBounds, 0, Math.min(1, SINGLE_PASS_LIMIT / (Math.max(right - left, bottom - top) + 2)));
  const easel = await prepare(map, look, {});
  try {
    const picture = await canvasToBlob(drawWhole(easel, map, '', frame, look), 'image/webp', 0.8);
    easel.requireContext();
    return { picture, world: frame.world };
  } finally {
    easel.glRenderer.destroy(true);
  }
}

/**
 * Generates a 100% (or custom-scaled) Full-Size Screenshot of an entire Soldat map.
 * Automatically uses single-pass WebGL2 rendering for standard maps and seamless
 * tiled GPU + server Sharp stitching for massive maps (e.g. 12000x8000 px).
 */
export async function generateFullSizeScreenshot(
  map: PmsMapData,
  mapBaseName: string,
  settings: FullSizeExportSettings,
  context: ExportMapContext,
  onProgress?: (progress0to1: number, statusText: string) => void
): Promise<ExportResultInfo> {
  if (context.signal?.aborted) {
    throw new DOMException(t('export_cancelled'), 'AbortError');
  }

  const srcBounds = settings.boundsMode === 'full' ? map.fullBounds : map.polyBounds;
  const { world, worldWidth, worldHeight, width: outWidth, height: outHeight } =
    screenshotFrame(srcBounds, settings.paddingPx, settings.scale, settings.width);

  const fileName = buildScreenshotFileName(mapBaseName, settings);
  const subfolder = resolveScreenshotSubfolder(settings, context);
  const customFolder = settings.customFolder?.trim() || undefined;

  onProgress?.(0.05, t('loading_textures_and_sceneries_of_map', { map: mapBaseName }));

  let tileSessionId: string | null = null;
  const easel = await prepare(map, settings, context);
  const { glRenderer, sprites, requireContext } = easel;
  const glCanvas = glRenderer.getCanvas();
  try {
    // Case A: Single-pass GPU export (up to 4096 x 4096)
    if (outWidth <= SINGLE_PASS_LIMIT && outHeight <= SINGLE_PASS_LIMIT) {
      onProgress?.(0.45, t('drawing_the_whole_map_w_h_px', { w: outWidth, h: outHeight }));

      const finalCanvas = drawWhole(easel, map, mapBaseName, { world, width: outWidth, height: outHeight }, settings);

      onProgress?.(0.8, t('writing_the_picture_to_a_file'));
      const mime =
        settings.format === 'jpeg'
          ? 'image/jpeg'
          : settings.format === 'webp'
          ? 'image/webp'
          : 'image/png';
      const blob = await canvasToBlob(finalCanvas, mime, PICTURE_QUALITY / 100);
      requireContext();

      const saved = await saveToScreenshots(blob, { fileName, subfolder, customFolder, ifExists: settings.ifExists, signal: context.signal });
      return { ...saved, width: outWidth, height: outHeight };
    }

    // Case B: Huge Map (> 4096px) -> Seamless Tiled GPU Rendering + Server Sharp Stitcher.
    const cols = Math.ceil(outWidth / TILE_SIZE);
    const rows = Math.ceil(outHeight / TILE_SIZE);
    const totalTiles = cols * rows;

    onProgress?.(
      0.1,
      t('drawing_a_large_map_in_tiles_w_h_px', {
        w: outWidth,
        h: outHeight,
        tiles: totalTiles,
      })
    );

    const startRes = await fetch('/api/screenshots/tile-session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mapName: mapBaseName,
        width: outWidth,
        height: outHeight,
        format: settings.format,
        quality: PICTURE_QUALITY,
        subfolder,
        customFolder,
      }),
      signal: context.signal,
    });
    const startData = await startRes.json().catch(() => ({}));
    if (!startRes.ok) {
      throw new Error(startData.error || t('could_not_start_drawing_the_picture'));
    }
    const sessionId: string = startData.sessionId;
    tileSessionId = sessionId;

    const compCanvas = document.createElement('canvas');
    const ovCanvas = document.createElement('canvas');
    let tileIdx = 0;

    for (let ry = 0; ry < rows; ry++) {
      for (let cx = 0; cx < cols; cx++) {
        if (context.signal?.aborted) {
          throw new DOMException(t('export_cancelled'), 'AbortError');
        }

        const pxLeft = cx * TILE_SIZE;
        const pxTop = ry * TILE_SIZE;
        const tileW = Math.min(TILE_SIZE, outWidth - pxLeft);
        const tileH = Math.min(TILE_SIZE, outHeight - pxTop);

        const tileWorldLeft = world.left + (pxLeft / outWidth) * worldWidth;
        const tileWorldRight = world.left + ((pxLeft + tileW) / outWidth) * worldWidth;
        const tileWorldTop = world.top + (pxTop / outHeight) * worldHeight;
        const tileWorldBottom = world.top + ((pxTop + tileH) / outHeight) * worldHeight;

        glCanvas.width = tileW;
        glCanvas.height = tileH;
        glRenderer.render(
          {
            left: tileWorldLeft,
            right: tileWorldRight,
            top: tileWorldTop,
            bottom: tileWorldBottom,
          },
          settings.layers
        );
        requireContext();

        let tileTargetCanvas = glCanvas;
        // The name label sits in the bottom-right corner of the whole image and can span several tiles (the last
        // column can be only a few pixels wide), so every tile near that corner draws its part of it
        const watermarkTile = settings.includeWatermark && outWidth >= 260 && outHeight >= 60 &&
          pxLeft + tileW > outWidth - WATERMARK_REACH_PX && pxTop + tileH > outHeight - 60;

        if (anyOverlay(settings.layers) || watermarkTile) {
          compCanvas.width = tileW;
          compCanvas.height = tileH;
          const ctx = compCanvas.getContext('2d')!;
          ctx.drawImage(glCanvas, 0, 0);

          if (anyOverlay(settings.layers)) {
            ovCanvas.width = tileW;
            ovCanvas.height = tileH;
            const ovCtx = ovCanvas.getContext('2d')!;
            renderMapOverlays(ovCtx, tileW, tileH, map, {
              bounds: {
                left: tileWorldLeft,
                right: tileWorldRight,
                top: tileWorldTop,
                bottom: tileWorldBottom,
              },
              layers: settings.layers,
              sprites,
              fixedWorldScale: true,
              outlineColor: settings.outlineColor,
            });
            ctx.drawImage(ovCanvas, 0, 0);
          }

          if (watermarkTile) {
            ctx.save();
            ctx.translate(-pxLeft, -pxTop);
            drawMapWatermark(ctx, outWidth, outHeight, mapBaseName, map.mapName);
            ctx.restore();
          }

          tileTargetCanvas = compCanvas;
        }

        const tileBlob = await canvasToBlob(tileTargetCanvas, 'image/png');
        requireContext();
        const tileRes = await fetch(
          `/api/screenshots/tile-session/${encodeURIComponent(sessionId)}/tile?left=${pxLeft}&top=${pxTop}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'image/png' },
            body: tileBlob,
            signal: context.signal,
          }
        );
        if (!tileRes.ok) {
          throw new Error(t('could_not_save_tile_x_y', { x: cx, y: ry }));
        }

        tileIdx++;
        onProgress?.(
          0.12 + 0.76 * (tileIdx / totalTiles),
          t('drawing_tile_total_w_h_px', {
            n: tileIdx,
            total: totalTiles,
            w: outWidth,
            h: outHeight,
          })
        );
      }
    }

    onProgress?.(0.92, t('assembling_the_full_size_image_on_disk'));
    const finRes = await fetch(
      `/api/screenshots/tile-session/${encodeURIComponent(sessionId)}/finalize`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, subfolder, customFolder, ifExists: settings.ifExists }),
        signal: context.signal,
      }
    );
    tileSessionId = null; // finalize always consumes the session on the server
    if (!finRes.ok) {
      const errJson = await finRes.json().catch(() => ({}));
      throw new Error(errJson.error || t('could_not_put_the_full_size_picture'));
    }
    return { ...(await finRes.json()), width: outWidth, height: outHeight };
  } finally {
    if (!context.card) glRenderer.destroy(true);
    if (tileSessionId) {
      // Aborted or failed tiled export: drop the temporary tiles on the server right away
      fetch(`/api/screenshots/tile-session/${encodeURIComponent(tileSessionId)}`, { method: 'DELETE' }).catch(
        () => {}
      );
    }
  }
}

/** The part of the world a small picture of this shape needs to show the whole terrain of a map */
export function wholeMap({ polyBounds: pb }: Pick<PmsMapData, 'polyBounds'>, aspect: number) {
  const padX = Math.max(32, pb.width * 0.04), padY = Math.max(32, pb.height * 0.04);
  const width = Math.max(16, pb.right - pb.left + 2 * padX), height = Math.max(16, pb.bottom - pb.top + 2 * padY);
  const wide = Math.max(width, height * aspect), high = wide / aspect;
  const x = (pb.left + pb.right) / 2, y = (pb.top + pb.bottom) / 2;
  return { left: x - wide / 2, right: x + wide / 2, top: y - high / 2, bottom: y + high / 2 };
}

let sharedThumbRenderer: SoldatWebGLRenderer | null = null;

/** Draws a small picture of the whole map, 320x192. All of them share one renderer, so only one may be drawn at a time (useMapThumbnail.ts). */
export async function drawThumbnail(map: PmsMapData): Promise<Blob | null> {
  if (!sharedThumbRenderer || sharedThumbRenderer.isContextLost()) {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 192;
    sharedThumbRenderer = new SoldatWebGLRenderer(c, { textureCacheBudgetMB: 48 });
  }
  const canvas = sharedThumbRenderer.getCanvas();
  canvas.width = 320;
  canvas.height = 192;

  if (!(await sharedThumbRenderer.loadMap(map))) return null;

  sharedThumbRenderer.render(wholeMap(map, 320 / 192), DEFAULT_RENDER_LAYERS);

  const blob = await canvasToBlob(canvas, 'image/webp', 0.82);
  // An empty thumbnail would be stored and never drawn again; the next call starts with a new context
  return sharedThumbRenderer.isContextLost() ? null : blob;
}

/**
 * Draws the thumbnail of a map and stores it on the server. Returns the server address, or a blob address when saving
 * failed, which the caller must revoke.
 */
export async function generateAndCacheThumbnail(
  map: PmsMapData,
  crc32: number,
  // The library map: game-folder thumbnails are stored under a key that includes the artwork this map resolves to
  mapId?: string
): Promise<string | null> {
  try {
    const blob = await drawThumbnail(map);
    if (!blob) return null;
    const source=mapAssetSource(map),url=source?thumbnailUrl(crc32,source.mapId,source.key):thumbnailUrl(crc32,mapId);
    const saveRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'image/webp' },
      body: blob,
    });
    if (saveRes.ok) {
      return url;
    }
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/** How far from the right edge the name label can reach in a tiled export (a long name and title, 13 px font) */
const WATERMARK_REACH_PX = 1024;

function drawMapWatermark(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mapBaseName: string,
  mapTitle: string
): void {
  ctx.save();
  const titlePart = mapTitle && mapTitle.toLowerCase() !== mapBaseName.toLowerCase()
    ? `${mapBaseName}  •  ${mapTitle}`
    : mapBaseName;
  const text = `${titlePart}  (${width} × ${height} px)`;
  ctx.font = '600 13px "Inter", sans-serif';
  const tw = ctx.measureText(text).width + 24;
  const th = 28;
  const x = width - tw - 16;
  const y = height - th - 16;

  ctx.fillStyle = 'rgba(9, 9, 11, 0.78)';
  ctx.beginPath();
  ctx.roundRect(x, y, tw, th, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#f4f4f5';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 12, y + th / 2 + 0.5);
  ctx.restore();
}
