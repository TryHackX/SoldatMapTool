import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { screenshotSideLimit, type IfExists, type ScreenshotFolderCheck } from '../shared/screenshots';
import { t } from './i18n';
import { placeNew, WorkshopError, writeFileAtomic } from './safeFileWriter';

interface TileSession {
  id: string;
  mapName: string;
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'webp';
  quality: number;
  tempDir: string;
  tiles: Array<{ input: string; left: number; top: number }>;
  lastActivity: number;
  finalizing: boolean;
}

const sessions = new Map<string, TileSession>();

// Sessions abandoned by the browser (closed tab, aborted batch) are discarded after this long
const TILE_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export function sanitizeScreenshotSubfolder(rawSubfolder?: string): string {
  if (!rawSubfolder) return '';
  return rawSubfolder
    .replace(/[<>:"|?*\x00-\x1F]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/^[/\\]+|[/\\]+$/g, '')
    .trim();
}

export const screenshotPath = (folder: string, subfolder: string | undefined, fileName: string): string =>
  path.join(folder, sanitizeScreenshotSubfolder(subfolder), fileName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_'));

export interface PublishedScreenshot {
  outputPath: string;
  fileName: string;
  sizeBytes: number;
  skipped?: boolean;
}

/**
 * Moves a finished temporary file to `target`. Whether the name is taken is decided at this moment, so an image that
 * somebody retouched or another export wrote meanwhile is replaced only when that was asked for.
 */
export function publishScreenshot(tempFile: string, target: string, ifExists: IfExists, sizeBytes: number): PublishedScreenshot {
  const published = (outputPath: string) => ({ outputPath, fileName: path.basename(outputPath), sizeBytes });
  try {
    if (ifExists === 'replace') {
      fs.renameSync(tempFile, target);
      return published(target);
    }
    const { dir, name, ext } = path.parse(target);
    for (let n = 1; ; n++) {
      const file = n === 1 ? target : path.join(dir, `${name}-${n}${ext}`);
      if (placeNew(tempFile, file)) return published(file);
      if (ifExists === 'skip') return { ...published(file), sizeBytes: 0, skipped: true };
    }
  } finally {
    fs.rmSync(tempFile, { force: true });
  }
}

/** Which of these pictures are in the folder already, and how much room its disk has. */
export async function checkScreenshotFolder(
  folder: string,
  files: ReadonlyArray<{ fileName: string; subfolder?: string }>
): Promise<ScreenshotFolderCheck> {
  const listed = new Map<string, Set<string>>();
  const existing: number[] = [];
  for (const [i, { fileName, subfolder }] of files.entries()) {
    const target = screenshotPath(folder, subfolder, fileName);
    const dir = path.dirname(target);
    let names = listed.get(dir);
    if (!names) {
      names = new Set((await fs.promises.readdir(dir).catch(() => [])).map((name) => name.toLowerCase()));
      listed.set(dir, names);
    }
    // The list answers for most names at once; whether another case is the same file, only the disk knows
    if (names.has(path.basename(target).toLowerCase()) && fs.existsSync(target)) existing.push(i);
  }
  let disk = folder;
  while (!fs.existsSync(disk) && path.dirname(disk) !== disk) disk = path.dirname(disk);
  const freeBytes = await fs.promises.statfs(disk).then((s) => s.bavail * s.bsize, () => null);
  return { folder, existing, freeBytes };
}

/**
 * Removes temp folders of sessions from a previous server run (they can never be finalized anymore).
 */
export function cleanupOrphanedTileSessions(cacheRoot: string): void {
  try {
    fs.rmSync(path.join(cacheRoot, 'tile-sessions'), { recursive: true, force: true });
  } catch {
    // Ignore
  }
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (!s.finalizing && now - s.lastActivity > TILE_SESSION_TTL_MS) cancelTileSession(s.id);
  }
}

export function createTileSession(params: {
  mapName: string;
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'webp';
  quality?: number;
  cacheRoot: string;
}): string {
  pruneExpiredSessions();
  const width = Math.round(Number(params.width));
  const height = Math.round(Number(params.height));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error(t('The size of the picture is not valid.'));
  }
  const format = params.format === 'jpeg' || params.format === 'webp' ? params.format : 'png';
  const limit = screenshotSideLimit(format);
  if (width > limit || height > limit) {
    throw new Error(
      t('The {width}×{height} px picture is over the limit of {limit} px per side — make the scale smaller.', {
        width,
        height,
        limit,
      })
    );
  }

  const id = crypto.randomUUID();
  const tempDir = path.join(params.cacheRoot, 'tile-sessions', id);
  fs.mkdirSync(tempDir, { recursive: true });

  sessions.set(id, {
    id,
    mapName: params.mapName,
    width,
    height,
    format,
    quality: Math.max(1, Math.min(100, Math.round(params.quality ?? 92))),
    tempDir,
    tiles: [],
    lastActivity: Date.now(),
    finalizing: false,
  });

  return id;
}

function getOpenSession(id: string): TileSession {
  const session = sessions.get(id);
  if (!session || session.finalizing) {
    throw new WorkshopError(t('The drawing in tiles was not found: {id}', {id}), session ? 409 : 404);
  }
  return session;
}

export function addSessionTile(
  sessionId: string,
  left: number,
  top: number,
  pngBuffer: Buffer
): void {
  const session = getOpenSession(sessionId);
  const x = Math.round(left);
  const y = Math.round(top);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= session.width || y >= session.height) {
    throw new Error(t('The place of a tile is not valid.'));
  }
  if (!Buffer.isBuffer(pngBuffer) || pngBuffer.length === 0) {
    throw new Error(t('Empty tile.'));
  }
  const tilePath = path.join(session.tempDir, `tile_${x}_${y}.png`);
  writeFileAtomic(tilePath, pngBuffer, false);
  session.lastActivity = Date.now();
  // A re-sent tile replaces the previous one instead of being composited twice
  session.tiles = session.tiles.filter((tile) => tile.left !== x || tile.top !== y);
  session.tiles.push({ input: tilePath, left: x, top: y });
}

export function cancelTileSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  // Sharp may still have the tiles open on Windows. Its finalizer owns their cleanup.
  if (!session.finalizing) removeTiles(session);
}

function removeTiles(session: TileSession): void {
  try { fs.rmSync(session.tempDir, {recursive:true, force:true}); }
  catch { /* The next startup removes abandoned tile directories. */ }
}

export async function finalizeTileSession(
  sessionId: string,
  outputDir: string,
  customFileName?: string,
  subfolder?: string,
  ifExists: IfExists = 'replace'
): Promise<PublishedScreenshot> {
  const session = getOpenSession(sessionId);
  session.finalizing = true;
  let staged: string | undefined;
  try {
    if (!session.tiles.length) throw new WorkshopError(t('Empty tile.'), 400);
    const ext = session.format === 'jpeg' ? 'jpg' : session.format;
    const base = customFileName || `${session.mapName}_100pct`;
    const target = screenshotPath(outputDir, subfolder, base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });

    let pipeline = sharp({
      create: {
        width: session.width,
        height: session.height,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
      limitInputPixels: false,
      sequentialRead: true,
    }).composite(
      session.tiles.map((t) => ({
        input: t.input,
        left: t.left,
        top: t.top,
      }))
    );

    if (session.format === 'jpeg') {
      pipeline = pipeline.jpeg({ quality: session.quality, mozjpeg: true });
    } else if (session.format === 'webp') {
      pipeline = pipeline.webp({ quality: session.quality });
    } else {
      pipeline = pipeline.png({ compressionLevel: 6 });
    }

    staged = path.join(path.dirname(target), '.screenshot-' + crypto.randomUUID() + '.tmp');
    const encoded = await pipeline.toFile(staged);
    // No asynchronous work between checking cancellation and publishing the completed image.
    if (!sessions.has(sessionId)) throw new WorkshopError(t('The drawing in tiles was not found: {id}', {id:sessionId}), 404);
    return publishScreenshot(staged, target, ifExists, encoded.size);
  } finally {
    sessions.delete(sessionId);
    try {
      if (staged) fs.rmSync(staged, {force:true});
    } finally {
      removeTiles(session);
    }
  }
}
