import express from 'express';
import { t } from './i18n';
import { LanguageError, type LanguageStore } from './languages';
import type { Forms } from '../shared/i18n';

/** Languages of the interface: everybody may read them, only pages of this application may change them (requestGuard). */
export function languagesRouter(store: LanguageStore) {
  const router = express.Router();
  const refuse = (res: express.Response, error: unknown, code = '') => {
    if (!(error instanceof LanguageError)) throw error;
    res.status(400).json({ error: t(error.key, { code }) });
  };
  const words = (body: unknown): Record<string, string | Forms | null> =>
    body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, string | Forms | null> : {};
  const state = (id: string) => ({ language: store.get(id), own: store.own(id), keys: store.keys() });

  router.get('/', (_req, res) => { res.json({ languages: store.list() }); });
  router.get('/:id', (req, res) => {
    const language = store.get(req.params.id);
    if (language) res.json(language);
    else res.status(404).json({ error: t('this_language_is_not_in_the_list') });
  });
  router.get('/:id/texts', (req, res) => {
    if (store.get(req.params.id)) res.json(state(req.params.id));
    else res.status(404).json({ error: t('this_language_is_not_in_the_list') });
  });
  router.get('/:id/file', (req, res) => {
    const file = store.file(req.params.id);
    if (!file) { res.status(404).json({ error: t('this_language_is_not_in_the_list') }); return; }
    res.attachment(`${req.params.id}.json`).type('json').send(JSON.stringify(file, null, 2) + '\n');
  });
  router.get('/:id/pattern', (req, res) => {
    const pattern = store.pattern(req.params.id);
    if (!pattern) { res.status(404).json({ error: t('this_language_is_not_in_the_list') }); return; }
    res.attachment(`${req.params.id}-english.json`).type('json').send(JSON.stringify(pattern, null, 2) + '\n');
  });
  router.post('/:id/file', (req, res) => {
    try {
      const faults = store.load(req.params.id, req.body);
      res.json({ ...state(req.params.id), faults });
    } catch (error) { refuse(res, error); }
  });
  router.post('/', (req, res) => {
    const code = String(req.body?.id ?? '');
    try { res.json(store.add(code, String(req.body?.name ?? ''))); } catch (error) { refuse(res, error, code); }
  });
  router.patch('/:id', (req, res) => {
    try {
      const faults = store.change(req.params.id, words(req.body?.texts), typeof req.body?.name === 'string' ? req.body.name : undefined);
      res.json({ ...state(req.params.id), faults });
    } catch (error) { refuse(res, error); }
  });
  router.delete('/:id', (req, res) => {
    store.forget(req.params.id);
    res.json({ languages: store.list() });
  });
  return router;
}
