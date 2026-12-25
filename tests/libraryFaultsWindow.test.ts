import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { all, click, get, press, render, serve, settle, unnamed } from './dom';
import { createElement } from 'react';
import { FaultsPanel } from '../src/client/components/FaultsPanel';
import { seenChanges } from '../src/client/components/ShowChanges';
import type { FaultyMap, LibraryFaults, LibraryMoveResult, RepairedMaps } from '../src/shared/apiTypes';
import { repairedWith, repairFaults, type FaultKind, type MapFaults } from '../src/shared/mapFaults';
import type { NearCopyMember } from '../src/shared/nearCopyTypes';
import { parsePmsFull } from '../src/shared/pmsParser';
import { cellAt, emptyCell, faultyMap, turnOutward } from './fixtures/faults';

const text = () => document.body.textContent!.replace(/\s+/g, ' ');
const faulty = (id: string, faults: MapFaults, own: Partial<FaultyMap> = {}): FaultyMap => ({ id, key: id + '/1', name: id, crc32: 1, hasThumbnail: true, faults, ...own });
const MAPS = [
  faulty('ctf_best', { walls: 3, gaps: 40 }, { record: { rating: 5 } }), faulty('ctf_open', { walls: 200, bottomless: true }),
  faulty('ctf_thick', { gaps: 1 }), faulty('ctf_done', { gaps: 7 }, { copies: [{ id: 'ctf_done_f', name: 'ctf_done_f', kinds: ['gaps'] }] }),
];

/** The tab over a made-up library; a repair and a deletion change it as the server would */
async function openPanel(t: TestContext, first: LibraryFaults[] = [], manage = true) {
  const state = { maps: structuredClone(MAPS), undone: 0 }, waiting = [...first], removed: Array<[string[], LibraryMoveResult]> = [];
  const { calls, restore } = serve({
    'GET /api/library/faults': () => waiting.shift() ?? { maps: state.maps, unread: 0, unreadable: 2 },
    'POST /api/library/faults': { ok: true },
    'GET /api/library/manage': { enabled: manage },
    'POST /api/library/training/estimates': { estimates: {} },
    'POST /api/library/faults/repair': (body: unknown) => {
      const { kind, maps } = body as { kind: FaultKind; maps: string[][] }, broken = maps.filter(([id]) => id === 'ctf_open');
      const copies = maps.filter(([id]) => id !== 'ctf_open').map(([id]) => ({ id, name: id, copy: { id: id + '_f', name: id + '_f' }, repaired: { [kind]: state.maps.find((map) => map.id === id)!.faults[kind] } }));
      for (const { id, copy } of copies) state.maps.find((map) => map.id === id)!.copies = [{ ...copy, kinds: [kind] }];
      return { copies, failed: broken.map(([id]) => ({ name: id, error: 'The disk is full.' })), meta: {} } as unknown as RepairedMaps;
    },
    'POST /api/library/near-copies/selected': (body: unknown) => ({ steps: [], apart: [], unreadable: [], members: (body as { ids: string[] }).ids.map((id): NearCopyMember =>
      ({ id, name: id, file: id + '.pms', key: id + '/1', size: 1, mtimeMs: 0, polygons: 1, props: 1, waypoints: 0, gameplay: '', suggested: false })).reverse() }),
    'GET /api/library/near-copies/compare': { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true,
      differences: [{ message: '{label}: {left} → {right}', params: { label: 'Walls players walk through', left: 3, right: 0 } }] },
    'POST /api/library/delete': (body: unknown) => ({ moved: (body as { mapIds: string[] }).mapIds.length, failed: [], backupDir: 'C:\\bin', undo: { folder: 'bin' }, meta: {} }),
  });
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => /\/api\/(maps|assets|thumbnails)/.test(String(input)) ? new Response('', { status: 404 }) : answer(input, init)) as typeof fetch;
  t.after(restore);
  const panel = () => createElement(FaultsPanel, { undone: state.undone, onMetaUpdated() {}, onMapsRemoved: (ids, _partial, result) => removed.push([ids, result]), onUndo: () => { state.undone++; } });
  const page = await render(panel());
  await settle();
  const sent = (path: string) => calls.filter((call) => call.method === 'POST' && call.path === '/api/library/' + path).map(({ body }) => body as Record<string, unknown>);
  return { state, removed, sent, again: async () => { await page.rerender(panel()); await settle(20); } };
}
const rows = () => all('checkbox').map((box) => box.closest('li')!.textContent!.replace(/\s+/g, ' '));

test('the search begins with a click, says how far it is and can be stopped', async (t) => {
  const { sent } = await openPanel(t, [{ maps: [], unread: 13520, unreadable: 0 }, { done: 40, total: 13520 }, { done: 80, total: 13520 }, { maps: [], unread: 13400, unreadable: 0 }]);
  assert.equal(all('radio').length, 0, 'nothing is claimed about maps nobody looked at');
  await click(get('button', 'Look for faults in 13,520 maps'));
  await settle(20);
  assert.deepEqual(sent('faults'), [{}]);
  await click(get('button', /Look for faults in 13,400 maps/));
  await settle(20);
  assert.match(get('radio', /Walls players walk through/).textContent!, /2$/);
});

test('each kind has its list, the best maps first, and says what is wrong', async (t) => {
  await openPanel(t);
  assert.deepEqual(all('radio').map((one) => one.textContent), ['Walls players walk through 2', 'Gaps inside walls 3', 'Broken bot paths 0', 'Scenery nobody can see 0']);
  assert.match(rows()[0], /ctf_best3 polygons stop nobody.*Repair/);
  assert.match(rows()[1], /ctf_opennothing is solid: players fall through the whole map/);
  assert.match(text(), /2 maps are damaged/);
  await click(get('radio', /Gaps inside walls/));
  assert.deepEqual(rows().map((row) => row.replace(/Repair.*|Compare.*/, '')), ['ctf_best40 gaps', 'ctf_thick1 gap', 'ctf_done7 gapsrepaired copy: ctf_done_f']);
  assert.ok((get('checkbox', 'ctf_done') as HTMLInputElement).disabled);
  await click(get('radio', /Broken bot paths/));
  assert.match(text(), /No map of the library has this fault\./);
  assert.deepEqual(unnamed(), []);
});

test('a repaired map that lay in the library before stays when the new copies go again', async (t) => {
  const { sent } = await openPanel(t), ask = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const answer = await ask(input, init);
    if (!String(input).endsWith('/faults/repair')) return answer;
    const body = await answer.json() as RepairedMaps;
    return Response.json({ ...body, copies: [...body.copies, { id: 'ctf_open', name: 'ctf_open', copy: { id: 'ctf_old_f', name: 'ctf_old_f' }, repaired: { walls: 1 }, already: true }] });
  }) as typeof fetch;
  await click(get('button', 'Tick those shown below'));
  await click(get('button', 'Write repaired copies of 2 maps'));
  await settle(20);
  await click(get('button', 'Remove these copies again'));
  await settle(20);
  assert.match(JSON.stringify(sent('delete')), /ctf_best_f/);
  assert.doesNotMatch(JSON.stringify(sent('delete')), /ctf_old_f/);
});

test('ticked maps get copies only; what failed is said, and the copies can go again', async (t) => {
  const { sent, removed } = await openPanel(t);
  await click(get('button', 'Tick those shown below'));
  await click(get('button', 'Write repaired copies of 2 maps'));
  await settle(20);
  assert.deepEqual(sent('faults/repair'), [{ kind: 'walls', maps: [['ctf_best', 'ctf_best/1'], ['ctf_open', 'ctf_open/1']] }]);
  assert.match(text(), /1 repaired copy is in the library.*ctf_best → ctf_best_f: 3 polygons stop nobody.*ctf_open: The disk is full\./);
  assert.deepEqual([all('dialog').length, sent('delete').length], [0, 0], 'no map is replaced');
  await click(get('button', 'Remove these copies again'));
  await settle(20);
  assert.deepEqual([sent('delete')[0].mapIds, removed.map(([ids]) => ids)], [['ctf_best_f'], [['ctf_best_f']]]);
});

test('a stop lets the portion that was sent finish, so that its copies are told', async (t) => {
  await openPanel(t);
  const ask = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (!String(input).endsWith('/faults/repair')) return ask(input, init);
    const answer = await ask(input, init);
    await new Promise((resolve) => setTimeout(resolve, 60));
    // As the browser does it: what the server wrote stays written, and only its answer is lost
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return answer;
  }) as typeof fetch;
  await click(get('checkbox', 'ctf_best'));
  await click(get('button', 'Write a repaired copy of 1 map'));
  await click(get('button', 'Stop'));
  await settle(120);
  assert.match(text(), /1 repaired copy is in the library.*ctf_best → ctf_best_f/);
  assert.ok(get('button', 'Remove these copies again'));
});

test('a search that ended early says so and can be started again', async (t) => {
  await openPanel(t, [{ done: 40, total: 13520 }, Response.json({ error: 'The search for faults ended early.' }, { status: 500 }) as unknown as LibraryFaults, { maps: [], unread: 13480, unreadable: 0 }]);
  await settle(20);
  assert.match(text(), /ended early/);
  assert.equal(document.querySelector('progress'), null, 'nothing is being read any more');
  assert.ok(get('button', 'Look for faults in 13,480 maps'));
});

test('one repair opens the comparison; the original is replaced only by a second step, which an undo takes back', async (t) => {
  const { sent, removed, state, again } = await openPanel(t);
  await click(get('button', 'Repair', get('checkbox', 'ctf_best').closest('li')!));
  await settle(400);
  const window = get('dialog', 'Compare a map with its repaired copy');
  assert.match(window.textContent!, /ctf_best.*ctf_best_f.*Walls players walk through: 3 → 0/);
  assert.match(window.textContent!, /If one of them hid a secret way/);
  assert.equal(get('button', 'Show changes', window).getAttribute('aria-pressed'), 'true');
  assert.equal(sent('delete').length, 0);
  await press('ArrowRight', { on: window });
  await settle(20);
  assert.deepEqual(sent('delete'), [{ mapIds: ['ctf_best'], kept: [['ctf_best', 'ctf_best_f']], names: [['ctf_best_f', 'ctf_best']], files: [['ctf_best', 'ctf_best/1'], ['ctf_best_f', 'ctf_best_f/1']] }]);
  assert.deepEqual(removed.map(([ids]) => ids), [['ctf_best']]);
  assert.match(text(), /That was the last repaired copy\./);
  await click(get('button', 'Undo'));
  assert.equal(state.undone, 1);
  await again();
  await settle(400);
  await click(get('button', 'Throw the copy away'));
  await settle(20);
  assert.deepEqual([sent('delete')[1].mapIds, sent('delete')[1].names], [['ctf_best_f'], []]);
});

test('without map management copies can be written and compared, and nothing can be replaced', async (t) => {
  await openPanel(t, [], false);
  await click(get('radio', /Gaps inside walls/));
  await click(get('button', 'Compare', get('checkbox', 'ctf_done').closest('li')!));
  await settle(400);
  const window = get('dialog', 'Compare a map with its repaired copy');
  assert.doesNotMatch(window.textContent!, /secret way/, 'filled gaps close nothing');
  assert.match(window.textContent!, /Turn on Map management in Settings/);
  assert.ok((get('button', 'Replace the original') as HTMLButtonElement).disabled);
  await click(get('button', /Keep both/));
  assert.equal(all('dialog').length, 0);
});

test('the repaired ground is marked on both maps, though the pictures are the same', () => {
  const bytes = faultyMap((map) => { turnOutward(map, 2); emptyCell(map, cellAt(-100, 200)); }), map = parsePmsFull(bytes);
  const marked = (kind: FaultKind) => {
    const copy = parsePmsFull(repairFaults(bytes, repairedWith(kind))), { polygons, scenery, objects, bots } = seenChanges(map, copy, undefined, false);
    assert.deepEqual([scenery, objects, bots].map((one) => one.changed.length + one.left.length + one.right.length), [0, 0, 0]);
    return polygons.changed.map(([left, right]) => [map.polygons.indexOf(left as never), copy.polygons.indexOf(right as never)]);
  };
  assert.deepEqual(marked('walls'), [[1, 1], [2, 2]]);
  assert.deepEqual(marked('gaps'), [[1, 1]]);
});
