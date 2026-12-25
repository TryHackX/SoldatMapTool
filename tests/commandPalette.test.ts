import { all, click, get, press, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createElement } from 'react';
import { CommandPalette } from '../src/client/components/CommandPalette';
import { speak } from '../src/client/i18n';
import { findCommands, rememberCommand, type PaletteCommand } from '../src/client/utils/commandSearch';
import type { OwnWordFilter } from '../src/shared/ownWord';
import { libraryCommands, mapsNamed, programCommands } from '../src/client/utils/libraryCommands';
import { LanguageStore } from '../src/server/languages';
import { ENGLISH } from '../src/shared/i18n';

const command = (id: string, label: string, more: Partial<PaletteCommand> = {}): PaletteCommand => ({ id, label, category: 'Show', run() {}, ...more });
const ids = (list: PaletteCommand[]) => list.map(({ id }) => id);
const rows = () => all('button').filter((row) => row.parentElement?.className.includes('overflow-y-auto'));
const field = () => document.querySelector('input')!;

test('words are found without Polish letters, in any order, by the words people use, and the best fit comes first', () => {
  const list = [command('other', 'Mapy z kolizją', { words: 'usuń' }), command('all', 'Zaznacz wszystkie wyniki'), command('trash', 'Usuń', { words: 'kosz, wyrzuć' }), command('large', 'Większe łatki')];
  assert.deepEqual(ids(findCommands(list, 'usun')), ['trash', 'other']);
  assert.deepEqual(ids(findCommands(list, 'KOSZ')), ['trash']);
  assert.deepEqual(ids(findCommands(list, 'wyniki zazn')), ['all']);
  assert.deepEqual(ids(findCommands(list, 'latki wieksze')), ['large']);
  assert.deepEqual(findCommands(list, 'nothing'), []);
});

test('the last five used stand first, without those this window does not have', () => {
  const list = 'abcdefgh'.split('').map((id) => command(id, id));
  for (const id of ['h', 'g', 'editor', 'f', 'e', 'd', 'c', 'd']) rememberCommand(id);
  assert.deepEqual(ids(findCommands(list, '')), ['d', 'c', 'e', 'f', 'g', 'a', 'b', 'h']);
});

/** The commands of a library with a map open or not; what they did is written down */
function library(open: boolean, ticked = 0, managing = true) {
  const did: string[] = [];
  const say = (name: string) => (...args: unknown[]) => { did.push([name, ...args.map((arg) => (typeof arg === 'object' ? JSON.stringify(arg) : String(arg)))].join(' ')); };
  const filters = new Proxy({ active: [], selectedSourceIds: [] } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? say(name) });
  const app = new Proxy({ meta: { modeGroups: [{ id: 'ctf', name: 'CTF', prefixes: [{ prefix: 'ctf_', count: 1 }] }], sources: [], userTags: [{ tag: 'cup', count: 2 }] }, busy: false,
    map: open ? { id: 'a', favorite: false } : null, versions: open ? [{ id: 'a_f', baseName: 'a_f' }] : [], ticked, managing, filters, viewMode: 'list', views: [{ id: 'v', name: 'To rate' }] } as Record<string, unknown>,
  { get: (known, name: string) => (name in known ? known[name] : say(name)) });
  return { did, commands: libraryCommands(app as unknown as Parameters<typeof libraryCommands>[0]) };
}

test('every command has a name of its own, runs, and says why when it cannot', () => {
  const { commands, did } = library(true, 2), program = programCommands({ onSettings: (part) => did.push('settings ' + part), onNewMap() {}, onGallery() {}, onOpenProject() {}, onAddMaps: () => did.push('add maps') });
  const all = [...program, ...commands];
  assert.equal(new Set(ids(all)).size, all.length);
  assert.deepEqual(all.filter(({ label }) => !label.trim()), []);
  const run = (typed: string) => { did.length = 0; findCommands(all, typed)[0].run(); return did.join('; '); };
  assert.equal(run('trash bring'), 'onCleanUp deleted');
  assert.equal(run('thumbnails'), 'onViewMode grid');
  assert.equal(run('problems'), 'settings problems');
  assert.equal(run('unpack'), 'add maps');
  assert.equal(run('ctf_'), 'clearCategories; toggleCategory group ctf true');
  assert.equal(run('compare with a_f'), 'onCompareWith a_f');
  assert.equal(run('wall protection'), 'onWorkshop {"tab":"walls"}');
  assert.match(all.find(({ id }) => id === 'restart')!.missing!, /start file/);
  const why = (state: ReturnType<typeof library>, id: string) => state.commands.find((one) => one.id === id)!.missing;
  assert.deepEqual([why(library(false), 'map-edit'), why(library(true, 0, false), 'map-delete'), why(library(true), 'ticked-delete'), why(library(true, 1), 'ticked-delete')],
    ['Open a map first', 'Switch it on in Settings first', 'Tick maps on the list first', null]);
});

test('the commands for his stars and his category answer one question each and leave the other as it is', () => {
  let ownWord: OwnWordFilter | undefined;
  const filters = { active: [], selectedSourceIds: [], setOwnWord: (change: (now?: OwnWordFilter) => OwnWordFilter | undefined) => { ownWord = change(ownWord); } };
  const commands = libraryCommands({ meta: null, map: null, versions: [], views: [], filters } as unknown as Parameters<typeof libraryCommands>[0]);
  const after = (label: string) => { commands.find((one) => one.label === label)!.run(); return ownWord; };
  assert.deepEqual([after('Without my stars'), after('Without my category'), after('With my stars'), after('Excluded maps'), after('With my category')],
    [{ stars: 'without' }, { stars: 'without', category: 'without' }, { stars: 'with', category: 'without' }, 'excluded', { category: 'with' }]);
});

test('a map is found by its name below the commands and opens with Enter', async (t: TestContext) => {
  const server = serve({ 'POST /api/maps/query': { items: ['ctf_Bash', 'ctf_Ash', 'ash_2'].map((baseName) => ({ id: baseName, baseName })) } });
  t.after(server.restore);
  const opened: string[] = [];
  let closed = 0;
  await render(createElement(CommandPalette, { open: true, onClose: () => { closed++; }, commands: [command('one', 'Wash the floor', { missing: 'no water' })], placeholder: 'Type',
    findMaps: (name) => mapsNamed(name, (id) => opened.push(id)) }));
  await type(field(), 'ash');
  await settle(200);
  assert.deepEqual(rows().map((row) => row.querySelector('.truncate')!.textContent), ['Wash the floor', 'ash_2', 'ctf_Bash', 'ctf_Ash']);
  assert.equal((server.calls[0].body as { searchQuery: string }).searchQuery, 'name:"ash"');
  await press('Enter', { on: field() });
  assert.deepEqual([opened, closed], [[], 0], 'a command that is not possible does nothing');
  await press('ArrowDown', { on: field() });
  await press('Enter', { on: field() });
  assert.deepEqual([opened, closed], [['ash_2'], 1]);
  await type(field(), 'zzz');
  await click(get('button', 'Close'));
});

test('in Polish a command is found by its Polish name and by everyday words without Polish letters', (t) => {
  speak(new LanguageStore().get('pl')!);
  t.after(() => speak(ENGLISH));
  const { commands } = library(true, 2);
  const first = (typed: string) => findCommands(commands, typed)[0]?.id;
  assert.deepEqual([first('kosz przywroc'), first('miniatury'), first('zaznacz wszystkie'), first('wyrzuc')], ['clean-deleted', 'view-grid', 'ticked-all', 'map-delete']);
});
