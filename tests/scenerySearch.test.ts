import { all, click, get, render, serve, settle, type } from './dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement, type FC } from 'react';
import { ENGLISH } from '../src/shared/i18n';
import type { SceneryContent } from '../src/shared/apiTypes';
import { countNewPictures, sceneryContents } from '../src/server/sceneryDescriptions';
import { LanguageStore } from '../src/server/languages';
import { EditorLeftDock } from '../src/client/editor/components/EditorLeftDock';
import { EditorDocument } from '../src/client/editor/EditorDocument';
import { SceneryIndex } from '../src/client/editor/scenerySearch';
import { DEFAULT_EDITOR_LOCKS, DEFAULT_EDITOR_SNAP, DEFAULT_PLACEMENT_SETTINGS } from '../src/client/editor/types';
import { NewPictures } from '../src/client/components/NewPictures';
import { speak } from '../src/client/i18n';
import { DEFAULT_RENDER_LAYERS } from '../src/client/renderer/types';
import { mapOf } from './openEditor';
import { tempDir } from './scratch';

const content = (name: string, kind: string, tags: string, caption: string, more: Partial<SceneryContent> = {}): SceneryContent => {
  const [category, subcategory] = kind.split('/');
  return { name, category, subcategory, tags: tags.split(' '), caption, ...more };
};
const CONTENTS = [
  content('a1.bmp', 'equipment/crate', 'wooden brown', 'Wooden crate with bands'),
  content('b2.png', 'vegetation/tree', 'green leafy', 'Leafy green tree'),
  content('c3.bmp', 'vegetation/deadwood', 'bare branches', 'Bare tree'),
  content('d4.bmp', 'structure/bridge', 'wooden rope', 'Sagging rope bridge'),
  content('e5.bmp', 'structure/bridge', 'stone arch', 'Stone bridge'),
  content('f6.bmp', 'signage/sign', 'wooden crates', 'Sign with crates'),
  content('g7.bmp', 'signage/watermark', 'crate', 'signature', { unsuitable: true }),
  content('h8.bmp', 'signage/lettering', 'white letter', 'White letter A'),
  content('i9.bmp', 'signage/lettering', 'white letter', 'White letter B'),
];
// d4.bmp is on disk as .png, and nobody has described the last two
const FILES = ['a1.bmp', 'b2.png', 'c3.bmp', 'd4.png', 'e5.bmp', 'f6.bmp', 'g7.bmp', 'h8.bmp', 'i9.bmp', 's_Tree2_x.bmp', 'żółw.bmp'];
const POLISH = new LanguageStore().get('pl')!;
const finder = (own: Record<string, string> = {}) => {
  const index = new SceneryIndex(FILES, CONTENTS, own);
  return (query: string) => index.find(query).map(row => FILES[row]).join(' ');
};

test('a picture is found by what it is, then by what else is on it, then by its name', () => {
  const find = finder();
  assert.equal(find('crate'), 'a1.bmp f6.bmp g7.bmp', 'the signature last');
  assert.equal(find('wooden bridge'), 'd4.png');
  assert.equal(find('tree'), 'b2.png c3.bmp s_Tree2_x.bmp');
  assert.equal(find('leaf'), 'b2.png', 'the beginning of a word');
  assert.equal(find('ooden'), 'a1.bmp d4.png f6.bmp', 'a part of a word');
  assert.equal(find('letter b').split(' ')[0], 'i9.bmp', 'a short word sorts and does not stand in the way');
  assert.equal(find('tree2'), 's_Tree2_x.bmp', 'a file name finds this file only');
  assert.equal(find('s_tree2_x.bmp'), 's_Tree2_x.bmp');
  assert.equal(find('zolw'), 'żółw.bmp');
  assert.equal(find('no such thing'), '');
  assert.equal(find(' '), FILES.join(' '));
});

test('Polish words find the English descriptions, in every form, without Polish letters and from their beginning', () => {
  const find = finder(POLISH.search);
  for (const query of ['skrzynia', 'skrzynie', 'skrzynka', 'paczka', 'skrzyn', 'SKRZYNIA']) assert.equal(find(query), 'a1.bmp f6.bmp g7.bmp', query);
  for (const query of ['drewniany most', 'drewniana kładka', 'drewniana kladka', 'most z drewna']) assert.equal(find(query), 'd4.png', query);
  assert.equal(find('drzewo').split(' ')[0], 'b2.png');
  assert.equal(find('kamienny most'), 'e5.bmp');
  assert.equal(finder()('skrzynia'), '', 'only with the words of the language');
});

test('the words for searching belong to the language file, an own translation can have them, and they are no texts', () => {
  const own = tempDir('sms-search-');
  const store = new LanguageStore(own);
  assert.ok(Object.keys(POLISH.search!).length > 500);
  const before = store.list().find(language => language.id === 'pl')!;
  store.change('pl', {}, undefined, { search: { crate: 'kuferek', bridge: POLISH.search!.bridge, tree: 7, 'sofa bed': 'x'.repeat(400) } });
  assert.equal(store.get('pl')!.search!.crate, 'kuferek');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(own, 'pl.json'), 'utf8')).search, { crate: 'kuferek' }, 'what the program has already is no correction, and what is no list of words is left out');
  assert.deepEqual(store.list().find(language => language.id === 'pl'), before);
  store.change('pl', { cancel: 'Zostaw' });
  assert.equal(store.get('pl')!.search!.crate, 'kuferek', 'a change of the texts keeps them');
  store.change('pl', {}, undefined, { search: { crate: 'x'.repeat(400) } });
  assert.equal(store.get('pl')!.search!.crate, 'kuferek', 'words that cannot be used take nothing away');
  store.change('pl', {}, undefined, { search: { crate: '' } });
  assert.equal(store.get('pl')!.search!.crate, POLISH.search!.crate);
  store.add('de', 'Deutsch');
  const file = store.file('de')!;
  assert.equal(file.search!.crate, '', 'a translator sees which words are asked for');
  store.change('de', {}, undefined, { search: { ...file.search, crate: 'Kiste' } });
  assert.deepEqual(store.get('de')!.search, { crate: 'Kiste' });
  // A damaged section is as if it were not there
  fs.writeFileSync(path.join(own, 'fr.json'), JSON.stringify({ name: 'Français', locale: 'fr', texts: {}, search: ['x'] }));
  assert.deepEqual(store.get('fr')!.search, {});
});

/** A folder of the generator with descriptions of a.bmp and b.bmp */
function described() {
  const dir = tempDir('sms-contents-');
  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
  write('scenery-descriptions/descriptions.jsonl', [
    { key: 'scenery/A.bmp', group: '1', category: 'equipment', subcategory: 'crate', tags: ['wooden'], unsuitable: false, caption: 'A crate' },
    { key: 'scenery/b.bmp', group: '2', category: 'remains', subcategory: 'gore', tags: [], unsuitable: true, caption: 'unsuitable: gore' },
  ].map(row => JSON.stringify(row)).join('\n'));
  return { dir, write };
}

test('the server tells what the pictures show, and how many of them came after the descriptions', () => {
  const { dir, write } = described();
  assert.deepEqual(sceneryContents(dir), [
    { name: 'a.bmp', category: 'equipment', subcategory: 'crate', tags: ['wooden'], caption: 'A crate' },
    { name: 'b.bmp', category: 'remains', subcategory: 'gore', tags: [], caption: 'gore', unsuitable: true },
  ]);
  const files = ['a.BMP', 'b.bmp', 'New.png', 'nothing.gif', 'broken.png'];
  assert.equal(countNewPictures(dir, files), 3);
  // Nobody can describe a picture that shows nothing or cannot be opened
  write('scenery-descriptions/builds/b001.json', JSON.stringify({ empty: ['scenery/Nothing.gif'] }));
  write('visual-cache/assets.json', JSON.stringify([{ kind: 'scenery', name: 'Broken.png', valid: false }, { kind: 'scenery', name: 'New.png', valid: true }]));
  assert.equal(countNewPictures(dir, files), 1);
  assert.equal(countNewPictures(dir, ['a.bmp']), 0);
  assert.equal(countNewPictures(tempDir('sms-contents-'), files), 0, 'without descriptions nothing is new');
});

test('the administration has one line about new pictures, and none without them', async t => {
  let answer: unknown = { count: 3 };
  const server = serve({ '/api/editor/scenery-contents/new': () => answer });
  t.after(server.restore);
  const page = await render(createElement(NewPictures));
  await settle();
  assert.match(page.box.textContent!, /^3 new scenery pictures have no description yet.*scenery-sheets\.ts make --append.*scenery-sheets\.ts check/);
  await page.close();
  answer = { count: 0 };
  const quiet = await render(createElement(NewPictures));
  await settle();
  assert.equal(quiet.box.textContent, '');
});

test('the Assets tab searches by content, filters by kind and tells the caption', async t => {
  let answer: unknown = CONTENTS;
  const server = serve({ '/api/editor/scenery-contents': () => answer });
  t.after(() => { server.restore(); speak(ENGLISH); });
  speak(POLISH);
  const map = mapOf({}), snapshot = new EditorDocument({ map }).getSnapshot();
  const catalog = () => ({ textures: [], sceneries: FILES.map(name => ({ name, category: 'scenery-gfx', isVanilla: name === 'e5.bmp', sizeBytes: 1 })) });
  const dock = (activeTab: string, assetCatalog: unknown) => createElement(EditorLeftDock as unknown as FC<Record<string, unknown>>, {
    documentState: snapshot, activeTab, map: snapshot.map, selection: snapshot.selection, layers: DEFAULT_RENDER_LAYERS, locks: DEFAULT_EDITOR_LOCKS,
    snap: DEFAULT_EDITOR_SNAP, overlayShown: true, onShowOverlay() {}, onChangeOverlay() {}, onOverlayHome() {}, onRemoveOverlay() {}, onChooseDrawing() {}, onDrawOverlay() {}, assetCatalog, assetsFailed: false, placement: DEFAULT_PLACEMENT_SETTINGS, activePrefab: null, recentSceneries: [], onChangeTab() {},
  });
  const shown = () => [...document.querySelectorAll('img')].map(picture => picture.alt).join(' ');
  const first = catalog();
  const page = await render(dock('layers', first));
  await settle();
  assert.equal(server.calls.length, 0, 'opening the editor asks for nothing');
  await page.rerender(dock('assets', first));
  await settle();
  const field = () => get('field', 'Szukaj obrazków');
  await type(field(), 'drewniany most');
  assert.equal(shown(), 'd4.png');
  assert.match(document.querySelector('img')!.closest('button')!.title, /^Sagging rope bridge\n.*d4\.png/);
  await type(field(), '');
  await click(get('button', 'Budowle i ściany'));
  assert.equal(shown(), 'd4.png e5.bmp');
  await type(field(), 'kamień');
  assert.equal(shown(), 'e5.bmp');
  await type(field(), '');
  await click(get('button', 'Budowle i ściany'));
  assert.equal(shown(), FILES.join(' '));
  // Without the descriptions the names still work, also with a kind still chosen, and the panel says why the rest does not
  await click(get('button', 'Budowle i ściany'));
  answer = new Response('{"error":"storage"}', { status: 503 });
  await page.rerender(dock('assets', catalog()));
  await settle();
  assert.equal(all('button', 'Budowle i ściany').length, 0);
  assert.equal(shown(), FILES.join(' '));
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /tylko po nazwie/);
  await type(field(), 'tree2');
  assert.equal(shown(), 's_Tree2_x.bmp');
});
