import { act, all, click, get, press, render, serve, settle, type } from './dom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { LanguagePicker } from '../src/client/components/LanguagePicker';
import { LanguagesPanel } from '../src/client/components/LanguagesPanel';
import { LanguageStore } from '../src/server/languages';

/** The panel with a store of its own behind it. */
async function openPanel(t: { after(fn: () => void): void }, prepare: (store: LanguageStore) => void = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-languages-'));
  const store = new LanguageStore(dir);
  prepare(store);
  const state = (id: string) => ({ language: store.get(id), own: store.own(id), keys: store.keys() });
  const list = () => ({ languages: store.list() });
  const routes: Parameters<typeof serve>[0] = {
    'GET /api/languages': list,
    'POST /api/languages': (body: any) => store.add(body.id, body.name),
  };
  for (const id of ['pl', 'de', 'cs']) {
    routes[`GET /api/languages/${id}/texts`] = () => state(id);
    routes[`PATCH /api/languages/${id}`] = (body: any) => { const faults = store.change(id, body.texts, body.name); return { ...state(id), faults }; };
    routes[`POST /api/languages/${id}/file`] = (body: any) => { const faults = store.load(id, body); return { ...state(id), faults }; };
    routes[`DELETE /api/languages/${id}`] = () => { store.forget(id); return list(); };
  }
  const { restore } = serve(routes);
  t.after(() => { restore(); fs.rmSync(dir, { recursive: true, force: true }); });
  await render(createElement(LanguagesPanel));
  await settle();
  return store;
}
/** The line of a language, with its texts when they are open. */
const row = (name: string) => [...document.querySelectorAll('li')].find(line => line.querySelector('span')?.textContent?.startsWith(name))!;

test('a new language is added and its texts are written field by field', async t => {
  const store = await openPanel(t);
  await type(get('field', 'New language'), 'Deutsch');
  await type(get('field', 'Code'), 'de');
  await click(get('button', 'Add'));
  await settle();
  assert.match(row('Deutsch').textContent!, /0 of [\d,]+ texts/);
  await type(get('field', 'Search texts'), 'close settings');
  await type(get('field', 'Close settings'), 'Einstellungen schließen');
  await press('Enter', { on: get('field', 'Close settings') });
  await settle();
  assert.equal(store.get('de')!.texts.close_settings, 'Einstellungen schließen');
  assert.match(row('Deutsch').textContent!, /1 of [\d,]+ texts · yours: 1/);
  get('button', 'Reload');
});

test('a correction that loses a part is refused with the reason, and can be taken back when it is saved', async t => {
  const store = await openPanel(t);
  const before = store.get('pl')!.texts.map_file_not_found_id;
  await click(get('button', 'Texts', row('Polski')));
  await settle();
  await type(get('field', 'Search texts'), 'map file not found: {id}');
  const box = () => get('field', 'Map file not found: {id}');
  await type(box(), 'Nie ma mapy');
  await press('Enter', { on: box() });
  await settle();
  assert.deepEqual(store.own('pl'), {});
  assert.equal(document.querySelector('[role=alert]')?.textContent, 'These parts have to stay in the text: {id}');
  assert.equal((box() as HTMLTextAreaElement).value, 'Nie ma mapy', 'what was typed stays to be corrected');
  await type(box(), 'Nie ma mapy {id}');
  await press('Enter', { on: box() });
  await settle();
  assert.deepEqual(store.own('pl'), { map_file_not_found_id: 'Nie ma mapy {id}' });
  assert.equal(document.querySelector('[role=alert]'), null);
  await click(get('button', 'Back to the text of the program'));
  await settle();
  assert.deepEqual(store.own('pl'), {});
  assert.equal((box() as HTMLTextAreaElement).value, before);
});

test('counted texts have one field for each form, with the numbers it is for, and are saved when all are filled', async t => {
  const store = await openPanel(t, languages => { languages.add('cs', 'Čeština'); });
  const mine = row('Čeština');
  await click(get('button', 'Texts', mine));
  await settle();
  await type(get('field', 'Search texts', mine), '{n} start points');
  const fields = () => all('field', /^\{n\} start points \(/, mine);
  assert.deepEqual(fields().map(field => field.getAttribute('aria-label')), ['{n} start points (1)', '{n} start points (2, 3, 4)', '{n} start points (0, 5, 6)']);
  for (const [i, words] of ['{n} start', '{n} starty', '{n} startů'].entries()) {
    assert.deepEqual(store.own('cs'), {});
    await type(fields()[i], words);
    await press('Enter', { on: fields()[i] });
    await settle();
  }
  assert.deepEqual(store.own('cs'), { start_points: { one: '{n} start', few: '{n} starty', other: '{n} startů' } });
});

test('a text stands with its key and its English words, sorted by them, and is found by any of the three', async t => {
  await openPanel(t);
  await click(get('button', 'Texts', row('Polski')));
  await settle();
  const lines = () => [...row('Polski').querySelectorAll('ul li')].map(line => [line.querySelector('code')!.textContent!, line.querySelector('[lang=en]')!.textContent!, line.querySelector('textarea')!.value]);
  const english = lines().map(([, words]) => words.toLowerCase());
  assert.deepEqual(english, [...english].sort());
  for (const words of ['keep_both', 'Keep both', 'Zostaw obie']) {
    await type(get('field', 'Search texts'), words);
    assert.ok(lines().some(([key, text, own]) => key === 'keep_both' && text === 'Keep both' && own === 'Zostaw obie'), words);
  }
  assert.equal(get('link', 'Save the English texts as a pattern').getAttribute('href'), '/api/languages/pl/pattern');
});

test('a file of a translator brings its texts and its words for searching', async t => {
  const store = await openPanel(t, languages => { languages.add('de', 'Deutsch'); });
  const input = get('field', 'Load Deutsch from a file');
  const file = new File([JSON.stringify({ texts: { cancel: 'Abbrechen' }, search: { crate: 'Kiste', tree: '' } })], 'de.json');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await settle(50);
  assert.deepEqual(store.own('de'), { cancel: 'Abbrechen' });
  assert.deepEqual(store.get('de')!.search, { crate: 'Kiste' });
});

test('own work goes only after a second click that says how much it is', async t => {
  const store = await openPanel(t, languages => { languages.change('pl', { cancel: 'Zostaw' }); });
  await click(get('button', 'Take back my corrections in Polski'));
  const question = document.querySelector<HTMLElement>('[role=alert]')!;
  assert.match(question.textContent!, /^1 text you wrote will be lost\./);
  assert.deepEqual(store.own('pl'), { cancel: 'Zostaw' });
  await click(get('button', 'Take back my corrections', question));
  await settle();
  assert.deepEqual(store.own('pl'), {});
});

test('the settings offer every language of the program, not only the two it came with', async t => {
  const { restore } = serve({ 'GET /api/languages': { languages: [{ id: 'en', name: 'English' }, { id: 'pl', name: 'Polski' }, { id: 'de', name: 'Deutsch' }] } });
  t.after(restore);
  await render(createElement(LanguagePicker, {}));
  await settle();
  assert.deepEqual(all('button').map(button => [button.textContent, button.getAttribute('aria-pressed')]), [['English', 'true'], ['Polski', 'false'], ['Deutsch', 'false']]);
});
