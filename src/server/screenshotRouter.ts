/** /api/screenshots: saves pictures of maps, whole or put together from tiles, and short films. */
import crypto from 'node:crypto';
import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { IfExists } from '../shared/screenshots';
import { sendError } from './apiErrors';
import { t } from './i18n';
import {
  addSessionTile,
  cancelTileSession,
  checkScreenshotFolder,
  createTileSession,
  finalizeTileSession,
  publishScreenshot,
  screenshotPath,
} from './screenshotAssembler';

export interface ScreenshotRouterOptions {
  /** Where pictures go unless the owner chose a folder */
  screensDir: string;
  cacheDir: string;
  /** The address a finished picture can be downloaded from */
  downloadLink: (file: string) => string;
}

const ifExistsOf = (value: unknown): IfExists => (value === 'skip' || value === 'number' ? value : 'replace');

export function createScreenshotRouter({ screensDir, cacheDir, downloadLink }: ScreenshotRouterOptions) {
  const router = Router();
  const folderOf = (custom: unknown): string => {
    const folder = typeof custom === 'string' ? custom.trim() : '';
    return folder ? path.resolve(folder) : screensDir;
  };
  const answer = (picture: ReturnType<typeof publishScreenshot>) => ({
    ...picture,
    downloadUrl: picture.skipped ? undefined : downloadLink(picture.outputPath),
  });

  router.post('/check', async (req, res) => {
    try {
      const files = (Array.isArray(req.body?.files) ? req.body.files : []) as Array<{ fileName?: unknown; subfolder?: unknown }>;
      res.json(await checkScreenshotFolder(folderOf(req.body?.customFolder), files.map((file) => ({
        fileName: String(file?.fileName ?? ''),
        subfolder: file?.subfolder ? String(file.subfolder) : undefined,
      }))));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post(
    '/save-direct',
    express.raw({ type: ['image/png', 'image/jpeg', 'image/webp', 'video/webm', 'application/octet-stream'], limit: '250mb' }),
    (req, res) => {
      try {
        const fileName = String(req.query.fileName || 'map_100pct.png');
        if (!/\.(png|jpe?g|webp|webm)$/i.test(fileName)) {
          res.status(400).json({ error: t('Only .png, .jpg, .webp and .webm files are allowed.') });
          return;
        }
        const buf = req.body as Buffer;
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
          res.status(400).json({ error: t('Empty image file.') });
          return;
        }
        const target = screenshotPath(folderOf(req.query.customFolder), req.query.subfolder ? String(req.query.subfolder) : undefined, fileName);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const staged = path.join(path.dirname(target), `.screenshot-${crypto.randomUUID()}.tmp`);
        try {
          fs.writeFileSync(staged, buf);
        } catch (err) {
          fs.rmSync(staged, { force: true });
          throw err;
        }
        res.json(answer(publishScreenshot(staged, target, ifExistsOf(req.query.ifExists), buf.length)));
      } catch (err) {
        sendError(res, err);
      }
    }
  );

  router.post('/tile-session/start', (req, res) => {
    try {
      const { mapName, width, height, format, quality } = req.body;
      const sessionId = createTileSession({
        mapName: String(mapName || 'map'),
        width: Number(width),
        height: Number(height),
        format: format || 'png',
        quality: quality ? Number(quality) : 92,
        cacheRoot: cacheDir,
      });
      res.json({ sessionId });
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  router.post(
    '/tile-session/:sessionId/tile',
    express.raw({ type: ['image/png', 'application/octet-stream'], limit: '100mb' }),
    (req, res) => {
      try {
        addSessionTile(String(req.params.sessionId), Number(req.query.left), Number(req.query.top), req.body as Buffer);
        res.json({ ok: true });
      } catch (err) {
        sendError(res, err, 400);
      }
    }
  );

  router.post('/tile-session/:sessionId/finalize', async (req, res) => {
    try {
      const subfolder = req.body?.subfolder ? String(req.body.subfolder) : undefined;
      const fileName = req.body?.fileName ? String(req.body.fileName).trim() : undefined;
      res.json(answer(await finalizeTileSession(
        req.params.sessionId, folderOf(req.body?.customFolder), fileName, subfolder, ifExistsOf(req.body?.ifExists))));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete('/tile-session/:sessionId', (req, res) => {
    cancelTileSession(req.params.sessionId);
    res.json({ ok: true });
  });

  return router;
}
