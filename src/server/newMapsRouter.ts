/** /api/library/new-maps: a downloaded pack is sent file by file, read, looked at, and the chosen maps are added. */
import { Router } from 'express';
import type { NearCopyMember } from '../shared/nearCopyTypes';
import { sendError } from './apiErrors';
import type { NewMaps } from './newMaps';

export function newMapsRouter(packs: NewMaps, { similar }: { similar: (id: string) => Promise<NearCopyMember[]> }) {
  const router = Router();

  router.post('/', async (_req, res) => {
    try { res.json(await packs.start()); }
    catch (err) { sendError(res, err); }
  });

  router.get('/lately', (_req, res) => {
    try { res.set('Cache-Control', 'no-store').json(packs.lately()); }
    catch (err) { sendError(res, err); }
  });

  // The bytes of one file. When the page goes away in the middle, the pack is given up with it.
  router.put('/:id/file', async (req, res) => {
    try {
      await packs.receive(req.params.id, String(req.query.name ?? ''), req);
      res.json({ ok: true });
    } catch (err) {
      if (!req.destroyed || req.complete) sendError(res, err);
    }
  });

  router.post('/:id/read', (req, res) => {
    try { res.json(packs.read(req.params.id)); }
    catch (err) { sendError(res, err); }
  });

  router.get('/:id', (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(packs.state(req.params.id)); }
    catch (err) { sendError(res, err); }
  });

  router.get('/:id/similar', async (req, res) => {
    try { res.json({ members: await similar(String(req.query.map ?? '')) }); }
    catch (err) { sendError(res, err); }
  });

  router.post('/:id/add', async (req, res) => {
    try { res.json(await packs.add(req.params.id, Array.isArray(req.body?.maps) ? req.body.maps.map(String) : [])); }
    catch (err) { sendError(res, err); }
  });

  router.delete('/:id', async (req, res) => {
    try {
      await packs.end(req.params.id);
      res.json({ ok: true });
    } catch (err) { sendError(res, err); }
  });

  return router;
}
