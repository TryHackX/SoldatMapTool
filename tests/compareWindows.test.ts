import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { graphics, turnWheel } from './graphicsCard';
import { act, all, click, get, press, render, serve, settle } from './dom';
import { createElement, useState } from 'react';
import { LibraryToolsModal } from '../src/client/components/LibraryToolsModal';
import type { RandomName } from '../src/shared/apiTypes';
import { CompareWindow } from '../src/client/components/NearCopyCompare';
import { SelectedPairs } from '../src/client/components/SelectedMapsCompare';
import { UndoBar } from '../src/client/components/UndoBar';
import { changeAreas } from '../src/client/utils/changeAreas';
import { afterDecision, firstPair, lastPair, stepPair } from '../src/client/utils/comparePairs';
import { pairFrames } from '../src/client/utils/stageCamera';
import { clearClientMapCaches } from '../src/client/utils/mapCache';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { useModalDismiss } from '../src/client/utils/useModalDismiss';
import { useUndoSteps } from '../src/client/utils/useUndoSteps';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import type { PmsMapData } from '../src/shared/pmsParser';
import { hasRandomEnding, nameInAdvance, namesInAdvance } from '../src/shared/mapNames';
import { normalNames, suggestionReason, withNames, withoutMembers, withoutPair, type NearCopyGroup, type NearCopyMember, type NearCopyReport } from '../src/shared/nearCopyTypes';
import { inEnglish } from '../src/shared/i18n';

const member = (id: string, own: Partial<NearCopyMember> = {}): NearCopyMember => ({ id, name: id, file: 'C:\\maps\\' + id + '.pms', size: 2048, mtimeMs: 0, key: id + '/1', polygons: 10,
  props: 2, waypoints: 0, gameplay: 'same', suggested: false, ...own });
/** A group in which every map is a copy of every other one; the first map is the suggestion */
const group = (ids: string[], own: Record<string, Partial<NearCopyMember>> = {}): NearCopyGroup => ({ best: 1, members: ids.map((id, i) => member(id, { suggested: !i, ...own[id] })),
  pairs: ids.flatMap((a, i) => ids.slice(i + 1).map((b) => ({ a, b, score: 1 }))) });
const ids = (groups: NearCopyGroup[]) => groups.map(({ members }) => members.map(({ id }) => id).join(' '));

test('a random ending is a piece of a checksum, and the normal name is chosen in advance only when the map that stays has one', () => {
  for (const name of ['ctf_ex1_7aa8e487', 'ctf_kostar_98a96', 'inf_da89', 'ctf_jungul_CBAFE', 'area51_60144992']) assert.ok(hasRandomEnding(name), name);
  for (const name of ['arena_2010', 'ctf_dust_2004', 'ctf_ash', 'tw_cafe', 'ctf_ab12cd', 'ctf_7aa8e487x', '7aa8e487']) assert.ok(!hasRandomEnding(name), name);
  assert.deepEqual([nameInAdvance('ctf_ex1_7aa8e487', ['ctf_ex1']), nameInAdvance('ctf_ex1', ['ctf_ex1_7aa8e487']), nameInAdvance('ctf_a', ['ctf_b']),
    nameInAdvance('ctf_a_98a96', ['ctf_a_98a97', 'ctf_a'])], ['ctf_ex1', 'ctf_ex1', 'ctf_a', 'ctf_a']);
  const copies = group(['ctf_a_98a96', 'ctf_a', 'ctf_a_p']);
  assert.deepEqual(normalNames([copies, group(['ctf_b', 'ctf_b_98a96'])], new Set(['ctf_a', 'ctf_b_98a96'])), [['ctf_a_98a96', 'ctf_a']]);
  copies.members[1].file = 'D:\\archive\\ctf_a.pms';
  assert.deepEqual(normalNames([copies], new Set(['ctf_a'])), [], 'the name is free in the other folder only');
});

test('a first name that is free is chosen before all others, never one too long for the servers and never twice', () => {
  assert.deepEqual([nameInAdvance('ctf_kostar_98a96', ['ctf_kostar'], 'ctf_Kostarica'), nameInAdvance('ctf_kostar_98a96', ['ctf_b_1a27f'], 'ctf_Kostarica'), nameInAdvance('ctf_kostar', ['ctf_x'], 'ctf_Kostarica'),
    nameInAdvance('ctf_a_98a96', ['ctf_a'], 'ctf_A_very_long_name'), nameInAdvance('ctf_a_98a96', [], 'ctf_A_very_long_name')], ['ctf_Kostarica', 'ctf_Kostarica', 'ctf_kostar', 'ctf_a', 'ctf_a_98a96']);
  assert.deepEqual(namesInAdvance([{ name: 'dm_a_98a96', go: ['dm_a'], firstName: 'dm_Arena' }, { name: 'dm_a_98a97', go: ['dm_ar'], firstName: 'dm_arena' }]), ['dm_Arena', 'dm_ar']);
  // Another group no longer offers a name that was given
  const [first, second] = withNames([group(['a_98a96', 'b'], { a_98a96: { firstName: 'Arena' } }), group(['c_98a96', 'd'], { c_98a96: { firstName: 'arena' } })], [{ from: 'a_98a96', id: 'Arena', name: 'Arena', file: 'Arena.pms' }]);
  assert.deepEqual([first.members[0].name, first.members[0].firstName, second.members[0].firstName], ['Arena', undefined, undefined]);
});

test('the suggestion says what decided: his word, then the name, then the age of the file', () => {
  const why = (own: Record<string, Partial<NearCopyMember>>, names = ['ctf_a', 'ctf_b']) => { const reason = suggestionReason(group(names, own).members); return reason && inEnglish(reason); };
  assert.equal(why({ ctf_a: { keep: 3 }, ctf_b: { keep: 2 } }), 'you rated it or gave it a category');
  assert.equal(why({ ctf_a: { keep: 2 } }), 'you excluded it from training');
  assert.equal(why({ ctf_a: { keep: 1 } }), 'it is a favourite or has your tags');
  assert.equal(why({}, ['ctf_a', 'ctf_a_98a96']), 'its name has no random ending');
  assert.equal(why({}, ['ctf_militia', 'ctf_mil']), 'its name is not cut short');
  assert.equal(why({ ctf_a: { mtimeMs: 9 } }), 'its file is newer');
  assert.equal(why({ ctf_b: { mtimeMs: 9 } }), 'you kept it just now');
});

test('the pairs of a group: the kept map stays on its side, and nothing he has passed comes up again', () => {
  const groups = [group(['a', 'b', 'c', 'd']), group(['x', 'y'])], [first] = groups;
  const ab = firstPair(first), ac = stepPair(first, ab, 1)!;
  assert.deepEqual([ab, ac, stepPair(first, ab, -1), lastPair(first).right], [{ left: 'a', right: 'b', held: 'left' }, { left: 'a', right: 'c', held: 'left' }, undefined, 'd']);
  // He passed b, then keeps the right map: it stays on the right and only d is left for it
  const kept = withoutMembers(groups, new Set(['a']), 'c');
  assert.deepEqual(afterDecision(kept, 0, first, ac, 'c', 'right'), { index: 0, shown: { left: 'd', right: 'c', held: 'right' } });
  assert.equal(stepPair(kept[0], { left: 'd', right: 'c', held: 'right' }, 1), undefined);
  // Keeping the left one against the last map leads to the next group
  assert.deepEqual(afterDecision(withoutMembers(groups, new Set(['d']), 'a'), 0, first, lastPair(first), 'a', 'left'), { index: 1, shown: { left: 'x', right: 'y', held: 'left' } });
  // A kept map may have the name of the deleted one by then
  const named = withNames(withoutMembers(groups, new Set(['a']), 'b'), [{ from: 'b', id: 'a', name: 'a', file: 'a.pms' }]);
  assert.deepEqual([ids(named), afterDecision(named, 0, first, ab, 'a', 'right').shown], [['a c d', 'x y'], { left: 'c', right: 'a', held: 'right' }]);
  // Both stay: the pair is gone from the group, and a map that nothing joins any more leaves it
  const both = withoutPair(groups, 'a', 'b');
  assert.deepEqual([ids(both), firstPair(both[0]).right, afterDecision(both, 0, first, ab, 'a', 'left').shown?.right], [['a b c d', 'x y'], 'c', 'c']);
  assert.deepEqual(ids(withoutPair(groups, 'x', 'y')), ['a b c d']);
  assert.deepEqual(ids(withoutPair([{ ...group(['a', 'b', 'c']), pairs: [{ a: 'a', b: 'b', score: 1 }, { a: 'b', b: 'c', score: 0.9 }] }], 'a', 'b')), ['b c']);
  assert.deepEqual(afterDecision([groups[0]], 1, groups[1], firstPair(groups[1]), 'x', 'left'), { index: 1, shown: undefined }, 'the end');
});

interface Options { groups?: NearCopyGroup[]; hidden?: number; answers?: Record<string, unknown> }
/** The clean-up window on the near copies, with the bar at the bottom edge as the program has it */
async function openTools(t: TestContext, { groups = [], hidden = 0, answers = {} }: Options) {
  clearClientMapCaches();
  const server = serve({
    'GET /api/library/manage': { enabled: true },
    'GET /api/library/near-copies': (_body: unknown, url: URL): NearCopyReport => ({ threshold: Number(url.searchParams.get('threshold')) / 100, maps: 9, extraCopies: 1, ms: 10, hidden,
      ...(url.searchParams.get('all') && { all: true }), groups: structuredClone(groups) }),
    'GET /api/library/near-copies/compare': { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true, differences: [] },
    'POST /api/library/near-copies/now': { gone: [], records: {} },
    'POST /api/library/near-copies/kinds': (body: unknown) => ({ kinds: (body as { pairs: unknown[] }).pairs.map(() => ({})) }),
    'POST /api/library/near-copies/decide': { ok: true },
    'POST /api/library/training/estimates': { estimates: {} },
    'POST /api/library/delete': (body: unknown) => {
      const { mapIds, names } = body as { mapIds: string[]; names: string[][] };
      const renamed = names.map(([from, name]) => ({ from, id: name, name, file: 'C:\\maps\\' + name + '.pms' }));
      return { moved: mapIds.length, failed: [], backupDir: 'C:\\backups', ...(renamed.length && { renamed }), undo: { folder: 'backups' }, meta: {} };
    },
    'POST /api/library/undo': { restored: [], moved: 0, failed: [], meta: {} },
    ...answers,
  });
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (!/\/api\/maps\//.test(String(input))) return answer(input, init);
    server.calls.push({ method: 'GET', path: decodeURIComponent(String(input)), query: new URLSearchParams(), body: undefined });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  t.after(server.restore);
  function Program({ open }: { open: boolean }) {
    const [undone, setUndone] = useState(0), steps = useUndoSteps(() => setUndone((n) => n + 1));
    return [createElement(LibraryToolsModal, { key: 'tools', open, initialTab: 'near', libraryReady: true, similarity: {} as never, undone, depth: steps.depth, onClose() {}, onMetaUpdated() {}, onStep: steps.note,
      onMapsRemoved: (gone: string[], _partial: boolean, { undo }) => steps.note({ text: 'Deleted ' + gone.join(), undo }), onUndo: steps.last && (() => void steps.undo()) }),
    createElement(UndoBar, { key: 'bar', steps })];
  }
  const page = await render(createElement(Program, { open: true }));
  await settle();
  const search = async () => { await click(get('button', 'Search')); await settle(); };
  await search();
  const dialog = () => get('dialog', 'Compare near copies');
  return {
    ...server, search, dialog, open: (open: boolean) => page.rerender(createElement(Program, { open })),
    compare: async (name = 'Compare from the first group') => { await click(get('button', name)); await settle(100); },
    key: async (key: string, wait = 100, options = {}) => { await press(key, { on: dialog(), ...options }); await settle(wait); },
    /** The names on the left and on the right */
    pair: () => [...dialog().querySelectorAll('select, strong')].map((name) => name instanceof HTMLSelectElement ? name.value : name.textContent).join(' | '),
    sent: (path: string) => server.calls.filter((call) => call.path.endsWith(path)).map(({ body }) => body),
    compared: () => server.calls.filter((call) => call.path.endsWith('/compare')).length,
  };
}
const text = () => document.body.textContent!.replace(/\s+/g, ' ');

test('the name of the map that stays is chosen in advance, stands on the buttons and changes with N', async (t) => {
  const { compare, key, dialog, sent, pair } = await openTools(t, { groups: [group(['ctf_ex1', 'ctf_ex1_7aa8e487', 'ctf_ex1_p']), group(['ctf_a_longer_name_x', 'ctf_b'])] });
  await compare();
  const chosen = () => all('radio', undefined, dialog()).filter((name) => name.getAttribute('aria-checked') === 'true').map((name) => name.textContent);
  const buttons = () => all('button', /^Keep (left|right)/, dialog()).map((button) => button.textContent);
  assert.deepEqual([chosen(), buttons()], [['ctf_ex1'], ['Keep left, delete right', 'Keep right as ctf_ex1, delete left']]);
  await key('n');
  assert.deepEqual([chosen(), buttons()], [['ctf_ex1_7aa8e487'], ['Keep left as ctf_ex1_7aa8e487, delete right', 'Keep right, delete left']]);
  await key('N');
  assert.deepEqual(chosen(), ['ctf_ex1']);
  await key('ArrowRight');
  assert.deepEqual(sent('/delete'), [{ mapIds: ['ctf_ex1'], kept: [['ctf_ex1', 'ctf_ex1_7aa8e487']], names: [['ctf_ex1_7aa8e487', 'ctf_ex1']],
    files: [['ctf_ex1', 'ctf_ex1/1'], ['ctf_ex1_7aa8e487', 'ctf_ex1_7aa8e487/1']] }]);
  assert.match(dialog().textContent!, /ctf_ex1_7aa8e487 is called ctf_ex1 now/);
  assert.equal(pair(), 'ctf_ex1_p | ctf_ex1');
  // Two normal names: each map keeps its own unless he picks one. A name the servers do not take is said to be too long.
  await key('ArrowDown');
  assert.deepEqual([pair(), chosen(), buttons()], ['ctf_a_longer_name_x | ctf_b', ['as it is called now'], ['Keep left, delete right', 'Keep right, delete left']]);
  assert.match(dialog().textContent!, /19 characters: servers take at most 16\./);
  await click(get('radio', 'ctf_b', dialog()));
  assert.deepEqual(buttons(), ['Keep left as ctf_b, delete right', 'Keep right, delete left']);
  assert.doesNotMatch(dialog().textContent!, /servers take/);
});

test('the kept map stays on its side, up and down go through the pairs, and one key takes the last deletion back', async (t) => {
  const { compare, key, pair, sent, dialog } = await openTools(t, { groups: [group(['a', 'b', 'c', 'd']), group(['x', 'y'])] });
  await compare();
  await key('ArrowDown');
  assert.equal(pair(), 'a | c');
  await key('ArrowRight');
  assert.equal(pair(), 'd | c', 'b was passed before');
  // The same key means the same map
  await key('ArrowRight');
  assert.deepEqual(sent('/delete').map((body) => (body as { mapIds: string[] }).mapIds), [['a'], ['d']]);
  assert.equal(pair(), 'x | y');
  await key('Backspace');
  assert.deepEqual([sent('/undo').length, pair(), get('button', 'Undo', dialog()).matches(':disabled')], [1, 'd | c', false]);
  // And the deletion before it as well
  await key('Backspace');
  assert.deepEqual([sent('/undo').length, pair(), get('button', 'Undo', dialog()).matches(':disabled')], [2, 'a | c', true]);
  await key('ArrowRight');
  await key('ArrowUp');
  assert.equal(pair(), 'b | c');
  // At the end it says so and stays where it is
  await key('ArrowDown');
  await key('ArrowDown');
  assert.equal(pair(), 'x | y');
  await key('ArrowDown');
  assert.deepEqual([pair(), /That was the last group\./.test(dialog().textContent!), /Group 2 of 2/.test(dialog().textContent!)], ['x | y', true, true]);
  // The last group decided: the one before it is shown, not "Group 2 of 1"
  await key('ArrowLeft');
  assert.deepEqual([/Group 1 of 1/.test(dialog().textContent!), /That was the last group\./.test(dialog().textContent!)], [true, true]);
  await key('ArrowUp');
  assert.equal(all('dialog', 'Compare near copies').length, 1);
});

test('B keeps both: the pair leaves the list and is noted by content, and the same key as for a deletion takes it back', async (t) => {
  const { compare, key, pair, sent, dialog } = await openTools(t, { groups: [group(['a', 'b']), group(['x', 'y'])] });
  await compare();
  await key('b');
  assert.deepEqual(sent('/decide'), [{ kind: 'both', pairs: [['a/1', 'b/1']], made: true }]);
  assert.deepEqual([pair(), /Group 1 of 1/.test(dialog().textContent!), sent('/delete')], ['x | y', true, []]);
  assert.match(text(), /1 pair you keep both of is left out\./);
  assert.match(text(), /You keep both: a and b/);
  await key('Backspace');
  assert.deepEqual([sent('/undo'), pair()], [[{ decided: { kind: 'both', pairs: [['a/1', 'b/1']] } }], 'a | b']);
  // The last pair decided closes the window, and the next search does not open it again
  await key('b');
  await press('b', { on: dialog() });
  await settle(100);
  assert.deepEqual([...all('dialog', 'Compare near copies')], []);
  await click(get('button', 'Search'));
  await settle(100);
  assert.deepEqual([all('dialog', 'Compare near copies').length, all('button', 'Compare').length], [0, 2]);
});

test('pairs he keeps both of can be looked at again, and asked about again', async (t) => {
  const { compare, key, pair, sent, calls, dialog } = await openTools(t, { hidden: 1, groups: [{ ...group(['a', 'b', 'c']), both: [['a', 'b']] }] });
  await compare();
  assert.equal(pair(), 'a | c');
  await press('Escape');
  await click(get('button', 'Show them too'));
  await settle();
  assert.equal(calls.findLast(({ path }) => path.endsWith('/near-copies'))!.query.get('all'), '1');
  await compare();
  assert.deepEqual([pair(), get('button', /^Ask about them again/, dialog()).getAttribute('aria-pressed')], ['a | b', 'true']);
  await key('b');
  assert.deepEqual([sent('/decide'), pair(), all('button', /^Keep both/, dialog()).length], [[{ kind: 'both', pairs: [['a/1', 'b/1']], made: false }], 'a | b', 1]);
});

test('nothing is decided before the pair has been seen, and pairs passed with a held key ask for nothing', async (t) => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const { compare, key, pair, sent, compared, calls, dialog } = await openTools(t, { groups: [group(['a', 'b']), group(['c', 'd']), group(['e', 'f']), group(['g', 'h'])], answers: {
    'GET /api/library/near-copies/compare': async (_body: unknown, url: URL) => {
      if (url.searchParams.get('a') === 'g') await waiting;
      return { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true, differences: [{ message: '{label}: {from} → {to}', params: { label: 'Weather', from: 'No weather', to: 'Snow' } }] };
    } } });
  await compare();
  assert.match(get('any', 'Differences', dialog()).textContent!, /Weather: No weather → Snow/);
  const before = calls.length;
  for (let i = 0; i < 3; i++) await key('ArrowDown', 0, { repeat: i > 0 });
  assert.equal(pair(), 'g | h');
  await key('ArrowLeft', 0);
  await settle(100);
  assert.deepEqual([compared(), calls.slice(before).filter(({ path }) => /\/maps\//.test(path)).map(({ path }) => path)], [2, ['/api/maps/g/raw', '/api/maps/h/raw']]);
  await key('ArrowLeft');
  await key('b');
  assert.deepEqual([sent('/delete'), sent('/decide')], [[], []]);
  await act(() => release());
  await settle();
  await key('ArrowLeft', 0, { repeat: true });
  assert.deepEqual(sent('/delete'), [], 'a held key decides nothing');
  await key('ArrowLeft');
  assert.equal(sent('/delete').length, 1);
});

test('the keys belong to the window: Space presses a button only for whoever went there with Tab', async (t) => {
  const { compare, key, pair, dialog, sent } = await openTools(t, { groups: [group(['a', 'b', 'c', 'd'])] });
  await compare();
  assert.equal(document.activeElement, dialog());
  await key(' ');
  assert.equal(pair(), 'a | c');
  await click(get('button', 'Flags', dialog()), { detail: 1 });
  assert.equal(document.activeElement, dialog());
  get('button', 'Slider', dialog()).focus();
  await key(' ', 0, { on: document.activeElement! });
  assert.equal(pair(), 'a | c');
  // The dividing line is dragged and takes no key
  await click(get('button', 'Slider', dialog()), { detail: 1 });
  assert.equal(all('button', 'Slider', dialog())[0].getAttribute('aria-pressed'), 'true');
  assert.equal(dialog().querySelector('[role=slider]'), null);
  // A list that is open closes with Escape, and the window stays
  await click(get('button', 'Side by side', dialog()));
  await click(get('button', 'More', dialog()));
  assert.deepEqual(all('menuitem').map((item) => [item.textContent, item.getAttribute('aria-checked')]), [['Wireframe', 'false'], ['Sectors', 'false'], ['Move each map by itself', 'false']]);
  await press('Escape');
  assert.deepEqual([all('menuitem').length, all('dialog', 'Compare near copies').length, sent('/delete').length], [0, 1, 0]);
});

test('the result of a search waits while the window is closed, without maps that went meanwhile and with the stars given since', async (t) => {
  let now: unknown = { gone: [], records: {} };
  const { open, compare, key, pair, calls } = await openTools(t, { groups: [group(['a', 'b']), group(['c', 'd', 'e']), group(['x', 'y'])], answers: { 'POST /api/library/near-copies/now': () => now } });
  await compare();
  await key('ArrowDown');
  await press('Escape');
  now = { gone: ['d', 'x'], records: { c: { rating: 4, category: 'CTF' } } };
  await open(false);
  assert.equal(all('button', 'Search').length, 0);
  await open(true);
  await settle();
  assert.equal(calls.filter(({ path }) => path.endsWith('/near-copies')).length, 1);
  assert.match(text(), /From 97 % up: 2 groups/);
  assert.deepEqual([...document.querySelectorAll('li li')].map((row) => (row.querySelector('[role=img]')?.getAttribute('title') ?? '') + row.textContent!.match(/^[a-z]/)![0]), ['a', 'b', 'Your rating: 4 ★c', 'e']);
  await compare('Go on from group 2');
  assert.equal(pair(), 'c | e');
});

test('opened from the ratings window the clean-up searches for the same ground by itself, and goes on with it', async (t) => {
  const asked: string[] = [], { restore } = serve({
    'GET /api/library/manage': { enabled: true }, 'POST /api/library/near-copies/now': { gone: [], records: {} }, 'POST /api/library/near-copies/kinds': { kinds: [null] },
    'GET /api/library/near-copies': (_body: unknown, url: URL): NearCopyReport => { asked.push(url.search); return { threshold: 0, ground: true, maps: 9, extraCopies: 1, ms: 10, hidden: 1, groups: [group(['a', 'b'])] }; },
  });
  t.after(restore);
  const tools = (open: boolean) => createElement(LibraryToolsModal, { open, initialTab: 'near', sameGround: true, libraryReady: true, similarity: {} as never, onClose() {}, onMetaUpdated() {} });
  const page = await render(tools(true));
  await settle(50);
  assert.match(text(), /Exactly the same ground: 1 group/);
  await click(get('button', 'Show them too'));
  await settle(50);
  await page.rerender(tools(false));
  await page.rerender(tools(true));
  await settle(50);
  assert.deepEqual(asked, ['?ground=1', '?ground=1&all=1', '?ground=1']);
});

test('a search can be stopped', async (t) => {
  let signal: AbortSignal | undefined;
  const { search } = await openTools(t, {});
  const answer = globalThis.fetch;
  globalThis.fetch = ((input: string, init: RequestInit) => String(input).includes('near-copies?') ? new Promise((_resolve, reject) => {
    signal = init.signal!;
    signal.addEventListener('abort', () => reject(signal!.reason));
  }) : answer(input, init)) as typeof fetch;
  await search();
  await click(get('button', 'Stop'));
  await settle();
  assert.deepEqual([signal!.aborted, all('button', 'Stop').length, get('button', 'Search').matches(':disabled'), document.querySelectorAll('[role=alert]').length], [true, 0, false, 0]);
});

test('the bulk removal gives the maps that stay the normal name while the box is on, and lists only what is left', async (t) => {
  const failed = [{ name: 'ctf_c_98a97', error: 'in use' }];
  let answer: Record<string, unknown> = {};
  const groups = [group(['ctf_a_98a96', 'ctf_a'], { ctf_a_98a96: { keep: 3 } }), group(['ctf_b', 'ctf_b_98a96']), group(['x', 'y'], { y: { gameplay: 'other' } })];
  const { sent, calls } = await openTools(t, { groups, answers: { 'POST /api/library/delete': (body: unknown) => {
    const { mapIds, names } = body as { mapIds: string[]; names: string[][] };
    return { moved: 2, failed: [], backupDir: 'b', renamed: names.map(([from, name]) => ({ from, id: name, name, file: name + '.pms' })), undo: { folder: 'b' }, meta: {}, mapIds, ...answer };
  } } });
  const remove = async () => { await click(get('button', /^Delete copies in 2 certain groups/)); };
  await remove();
  assert.match(text(), /The map that stays gets the normal name \(1 map gets another name\)/);
  await click(get('checkbox', /normal name/));
  assert.match(text(), /no map gets another name/);
  await click(get('button', 'Cancel'));
  await remove();
  assert.equal((get('checkbox', /normal name/) as HTMLInputElement).checked, false, 'remembered');
  await click(get('checkbox', /normal name/));
  await click(get('button', 'Move 2 files'));
  await settle();
  assert.deepEqual(sent('/delete'), [{ mapIds: ['ctf_a', 'ctf_b_98a96'], kept: [['ctf_a', 'ctf_a_98a96'], ['ctf_b_98a96', 'ctf_b']], names: [['ctf_a_98a96', 'ctf_a']],
    files: ['ctf_a_98a96', 'ctf_a', 'ctf_b', 'ctf_b_98a96'].map((id) => [id, id + '/1']) }]);
  const searches = () => calls.filter(({ path }) => path.endsWith('/near-copies')).length;
  assert.deepEqual([searches(), all('button', 'Compare').length], [1, 1], 'no new search is needed, and only the pair that plays differently is left');
  assert.match(text(), /ctf_a_98a96 is called ctf_a now/);
  // What could not be moved is known to a new search only
  await click(get('button', 'Search'));
  await settle();
  answer = { failed };
  await remove();
  await click(get('button', 'Move 2 files'));
  await settle();
  assert.equal(searches(), 3);
});

test('small filters list the pairs by what sets them apart, and the comparison goes through those alone', async (t) => {
  const groups = [group(['a', 'a_new', 'a_plays']), group(['b', 'b_name'], { b: { record: { rating: 4 } } }), group(['c', 'c_new'], { c: { record: { rating: 3 } }, c_new: { record: { rating: 5 } } }), group(['d', 'd_plays'])];
  let portions = 0;
  const { compare, key, pair, sent, dialog } = await openTools(t, { groups, answers: { 'POST /api/library/near-copies/kinds': (body: unknown) => {
    // The server answers for as many as it manages in its time
    const { pairs } = body as { pairs: string[][] };
    portions++;
    return { kinds: pairs.slice(0, 2).map(([, right]) => right.endsWith('_new') ? { only: 'pictures', newer: 'right' } : right.endsWith('_name') ? { only: 'name' } : { plays: true }) };
  } } });
  await settle(50);
  const filters = () => all('radio', undefined, get('any', 'What sets the maps apart')).map((radio) => radio.textContent), rows = () => all('button', 'Compare').length;
  assert.deepEqual([filters(), portions, rows()], [['All pairs', 'Only the scenery pictures2', 'Only the name1', 'Plays differently2', 'One of them rated1'], 3, 4]);
  assert.doesNotMatch(text(), /still being compared/);
  await click(get('radio', /^Plays differently/));
  assert.equal(rows(), 2);
  assert.deepEqual([...document.querySelectorAll('li li')].map((row) => row.textContent!.match(/^[a-d](_[a-z]+)?/)![0].replace('suggested', '')), ['a', 'a_plays', 'd', 'd_plays']);
  assert.equal(all('button', /^(Keep the|Delete copies)/).length, 0, 'the hard ones are looked at one by one');
  await compare();
  assert.equal(pair(), 'a | a_plays');
  await key('ArrowDown');
  assert.equal(pair(), 'd | d_plays');
  await key('ArrowUp');
  await key('ArrowLeft');
  assert.deepEqual([sent('/delete').map((body) => (body as { mapIds: string[] }).mapIds), pair(), /Group 1 of 1/.test(dialog().textContent!)], [[['a_plays']], 'd | d_plays', true]);
  await press('Escape');
  await click(get('radio', 'All pairs'));
  assert.equal(rows(), 4);
  await click(get('radio', /^One of them rated/));
  assert.equal(rows(), 1);
});

test('one button keeps the copies with the new scenery, one the suggested ones that differ only in their names', async (t) => {
  const groups: NearCopyGroup[] = [
    // The suggested map has the old pictures: the copy takes its place, and its name
    group(['ctf_old', 'ctf_old_98a96'], { ctf_old: { record: { rating: 4 }, keep: 3 } }), group(['ctf_new', 'ctf_small']),
    // Two with new pictures: only the old one goes, and the two stay to be compared with each other
    group(['tw_old', 'tw_new_a', 'tw_new_b']),
    // He keeps the new one and the smallest one beside each other: only the suggested one goes
    { ...group(['htf_old', 'htf_new', 'htf_small']), both: [['htf_new', 'htf_small']] },
    // He judged them differently, or excluded only one: these he decides himself
    group(['kz_x', 'kz_y'], { kz_x: { record: { rating: 2 } }, kz_y: { record: { rating: 5 } } }), group(['kz_v', 'kz_w'], { kz_v: { record: { excluded: true } } }),
    group(['dm_a', 'dm_b']), group(['dm_c', 'dm_d'], { dm_d: { record: { excluded: true } } }), group(['dm_mixed', 'dm_mixed_b']),
    // Two that go must not have different stars either: the map that stays could take over only one of them
    group(['dm_e', 'dm_f', 'dm_g'], { dm_e: { record: { category: 'Climb' } }, dm_f: { record: { rating: 4 } }, dm_g: { record: { rating: 2 } } })];
  const { sent } = await openTools(t, { groups, answers: { 'POST /api/library/near-copies/kinds': (body: unknown) => ({ kinds: (body as { pairs: string[][] }).pairs.map(([left, right]) =>
    left === 'tw_new_a' ? {} : right.endsWith('_small') ? { only: 'pictures', newer: 'left' } : right === 'dm_mixed_b' ? { only: 'pictures' } : right.startsWith('dm_') ? { only: 'name' } : { only: 'pictures', newer: 'right' }) }) } });
  await settle(50);
  await click(get('radio', /^Only the scenery pictures/));
  await click(get('button', 'Keep the copies with the new scenery (4)'));
  assert.match(text(), /4 maps with the old, small pictures of the sceneries move to the bin\. The copies with the new ones stay and take over their stars, categories, favourite marks and tags\./);
  assert.deepEqual(sent('/delete'), [], 'not without the answer');
  await click(get('button', 'Move 4 files'));
  await settle();
  assert.deepEqual(sent('/delete'), [{ mapIds: ['ctf_old', 'ctf_small', 'tw_old', 'htf_old'], kept: [['ctf_old', 'ctf_old_98a96'], ['ctf_small', 'ctf_new'], ['tw_old', 'tw_new_a'], ['htf_old', 'htf_new']], names: [['ctf_old_98a96', 'ctf_old']],
    files: ['ctf_old_98a96', 'ctf_old', 'ctf_new', 'ctf_small', 'tw_new_a', 'tw_old', 'htf_new', 'htf_old'].map((id) => [id, id + '/1']) }]);
  assert.deepEqual([all('button', /^Keep the copies/).length, /Deleted ctf_old,ctf_small,tw_old,htf_old/.test(text())], [0, true], 'one step to undo');
  await click(get('radio', /^Only the name/));
  await click(get('button', 'Keep the suggested copies (2)'));
  assert.match(text(), /2 maps that differ only in their names move to the bin\./);
  await click(get('button', 'Move 2 files'));
  await settle();
  assert.deepEqual((sent('/delete')[1] as { kept: string[][] }).kept, [['dm_b', 'dm_a'], ['dm_f', 'dm_e']]);
});

test('the bulk question names the maps that come with the game among those that go', async (t) => {
  const vanilla = { isVanillaMap: true as const }, maps = ['ctf_a', 'ctf_b', 'ctf_c', 'ctf_d'];
  await openTools(t, { groups: [...maps.map((name) => group([name + '_new', name], { [name]: vanilla })), group(['ctf_e', 'ctf_e_new'], { ctf_e: vanilla })] });
  await click(get('button', /^Delete copies in 5 certain groups/));
  assert.match(text(), /Among them are 4 maps that come with Soldat: ctf_a, ctf_b, ctf_c …\./, 'ctf_e stays');
});

test('the bulk question says how many of the new names the servers do not take', async (t) => {
  const long = 'ctf_a_very_long_name', groups = [group([long + '_98a96', long], { [long + '_98a96']: { keep: 3 } }), group(['ctf_b_98a96', 'ctf_b'], { ctf_b_98a96: { keep: 3 } })];
  await openTools(t, { groups });
  await click(get('button', /^Delete copies in 2 certain groups/));
  assert.match(text(), /\(2 maps get another name\) 1 name is longer than 16 characters, which servers do not take\./);
  await click(get('checkbox', /normal name/));
  assert.doesNotMatch(text(), /16 characters/);
});

test('beside each map stand the estimate of the AI and his stars, and in the selected maps left and right do nothing', async (t) => {
  clearClientMapCaches();
  const { calls, restore } = serve({
    'GET /api/library/near-copies/compare': { score: 1, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true, differences: [] },
    'POST /api/library/training/estimates': { estimates: { a: { stars: 3.6, mode: 'ctf', inMode: 40 }, b: { stars: 2.1, mode: 'ctf', inMode: 40 } } },
  });
  t.after(restore);
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => /\/api\/maps\//.test(String(input)) ? new Response('', { status: 404 }) : answer(input, init)) as typeof fetch;
  await render(createElement(SelectedPairs, { onClose() {}, maps: { members: [member('a', { record: { rating: 4.5, category: 'CTF' } }), member('b'), member('c')], steps: [['a', 'b'], ['b', 'c']], apart: [], unreadable: [] } }));
  await settle(400);
  const dialog = get('dialog', 'Compare selected maps');
  assert.deepEqual([...dialog.querySelectorAll('[role=img]')].map((stars) => stars.getAttribute('title')), ['Your rating: 4.5 ★', 'You have not rated this map yet.']);
  assert.deepEqual(dialog.textContent!.match(/AI ≈ \d\.\d ★/g), ['AI ≈ 3.6 ★', 'AI ≈ 2.1 ★']);
  assert.doesNotMatch(dialog.textContent!, /4\.5/);
  const place = () => dialog.textContent!.match(/Pair \d of \d/)![0], before = calls.length;
  for (const key of ['ArrowRight', 'ArrowLeft']) await press(key, { on: dialog });
  assert.deepEqual([place(), calls.length], ['Pair 1 of 2', before]);
  await press('ArrowDown', { on: dialog });
  assert.equal(place(), 'Pair 2 of 2');
  await press('ArrowUp', { on: dialog });
  assert.equal(place(), 'Pair 1 of 2');
});

test('a free first name is one more choice for the map that stays, and chosen in advance for the one with a random ending', async (t) => {
  const { compare, key, dialog, sent } = await openTools(t, { groups: [group(['ctf_kostar', 'ctf_kostar_98a96'], { ctf_kostar_98a96: { firstName: 'ctf_Kostarica' } })] });
  await compare();
  const names = () => all('radio', undefined, dialog()).map((name) => name.textContent + (name.getAttribute('aria-checked') === 'true' ? ' *' : ''));
  const buttons = () => all('button', /^Keep (left|right)/, dialog()).map((button) => button.textContent);
  assert.deepEqual([names(), buttons()], [['as the buttons say *', 'ctf_kostar', 'ctf_kostar_98a96', 'ctf_Kostarica'], ['Keep left, delete right', 'Keep right as ctf_Kostarica, delete left']]);
  await click(get('radio', 'ctf_Kostarica', dialog()));
  assert.equal(buttons()[0], 'Keep left as ctf_Kostarica, delete right');
  await key('n');
  await key('ArrowRight');
  assert.deepEqual((sent('/delete')[0] as { names: string[][] }).names, [['ctf_kostar_98a96', 'ctf_Kostarica']]);
});

test('an undo of a step made in another tab does not bring back what was found before the last step among the near copies', async (t) => {
  const { compare, key } = await openTools(t, { groups: [group(['dm_x', 'dm_x_1a2b3']), group(['dm_y', 'dm_z'])], answers: {
    'GET /api/library/first-names': () => ({ maps: [random('ctf_kostar_98a96', 'ctf_Kostarica', { holder: { id: 'ctf_kostarica', name: 'ctf_kostarica' } })] }),
    'POST /api/library/near-copies/selected': (body: unknown) => ({ members: (body as { ids: string[] }).ids.map((id) => member(id)), steps: [(body as { ids: string[] }).ids], apart: [], unreadable: [] }),
    'GET /api/library/near-copies/compare': () => ({ score: 0.9, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: true, differences: [] }),
  } });
  await compare();
  await key('ArrowLeft');
  await key('Escape');
  assert.doesNotMatch(text(), /dm_xsuggested/);
  await click(get('button', 'More'));
  await click(get('button', 'Names with a random ending'));
  await settle(400);
  await click(get('button', 'Compare'));
  await settle(200);
  await key('ArrowLeft');
  await settle(100);
  await click(get('button', 'Undo'));
  await settle(100);
  await click(get('button', 'Near copies'));
  await settle();
  assert.match(text(), /dm_z/);
  assert.doesNotMatch(text(), /dm_xsuggested/);
});

test('of two files with the same content only the ticked one gets the first name', async (t) => {
  const { sent } = await openTools(t, { groups: [], answers: {
    'GET /api/library/first-names': () => ({ maps: [random('dm_a_98a96', 'dm_Arena', { key: '7/1', suggested: true }), random('extra:dm_a_98a96', 'dm_Arena', { key: '7/1' })] }),
    'POST /api/library/first-names': () => ({ meta: {} }),
  } });
  await click(get('button', 'More'));
  await click(get('button', 'Names with a random ending'));
  await settle(400);
  await click(get('checkbox', 'extra:dm_a_98a96'));
  await click(get('button', 'Rename 1 map'));
  await settle();
  assert.deepEqual(sent('/first-names').filter(Boolean), [{ maps: [['extra:dm_a_98a96', '7/1']] }]);
});

/** A row of the list of random endings; a map without a holder has a free name */
const random = (name: string, firstName: string, own: Partial<RandomName> = {}): RandomName => ({ id: name, key: name + '/1', name, firstName, crc32: 7, hasThumbnail: true, ...own });

test('maps get their first names back from the list: one map for each name, one button, and names of other maps to compare', async (t) => {
  let left = [random('dm_a_98a96', 'dm_Arena', { suggested: true, record: { rating: 4.5 } }), random('dm_b_1a27f', 'DM_arena'), random('dm_c_1a2b3', 'dm_a_name_that_is_long'),
    random('ctf_kostar_98a96', 'ctf_Kostarica', { holder: { id: 'ctf_kostarica', name: 'ctf_kostarica' } }), random('ctf_ash_1a2b4', 'ctf_Ash', { holder: { id: 'ctf_ash', name: 'ctf_ash' } })];
  const renamed: unknown[] = [];
  const { sent, dialog } = await openTools(t, { groups: [group(['dm_a_98a96', 'dm_other'])], answers: {
    'GET /api/library/first-names': () => ({ maps: left }),
    'POST /api/library/first-names': (body: unknown) => {
      const ids = (body as { maps: string[][] }).maps.map(([id]) => id), done = left.filter(({ id }) => ids.includes(id));
      left = left.filter((map) => !done.includes(map));
      renamed.push(...ids);
      return { renamed: done.map(({ id, firstName }) => ({ from: id, id: firstName, name: firstName, file: firstName + '.pms' })), renameFailed: [{ name: 'dm_c_1a2b3', error: 'in use' }], undo: { renamed: [] }, meta: {} };
    },
    'POST /api/library/near-copies/selected': (body: unknown) => ({ members: (body as { ids: string[] }).ids.map((id) => member(id)), steps: [(body as { ids: string[] }).ids], apart: [], unreadable: [] }),
    'GET /api/library/near-copies/compare': (_: unknown, url: URL) => ({ score: 0.9, terrain: 1, scenery: 1, mirrored: false, identicalBytes: false, shared: 1, alike: !url.search.includes('ctf_ash'), differences: [] }),
  } });
  await click(get('button', 'More'));
  await click(get('button', 'Names with a random ending'));
  await settle(400);
  const ticked = () => all('checkbox').filter((box) => (box as HTMLInputElement).checked).map((box) => box.getAttribute('aria-label'));
  assert.deepEqual([ticked(), all('button', 'Rename 1 map').length], [['dm_a_98a96'], 1]);
  const rows = () => [...document.querySelectorAll('li')].map((row) => row.textContent!);
  assert.match(rows()[1], /dm_b_1a27f → DM_arena.*dm_a_98a96 gets this name\./);
  assert.match(rows()[2], /22 characters: servers take at most 16\./);
  assert.match(rows()[3], /ctf_kostarica has this name/);
  assert.equal(document.querySelector('li [role=img]')!.getAttribute('title'), 'Your rating: 4.5 ★');
  assert.ok(get('checkbox', 'ctf_kostar_98a96').matches(':disabled'));
  // A name goes to one map only: a tick takes that of the other one away
  await click(get('checkbox', 'dm_b_1a27f'));
  assert.deepEqual(ticked(), ['dm_b_1a27f']);
  await click(get('checkbox', 'dm_a_98a96'));
  await click(get('checkbox', 'dm_c_1a2b3'));
  assert.deepEqual(ticked(), ['dm_a_98a96', 'dm_c_1a2b3']);
  await click(get('button', 'Rename 2 maps'));
  await settle();
  assert.deepEqual(renamed, ['dm_a_98a96', 'dm_c_1a2b3']);
  assert.match(text(), /2 maps have another name now · dm_c_1a2b3 keeps its name: in use/);
  assert.equal(rows().length, 3, 'the list is read again');
  // A copy can go, and the one that stays gets the name; two different maps are only shown
  await click(all('button', 'Compare')[0]);
  await settle(200);
  assert.match(dialog().textContent!, /Group 1 of 1/);
  await press('ArrowLeft', { on: dialog() });
  await settle(100);
  const [{ mapIds, kept }] = sent('/delete') as Array<{ mapIds: string[]; kept: string[][] }>;
  assert.deepEqual([mapIds, kept, all('dialog', 'Compare near copies').length], [['ctf_kostar_98a96'], [['ctf_kostar_98a96', 'ctf_kostarica']], 0]);
  await click(all('button', 'Compare')[1]);
  await settle(200);
  assert.deepEqual([all('dialog', 'Compare selected maps').length, all('button', /^Keep/).length], [1, 0]);
  await press('Escape');
  // The groups found before go on with the new name
  await click(get('button', 'Near copies'));
  await settle();
  assert.match(text(), /dm_Arena/);
});

/** Two maps in the comparison, on a page where the slider is twice as wide as each of the two pictures, and the part of each that was drawn last */
async function openMaps(t: TestContext, right: PmsMapData, mirrored = false) {
  const card = graphics(t), { getBoundingClientRect } = HTMLElement.prototype, views = new Map<string, Record<'left' | 'top' | 'right' | 'bottom', number>>(), loaded = new WeakMap<object, string>();
  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, document.querySelector('[role=separator]') ? 800 : 400, 300);
  const renderer = SoldatWebGLRenderer.prototype as unknown as Record<string, unknown>, { loadMap, render: draw } = renderer;
  Object.assign(renderer, {
    async loadMap(this: object, map: PmsMapData) { loaded.set(this, map.mapName); return true; },
    render(this: object, view: never) { views.set(loaded.get(this)!, view); },
  });
  const { restore } = serve({ 'POST /api/library/training/estimates': { estimates: {} } }), answer = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) => /\/api\/(?:maps|assets)/.test(String(input)) ? new Response('', { status: 404 }) : answer(input, init)) as typeof fetch;
  t.after(() => { HTMLElement.prototype.getBoundingClientRect = getBoundingClientRect; Object.assign(renderer, { loadMap, render: draw }); restore(); });
  const sides = { left: { ...member('a'), data: ROOMS }, right: { ...member('b'), data: right } };
  const pair = (more: Partial<typeof sides> = {}) => createElement(CompareWindow, { ...sides, ...more, label: 'Pair', members: [], onPick() {}, place: null, hint: '', onKey: () => false, onClose() {},
    result: { settled: true, comparison: { score: 1, terrain: 1, scenery: 1, mirrored, identicalBytes: false, shared: 1, alike: true, differences: [] } } });
  const page = await render(pair());
  await settle(60);
  const seen = () => ['a', 'b'].map((name) => { const { left, top, right, bottom } = views.get(name)!; return [left, top, right, bottom]; });
  return { card, seen, views, choose: async (name: string | RegExp, at = 0) => { await click(all('button', name)[at]); await settle(60); }, show: async (more: Partial<typeof sides>) => { await page.rerender(pair(more)); await settle(200); } };
}
const ROOMS: PmsMapData = { ...createEmptyMap(), mapName: 'a', polygons: [[0, 0, 350, 100], [400, 50, 620, 300], [700, -80, 760, 410], [-300, 500, 900, 560]].flatMap(([left, top, right, bottom]) => makeQuadPolys(left, top, right, bottom)) };
ROOMS.polyBounds = { left: -300, top: -80, right: 900, bottom: 560, width: 1200, height: 640 };
ROOMS.fullBounds = ROOMS.polyBounds;
/** The same map somewhere else, or turned over */
function roomsAt(there: (x: number) => number, dy: number): PmsMapData {
  const map = structuredClone(ROOMS);
  for (const { vertices } of map.polygons) for (const v of vertices) Object.assign(v, { x: there(v.x), y: v.y + dy });
  const [left, right] = [there(-300), there(900)].sort((a, b) => a - b);
  map.polyBounds = map.fullBounds = { left, top: -80 + dy, right, bottom: 560 + dy, width: 1200, height: 640 };
  return { ...map, mapName: 'b' };
}

for (const mirrored of [false, true]) test(`side by side and with the slider a map and its ${mirrored ? 'mirrored' : 'moved'} copy show the same place, zoom as one and stay there when the view changes`, async (t) => {
  const there = (x: number) => mirrored ? 1700 - x : x + 633.5, { seen, choose } = await openMaps(t, roomsAt(there, -41), mirrored);
  const near = (a: number[], b: number[], what: string) => assert.ok(a.every((n, i) => Math.abs(n - b[i]) < 0.01), `${what}: ${a} and ${b}`);
  const same = (what: string) => { const [[left, top, right, bottom], b] = seen(); near(b, [...[there(left), there(right)].sort((a, c) => a - c), top - 41, bottom - 41].map((_, i, all) => all[[0, 2, 1, 3][i]]), what); };
  same('side by side');
  const whole = seen()[0];
  await turnWheel(-460, 100, 120);
  await choose('Zoom in', 1);
  same('closer');
  const close = seen(), width = ([left, , right]: number[]) => right - left;
  assert.ok(width(close[0]) * 3 < width(whole));
  await choose('Slider');
  same('slider');
  const [split] = seen(), middle = ([left, top, right, bottom]: number[]) => [(left + right) / 2, (top + bottom) / 2];
  near(middle(split), middle(close[0]), 'the same place');
  assert.ok(width(split) < width(whole), 'and not the whole map');
  // The right map is cut at the line, turned over when it is mirrored, and leaves the mouse to the left one
  const over = document.querySelector<HTMLElement>('[style*="clip-path"]')!;
  assert.deepEqual([over.style.clipPath, over.className.includes('pointer-events-none'), (over.firstElementChild as HTMLElement).style.transform, all('button', 'Zoom in').length],
    ['inset(0 0 0 50%)', true, mirrored ? 'scaleX(-1)' : '', 1]);
  assert.equal(over.querySelector<HTMLElement>('[data-markers]')!.style.transform, mirrored ? 'scaleX(-1)' : '', 'its marks stay readable');
  await choose('Side by side');
  near(seen().flat(), close.flat(), 'back again');
  await choose('Slider');
  await choose('Zoom out');
  same('from the slider');
  assert.ok(width(seen()[0]) > width(split));
});

test('a map stays on the screen while the other one is missing', async (t) => {
  const { seen, show, views } = await openMaps(t, roomsAt((x) => x, 0)), [before] = seen(), canvas = document.querySelector('canvas[role=img]');
  views.clear();
  await show({ right: { ...member('gone'), data: undefined as never } });
  assert.match(text(), /No preview/);
  assert.equal(document.querySelector('canvas[role=img]'), canvas);
  await click(get('button', 'Zoom in'));
  await click(get('button', 'Zoom out'));
  await settle(60);
  const { left, right } = views.get('a')!;
  assert.deepEqual([left, right], [before[0], before[2]]);
});

test('both views draw the chosen layers over both maps and mark what differs on each', async (t) => {
  const right = roomsAt((x) => x, 0), left = ROOMS.spawnpoints;
  // One start only on the left, one only on the right
  ROOMS.spawnpoints = [{ index: 0, active: true, x: 100, y: 200, team: 1 }];
  right.spawnpoints = [{ index: 0, active: true, x: 500, y: 400, team: 2 }];
  t.after(() => { ROOMS.spawnpoints = left; });
  const { card, choose } = await openMaps(t, right), written: string[] = [];
  (document.createElement('canvas').getContext('2d') as unknown as { fillText: (text: string) => void }).fillText = (text) => { written.push(text); };
  const colours = () => [...document.querySelectorAll<HTMLElement>('[aria-label="Changes marked on the maps"] [style*="background-color"]')].slice(0, 2).map((one) => one.style.backgroundColor);
  const drawn = async (step: () => Promise<void>) => { written.length = 0; card.colours.clear(); await step(); return [[...new Set(written)].filter((text) => /^[AB]$/.test(text)).sort().join(''), colours().map((colour) => card.colours.has(colour)).join()]; };
  assert.deepEqual(await drawn(() => choose('Slider')), ['AB', 'false,false']);
  assert.deepEqual(await drawn(() => choose(/^Show changes/)), ['AB', 'true,true']);
  assert.deepEqual(await drawn(() => choose('Side by side')), ['AB', 'true,true']);
  // A mark shows its place also while its layer is off
  assert.deepEqual(await drawn(() => choose(/^Spawn points/)), ['AB', 'true,true']);
  assert.deepEqual(await drawn(() => choose(/^Show changes/)), ['', 'false,false']);
  assert.deepEqual(await drawn(() => choose('Slider')), ['', 'false,false']);
});

test('C leads both maps from one place that differs to the next, and Shift+C back; kinds that are switched off are passed over', async (t) => {
  const right = roomsAt((x) => x + 500, 0), left = ROOMS.spawnpoints, flag = (index: number, x: number, y: number) => ({ index, active: true, x, y, team: 5 });
  // A flag that moved a little is one place, one far to the right another; and the floor on the left has another type
  ROOMS.spawnpoints = [flag(0, 100, 200), flag(1, 820, 300)];
  right.spawnpoints = [flag(0, 660, 200)];
  right.polygons[6] = { ...right.polygons[6], polyType: 5 };
  t.after(() => { ROOMS.spawnpoints = left; });
  const { seen, choose } = await openMaps(t, right), dialog = get('dialog', 'Pair'), places = () => get('any', 'Places that differ').querySelector('[role=status]')!.textContent;
  const go = async (key: string, shiftKey = false) => { await press(key, { on: dialog, shiftKey }); await settle(60); };
  const middle = () => seen().map(([l, , r]) => Math.round((l + r) / 2));
  const whole = seen()[0];
  assert.equal(places(), '3 changes');
  await go('c');
  assert.deepEqual([places(), middle()], ['1 of 3', [130, 630]], 'the flag, between its two places');
  assert.ok(seen()[0][2] - seen()[0][0] < (whole[2] - whole[0]) / 2, 'from near');
  await go('c');
  const floor = middle();
  await go('c');
  assert.deepEqual([places(), middle()[1] - middle()[0]], ['3 of 3', 500]);
  assert.ok(floor[0] > 130 && middle()[0] > floor[0], 'from left to right');
  await go('C', true);
  assert.deepEqual([places(), middle()], ['2 of 3', floor]);
  // Of the two kinds only the terrain is left
  await choose(/^Show changes/);
  await choose(/^Objects/, all('button', /^Objects/).length - 1);
  assert.equal(places(), '1 change');
  await choose('Next change');
  assert.deepEqual([places(), middle()], ['1 of 1', floor]);
});

test('a place that differs lies where the left map has it, also in a mirrored copy, and far ones are not joined', () => {
  const flags = (map: PmsMapData, ...places: number[]) => ({ ...map, spawnpoints: places.map((x, index) => ({ index, active: true, x, y: 100, team: 5 })) });
  const there = (x: number) => 1700 - x, left = flags(ROOMS, 0), right = flags(roomsAt(there, -41), there(5), there(700));
  const marks = (map: PmsMapData) => new Map<object, string>(map.spawnpoints.map((flag) => [flag, '#fff']));
  const places = changeAreas({ left, right }, { left: marks(left), right: marks(right) }, pairFrames(left.polyBounds, right.polyBounds, { dx: 1700, dy: -41 }, true) as never, true);
  assert.deepEqual(places.map(({ left, right, top, bottom }) => [left, right, top, bottom].map(Math.round)), [[-16, 21, 84, 157], [684, 716, 125, 157]]);
});

for (const mirrored of [false, true]) test(`while V is held ${mirrored ? 'a mirrored copy' : 'the other map'} stands in the place of each map`, async (t) => {
  await openMaps(t, roomsAt((x) => mirrored ? 1700 - x : x, 0), mirrored);
  const boxes = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () { return this.contains(document.querySelectorAll('canvas[role=img]')[1]) ? new DOMRect(410, 20, 400, 300) : new DOMRect(0, 20, 400, 300); };
  t.after(() => { HTMLElement.prototype.getBoundingClientRect = boxes; });
  const dialog = get('dialog', 'Pair'), pictures = [...dialog.querySelectorAll('canvas[role=img]')].map((canvas) => canvas.closest<HTMLElement>('.min-h-40')!);
  const hold = (type: 'keydown' | 'keyup', repeat = false) => act(() => { dialog.dispatchEvent(new KeyboardEvent(type, { key: 'v', repeat, bubbles: true, cancelable: true })); });
  const moved = () => pictures.map((picture) => [picture.style.transform, (picture.firstElementChild as HTMLElement).style.transform, picture.querySelector(':scope > span')?.textContent]);
  const still = [['', '', undefined], ['', '', undefined]], turned = mirrored ? 'scaleX(-1)' : '';
  assert.deepEqual(moved(), still);
  await hold('keydown');
  assert.deepEqual(moved(), [['translate(410px, 0px)', turned, 'a'], ['translate(-410px, 0px)', turned, 'b']]);
  await hold('keydown', true);
  // The button pressed meanwhile starts no second hold: the pictures are moved, their places cannot be measured
  const swapButton = get('button', /^Swap for a moment/), measured = t.mock.method(HTMLElement.prototype, 'getBoundingClientRect');
  await act(() => { swapButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
  await act(() => { window.dispatchEvent(new PointerEvent('pointerup')); });
  assert.deepEqual([measured.mock.callCount(), moved()[0][0]], [0, 'translate(410px, 0px)']);
  measured.mock.restore();
  await hold('keyup');
  assert.deepEqual(moved(), still);
  await act(() => { swapButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
  await hold('keydown');
  await hold('keyup');
  assert.equal(moved()[0][0], 'translate(410px, 0px)', 'the button is still held');
  await act(() => { window.dispatchEvent(new PointerEvent('pointerup')); });
  assert.deepEqual(moved(), still);
  // With the slider the sides of the line are exchanged; the button does the same with the mouse, also when it is let go elsewhere
  await click(get('button', 'Slider'));
  const over = dialog.querySelector<HTMLElement>('[style*="clip-path"]')!, button = get('button', /^Swap for a moment/);
  await act(() => { button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); });
  assert.deepEqual([over.style.clipPath, [...dialog.querySelectorAll('.truncate.absolute')].map((tag) => tag.textContent)], ['inset(0 50% 0 0)', ['b', 'a']]);
  await act(() => { window.dispatchEvent(new PointerEvent('pointerup')); });
  assert.deepEqual([over.style.clipPath, [...dialog.querySelectorAll('.truncate.absolute')].map((tag) => tag.textContent)], ['inset(0 0 0 50%)', ['On the left · a', 'On the right · b']]);
});

test('a window keeps its keys when the button with the focus is switched off, and only the window on top takes them', async () => {
  function Window({ name }: { name: string }) {
    const [off, setOff] = useState(false);
    return createElement('div', { ...useModalDismiss(true, () => {}), 'aria-label': name }, createElement('button', { type: 'button', disabled: off, onClick: () => setOff(true) }, name + ' button'));
  }
  const below = await render(createElement(Window, { name: 'below' }));
  await click(get('button', 'below button'));
  assert.equal(document.activeElement, get('dialog', 'below'));
  await render(createElement(Window, { name: 'top' }));
  await click(get('button', 'top button'));
  assert.equal(document.activeElement, get('dialog', 'top'));
  await act(() => (document.activeElement as HTMLElement).blur());
  await below.rerender(createElement(Window, { name: 'still below' }));
  assert.equal(document.activeElement, document.body);
});
