import { act, all, click, get, press, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test, type TestContext } from 'node:test';
import { graphics } from './graphicsCard';
import express from 'express';
import { createElement } from 'react';
import { trainingLabelsRouter } from '../src/server/trainingLabels';
import { labelledLibrary, storeRevision, takeBack } from '../src/server/trainingStore';
import type { FoundMap, MapIndexEntry } from '../src/shared/apiTypes';
import { createEmptyMap } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { TRAINING_PAGE_SIZE, type TrainingEdit, type TrainingMap, type TrainingPage, type TrainingPageRequest, type TrainingSuggestion } from '../src/shared/trainingLabels';
import { renderToStaticMarkup } from 'react-dom/server';
import { TrainingLibraryModal } from '../src/client/components/TrainingLibraryModal';
import { CategoryButtons } from '../src/client/components/TrainingMapReview';
import { TrainingRatingList } from '../src/client/components/TrainingRatingList';
import { clearClientMapCaches } from '../src/client/utils/mapCache';
import { TrainingPreview } from '../src/client/components/TrainingPreview';
import { sheetLayout } from '../src/client/components/PictureSheet';
import { useUndoSteps } from '../src/client/utils/useUndoSteps';

let restore = () => {};
afterEach(() => restore());
const text = () => document.body.textContent!.replace(/\s+/g, ' ');
const category = (id: number, name: string, mode: TrainingPage['categories'][0]['mode']) => ({ id, name, mode, builtIn: true, count: 1 });
const map = (id: string, categoryId = 0, more: Partial<TrainingMap> = {}): TrainingMap => ({ id, baseName: id, title: '', crc32: 1, fileSize: 2, sourceLabel: 'Soldat',
  modeGroupName: 'CTF', hasThumbnail: false, categoryId, rating: 0, noPrefix: false, ...more });

/** The window over a page of maps; the edits it sends are remembered and answered. */
async function open(page: Partial<TrainingPage>, answer: (edit: TrainingEdit) => object = () => ({ count: 1 }), asked: (request: unknown) => void = () => {},
  answers: Parameters<typeof serve>[0] = {}, props: Partial<Parameters<typeof TrainingLibraryModal>[0]> = {}) {
  const edits: TrainingEdit[] = [];
  let revision = 1;
  const server = serve({
    '/api/library/training/page': (request: unknown) => (asked(request), { revision, offset: 0, selection: 'x', total: page.items!.length, aiState: 'empty',
      categories: [category(1, 'CTF', 'ctf'), category(4, 'Climb', 'climb'), category(6, 'Exclude', 'exclude')], ...page }),
    '/api/library/training/edit': (body: unknown) => {
      const { edit } = body as { edit: TrainingEdit };
      edits.push(edit);
      return { revision: ++revision, ...answer(edit) };
    },
    '/api/library/training/missing': () => Response.json(null),
    '/api/library/training/revision': () => ({ revision }),
    '/api/library/training/lists': [],
    '/api/admin/generator/activity': { pending: 0, goal: 20, running: false },
    ...answers,
  });
  restore = server.restore;
  await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {}, ...props }));
  await settle(300);
  return edits;
}

test('before a category goes to many maps the window counts the excluded ones and those that have one', async () => {
  const items = [map('a', 6), map('b', 4), map('c', 1), map('d'), map('e', 0, { previous: { categoryId: 6 } })];
  const edits = await open({ items, total: 40, labelled: { 1: 5, 4: 7, 6: 3 } }, () => ({ count: 37, left: 3 }));
  const choose = async (id: string) => { await type(get('field', 'Assign category to selection'), id); await click(get('button', 'Apply to selection')); };
  await click(get('checkbox', 'This page'));
  await choose('1');
  assert.match(text(), /1 map already has a category from you and changes it · 2 excluded maps stay as they are/);
  get('button', 'Confirm changes for 3 maps');
  await click(get('button', 'Select all 40 results'));
  await choose('4');
  assert.match(text(), /5 maps already have a category from you and change it · 3 excluded maps stay as they are/);
  assert.equal(edits.some(edit => edit.kind === 'assign'), false);
  await click(get('button', 'Confirm changes for 37 maps'));
  await settle(300);
  const [edit] = edits;
  assert.equal(edits.length, 1);
  assert.ok(edit.kind === 'assign' && 'selection' in edit.target);
  assert.deepEqual([edit.categoryId, edit.rating, edit.target.selection], [4, undefined, 'x']);
  assert.match(text(), /Saved ratings and categories for 37 maps\. 3 excluded maps stay as they are/);
  // Excluding maps, and a choice of excluded maps only, leaves nothing out.
  await click(get('checkbox', 'This page'));
  await choose('6');
  assert.match(text(), /2 maps already have a category from you and change it/);
  get('button', 'Confirm changes for 5 maps');
  await click(get('checkbox', 'This page'));
  for (const name of ['a', 'e']) await click(get('checkbox', 'Select ' + name));
  await choose('4');
  assert.match(text(), /2 maps already have a category from you and change it/);
  get('button', 'Confirm changes for 2 maps');
});

test('a map barred by an identical excluded one says why, in the list and in the preview, and can be freed', async () => {
  const edits = await open({ items: [map('again', 1, { barred: true, rating: 5 }), map('other', 1)] });
  assert.equal(text().match(/Excluded, because an identical map is\./g)?.length, 1);
  await click(get('button', 'Lift the exclusion'));
  await settle(300);
  assert.deepEqual(edits.map(edit => ({ ...edit, target: undefined })), [{ kind: 'assign', lift: true, target: undefined }]);
  assert.match(text(), /Exclusion lifted · again/);
  const preview = (item: TrainingMap) => renderToStaticMarkup(createElement(TrainingPreview, { map: item, page: { items: [item], categories: [], total: 1, offset: 0 } as never,
    save() {}, locked: false, saving: false, frozen: false, close() {}, navigate() {}, open() {}, jumpTo() {}, junk() {}, keepCopy() {}, onUndo() {}, notice: '' }));
  assert.match(preview(map('again', 1, { barred: true })), /Excluded, because an identical map is\./);
  assert.doesNotMatch(preview(map('other', 1)), /identical map/);
});

test('an undo says how many maps it could not take back', async () => {
  await open({ items: [map('a')], undo: { revision: 9, count: 3, id: 'a', categoryId: 1 } }, () => ({ count: 2, left: 1 }));
  await click(get('button', /^Undo/));
  await click(get('button', 'Undo the changes? (3 maps)'));
  await settle(300);
  assert.match(text(), /Changes undone · 2 · 1 map was changed or deleted since and stays as it is/);
});

test('after an exclusion the window asks about the copies he never judged, and lists all of them', async () => {
  const twin = { id: 'twin', crc32: 7, fileSize: 8, baseName: 'fugya' };
  const filters: unknown[] = [];
  const edits = await open({ items: [map('ctf_fugya'), map('jungle_wars', 0, { excludedCopy: { name: 'ctf_jungle_wars', pairs: [['a/1', 'b/2']] } })] }, edit => ({ count: 1,
    ...(edit.kind === 'assign' && Array.isArray(edit.target) && edit.target[0].id === 'ctf_fugya' ? { copies: [twin] } : {}) }), request => filters.push(request),
    { '/api/library/look-through': { ctfOrClimb: 768, mistakes: 0, sameGround: 1993 }, '/api/library/look-through/excluded-copies': { count: 2 } });
  await click(get('checkbox', 'Select ctf_fugya'));
  await type(get('field', 'Assign category to selection'), '6');
  await click(get('button', 'Apply to selection'));
  await settle(300);
  assert.match(text(), /1 more map has the same ground, without your rating or category: fugya\./);
  await click(all('button', 'Exclude it too')[0]);
  await settle(300);
  assert.deepEqual(edits[1], { kind: 'assign', target: [twin], categoryId: 6 });
  assert.doesNotMatch(text(), /1 more map has the same ground/, 'the question is answered');
  // The one he meets in the list says it as well.
  assert.match(text(), /A copy of ctf_jungle_wars, which you excluded\./);
  await click(get('button', 'Exclude it too'));
  await settle(300);
  assert.ok(edits[2].kind === 'assign' && Array.isArray(edits[2].target) && edits[2].target[0].id === 'jungle_wars' && edits[2].categoryId === 6);
  await click(get('button', 'To look through'));
  await settle();
  await click(get('menuitem', /^Copies of excluded maps/));
  await settle(300);
  assert.equal((filters.at(-1) as { filter: { excludedCopies: boolean } }).filter.excludedCopies, true);
});

test('the lists to look through open with one click each, with their lengths at that moment', async () => {
  const asked: { filter: Record<string, unknown> }[] = [], lengths = { ctfOrClimb: 768, mistakes: 15, sameGround: 1993 };
  let counted = () => {}, opened = 0;
  const copies = new Promise<void>(done => { counted = done; });
  await open({ items: [map('ctf_axel', 1, { ai: { mode: 'climb', confidence: .53, examples: 0 } })] }, undefined, request => asked.push(request as typeof asked[0]),
    { '/api/library/look-through': () => ({ ...lengths }), '/api/library/look-through/excluded-copies': async () => { await copies; return { count: 9 }; } }, { onSameGround: () => { opened++; } });
  const menu = async () => { await click(all('button', /^To look through$/)[0]); await settle(); };
  const entries = () => all('menuitem').map(entry => [entry.textContent, (entry as HTMLButtonElement).disabled]);
  await menu();
  assert.deepEqual(entries(), [['CTF or Climb?768', false], ['Same ground1,993 groups', false], ['Copies of excluded maps…', true], ['Where the AI was wrong15', false]], 'the quick ones do not wait for the search');
  counted();
  await settle();
  assert.deepEqual(entries()[2], ['Copies of excluded maps9', false]);
  await click(get('menuitem', /^CTF or Climb/));
  await settle(300);
  const { disagreement, suggested, aiMode, query } = asked.at(-1)!.filter;
  assert.deepEqual([disagreement, suggested, aiMode, query], [true, 'ctf', 'climb', undefined], 'over the whole library');
  assert.match(text(), /By their names these are CTF maps, but the AI takes them for climbs\./);
  lengths.mistakes = 0;
  await menu();
  assert.deepEqual([entries()[3], all('menuitem')[0].getAttribute('aria-checked')], [['Where the AI was wrong0', true], 'true'], 'counted anew');
  assert.equal(document.activeElement, all('menuitem')[0]);
  lengths.mistakes = 3;
  await press('Escape');
  await menu();
  await click(get('menuitem', /^Where the AI was wrong/));
  await settle(300);
  assert.deepEqual([asked.at(-1)!.filter.mistakes, asked.at(-1)!.filter.aiMode], [true, undefined]);
  assert.match(text(), /Your category The AI sees Climb · 53%/);
  await click(get('button', 'Clear filters'));
  assert.doesNotMatch(text(), /You gave these maps another category/);
  await menu();
  await click(get('menuitem', /^Same ground/));
  assert.equal(opened, 1);
});

test('a copy of an excluded map that is to stay in the training is remembered and can be taken back', async () => {
  const sent: unknown[] = [], pairs = [['a/1', 'b/2']];
  let items = [map('iceland', 0, { excludedCopy: { name: 'ctf_iceland', pairs: pairs as [string, string][] } }), map('other')];
  const Window = () => {
    const steps = useUndoSteps(() => {});
    return createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {}, bin: { enabled: true, steps, onJunk() {} } });
  };
  const server = serve({
    '/api/library/training/page': () => ({ revision: 7, offset: 0, selection: 'x' + items.length, total: items.length, aiState: 'empty', categories: [category(6, 'Exclude', 'exclude')], items, undo: { revision: 5, count: 1, id: 'before' } }),
    '/api/library/training/missing': () => Response.json(null), '/api/library/training/lists': [], '/api/admin/generator/activity': { pending: 0, goal: 20, running: false },
    '/api/library/near-copies/decide': (body: unknown) => { sent.push(body); items = items.slice(1); return { ok: true }; },
    '/api/library/undo': (body: unknown) => { sent.push(body); return { restored: [], moved: 0, failed: [], meta: {} }; },
  });
  restore = server.restore;
  await render(createElement(Window));
  await settle(300);
  await click(get('button', 'Keep it'));
  await settle(600);
  assert.deepEqual(sent, [{ kind: 'trains', pairs, made: true }]);
  assert.match(text(), /iceland stays in the training/);
  assert.doesNotMatch(text(), /which you excluded/);
  await click(get('button', 'Undo · iceland stays in the training'));
  await settle(300);
  assert.deepEqual(sent[1], { decided: { kind: 'trains', pairs } });
});

test('a saved list is deleted after a question, and its text stays', async () => {
  const list = (id: string, name: string) => ({ id, name, version: 3, updatedAt: 0, lines: 1, position: { offset: 0, state: 'all' as const, search: '', skipped: [], view: 'rows' as const } });
  const lists = [list('a', 'Today'), list('b', 'Friday')], deleted: string[] = [];
  let fail = true;
  const editor = (saved: typeof lists) => createElement(TrainingRatingList, { revision: 1, disabled: false, inspect: async () => { throw Error(); }, categories: [], initialList: 'ctf_a',
    apply() {}, saved, current: lists[0], loadSaved: async () => { throw Error(); }, saveNamed: async () => { throw Error(); }, resume() {}, save() {}, close() {},
    deleteSaved: async (item) => { if (fail) throw new Error('conflict'); deleted.push(item.id); } });
  const page = await render(editor(lists));
  await click(get('button', 'Delete this list'));
  assert.match(text(), /Delete the list Today\? The maps and your ratings stay\./);
  assert.deepEqual(deleted, []);
  await click(get('button', 'Delete the list'));
  assert.match(text(), /This list changed elsewhere/);
  fail = false;
  await click(get('button', 'Delete this list'));
  await click(get('button', 'Delete the list'));
  await page.rerender(editor(lists.slice(1)));
  assert.deepEqual(deleted, ['a']);
  assert.match(text(), /List deleted · Today/);
  assert.deepEqual(all('option', /Today|Friday/).map(option => option.textContent), ['Friday']);
  assert.equal((get('field', 'Map names') as HTMLTextAreaElement).value, 'ctf_a');
  assert.equal((get('field', 'List name') as HTMLInputElement).value, '');
});

const bytes = serializePms(createEmptyMap({ texture: 'default.bmp' }));
/** The window over the real routes, with `count` maps ctf_00, ctf_01, … A page takes `pageMs` to arrive, as in a library of thousands of maps. */
async function rateIn(t: TestContext, { count = 6, pageMs = 150, ai }: { count?: number; pageMs?: number; ai?: TrainingSuggestion } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-rate-'));
  const { crc32 } = parsePmsFull(bytes);
  const maps = Array.from({ length: count }, (_, i) => ({ id: 'ctf_' + String(i).padStart(2, '0'), baseName: 'ctf_' + String(i).padStart(2, '0'), title: '', sourceLabel: 'Soldat',
    modeGroupId: 'ctf', modeGroupName: 'CTF', prefix: 'ctf_', crc32, fileSize: 1000 + i, polygonCount: 64, polyTypeCounts: { 0: 64 }, spawnTeamCounts: { 1: 1, 2: 1, 5: 1, 6: 1 },
    startJetGame: 80, limitViolationCount: 0, parseWarningCount: 0, hasThumbnail: true })) as unknown as MapIndexEntry[];
  const find = (id: string) => maps.find(entry => entry.id === id) ?? null;
  const training = trainingLabelsRouter(dir, { isIndexReady: () => true, getMapEntry: find, getMapEntryWithUserData: find, getAllEntries: () => maps,
    queryMatchingCompacts: () => maps }, () => new Map(ai ? maps.map(entry => [entry.id, ai] as const) : []));
  const app = express().use('/api/library/training', training), bin: Array<{ map: MapIndexEntry; at: number }> = [], files = { enabled: true, inUse: '', undoMs: 0, found: [] as FoundMap[] };
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  clearClientMapCaches();
  const real = globalThis.fetch, asked = { page: 0, activity: 0, maps: [] as string[], pageHeld: undefined as Promise<void> | undefined, mapHeld: undefined as Promise<void> | undefined };
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/raw')) {
      asked.maps.push(decodeURIComponent(url.split('/')[3]));
      await asked.mapHeld;
      return new Response(new Uint8Array(bytes));
    }
    if (url.includes('/generator/activity')) { asked.activity++; return Response.json({ pending: 0, goal: 20, running: false }); }
    if (url === '/api/library/found-again') {
      if (init?.method === 'POST') files.found = [];
      return Response.json({ maps: files.found });
    }
    // The junk key and the way back, with the real exclusion
    if (url === '/api/library/delete') {
      const { mapIds: [id], junk } = JSON.parse(String(init!.body)), at = maps.findIndex(entry => entry.id === id);
      if (id === files.inUse) return Response.json({ error: id + '.pms is open in another program.' }, { status: 409 });
      const { revision, count, copies } = training.exclude(maps[at], junk.revision);
      bin.push({ map: maps.splice(at, 1)[0], at });
      return Response.json({ moved: 1, failed: [], backupDir: 'C:\\backups', revision, copies, undo: { folder: 'deleted-maps-' + id, ...(count && { step: revision }) }, meta: {} });
    }
    if (url === '/api/library/undo') {
      const { step } = JSON.parse(String(init!.body)), { map, at } = bin.pop()!;
      await new Promise(done => { setTimeout(done, files.undoMs); });
      maps.splice(at, 0, map);
      takeBack(dir, step, id => !!find(id));
      return Response.json({ restored: [{ id: map.id, name: map.baseName }], moved: 0, failed: [], revision: storeRevision(dir), meta: {} });
    }
    if (!url.startsWith('/api/library/training/')) return new Response('', { status: 404 });
    if (url.endsWith('/page')) { asked.page++; await new Promise(done => { setTimeout(done, pageMs); }); await asked.pageHeld; }
    return real('http://127.0.0.1:' + (http.address() as AddressInfo).port + url, init);
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = real;
    await new Promise(done => { http.close(done); });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const closed: Array<string | undefined> = [];
  const Window = () => {
    const steps = useUndoSteps(() => {});
    return createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose: id => { closed.push(id); },
      bin: { enabled: files.enabled, steps, onJunk: ({ baseName }, { undo, revision }) => steps.note({ text: baseName + ' excluded and deleted', undo, revision }) } });
  };
  const show = async () => {
    const page = await render(createElement(Window));
    await settle(pageMs + 400);
    return page;
  };
  let page = await show();
  const preview = () => get('dialog', 'Map preview in the ratings window');
  const open = () => all('dialog', 'Map preview in the ratings window').length;
  const drawn = async () => { for (let i = 0; i < 250 && (!open() || preview().querySelector('fieldset[disabled]')); i++) await settle(20); };
  return {
    maps, asked, dir, preview, closed, bin, files,
    /** Another window saves an edit */
    elsewhere: async (edit: TrainingEdit) => {
      const base = 'http://127.0.0.1:' + (http.address() as AddressInfo).port + '/api/library/training/', { revision } = await (await real(base + 'revision')).json();
      await real(base + 'edit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, edit }) });
    },
    /** The window is closed and opened again */
    again: async () => { await page.close(); page = await show(); },
    rows: () => [...document.querySelectorAll('input[aria-label^="Select "]')].map(row => row.getAttribute('aria-label')!.slice(7)),
    labels: () => [...labelledLibrary(dir, maps).labels].sort(),
    stars: () => Object.fromEntries([...labelledLibrary(dir, maps).labels].map(([id, label]) => [id, label.rating ?? label.mode])),
    shown: () => preview().querySelector('h3')!.textContent,
    enlarge: async (id: string) => { await click(all('button', `Enlarge ${id} without leaving the list`).at(-1)!); await drawn(); },
    drawn,
    /** Keys as a hand presses them: as soon as the map is there, whatever else the window is doing */
    keys: async (...names: string[]) => {
      for (const key of names) { await press(key, { on: preview(), code: /^\d$/.test(key) ? 'Digit' + key : key }); await settle(60); await drawn(); }
    },
    /** A click the browser would deliver: it drops those on a control that is switched off */
    star: async (id: string, n: number) => {
      const button = get('button', `Rate ${n} out of 5`, get('any', 'Rating of ' + id));
      if (!button.closest('fieldset[disabled]')) await click(button);
    },
    /** In short pieces, because the page draws itself only between them */
    done: async () => { for (let ms = 0; ms < 2 * pageMs + 300; ms += 40) await settle(40); },
  };
}

test('stars given down the list one after another are all saved, and the list is not read again for each', async (t) => {
  const { star, stars, asked, done } = await rateIn(t);
  const before = { ...asked };
  let arrive = () => {};
  asked.pageHeld = new Promise(done => { arrive = done; });
  const saved = async (wanted: object) => { while (JSON.stringify(stars()) !== JSON.stringify(wanted)) await settle(20); };
  await star('ctf_00', 4);
  await star('ctf_01', 2);
  await saved({ ctf_00: 4, ctf_01: 2 });
  await star('ctf_02', 5);
  await click(get('button', 'Rate 3 out of 5', get('any', 'Rating of ctf_03')));
  await saved({ ctf_00: 4, ctf_01: 2, ctf_02: 5, ctf_03: 3 });
  arrive();
  while (asked.page === before.page) await settle(20);
  await done();
  assert.ok(asked.page - before.page < 4, 'not once per star');
  assert.equal(get('button', 'Rate 5 out of 5', get('any', 'Rating of ctf_02')).getAttribute('aria-pressed'), 'true');
});

test('a star and an arrow right after it open the next map, which takes the next star', async (t) => {
  const { enlarge, keys, shown, stars, done } = await rateIn(t, { pageMs: 400 });
  await enlarge('ctf_00');
  await keys('4', 'ArrowRight');
  assert.equal(shown(), 'ctf_01', 'without waiting for the list');
  await keys('3', 'ArrowRight', 'x', 'ArrowRight', '5', 'ArrowLeft');
  assert.equal(shown(), 'ctf_02');
  await done();
  assert.equal(shown(), 'ctf_02');
  assert.deepEqual(stars(), { ctf_00: 4, ctf_01: 3, ctf_02: 'exclude', ctf_03: 5 });
});

test('among unrated maps an early arrow does not jump over the one that comes by itself', async (t) => {
  const { enlarge, keys, shown, stars, done } = await rateIn(t);
  await click(get('button', /^No stars/));
  await done();
  await enlarge('ctf_01');
  await keys('4', 'ArrowRight');
  await done();
  assert.equal(shown(), 'ctf_02');
  // Two stars before the list is read again: two maps have left it
  await keys('4', 'ArrowRight', '3');
  await done();
  assert.equal(shown(), 'ctf_04');
  assert.deepEqual(stars(), { ctf_01: 4, ctf_02: 4, ctf_03: 3 });
});

test('a map he stepped to stays on the screen when the list is sorted anew and it moves to another page', async (t) => {
  const items = ['a', 'b', 'c'].map(id => map(id)), wanted: unknown[] = [];
  let sorted = false, answered = () => {};
  const held = new Promise<void>(done => { answered = done; });
  const server = serve({
    '/api/library/training/page': async (request: unknown) => {
      const { resumeId } = request as { resumeId?: string }, answer = { revision: sorted ? 2 : 1, selection: 'x', total: 40, aiState: 'empty', categories: [category(1, 'CTF', 'ctf')], offset: 0, items };
      if (!sorted) return answer;
      wanted.push(resumeId);
      await held;
      return resumeId === 'b' ? { ...answer, offset: TRAINING_PAGE_SIZE, items: [map('d'), items[1]] } : { ...answer, items: [map('e'), items[0]] };
    },
    '/api/library/training/edit': () => { sorted = true; return { revision: 2, count: 1 }; },
    '/api/library/training/missing': () => Response.json(null), '/api/library/training/revision': { revision: 1 }, '/api/library/training/lists': [],
    '/api/admin/generator/activity': { pending: 0, goal: 20, running: false },
    '/api/maps/a/raw': () => new Response(new Uint8Array(bytes)), '/api/maps/b/raw': () => new Response(new Uint8Array(bytes)),
  });
  t.after(server.restore);
  items.forEach(item => { item.crc32 = parsePmsFull(bytes).crc32; });
  await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {} }));
  await settle(300);
  await click(get('button', 'Enlarge a without leaving the list'));
  await settle(60);
  const preview = () => get('dialog', 'Map preview in the ratings window'), seen = new Set<string | null>();
  await press('4', { on: preview(), code: 'Digit4' });
  while (!wanted.length) await settle(40);
  await press('ArrowRight', { on: preview() });
  answered();
  for (let i = 0; i < 12; i++) { await settle(40); seen.add(preview().querySelector('h3')!.textContent); }
  assert.deepEqual([...seen], ['b']);
  assert.deepEqual(wanted.slice(0, 2), ['a', 'b']);
});

test('at the end of a page the arrow waits for the next one, and a star meant for its first map does not land on the last', async (t) => {
  const { enlarge, keys, shown, stars, done } = await rateIn(t, { count: TRAINING_PAGE_SIZE + 4 });
  const last = 'ctf_' + (TRAINING_PAGE_SIZE - 1);
  await enlarge(last);
  await keys('4', 'ArrowRight', 'ArrowRight', '2');
  assert.equal(shown(), last);
  await done();
  assert.equal(shown(), 'ctf_' + (TRAINING_PAGE_SIZE + 1));
  assert.deepEqual(stars(), { [last]: 4 });
});

test('with rated maps hidden every arrow pressed in a row counts', async (t) => {
  const { enlarge, keys, shown, stars, done } = await rateIn(t);
  await enlarge('ctf_00');
  await click(get('checkbox', /Hide already rated/));
  await done();
  await keys('4', 'ArrowRight', 'ArrowRight', 'ArrowRight');
  await done();
  assert.equal(shown(), 'ctf_03');
  await keys('5', 'ArrowLeft');
  await done();
  assert.equal(shown(), 'ctf_02');
  assert.deepEqual(stars(), { ctf_00: 4, ctf_03: 5 });
});

test('in a queue the next map comes by itself, and an early arrow skips it neither in the one nor loses itself in the other', async (t) => {
  const ai: TrainingSuggestion = { mode: 'ctf', confidence: .41, examples: 0, alternative: { mode: 'climb', confidence: .4 } };
  const { keys, shown, stars, done, drawn } = await rateIn(t, { ai });
  await click(get('button', 'Rate these maps'));
  await drawn();
  const first = shown()!;
  await keys('4', 'ArrowRight');
  await done();
  const second = shown()!;
  assert.notEqual(second, first);
  assert.deepEqual(stars(), { [first]: 4 });
  assert.match(text(), /Remaining · 5/, 'nothing was skipped');
  await click(get('button', 'Close preview'));
  await click(get('button', 'Identify mode'));
  await drawn();
  // Here a star keeps the map, so the arrow skips it
  const unsure = shown()!;
  await keys('2', 'ArrowRight');
  await done();
  assert.notEqual(shown(), unsure);
  assert.equal(stars()[unsure], 2);
});

test('a star pressed while the next map is on its way does not land on the one just left', async (t) => {
  const { enlarge, keys, shown, stars, done } = await rateIn(t, { count: TRAINING_PAGE_SIZE + 4 });
  const last = 'ctf_' + (TRAINING_PAGE_SIZE - 1);
  await enlarge(last);
  await keys('4');
  await done();
  await keys('ArrowRight', '2');
  await done();
  assert.equal(shown(), 'ctf_' + TRAINING_PAGE_SIZE);
  assert.deepEqual(stars(), { [last]: 4 });
  await keys('3');
  await done();
  await click(get('button', 'Close preview'));
  await click(get('button', 'Rate these maps'));
  await done();
  const skipped = shown()!;
  await keys('ArrowRight', '5');
  await done();
  assert.notEqual(shown(), skipped);
  assert.deepEqual(stars(), { [last]: 4, ['ctf_' + TRAINING_PAGE_SIZE]: 3 });
});

/** The window over three maps, where the test decides when each page and each edit is answered */
async function byHand(t: TestContext) {
  const items = ['a', 'b', 'c'].map(id => map(id, 0, { crc32: parsePmsFull(bytes).crc32 })), pages: Array<(more?: object) => void> = [], saved: Array<() => void> = [], sent: number[] = [];
  let revision = 1, hold = false;
  const raw = () => new Response(new Uint8Array(bytes));
  const server = serve({
    '/api/library/training/page': async () => {
      const answer = { revision, selection: 'x', total: 40, aiState: 'empty', categories: [category(1, 'CTF', 'ctf')], offset: 0, items };
      return hold ? new Promise<object>(done => { pages.push(more => done({ ...answer, ...more })); }) : answer;
    },
    '/api/library/training/edit': (body: unknown) => {
      const asked = (body as { revision: number }).revision;
      sent.push(asked);
      if (asked !== revision) return Response.json({ error: 'conflict' }, { status: 409 });
      revision++;
      return new Promise<object>(done => { saved.push(() => done({ revision: asked + 1, count: 1 })); });
    },
    '/api/library/training/missing': () => Response.json(null), '/api/library/training/revision': () => ({ revision }), '/api/library/training/lists': [],
    '/api/admin/generator/activity': { pending: 0, goal: 20, running: false }, '/api/maps/a/raw': raw, '/api/maps/b/raw': raw, '/api/maps/c/raw': raw,
  });
  t.after(server.restore);
  await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {} }));
  await settle(300);
  hold = true;
  const until = async (list: unknown[]) => { for (let i = 0; i < 40 && !list.length; i++) await settle(40); assert.ok(list.length); };
  return { items, sent, pages, saved, until };
}

test('a star given while the list is read once more for a map that moved is saved', async (t) => {
  const { items, sent, pages, saved, until } = await byHand(t);
  await click(get('button', 'Enlarge a without leaving the list'));
  await settle(60);
  const preview = () => get('dialog', 'Map preview in the ratings window');
  await press('4', { on: preview(), code: 'Digit4' });
  await until(saved);
  saved.shift()!();
  await until(pages);
  await press('ArrowRight', { on: preview() });
  await settle(60);
  pages.shift()!({ items: [items[0]] });
  await until(pages);
  await press('3', { on: preview(), code: 'Digit3' });
  await until(saved);
  assert.deepEqual(sent, [1, 2]);
});

test('a page read before a star and answered after it does not cost the next star', async (t) => {
  const { sent, pages, saved, until } = await byHand(t);
  const star = (id: string) => click(get('button', 'Rate 4 out of 5', get('any', 'Rating of ' + id)));
  await star('a');
  await until(saved);
  saved.shift()!();
  await until(pages);
  await star('b');
  await until(saved);
  // Both answers arrive before the window draws itself again
  setTimeout(saved.shift()!, 5);
  setTimeout(pages.shift()!, 15);
  await settle(40);
  await star('c');
  await until(saved);
  assert.deepEqual(sent, [1, 2, 3]);
});

const unsure: TrainingSuggestion = { mode: 'ctf', confidence: .41, examples: 0, alternative: { mode: 'climb', confidence: .4 } };

test('Enter takes the mode the AI suggests, Shift+Enter its second guess, and on a button Enter presses the button', async (t) => {
  const { enlarge, keys, shown, stars, done, preview } = await rateIn(t, { pageMs: 60, ai: unsure });
  // As in a browser, where the buttons have a place and could take the focus
  const { getClientRects } = HTMLElement.prototype;
  HTMLElement.prototype.getClientRects = () => [new DOMRect(0, 0, 9, 9)] as unknown as DOMRectList;
  t.after(() => { HTMLElement.prototype.getClientRects = getClientRects; });
  await enlarge('ctf_00');
  assert.equal(document.activeElement, preview());
  await keys('Enter', 'ArrowRight');
  await press('Enter', { on: preview(), shiftKey: true });
  await done();
  assert.deepEqual(stars(), { ctf_00: 'ctf', ctf_01: 'climb' });
  const next = get('button', 'Next map in list');
  next.focus();
  assert.equal(await press('Enter', { on: next }), true, 'left to the button');
  await done();
  // His own word is not changed by a key.
  await press('Enter', { on: preview(), shiftKey: false });
  await done();
  assert.deepEqual([shown(), stars()], ['ctf_01', { ctf_00: 'ctf', ctf_01: 'climb' }]);
  // After a click with the mouse the keys go to the window again.
  await click(next, { detail: 1 });
  await done();
  assert.equal(document.activeElement, preview());
});

test('the preview offers the categories he uses most with one click, after the two of the AI', async () => {
  const categories = [['CTF', 'ctf', 50], ['DM', 'symmetric', 20], ['Trenchwars', 'trenchwars', 30], ['Climb', 'climb', 40], ['Other', 'other', 1], ['Exclude', 'exclude', 900], ['RSCS', 'rscs', 2],
    ['DB', 'db', 70], ['INF', 'inf', 3], ['HTF', 'htf', 4]].map(([name, mode, count], i) => ({ id: i + 1, name, mode, count, builtIn: true })) as TrainingPage['categories'];
  const given: number[] = [];
  const buttons = async (item: TrainingMap) => {
    const page = await render(createElement(CategoryButtons, { map: item, categories, assign: (id: number) => { given.push(id); } }));
    const names = all('button', undefined, page.box).map(b => b.textContent!.replace(/\s+/g, ' '));
    return { page, names };
  };
  const first = await buttons(map('a', 0, { ai: unsure }));
  assert.deepEqual(first.names, ['CTF 41%Enter', 'Climb 40%⇧ Enter', 'DB · Dodgeball', 'Trenchwars', 'DM', 'HTF · Hold the Flag', 'INF · Infiltration', 'RSCS', 'Other modes']);
  await click(get('button', /Dodgeball/));
  await click(get('button', /^Climb/));
  assert.deepEqual(given, [8, 4]);
  await first.page.close();
  // A map that has a category shows it, and the keys of the AI are gone.
  const own = await buttons(map('b', 9, { ai: unsure }));
  assert.deepEqual(own.names.slice(0, 3), ['DB · Dodgeball', 'CTF', 'Climb']);
  assert.equal(get('button', 'INF · Infiltration').getAttribute('aria-pressed'), 'true');
  await type(get('field', 'Different category'), '0');
  await click(get('button', 'Save category'));
  assert.deepEqual(given, [8, 4, 0]);
});

test('among the maps the AI is unsure of a star is only a star, also when stars confirm its mode elsewhere', async (t) => {
  localStorage.setItem('sms.training.starConfirmsAi', '1');
  const { keys, shown, stars, done, drawn, enlarge, labels } = await rateIn(t, { pageMs: 60, ai: unsure });
  await click(get('button', 'Identify mode'));
  await drawn();
  const id = shown()!;
  await keys('4');
  await done();
  assert.equal(shown(), id, 'it still asks for the mode');
  assert.deepEqual(stars(), { [id]: 4 });
  await click(get('button', 'Close preview'));
  await enlarge('ctf_05');
  await keys('3');
  await done();
  assert.deepEqual(stars(), { [id]: 4, ctf_05: 3 });
  assert.deepEqual(labels().map(([id, label]) => [id, label.mode]), [[id, undefined], ['ctf_05', 'ctf']].sort(), 'there it still confirms');
});

test('in a queue the right arrow puts a map at the end and the left one brings back the map before, to be corrected', async (t) => {
  const { keys, shown, stars, done, drawn } = await rateIn(t, { count: 3, pageMs: 60, ai: unsure });
  await click(get('button', 'Rate these maps'));
  await drawn();
  const order = [shown()!];
  await keys('ArrowRight');
  await done();
  order.push(shown()!);
  assert.match(text(), /Remaining · 3/, 'none has left the queue');
  await keys('4');
  await done();
  order.push(shown()!);
  assert.equal(new Set(order).size, 3);
  await keys('ArrowLeft');
  assert.equal(shown(), order[1], 'at once');
  await keys('ArrowLeft', 'ArrowLeft');
  assert.equal(shown(), order[0]);
  await keys('ArrowRight', 'ArrowRight');
  assert.equal(shown(), order[2]);
  await keys('ArrowLeft', '2');
  await done();
  assert.deepEqual(stars(), { [order[1]]: 2 });
  assert.equal(shown(), order[2], 'and on with the queue');
  await keys('5');
  await done();
  assert.equal(shown(), order[0], 'the one put aside comes last');
  // Only S and its button leave a map to the next training.
  await keys('s');
  await done();
  assert.equal(all('dialog', 'Map preview in the ratings window').length, 0);
  assert.match(text(), /No maps left to rate here\.Restore skipped maps · 1/);
  assert.deepEqual(stars(), { [order[1]]: 2, [order[2]]: 5 });
});

test('a training that ends while he rates neither stops the preview nor closes it', async (t) => {
  const { enlarge, keys, shown, stars, done, dir } = await rateIn(t, { pageMs: 60 });
  await enlarge('ctf_02');
  fs.writeFileSync(path.join(dir, 'recognition.json'), '{}');
  await act(() => { window.dispatchEvent(new Event('focus')); });
  await done();
  assert.equal(all('button', 'Reload').length, 0);
  await keys('4', 'ArrowRight', '3');
  await done();
  assert.deepEqual([shown(), stars()], ['ctf_03', { ctf_02: 4, ctf_03: 3 }]);
});

test('ratings changed in another window are asked about, and a map that left the list meanwhile stays in the preview', async (t) => {
  const { enlarge, keys, shown, stars, done, maps, elsewhere } = await rateIn(t, { pageMs: 60 });
  await click(get('button', /^No stars/));
  await done();
  await enlarge('ctf_02');
  await elsewhere({ kind: 'assign', rating: 5, target: [maps[2]] });
  await act(() => { window.dispatchEvent(new Event('focus')); });
  await done();
  assert.match(text(), /Your ratings or categories were changed in another window\./);
  await keys('1');
  await click(all('button', 'Reload').at(-1)!);
  await done();
  assert.equal(shown(), 'ctf_02');
  assert.deepEqual(stars(), { ctf_02: 5 }, 'the key had no effect');
  await keys('ArrowRight');
  assert.equal(shown(), 'ctf_03');
});

test('the name opens the preview, and the window comes back with its filters and its page', async (t) => {
  const { enlarge, done, rows, again, closed, shown, drawn } = await rateIn(t, { count: 2 * TRAINING_PAGE_SIZE, pageMs: 60 });
  await click(get('button', /^No stars/));
  await done();
  await click(get('button', 'Next page'));
  await done();
  const second = rows();
  assert.equal(second[0], 'ctf_' + TRAINING_PAGE_SIZE);
  await click(get('button', second[1]));
  await drawn();
  assert.equal(shown(), second[1]);
  assert.deepEqual(closed, []);
  await click(get('button', 'Close preview'));
  await click(get('button', `Open ${second[0]} in the library`));
  assert.deepEqual(closed, [second[0]]);
  await again();
  assert.equal(get('button', /^No stars/).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rows(), second);
  await click(all('button', 'Every map')[0]);
  await done();
  assert.equal(rows()[0], 'ctf_00', 'another filter starts at the first page');
  await enlarge('ctf_00');
});

test('a star for one map leaves the ticks of the others, also when that map leaves the list', async (t) => {
  const { star, done } = await rateIn(t, { pageMs: 60 });
  const ticked = () => all('checkbox', /^Select /).filter(box => (box as HTMLInputElement).checked).map(box => box.getAttribute('aria-label'));
  await click(get('button', /^No stars/));
  await done();
  for (const id of ['ctf_01', 'ctf_03']) await click(get('checkbox', 'Select ' + id));
  await star('ctf_00', 4);
  await done();
  assert.deepEqual(ticked(), ['Select ctf_01', 'Select ctf_03']);
  await type(get('field', 'Rate selection'), '3');
  await click(get('button', 'Apply to selection'));
  await click(get('button', 'Confirm changes for 2 maps'));
  await done();
  assert.deepEqual(ticked(), [], 'after the batch they have served');
});

test('a pasted list that was never saved stands in the editor again, and a changed draft is asked about on every way out', async (t) => {
  const { closed, done, again } = await rateIn(t, { pageMs: 60 });
  const editor = async () => { await click(get('button', 'More filters')); await click(get('button', 'Rate from list')); };
  await editor();
  await type(get('field', 'Map names'), 'ctf_01\nctf_02');
  for (const leave of [() => click(get('button', 'Close')), () => press('Escape'), () => click(get('button', 'Rate from list'))]) {
    await leave();
    assert.match(text(), /Discard the unsaved draft\?/);
    await click(get('button', 'Keep editing'));
  }
  assert.deepEqual(closed, []);
  await click(get('button', 'Check list'));
  await done();
  await click(get('button', /^Show maps/));
  await done();
  assert.match(text(), /Rated on this list · 0 of 2/);
  await press('Escape');
  await done();
  await again();
  await editor();
  assert.equal((get('field', 'Map names') as HTMLTextAreaElement).value, 'ctf_01\nctf_02');
});

test('the preview reads the next map ahead', async (t) => {
  const { enlarge, keys, shown, asked } = await rateIn(t, { pageMs: 60 });
  await enlarge('ctf_00');
  await settle(60);
  assert.deepEqual(asked.maps, ['ctf_00', 'ctf_01'], 'the second one before he asks for it');
  await keys('ArrowRight', 'ArrowRight');
  await settle(60);
  assert.equal(shown(), 'ctf_02');
  assert.deepEqual(asked.maps, ['ctf_00', 'ctf_01', 'ctf_02', 'ctf_03']);
});

test('while the next map is on its way the picture before it stays, and no star goes to a map that is not seen', async (t) => {
  graphics(t);
  const { enlarge, asked, preview, stars, done } = await rateIn(t, { pageMs: 60 });
  await enlarge('ctf_00');
  let arrive = () => {};
  asked.mapHeld = new Promise(done => { arrive = done; });
  const canvas = () => preview().querySelector('canvas[role=img]')!;
  await press('ArrowRight', { on: preview() });
  await press('ArrowRight', { on: preview() });
  const before = canvas();
  assert.ok(before && !before.className.includes('invisible'));
  await press('4', { on: preview(), code: 'Digit4' });
  arrive();
  await done();
  assert.equal(canvas(), before, 'the same canvas, so the pictures it holds are not loaded again');
  assert.deepEqual(stars(), {});
});

const hint = (stars: number, was?: number) => ({ stars, was, mode: 'ctf' as const, inMode: 30, uncertainty: .2, tentative: false });

test('the estimate of the AI stays above the stars, says how it moved, and only the tooltip of the stars says his number', async () => {
  await open({ items: [map('rated', 1, { rating: 4.5, quality: hint(3.21, 2.9) }), map('open', 1, { quality: hint(3.6) })] });
  const [rated, unrated] = ['rated', 'open'].map(id => get('any', 'Rating of ' + id).parentElement!.parentElement!);
  assert.match(rated.textContent!, /AI ≈ 3\.2 ★ ▲ 0\.3/);
  assert.match(unrated.textContent!, /AI ≈ 3\.6 ★$/);
  const title = (row: Element) => row.querySelector('[title*="AI prediction"]')!.getAttribute('title')!;
  assert.match(title(rated), /if it did not know your stars.*\n.*Only your stars are saved.*\n.*it was 2\.9 ★, now it is 3\.2 ★/);
  assert.doesNotMatch(title(unrated), /did not know|it was/);
  const star = (id: string, n: number) => get('button', `Rate ${n} out of 5`, get('any', 'Rating of ' + id)).title;
  assert.equal(star('rated', 4.5), 'Your rating: 4.5 ★');
  assert.equal(star('rated', 3), 'Your rating: 4.5 ★ · a click here gives 3 ★');
  assert.equal(star('open', 3), 'Rate 3 out of 5');
  assert.doesNotMatch(text(), /You 4\.5|Your rating/);
});

test('after a star one line says what the AI had expected and which maps it now sees differently; their names open them', async (t) => {
  const crc32 = parsePmsFull(bytes).crc32, moved = { count: 214, most: [['far', 2.9, 3.4], ['near', 3.8, 3.5]].map(([id, from, to]) => ({ map: map(String(id), 1, { crc32 }), from, to })) };
  const items = [map('a', 1, { crc32, quality: hint(3.6) }), map('b', 1, { crc32 })], asked: TrainingPageRequest[] = [];
  let given = false;
  const server = serve({
    '/api/library/training/page': (request: unknown) => {
      asked.push(request as TrainingPageRequest);
      return { revision: given ? 2 : 1, since: 1, selection: 'x', total: 2, offset: 0, aiState: 'empty', categories: [category(1, 'CTF', 'ctf')], items, ...(given && { moved }),
        also: ((request as TrainingPageRequest).also ?? []).map(id => map(id, 1, { crc32, rating: 5 })) };
    },
    '/api/library/training/edit': () => { given = true; return { revision: 2, count: 1 }; },
    '/api/library/training/missing': () => Response.json(null), '/api/library/training/revision': { revision: 1 }, '/api/library/training/lists': [],
    '/api/admin/generator/activity': { pending: 0, goal: 20, running: false },
    ...Object.fromEntries(['a', 'b', 'far', 'near'].map(id => [`/api/maps/${id}/raw`, () => new Response(new Uint8Array(bytes))])),
  });
  t.after(server.restore);
  await render(createElement(TrainingLibraryModal, { query: {}, ids: [], activeId: null, onClose() {} }));
  await settle(300);
  await click(get('button', 'Enlarge a without leaving the list'));
  await settle(60);
  const preview = () => get('dialog', 'Map preview in the ratings window'), line = () => preview().lastElementChild!.lastElementChild!.textContent!.replace(/\s+/g, ' ').trim();
  assert.equal(line(), '', 'its place is there');
  await press('4', { on: preview(), code: 'Digit4' });
  await settle(500);
  assert.equal(line(), 'The AI had expected 3.6 ★. Because of your stars it now sees 214 maps differently, most of all far (2.9 → 3.4), near (3.8 → 3.5)');
  assert.equal(asked.at(-1)!.since, 1);
  await click(get('button', 'far'));
  await settle(60);
  const shown = () => preview().querySelector('h3')!.textContent;
  assert.equal(shown(), 'far');
  assert.match(line(), /^a: the AI had expected 3\.6 ★\./);
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    await press(key, { on: preview() });
    assert.equal(shown(), 'a', key);
    await click(get('button', 'far'));
    await settle(60);
  }
  await press('5', { on: preview(), code: 'Digit5' });
  await settle(500);
  assert.deepEqual(asked.at(-1)!.also, ['far']);
  assert.equal(shown(), 'far');
  assert.equal(get('button', 'Rate 5 out of 5', get('any', 'Rating of far')).getAttribute('aria-pressed'), 'true');
});

test('his stars and his category are asked with one click each, and the excluded maps by themselves', async () => {
  const asked: TrainingPageRequest[] = [], ownWord = () => asked.at(-1)!.filter.ownWord;
  await open({ items: [map('a')], ownWords: { excluded: 5, both: 1200, stars: 3, category: 20, neither: 400 } }, undefined, request => asked.push(request as TrainingPageRequest));
  const group = (name: string) => document.querySelector<HTMLElement>(`[role=group][aria-label="${name}"]`)!, on = () => all('button').filter(one => one.getAttribute('aria-pressed') === 'true').map(one => one.textContent);
  const choose = async (button: HTMLElement) => { await click(button); await settle(300); };
  assert.deepEqual(all('button', undefined, group('My stars')).map(one => one.textContent), ['Every map', 'Given 1,203', 'No stars 420']);
  await choose(get('button', /^No stars/));
  await choose(get('button', /^No category/));
  assert.deepEqual([ownWord(), on()], [{ stars: 'without', category: 'without' }, ['No stars 400', 'No category 400']], 'each number is what a click there shows');
  await choose(get('button', /^Given/));
  assert.deepEqual(ownWord(), { stars: 'with', category: 'without' });
  await choose(get('button', /^Excluded maps/));
  assert.deepEqual([ownWord(), on()], ['excluded', ['Excluded maps 5']]);
  await choose(get('button', 'Every map', group('My stars')));
  assert.deepEqual([ownWord(), on()], [undefined, ['Every map', 'Every map']], 'every map is also the way back from the excluded ones');
  await choose(get('button', /^Excluded maps/));
  await choose(get('button', /^Chosen/));
  assert.deepEqual([ownWord(), on()], [{ category: 'with' }, ['Every map', 'Chosen 1,220']]);
  await choose(get('button', 'Every map', group('My category')));
  assert.equal(ownWord(), undefined);
});

test('the maps where he and the AI part most are an order of their own', async () => {
  const asked: TrainingPageRequest[] = [];
  await open({ items: [map('a', 1, { rating: 1, quality: hint(4) })], quality: { ratings: 30, families: 30, detailed: true, suggested: 9 } }, undefined, request => asked.push(request as TrainingPageRequest));
  await click(get('button', /^No stars/));
  await type(get('field', 'Order of the maps'), 'differs');
  await settle(300);
  assert.deepEqual([asked.at(-1)!.filter.qualityOrder, asked.at(-1)!.filter.ownWord], ['differs', undefined], 'only rated maps can differ');
});

test('a saved list goes on where he stopped: only S leaves a map out for good, the arrow does not', async (t) => {
  const { keys, shown, done, drawn, again } = await rateIn(t, { pageMs: 60 });
  const editor = async () => { await click(get('button', 'More filters')); await click(get('button', 'Rate from list')); await done(); };
  await editor();
  await type(get('field', 'Map names'), 'ctf_04\nctf_02\nctf_01\nctf_03');
  await type(get('field', 'List name'), 'Friday');
  await click(get('button', /^Save (list|as new)/));
  await done();
  await click(get('button', 'Resume'));
  await done();
  await click(get('button', /^Rate in order/));
  await drawn();
  assert.equal(shown(), 'ctf_04');
  await keys('ArrowRight');
  await done();
  assert.equal(shown(), 'ctf_02');
  await keys('s');
  await done();
  assert.equal(shown(), 'ctf_01');
  await done();
  await again();
  await editor();
  await click(get('button', 'Resume'));
  await done();
  await drawn();
  assert.equal(shown(), 'ctf_01', 'the queue is open at the same map');
  assert.match(text(), /Remaining · 3/);
  await keys('3');
  await done();
  assert.equal(shown(), 'ctf_03');
  await keys('4');
  await done();
  assert.equal(shown(), 'ctf_04', 'the one put aside comes back, the one left out does not');
});

test('the junk key excludes and deletes one map after another with the stars before it saved, and one key takes each back', async (t) => {
  const { enlarge, keys, shown, stars, bin, maps, done, drawn } = await rateIn(t, { count: 5 });
  await enlarge('ctf_01');
  await keys('4', 'Delete');
  // The next map is there at once and takes the key while the first one is still on its way
  assert.equal(shown(), 'ctf_02');
  await keys('Delete');
  await done();
  assert.deepEqual([shown(), bin.map(({ map }) => map.id), maps.length], ['ctf_03', ['ctf_01', 'ctf_02'], 3]);
  await keys('Backspace');
  await done();
  assert.deepEqual([shown(), stars()], ['ctf_02', {}], 'the last one is back on the screen, without the exclusion');
  await drawn();
  await keys('Backspace');
  await done();
  assert.deepEqual([shown(), stars(), bin.length], ['ctf_01', { ctf_01: 4 }, 0], 'with its stars');
  // The step before is the star itself
  await keys('Backspace');
  await done();
  assert.deepEqual([stars(), maps.map(({ id }) => id)], [{}, ['ctf_00', 'ctf_01', 'ctf_02', 'ctf_03', 'ctf_04']]);
});

test('a star given after the junk key is undone before it', async (t) => {
  const { enlarge, keys, shown, stars, bin, done } = await rateIn(t, { count: 4 });
  await enlarge('ctf_00');
  await keys('Delete', '3');
  await done();
  assert.deepEqual([shown(), stars(), bin.length], ['ctf_01', { ctf_01: 3 }, 1]);
  await keys('Backspace');
  await done();
  assert.deepEqual([stars(), bin.length], [{}, 1]);
  await click(get('button', /Undo · ctf_00 excluded and deleted/));
  await done();
  assert.deepEqual([shown(), bin.length], ['ctf_00', 0]);
});

test('among unrated maps the junk key brings the next one, and at the end of a page none is passed over', async (t) => {
  const { keys, shown, bin, done, enlarge, drawn } = await rateIn(t, { count: TRAINING_PAGE_SIZE + 3 });
  await click(get('button', /Rate these maps/));
  await drawn();
  const first = shown();
  await keys('Delete');
  await done();
  assert.deepEqual([bin.map(({ map }) => map.id), shown() === first], [[first], false]);
  await press('Escape');
  const left = 'ctf_' + (first === 'ctf_00' ? TRAINING_PAGE_SIZE : TRAINING_PAGE_SIZE - 1);
  await enlarge(left);
  await keys('Delete');
  await done();
  assert.equal(shown(), 'ctf_' + (Number(left.slice(4)) + 1));
});

test('a map that came with the game goes to the bin only after a question', async (t) => {
  const { enlarge, keys, shown, stars, bin, maps, done, preview } = await rateIn(t, { count: 3 });
  Object.assign(maps[0], { isVanillaMap: true });
  await press('Escape');
  await click(get('button', /^No stars/));
  await done();
  await enlarge('ctf_00');
  await press('Delete', { on: preview() });
  const question = () => get('dialog', 'Junk');
  assert.match(question().textContent!, /ctf_00This is one of the maps that come with Soldat\./);
  await click(get('button', 'Cancel', question()));
  await done();
  assert.deepEqual([bin.length, shown(), stars(), all('dialog', 'Junk')], [0, 'ctf_00', {}, []]);
  await click(get('button', /^Junk/, preview()));
  await click(get('button', 'Junk', question()));
  await done();
  assert.deepEqual([bin.map(({ map }) => map.id), shown()], [['ctf_00'], 'ctf_01']);
  // The others go without one
  await keys('Delete');
  await done();
  assert.deepEqual([bin.length, all('dialog', 'Junk')], [2, []]);
});

test('without map management the junk key says where to switch it on, and a map in use stays with what he said of it', async (t) => {
  const { enlarge, shown, bin, files, again, done, stars, preview } = await rateIn(t, { count: 3 });
  files.enabled = false;
  await again();
  await enlarge('ctf_00');
  await click(get('button', /^Junk/, preview()));
  await done();
  assert.deepEqual([bin.length, shown(), /Map management is off — turn it on in Settings\./.test(preview().textContent!)], [0, 'ctf_00', true]);
  await press('Escape');
  files.enabled = true;
  files.inUse = 'ctf_00';
  await again();
  await enlarge('ctf_00');
  await press('Delete', { on: preview() });
  await done();
  assert.match(preview().textContent!, /ctf_00\.pms is open in another program\./);
  await click(get('button', 'Reload', preview()));
  await done();
  assert.deepEqual([bin.length, stars()], [0, {}]);
});

test('the window says which maps renamed outside the program have their stars again, until he has closed that line', async (t) => {
  const { files, again } = await rateIn(t, { count: 2 });
  files.found = [{ old: 'ctf_old', name: 'ctf_00' }, { old: 'ctf_older', name: 'ctf_01' }];
  await again();
  assert.match(text(), /2 maps you renamed outside the program have your stars and categories again: ctf_old → ctf_00, ctf_older → ctf_01\./);
  await click(get('button', 'Close', all('any', /^2 maps you renamed/)[0]));
  await again();
  assert.doesNotMatch(text(), /renamed outside the program/);
});

test('undo pressed several times in a row takes back the last steps in their order and no older star', async (t) => {
  const { enlarge, keys, shown, stars, bin, files, done, drawn, preview } = await rateIn(t, { count: 6 });
  files.undoMs = 150;
  await enlarge('ctf_00');
  await keys('4');
  await done();
  await press('ArrowRight', { on: preview() });
  await drawn();
  await keys('Delete', 'Delete');
  await done();
  assert.deepEqual([shown(), stars(), bin.length], ['ctf_03', { ctf_00: 4 }, 2]);
  await press('Backspace', { on: preview() });
  await press('Backspace', { on: preview() });
  await done();
  await done();
  assert.deepEqual([stars(), bin.length, /changed|Reload/.test(preview().textContent!)], [{ ctf_00: 4 }, 0, false]);
});

test('undo pressed right after a star takes back that star', async (t) => {
  const { enlarge, stars, done, drawn, preview } = await rateIn(t, { count: 4 });
  await enlarge('ctf_00');
  await press('4', { on: preview(), code: 'Digit4' });
  await done();
  await press('ArrowRight', { on: preview() });
  await drawn();
  await press('3', { on: preview(), code: 'Digit3' });
  await press('Backspace', { on: preview() });
  await done();
  await done();
  assert.deepEqual([stars(), all('button', 'Reload').length], [{ ctf_00: 4 }, 0]);
});

/** The sheet of pictures over the window: what stands on it, and keys pressed there */
function sheetOf() {
  const sheet = () => get('dialog', 'Sheet of pictures'), cards = () => all('any', undefined, sheet()).filter((one) => one.getAttribute('role') === 'group' && /^ctf_|^$/.test(one.getAttribute('aria-label') ?? ''));
  return {
    sheet, names: () => cards().map((one) => one.getAttribute('aria-label') ?? ''), card: (id: string) => cards().find((one) => one.getAttribute('aria-label') === id)!,
    chosen: () => cards().find((one) => one.getAttribute('aria-current'))?.getAttribute('aria-label'),
    keys: async (...names: string[]) => { for (const key of names) { await press(key, { on: sheet(), code: /^\d$/.test(key) ? 'Digit' + key : key }); await settle(30); } },
    dimmed: () => cards().filter((one) => one.querySelector('.opacity-30')).map((one) => one.getAttribute('aria-label')),
  };
}

test('a sheet has about 24 pictures on a full screen and none narrower than 240 px', () => {
  assert.deepEqual(sheetLayout(1920, 1010), { columns: 6, size: 24 });
  for (const [width, height] of [[2560, 1300], [1440, 800], [1300, 700], [800, 900], [400, 800]]) {
    const { columns, size } = sheetLayout(width, height);
    assert.ok((width - 24 - 8 * (columns - 1)) / columns >= 240, `${width} px: ${columns} columns`);
    assert.ok(size >= columns && size <= 40 && size % columns === 0);
  }
  assert.ok(Math.abs(sheetLayout(2560, 1300).size - 24) < 6);
});

test('on the sheet keys rate one picture after another, nothing moves among the maps without stars, and the next sheet passes none over', async (t) => {
  const { stars, bin, done, asked } = await rateIn(t, { count: 45 });
  await click(get('button', /^No stars/));
  await done();
  await click(get('button', 'Sheet of pictures'));
  await done();
  const { names, keys, chosen, dimmed, sheet, card } = sheetOf(), first = names(), size = first.length;
  assert.deepEqual([first[0], chosen(), size], ['ctf_00', 'ctf_00', sheetLayout(1440, 900).size]);
  const pages = asked.page;
  await keys('4', 'ArrowRight', 'x', 'ArrowRight', 'Delete', 'ArrowRight');
  await press('3', { on: sheet(), code: 'Digit3', shiftKey: true });
  await done();
  await done();
  assert.deepEqual(stars(), { ctf_00: 4, ctf_01: 'exclude', ctf_03: 2.5 });
  assert.deepEqual([bin.map(({ map }) => map.id), names().filter((id) => id !== 'ctf_02').length, asked.page - pages < 5], [['ctf_02'], size, true]);
  assert.deepEqual([names()[0], names()[2], names()[4], dimmed()], ['ctf_00', '', 'ctf_04', ['ctf_00', 'ctf_01', 'ctf_03']], 'they stay in their places');
  assert.ok(card('ctf_00').querySelector('[title="Your rating: 4 ★"]'), 'with the stars on top');
  // The next maps are there at once
  await press('PageDown', { on: sheet() });
  assert.equal(names()[0], 'ctf_' + size);
  assert.equal(chosen(), 'ctf_' + (size + 3));
  await keys('PageUp', 'Backspace', 'Backspace');
  await done();
  await done();
  assert.deepEqual([stars(), bin.length, names()[2], chosen()], [{ ctf_00: 4, ctf_01: 'exclude' }, 0, 'ctf_02', 'ctf_02'], 'the last two are taken back, in their order');
});

test('Space opens the chosen picture large, the arrows go on there, and Space comes back to the picture', async (t) => {
  const { stars, done, shown, preview, drawn } = await rateIn(t, { count: 30 });
  await click(get('button', 'Sheet of pictures'));
  await done();
  const { keys, chosen, card } = sheetOf();
  await act(async () => { card('ctf_05').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); });
  assert.equal(chosen(), 'ctf_05', 'the mouse chooses');
  await keys(' ');
  await drawn();
  assert.equal(shown(), 'ctf_05');
  assert.match(preview().textContent!, /6 \/ 30/);
  await press('5', { on: preview(), code: 'Digit5' });
  await press('ArrowRight', { on: preview() });
  await drawn();
  assert.equal(shown(), 'ctf_06');
  await press('Delete', { on: preview() });
  await settle(60);
  await drawn();
  assert.equal(shown(), 'ctf_07', 'after the junk key the next one');
  await press(' ', { on: preview() });
  await done();
  assert.deepEqual([all('dialog', 'Map preview in the ratings window').length, chosen(), stars()], [0, 'ctf_07', { ctf_05: 5 }]);
  await act(async () => { get('button', 'Enlarge ctf_08 without leaving the list', card('ctf_08')).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })); });
  await drawn();
  assert.equal(shown(), 'ctf_08', 'a double click does the same');
});

test('the list stands where the sheet was left', async (t) => {
  const { done, rows } = await rateIn(t, { count: 40 });
  await click(get('button', 'Sheet of pictures'));
  await done();
  const { keys, chosen } = sheetOf();
  await keys('End');
  await done();
  assert.equal(chosen(), 'ctf_39');
  await press('Escape');
  await done();
  assert.ok(rows().includes('ctf_39'));
});

test('the sheet follows the shuffled order and the queue of the window', async (t) => {
  const { done, stars } = await rateIn(t, { count: 20 });
  const { names, sheet } = sheetOf();
  await click(get('button', 'Rate 4 out of 5', get('any', 'Rating of ctf_00')));
  await done();
  await click(get('button', 'Sheet of pictures'));
  await done();
  await click(get('button', 'Shuffle list', sheet()));
  await done();
  const shuffled = names();
  assert.notDeepEqual(shuffled, [...shuffled].sort());
  await click(get('checkbox', 'Hide already rated', sheet()));
  await done();
  assert.equal(names().includes('ctf_00'), false);
  await press('Escape');
  await done();
  await click(get('button', 'Unrated maps as a sheet of pictures'));
  await done();
  assert.equal(all('checkbox', 'Hide already rated', sheet()).length, 0);
  assert.match(sheet().textContent!, /\/ 19/);
  assert.deepEqual(stars(), { ctf_00: 4 });
});

test('without map management the junk button of the sheet says where to switch it on', async (t) => {
  const { files, again, done, bin } = await rateIn(t, { count: 3 });
  files.enabled = false;
  await again();
  await click(get('button', 'Sheet of pictures'));
  await done();
  const { sheet, card } = sheetOf();
  await click(get('button', 'Junk', card('ctf_01')));
  await done();
  assert.match(sheet().textContent!, /Map management is off/);
  assert.equal(bin.length, 0);
});
