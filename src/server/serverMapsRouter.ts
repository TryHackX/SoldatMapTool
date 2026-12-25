/** /api/server-maps: makes ticked maps ready for a game server. A run is started, gets the maps in portions, is packed and ended. */
import { Router } from 'express';
import type { IndexMetaResponse } from '../shared/apiTypes';
import type { ServerMapsRequest } from '../shared/serverMaps';
import { sendError } from './apiErrors';
import { t } from './i18n';
import type { ServerMaps } from './serverMaps';

export function serverMapsRouter(runs: ServerMaps, { downloadLink, meta }: { downloadLink: (file: string) => string; meta: () => IndexMetaResponse }) {
  const router = Router();

  router.post('/', async (_req, res) => {
    try {
      const run = await runs.start();
      // Nobody will end a run whose page has gone away meanwhile
      if (res.destroyed) await runs.end(run.id);
      else res.json(run);
    } catch (err) { sendError(res, err); }
  });

  router.post('/:id/prepare', async (req, res) => {
    const maps = req.body?.maps as ServerMapsRequest['maps'];
    const text = (value: unknown) => value === undefined || typeof value === 'string';
    if (!Array.isArray(maps) || maps.some(map => typeof map?.id !== 'string' || !text(map.merged) || !text(map.notMerged))) {
      res.status(400).json({ error: t('No maps selected.') });
      return;
    }
    try { res.json(await runs.prepare(req.params.id, { maps }, () => res.destroyed)); }
    catch (err) { sendError(res, err); }
  });

  router.post('/:id/pack', async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try { res.json(await runs.pack(req.params.id, String(req.body?.packName ?? ''), gone.signal, downloadLink)); }
    catch (err) { if (!gone.signal.aborted) sendError(res, err); }
  });

  router.post('/:id/library', async (req, res) => {
    try { res.json({ ...await runs.addToLibrary(req.params.id), meta: meta() }); }
    catch (err) { sendError(res, err); }
  });

  router.delete('/:id', async (req, res) => {
    try { await runs.end(req.params.id); res.json({ ok: true }); }
    catch (err) { sendError(res, err); }
  });

  return router;
}
