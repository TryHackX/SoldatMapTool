import { all, click, get, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { DEFAULT_AUTOMATIC_TRAINING } from '../src/shared/courseModel';
import type { MissingRatings } from '../src/shared/trainingLabels';
import { GeneratorSettings } from '../src/client/components/GeneratorSettings';
import { TrainingLibraryModal } from '../src/client/components/TrainingLibraryModal';
import { TrainingProgress } from '../src/client/components/TrainingProgress';

// The older copy of the owner's ratings that the audit put back.
const missing: MissingRatings = { trainedAt: Date.UTC(2026, 11, 22, 19), total: 4278, lost: 1497, freed: 670, changed: 176,
  now: { records: 2781, excluded: 419 }, added: { records: 4278, excluded: 999 }, full: { records: 4278, excluded: 1089 } };
const page = { revision: 9, total: 0, offset: 0, selection: 'x', items: [], categories: [], aiState: 'empty' };
let restore = () => {};
afterEach(() => restore());
const text = () => document.body.textContent!.replace(/\s+/g, ' ');

test('the ratings window says what is missing, with the numbers before and after, and puts it back', async () => {
  let open: MissingRatings | null = missing;
  const server = serve({
    '/api/library/training/page': () => open ? Response.json({ error: 'missing' }, { status: 503 }) : page,
    'GET /api/library/training/missing': () => Response.json(open),
    'POST /api/library/training/missing': () => { open = null; return { count: 1673 }; },
    '/api/library/training/revision': { revision: 9 },
    '/api/library/training/lists': [],
    '/api/admin/generator/activity': () => ({ pending: 0, goal: 20, running: false, missing: !!open }),
  });
  restore = server.restore;
  await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {} }));
  await settle(900);
  for (const number of [/1,497 more maps/, /2,781 · excluded: 419/, /4,278 · excluded: 1,089/, /4,278 · excluded: 999/, /176 maps/]) assert.match(text(), number);
  assert.match(text(), /Choose at the top of this window/);
  assert.match(text(), /Trainings wait: ratings and categories are missing/);

  // Saying that they are meant to be gone takes a second word.
  await click(get('button', 'They are meant to be gone'));
  assert.equal(server.calls.some(call => call.method === 'POST' && call.path.endsWith('/missing')), false);
  await click(get('button', 'Cancel', get('button', 'Yes, train without them').parentElement!));

  await click(get('button', 'Put everything back as at the last training'));
  await settle(900);
  assert.deepEqual(server.calls.filter(call => call.method === 'POST' && call.path.endsWith('/missing')).map(call => call.body), [{ action: 'replace' }]);
  assert.equal(all('button', 'Only add the missing ones').length, 0);
  assert.match(text(), /put back · 1,673/);
});

test('a choice that fails stays on the screen and says so', async () => {
  const server = serve({
    '/api/library/training/page': page,
    'GET /api/library/training/missing': { ...missing, changed: 0 },
    'POST /api/library/training/missing': () => Response.json({ error: 'storage' }, { status: 500 }),
    '/api/library/training/revision': { revision: 9 },
    '/api/library/training/lists': [],
    '/api/admin/generator/activity': { pending: 0, goal: 20, running: false, missing: true },
  });
  restore = server.restore;
  await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {} }));
  await settle(300);
  await click(get('button', 'Add the missing ones'));
  assert.match(text(), /did not work and nothing was changed/);
  assert.equal((get('button', 'Add the missing ones') as HTMLButtonElement).disabled, false);
});

test('the administration shows the same choice and starts no training meanwhile', async () => {
  let open: MissingRatings | undefined = missing;
  const server = serve({
    'POST /api/library/training/missing': () => { open = undefined; return { count: 0 }; },
    '/api/admin/generator/caps': { stage: 'idle', inbox: 0, waiting: 0 },
  });
  restore = server.restore;
  const item = { pending: 0 };
  const request = async () => ({ device: 'auto', automatic: DEFAULT_AUTOMATIC_TRAINING, stage: 'idle', done: 0, total: 0,
    queue: { maps: item, scenery: item, ...(open ? { missing: open } : {}) } });
  await render(createElement(GeneratorSettings, { request: request as never }));
  await settle(50);
  const start = () => all('button', /^(Train the recognition|Train visual AI|Train the Map AI.*)$/) as HTMLButtonElement[];
  assert.ok(start().length >= 2);
  assert.ok(start().every(button => button.disabled));
  assert.equal(text().match(/Trainings wait: ratings and categories are missing/g)?.length, 2);
  await click(get('button', 'They are meant to be gone'));
  await click(get('button', 'Yes, train without them'));
  await settle(50);
  assert.equal(all('button', 'They are meant to be gone').length, 0);
  assert.ok(start().some(button => !button.disabled));
});

test('ratings that cannot be read are said, not hidden', async () => {
  const server = serve({ '/api/admin/generator/activity': { pending: 0, unavailable: true, goal: 20, running: false } });
  restore = server.restore;
  await render(createElement(TrainingProgress, { kind: 'maps' }));
  await settle(800);
  assert.match(text(), /Automatic training is paused/);
});

test('exclusions alone that are gone, and a damaged file, have words of their own', async () => {
  const day = Date.UTC(2026, 11, 24, 9);
  const window = async (state: MissingRatings) => {
    const server = serve({
      '/api/library/training/page': () => Response.json({ error: 'missing' }, { status: 503 }),
      'GET /api/library/training/missing': state,
      'POST /api/library/training/missing': { count: 30 },
      '/api/library/training/revision': { revision: 9 },
      '/api/library/training/lists': [],
      '/api/admin/generator/activity': { pending: 0, goal: 20, running: false, missing: true },
      '/api/own-work': { folder: '', copies: [{ id: 'a', at: day, count: { records: 5, excluded: 1 }, here: true, second: false },
        { id: 'b', at: day - 86_400_000, count: { records: 4278, excluded: 1089 }, here: true, second: false }] },
    });
    restore = server.restore;
    const page = await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {} }));
    await settle(300);
    return { server, page };
  };
  const { server, page } = await window({ ...missing, lost: 0, freed: 30, changed: 30, now: { records: 4278, excluded: 1059 }, added: { records: 4308, excluded: 1089 } });
  assert.match(text(), /30 maps you had excluded would be learned from again/);
  assert.doesNotMatch(text(), /more maps had a rating|There is also a copy/);
  await click(get('button', 'Exclude them again'));
  assert.deepEqual(server.calls.filter(call => call.method === 'POST' && call.path.endsWith('/missing')).map(call => call.body), [{ action: 'add' }]);
  await page.close();
  server.restore();

  await window({ ...missing, damaged: true, lost: 4278, changed: 0, now: { records: 0, excluded: 0 } });
  assert.match(text(), /The file with your ratings is damaged/);
  assert.match(text(), /There is also a copy of your work from .* 4,278/);
  assert.equal(all('button', 'Put back what the last training knew').length, 1);
});

test('the page of the AI training begins with the Map AI and keeps the rest folded', async () => {
  const server = serve({ '/api/admin/generator/caps': { stage: 'idle', inbox: 0, waiting: 0 } });
  restore = server.restore;
  const item = { pending: 0 };
  const request = async () => ({ device: 'auto', automatic: DEFAULT_AUTOMATIC_TRAINING, stage: 'idle', done: 0, total: 0, queue: { maps: item, scenery: item } });
  await render(createElement(GeneratorSettings, { request: request as never }));
  await settle(50);
  const folded = (name: string) => !!get('button', name).closest('details:not([open])');
  assert.equal(folded('Train the Map AI'), false);
  assert.deepEqual(['Train the recognition', 'Train visual AI', 'Save settings'].map(folded), [true, true, true]);
  assert.doesNotMatch(text(), /not saved/);
  await type(get('field', /Changed maps/), '30');
  assert.match(text(), /graphics card · not saved/);
});
