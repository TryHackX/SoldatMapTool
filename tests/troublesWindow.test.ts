import { all, click, get, nameOf, press, render, serve, settle, unnamed } from './dom';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createElement } from 'react';
import { AutomaticTrainingPanel } from '../src/client/components/AutomaticTrainingPanel';
import { NewVersionNotice, RestartDialog } from '../src/client/components/RestartDialog';
import { SettingsModal } from '../src/client/components/SettingsModal';
import { troubleText, wrongText } from '../src/client/utils/troubleText';
import type { ComputerResponse, ProgramState, TroublesResponse, WrongNow } from '../src/shared/apiTypes';
import { DEFAULT_AUTOMATIC_TRAINING } from '../src/shared/courseModel';

const text = () => document.body.textContent!.replace(/\s+/g, ' ');
const state: ProgramState = { started: 'one', built: 1, newer: true, version: '3.0.0', canRestart: true, wrong: 0 };
const at = Date.UTC(2026, 11, 25, 12);

/** Counts how often the page would load again */
function reloads(t: TestContext) {
  const real = window.location.reload;
  let count = 0;
  Object.defineProperty(window.location, 'reload', { configurable: true, value: () => { count++; } });
  t.after(() => Object.defineProperty(window.location, 'reload', { configurable: true, value: real }));
  return () => count;
}

test('the page with the problems says what is wrong, what works here and the last messages, and copies all of it', async (t) => {
  const troubles: TroublesResponse = { now: [{ kind: 'maps', count: 2 }, { kind: 'disk', path: 'C:\\', freeBytes: 1024 ** 3 }],
    log: [{ at, times: 3, level: 'error', reason: 'There is no space left on the disk.', detail: '[Soldat Map Studio] API error: Error: ENOSPC\n    at write' }] };
  let python: ComputerResponse['python'] = { state: 'no-torch', at, python: '3.14.0' };
  const server = serve({ '/api/languages': [], '/api/own-work': { copies: [], folder: '' }, '/api/system/troubles': troubles,
    '/api/system/computer': () => ({ game: { path: 'C:\\Soldat', found: true }, python }) });
  t.after(server.restore);
  let shown = 0, restarted = 0, copied = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (all: string) => { copied = all; } } });
  t.after(() => { delete (navigator as { clipboard?: unknown }).clipboard; });
  await render(createElement(SettingsModal, { open: true, part: 'problems', wrong: 2, onShowBadMaps: () => { shown++; }, onRestart: () => { restarted++; }, onClose() {}, soldatPath: 'C:\\Soldat',
    extraSources: [], unavailableSources: [], onSaveConfig: async () => {}, management: { enabled: false, atOnce: false, change: async () => {} }, onMetaUpdated() {}, onRestored() {} }));
  await settle();
  assert.match(text(), /2 maps do not load in the game\./);
  assert.match(text(), /Only 1\.0 GB are free on the disk with C:\\\./);
  assert.match(text(), /Python 3\.14\.0 is there, but without PyTorch/);
  assert.match(text(), /×3Something you asked for did not work\. There is no space left on the disk\./);
  assert.equal(document.querySelector('details pre')!.textContent, troubles.log[0].detail);
  assert.ok(!document.querySelector<HTMLDetailsElement>('li details')!.open, 'the text for a programmer is folded');
  assert.deepEqual(unnamed(), []);
  python = { state: 'ready', at, python: '3.14.0', torch: '2.9.0', card: { name: 'RTX 5090', bytes: 32 * 1024 ** 3 } };
  await click(get('button', 'Check again'));
  await settle();
  assert.equal(server.calls.at(-1)!.query.get('again'), '1');
  assert.match(text(), /RTX 5090 with 32\.0 GB/);
  await click(get('button', 'Copy all'));
  await settle();
  for (const part of ['2 maps do not load', 'RTX 5090', 'ENOSPC\n    at write', '×3']) assert.ok(copied.includes(part), part);
  await click(get('button', 'Show these maps'));
  await click(get('button', 'Restart the program'));
  assert.deepEqual([shown, restarted], [1, 1]);
  await click(get('button', 'General'));
  assert.ok(get('field', 'Main Soldat / OpenSoldat installation folder'));
});

test('every known line of the log becomes a sentence, and an unknown one is not shown raw', () => {
  const lines = ['[Soldat Map Studio] The restart ends a training.', '[Soldat Map Studio] ctf_a.pms is saved, but its rating and category could not follow: Error', '[Soldat Map Studio] Ratings (save): Error',
    '[generator] Traceback', '[map-ai] RuntimeError: mat1', '[Soldat Map Studio] a.pms could not be moved: Error', '[Soldat Map Studio] Initial map scan failed: Error', '[Soldat Map Studio] The copy of the owner\'s work (x) failed: y'];
  const said = lines.map((detail) => troubleText({ detail }));
  assert.equal(new Set(said).size, lines.length);
  for (const one of said) assert.match(one, /^[A-Z][^[]*\.$/);
  assert.equal(troubleText({ detail: 'x is undefined' }), 'Something in the program did not work as it should.');
  const wrong: WrongNow[] = [{ kind: 'game', path: 'p' }, { kind: 'source', label: 'l', path: 'p' }, { kind: 'file', file: 'f', keptAs: 'k' }, { kind: 'copy', place: 'here', reason: 'r' }, { kind: 'copy', place: 'second', reason: 'r' },
    { kind: 'no-second-copy' }, ...(['maps', 'scenery', 'mapai'] as const).map((which) => ({ kind: 'training' as const, which, at, reason: 'r' }))];
  assert.equal(new Set(wrong.map(wrongText)).size, wrong.length);
});

test('a restart names the work it would end, says that files are finished first, and loads the page when the new server answers', async (t) => {
  const loaded = reloads(t);
  let started = 'one';
  const asked: unknown[] = [];
  const server = serve({ 'POST /api/system/restart': (body: unknown) => {
    asked.push(body);
    return (body as { force: boolean }).force ? { restarting: true, writing: 1 } : Response.json({ running: ['the training of the pictures, 40% through its present stage'] }, { status: 409 });
  }, '/api/system/state': () => { if (started === 'down') throw new TypeError('Failed to fetch'); return { ...state, started }; } });
  t.after(server.restore);
  let closed = 0;
  await render(createElement(RestartDialog, { state, onClose: () => { closed++; } }));
  await settle(20);
  assert.match(text(), /A restart now would end:the training of the pictures, 40%/);
  await click(get('button', 'Restart all the same'));
  await settle();
  assert.deepEqual(asked, [{ force: false }, { force: true }]);
  assert.match(text(), /first finishes writing files/);
  await press('Escape');
  assert.equal(closed, 0, 'the window stays while the program starts again');
  await settle(800);
  started = 'down';
  await settle(800);
  assert.equal(loaded(), 0);
  started = 'two';
  await settle(800);
  assert.equal(loaded(), 1);
});

test('a map that is not saved is asked about first and put aside before the restart', async (t) => {
  reloads(t);
  const server = serve({ 'POST /api/system/restart': { restarting: true, writing: 0 }, '/api/system/state': state });
  t.after(server.restore);
  const did: string[] = [];
  let safe = false;
  const dialog = () => createElement(RestartDialog, { state, onClose: () => { did.push('close'); }, unsaved: { name: 'ctf_New', saveFirst: () => { did.push('save'); }, keep: async () => { did.push('keep'); return safe; } } });
  const page = await render(dialog());
  await settle(20);
  assert.match(text(), /ctf_New in the editor has changes that are not saved/);
  assert.equal(server.calls.length, 0);
  await click(get('button', 'Save first'));
  assert.deepEqual(did, ['close', 'save']);
  await page.close();
  const again = await render(dialog());
  await click(get('button', 'Restart all the same'));
  await settle();
  assert.match(text(), /could not be put aside/);
  assert.equal(server.calls.length, 0, 'without the map on the disk nothing starts again');
  await again.close();
  safe = true;
  await render(dialog());
  await click(get('button', 'Restart all the same'));
  await settle();
  assert.equal(server.calls[0].path, '/api/system/restart');
});

test('an old page over a new server is only loaded again, and without the start file the notice says what to do', async (t) => {
  const loaded = reloads(t), server = serve({});
  t.after(server.restore);
  await render(createElement(RestartDialog, { state, pageOnly: true, onClose() {} }));
  await settle(20);
  assert.deepEqual([loaded(), server.calls.length], [1, 0]);
  await render(createElement(NewVersionNotice, { canRestart: false, onRestart() {}, onClose() {} }));
  assert.match(text(), /start it as always/);
  assert.deepEqual(all('button', undefined, document.querySelector('[class*=bg-sky-950]')!).map(nameOf), ['Close']);
});

test('the settings of the trainings say why none starts by itself', async () => {
  await render(createElement(AutomaticTrainingPanel, { value: { ...DEFAULT_AUTOMATIC_TRAINING, enabled: true }, disabled: false, dirty: false, noPython: true, update() {} }));
  assert.match(text(), /No training starts by itself now: Python with PyTorch and NumPy is not on this computer/);
});
