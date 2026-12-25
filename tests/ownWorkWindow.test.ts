import { all, click, get, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, useState } from 'react';
import { LibraryToolsModal } from '../src/client/components/LibraryToolsModal';
import { OwnWorkNotice } from '../src/client/components/OwnWorkNotice';
import { SettingsModal } from '../src/client/components/SettingsModal';
import type { ExtraMapSource, IndexMetaResponse, OwnWorkStatus } from '../src/shared/apiTypes';

let restore = () => {};
afterEach(() => restore());
const text = () => document.body.textContent!.replace(/\s+/g, ' ');
const day = Date.UTC(2026, 11, 24, 9);
const status: OwnWorkStatus = { now: { records: 2781, excluded: 419 }, folder: '', copies: [
  { id: 'today', at: day, count: { records: 2781, excluded: 419 }, here: true, second: false },
  { id: 'monday', at: day - 3 * 86_400_000, count: { records: 4280, excluded: 1089 }, here: true, second: true },
] };
const source = (name: string, more: Partial<ExtraMapSource> = {}): ExtraMapSource => ({ id: 'src_' + name, path: 'E:\\' + name, label: name, recursive: true, enabled: true, ...more });

/** The settings as the App shows them: what the server answers after a restore becomes the new state. */
function Settings({ onSave, unavailable = [] }: { onSave: (sources: ExtraMapSource[]) => void; unavailable?: string[] }) {
  const [sources, setSources] = useState([source('old'), source('gone')]);
  return createElement(SettingsModal, { open: true, onClose() {}, wrong: 0, onShowBadMaps() {}, soldatPath: 'C:\\Soldat', management: { enabled: false, atOnce: false, change: async () => {} },
    extraSources: sources, unavailableSources: sources.filter(({ label }) => unavailable.includes(label)), onMetaUpdated() {},
    onRestored: (meta) => setSources(meta.extraSources), onSaveConfig: async (_path, next) => onSave(next) });
}

test('the settings choose the second folder and put a copy back after showing the numbers before and after', async () => {
  let now = status;
  const server = serve({ '/api/languages': [], 'GET /api/own-work': () => now,
    '/api/system/pick-folder': { path: 'G:\\copies' },
    '/api/own-work/folder': (body: unknown) => now = { ...status, ...(body as { folder: string }), copies: status.copies.map(copy => ({ ...copy, second: true })) },
    '/api/own-work/restore': () => { now = { ...now, now: status.copies[1].count }; return { meta: { extraSources: [source('restored')] } as unknown as IndexMetaResponse }; } });
  restore = server.restore;
  const saved: ExtraMapSource[][] = [];
  await render(createElement(Settings, { onSave: sources => saved.push(sources) }));
  await settle();
  assert.match(text(), /Last copy: .*2,781 · excluded: 419/);
  assert.match(text(), /only the copy on the disk of the program/);
  await click(get('button', 'Choose a folder on another disk'));
  await settle();
  assert.match(text(), /G:\\copies/);
  assert.doesNotMatch(text(), /only the copy on the disk of the program/);

  await click(get('button', 'Put a copy back…'));
  await type(get('field', 'Copy to put back'), 'monday');
  assert.match(text(), /Now · rated or in a category: 2,781 · excluded: 419/);
  assert.match(text(), /After · rated or in a category: 4,280 · excluded: 1,089/);
  assert.equal(server.calls.some(call => call.path === '/api/own-work/restore'), false);
  await click(get('button', 'Put this copy back'));
  await settle();
  assert.deepEqual(server.calls.filter(call => call.method === 'POST').map(call => call.body).slice(1), [{ folder: 'G:\\copies' }, { id: 'monday' }]);
  assert.match(text(), /is back in place/);
  // Saving the window now must not write the folders of before over the restored ones.
  await click(get('button', 'Save the folders and read them'));
  assert.deepEqual(saved, [[source('restored')]]);
});

test('a moved folder keeps its id, a missing one is named, and removing one says what goes with it', async () => {
  const server = serve({ '/api/languages': [], '/api/own-work': status, '/api/system/pick-folder': { path: 'F:\\gone' },
    '/api/sources/src_old/records': { count: 3, returns: true } });
  restore = server.restore;
  const saved: ExtraMapSource[][] = [];
  await render(createElement(Settings, { onSave: sources => saved.push(sources), unavailable: ['gone'] }));
  await settle();
  assert.match(text(), /This folder cannot be read now/);
  await click(all('button', 'Change the folder')[1]);
  await settle();
  assert.doesNotMatch(text(), /This folder cannot be read now/);
  const trash = all('button', 'Remove the folder from the sources')[0];
  await click(trash);
  await settle();
  assert.match(text(), /3 maps of this folder have your rating, category or tags\. They come back/);
  await click(get('button', 'Cancel', get('button', 'Remove it from the list').parentElement!));
  await click(get('button', 'Save the folders and read them'));
  assert.deepEqual(saved[0], [source('old'), source('gone', { path: 'F:\\gone' })]);
  await click(trash);
  await settle();
  await click(get('button', 'Remove it from the list'));
  await type(get('field', 'Path to a folder with .pms files...'), 'E:\\new');
  await click(get('button', 'Add folder'));
  await click(get('button', 'Save the folders and read them'));
  assert.deepEqual(saved[1].map(({ id, path }) => [id, path]), [['src_gone', 'F:\\gone'], ['', 'E:\\new']], 'the server gives a new folder its id');
});

test('a damaged file and copies that fail are told above the library', async () => {
  const kept = 'C:\\Studio\\data\\user-data.json.broken-1';
  let opened = 0;
  let server = serve({ '/api/own-work/notice': { broken: [{ file: 'user-data.json', keptAs: kept }], copy: { place: 'second', message: 'ENOENT' } } });
  restore = server.restore;
  const page = await render(createElement(OwnWorkNotice, { onOpenSettings: () => opened++ }));
  await settle();
  assert.ok(text().includes(kept));
  assert.match(text(), /no second copy of your ratings and settings: ENOENT/);
  await click(get('button', 'Open Settings'));
  assert.equal(opened, 1);
  await click(get('button', 'Close'));
  assert.equal(text(), '');
  await page.close();
  server.restore();
  server = serve({ '/api/own-work/notice': { broken: [] } });
  restore = server.restore;
  await render(createElement(OwnWorkNotice, { onOpenSettings() {} }));
  await settle();
  assert.equal(text(), '');
});

test('unused scenery is listed but cannot be moved while a folder of maps is away', async () => {
  const report = { folder: 'C:\\Soldat\\scenery-gfx', totalFiles: 2, usedFiles: 1, vanillaSkipped: 0, unusedCount: 1, unusedBytes: 20,
    items: [{ name: 'only-archive.png', size: 20, mtimeMs: day }], truncated: false, unavailableSources: [source('archive')] };
  const server = serve({ '/api/library/unused-scenery': () => report, '/api/library/manage': { enabled: true } });
  restore = server.restore;
  const tools = () => createElement(LibraryToolsModal, { open: true, onClose() {}, initialTab: 'unused', libraryReady: true, onMetaUpdated() {}, similarity: { ids: [], query: {}, totalFiltered: 0, activeId: null, onOpenMap() {}, onCompare() {} } });
  const page = await render(tools());
  await settle();
  assert.match(text(), /cannot be read now: E:\\archive/);
  await click(get('button', /^Select all/));
  assert.equal((get('button', 'Move to backup') as HTMLButtonElement).disabled, true);
  await page.close();
  report.unavailableSources = [];
  await render(tools());
  await settle();
  await click(get('button', /^Select all/));
  assert.equal((get('button', 'Move to backup') as HTMLButtonElement).disabled, false);
});

/** The settings with one folder, and what the server says to a saved one */
async function openSettings(refuse?: string) {
  const server = serve({ '/api/languages': { languages: [{ id: 'en', name: 'English' }, { id: 'pl', name: 'Polski' }] }, '/api/own-work': status });
  restore = server.restore;
  const saved: string[][] = [];
  let closed = 0;
  await render(createElement(SettingsModal, { open: true, wrong: 0, onShowBadMaps() {}, onClose: () => { closed++; }, soldatPath: 'C:\\Soldat', management: { enabled: false, atOnce: false, change: async () => {} },
    extraSources: [source('old')], unavailableSources: [], onMetaUpdated() {}, onRestored() {},
    onSaveConfig: async (_path, sources) => { if (refuse) throw new Error(refuse); saved.push(sources.map(({ path }) => path)); } }));
  await settle();
  return { saved, closed: () => closed, folder: () => get('field', 'Path to a folder with .pms files...') as HTMLInputElement };
}

test('a typed folder is saved without "Add folder" too, and stays in the field when it does not exist', async () => {
  const window = await openSettings();
  await type(window.folder(), ' E:\\maps ');
  await click(get('button', 'Save the folders and read them'));
  assert.deepEqual([window.saved, window.closed()], [[['E:\\old', 'E:\\maps']], 1]);
  restore();
  document.body.replaceChildren();
  const other = await openSettings('Folder does not exist: E:\\maps');
  await type(other.folder(), 'E:\\maps');
  await click(get('button', 'Save the folders and read them'));
  await settle();
  assert.match(text(), /Folder does not exist: E:\\maps/);
  assert.deepEqual([other.folder().value, other.closed()], ['E:\\maps', 0]);
});

test('a folder that is already in the list is said, and saving does not add it twice', async () => {
  const window = await openSettings();
  await type(window.folder(), 'e:\\OLD\\');
  await click(get('button', 'Add folder'));
  assert.match(text(), /This folder is already in the list/);
  await click(get('button', 'Save the folders and read them'));
  assert.deepEqual(window.saved, [['E:\\old']]);
});

test('another language and closing ask first while folders are not saved', async () => {
  const window = await openSettings();
  await click(get('button', 'English'));
  assert.doesNotMatch(text(), /not saved/, 'the language in use changes nothing');
  await type(window.folder(), 'E:\\maps');
  await click(get('button', 'Polski'));
  get('button', 'Change the language without saving');
  assert.equal(localStorage.length, 0);
  await click(get('button', 'Go back'));
  await click(get('button', 'Cancel'));
  assert.equal(window.closed(), 0);
  await click(get('button', 'Close without saving'));
  assert.equal(window.closed(), 1);
  await type(window.folder(), '');
  await click(get('button', 'Cancel'));
  assert.equal(window.closed(), 2);
});
