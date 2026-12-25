import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { fill, pluralGroups, Translator, type LanguageFile } from '../src/shared/i18n';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';
import { currentLang, i18nMiddleware, t, tp, useLanguages } from '../src/server/i18n';
import { faultOf, LanguageStore } from '../src/server/languages';
import { languagesRouter } from '../src/server/languagesRouter';
import { checkArchiveGameplay } from '../src/server/archiveGameplayCheck';
import { issueText } from '../src/client/editor/issueText';
import { speak } from '../src/client/i18n';
import { ENGLISH } from '../src/shared/i18n';
import { pmsWriteIssues } from '../src/shared/mapValidator';
import { parsePmsFull, parsePmsSummary, serializePms } from '../src/shared/pmsParser';
import { checkLanguage, otherWords } from '../scripts/texts.mjs';
import { fixtureMap } from './fixtures/maps';

const folders: string[] = [];
const folder = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-languages-')); folders.push(dir); return dir; };
after(() => { for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true }); });

/** Runs `fn` the way a request handler would, with the given Cookie header */
function inRequest<T>(cookie: string | undefined, fn: () => T): T {
  let out: T | undefined;
  const req = { headers: cookie ? { cookie } : {} } as unknown as Request;
  i18nMiddleware(req, {} as Response, (() => { out = fn(); }) as NextFunction);
  return out as T;
}

test('every text of the program has Polish words with the same placeholders, and no entry is left over', async () => {
  const { missing, damaged, unused, other } = await checkLanguage('pl');
  assert.deepEqual({ missing, damaged, unused, other }, { missing: [], damaged: [], unused: [], other: [] }, 'node scripts/texts.mjs check');
});

test('a word that was given up is found in every form and case, but not in a placeholder or in a named exception', () => {
  const language = {
    fixed: { prefiks: { not: 'prefix', except: ['Folder {name}'] } },
    texts: { 'No prefix': 'Bez prefixu', Series: 'Seria {prefix}', 'Folder {name}': 'Folder bez_prefixu {name}', '{n} prefix|{n} prefixes': { one: '{n} prefiks', few: '{n} Prefixy', many: '{n} prefiksów' } },
  };
  assert.deepEqual(otherWords(language), ['"No prefix": say prefiks', '"{n} prefix|{n} prefixes": say prefiks']);
  assert.deepEqual(otherWords({ texts: language.texts }), []);
});

test('messages of the server follow the language chosen in the interface, English by default', () => {
  assert.equal(inRequest(undefined, currentLang), 'en');
  assert.equal(inRequest('sms_lang=pl', () => t('Map file not found: {id}', { id: 'ctf_x' })), 'Nie znaleziono pliku mapy: ctf_x');
  assert.equal(inRequest('theme=dark; sms_lang=en', () => t('Map file not found: {id}', { id: 'ctf_x' })), 'Map file not found: ctf_x');
  assert.equal(inRequest('sms_lang=pl', () => t('Not in the dictionary {x}', { x: 1 })), 'Not in the dictionary 1');
  assert.equal(inRequest('sms_lang=xx', () => t('Map file not found: {id}', { id: 'a' })), 'Map file not found: a');
});

test('counted texts take the form of their number: Polish 1 / 2–4 / 5+, English 1 / other', () => {
  const forms = (lang: string) => (n: number) => inRequest(`sms_lang=${lang}`, () => tp(n, '{n} file', '{n} files'));
  assert.deepEqual([0, 1, 2, 4, 5, 12, 14, 22, 25, 101].map(forms('pl')),
    ['0 plików', '1 plik', '2 pliki', '4 pliki', '5 plików', '12 plików', '14 plików', '22 pliki', '25 plików', '101 plików']);
  assert.deepEqual([1, 2].map(forms('en')), ['1 file', '2 files']);
  assert.deepEqual(pluralGroups('pl-PL').map(entry => entry.group), ['one', 'few', 'many']);
  assert.deepEqual(pluralGroups('ja').map(entry => entry.group), ['other']);
});

test('sizes in finished sentences are written as the language writes numbers', () => {
  const words = new Translator(new LanguageStore().get('pl')!);
  assert.match(words.finished('Not enough space on the disk: the clean copy needs 12.5 GB, and 3.0 GB is free.'), /12,5 GB.* 3,0 GB/);
  assert.match(words.finished(fill(TRAINING_REASONS.noRoom, { free: '9.0', need: '11.8' })), /9,0 GB.* 11,8 GB/);
});

test('a finished sentence finds its pattern, a name of the owner does not', () => {
  const polish = new Translator({ id: 'pl', name: 'Polski', locale: 'pl-PL', texts: { 'Test {effect}': 'Test · {effect}', 'Open {name}': 'Otwórz {name}', Snow: 'Śnieg' } });
  assert.equal(polish.finished('Open ctf_x'), 'Otwórz ctf_x');
  assert.equal(polish.finished('Snow'), 'Śnieg');
  assert.equal(polish.finished('Open Snow'), 'Otwórz Snow');
  assert.equal(polish.words('Test maps'), 'Test maps');
  assert.equal(polish.words('toString'), 'toString');
});

test('what is wrong with a map file is said in the chosen language, also inside another sentence', (context) => {
  const polish = new LanguageStore().get('pl')!, words = new Translator(polish);
  const whole = Buffer.from(serializePms({ ...fixtureMap('arena', {}), scenery: [{ index: 1, filename: 'box.bmp', date: 0, usedCount: 1 }] }));
  const reasons = new Set<string>();
  const read = (bytes: Buffer) => { try { parsePmsFull(bytes).parseWarnings?.forEach(warning => reasons.add(warning)); } catch (error) { reasons.add((error as Error).message); } };
  for (let length = 0; length < whole.length; length += 3) read(whole.subarray(0, length));
  const negative = Buffer.from(whole);
  negative.writeInt32LE(-5, 88); // how many polygons there are
  read(negative);
  const holed = Buffer.from(whole);
  holed.writeFloatLE(NaN, 92); // the first corner
  checkArchiveGameplay(holed, parsePmsSummary(holed, { inspectSectorReferences: true })).issues.forEach(issue => reasons.add(issue));
  assert.ok(reasons.size > 6, [...reasons].join('\n'));
  for (const reason of reasons) {
    assert.notEqual(words.finished(reason), reason, reason);
    assert.equal(words.finished(`Cannot read the PMS file: ${reason}`), `Nie można odczytać pliku PMS: ${words.finished(reason)}`);
  }
  // The question before a damaged map is saved names the table and the limit in the same language
  speak(polish);
  context.after(() => speak(ENGLISH));
  const damaged = pmsWriteIssues({ ...fixtureMap('arena', {}), parseWarnings: ['Damaged section: colliders (record count -3)'] });
  assert.deepEqual(damaged.map(issue => issue.id), ['damaged_source_section']);
  assert.match(issueText(damaged[0]), /\(Uszkodzona sekcja: kolidery \(liczba wpisów -3\)\)/);
  assert.equal(issueText({ messageKey: '{label}: {value}, at most {limit}.', messageParams: { label: 'Colliders', value: 200, limit: 128 } }), 'Kolidery: 200, najwyżej 128.');
});

test('a language of the owner starts empty, falls back to English and survives beside the built-in ones', () => {
  const own = folder();
  const store = new LanguageStore(own);
  store.add('de', 'Deutsch');
  assert.deepEqual(store.list().map(({ id, builtIn, translated }) => [id, builtIn, translated > 0]), [['en', true, true], ['pl', true, true], ['de', false, false]]);
  assert.deepEqual(store.change('de', { Cancel: 'Abbrechen', '{n} map|{n} maps': { one: '{n} Karte', other: '{n} Karten' } }), {});
  useLanguages(store);
  try {
    assert.deepEqual(inRequest('sms_lang=de', () => [t('Cancel'), t('Close'), tp(1, '{n} map', '{n} maps'), tp(5, '{n} map', '{n} maps')]), ['Abbrechen', 'Close', '1 Karte', '5 Karten']);
    store.change('de', { Cancel: 'Abbruch' });
    assert.equal(inRequest('sms_lang=de', () => t('Cancel')), 'Abbruch');
  } finally {
    useLanguages(new LanguageStore());
  }
  assert.throws(() => store.add('de', 'again'), /already/);
  assert.throws(() => store.add('../x', 'x'), /language code/);
  store.forget('de');
  assert.equal(store.get('de'), null);
  assert.deepEqual(fs.readdirSync(own), []);
});

test('the English file is the pattern for a translation: it has every text, and its words are the ones the interface shows', () => {
  const store = new LanguageStore(folder()), english = store.get('en')!, polish = store.get('pl')!;
  assert.deepEqual(Object.keys(english.texts).sort(), Object.keys(polish.texts).sort());
  assert.deepEqual(store.keys().map(([key]) => key), Object.keys(english.texts));
  assert.equal(english.texts['Keep both'], 'Keep both');
  assert.deepEqual(store.change('en', { 'Keep both': 'Both stay' }), {});
  assert.equal(store.get('en')!.texts['Keep both'], 'Both stay');
  assert.deepEqual(store.own('en'), { 'Keep both': 'Both stay' });
});

test('a corrected Polish text lies in the folder of the owner, the rest stays as it comes with the program', () => {
  const own = folder();
  const store = new LanguageStore(own);
  const before = store.get('pl')!.texts;
  store.change('pl', { Cancel: 'Zostaw' });
  assert.equal(store.get('pl')!.texts.Cancel, 'Zostaw');
  assert.deepEqual((JSON.parse(fs.readFileSync(path.join(own, 'pl.json'), 'utf8')) as LanguageFile).texts, { Cancel: 'Zostaw' });
  // The same words as the program has are no correction, and null takes one back
  store.change('pl', { Cancel: before.Cancel as string });
  assert.deepEqual(store.own('pl'), {});
  store.change('pl', { Cancel: 'Zostaw', Close: 'Zamknij to' });
  store.change('pl', { Cancel: null });
  assert.deepEqual(store.own('pl'), { Close: 'Zamknij to' });
});

test('words that would lose a number or a form are refused with the reason and nothing else is lost', () => {
  assert.equal(faultOf('Moved {count} files', 'Przeniesiono pliki', 'pl', false), 'placeholders');
  assert.equal(faultOf('Moved {count} files', 'Przeniesiono {count} plików', 'pl', false), undefined);
  assert.equal(faultOf('{n} map|{n} maps', { one: 'jedna mapa', few: '{n} mapy', many: '{n} map' }, 'pl', true), undefined);
  assert.equal(faultOf('{n} map|{n} maps', { one: '{n} mapa', few: '{n} mapy' }, 'pl', true), 'forms');
  const store = new LanguageStore(folder());
  assert.deepEqual(store.change('pl', { Cancel: 'Dobrze', 'Map file not found: {id}': 'Nie ma', 'no such text': 'x' }), { 'Map file not found: {id}': 'placeholders', 'no such text': 'unknown' });
  assert.deepEqual(store.own('pl'), { Cancel: 'Dobrze' });
});

test('the routes list, add, change, export and forget languages', async () => {
  const app = express();
  app.use(i18nMiddleware, express.json({ limit: '5mb' }));
  app.use('/api/languages', languagesRouter(new LanguageStore(folder())));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/languages`;
  const send = async (method: string, url: string, body?: unknown) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    assert.equal((await send('POST', '', { id: 'cs', name: ' Čeština ' })).body.name, 'Čeština');
    assert.equal((await send('POST', '', { id: 'cs', name: 'x' })).status, 400);
    assert.match((await send('POST', '', { id: 'C:', name: 'x' })).body.error, /C:/);
    const changed = await send('PATCH', '/cs', { texts: { Cancel: 'Zrušit', 'Map file not found: {id}': 'bez' } });
    assert.deepEqual(changed.body.own, { Cancel: 'Zrušit' });
    assert.deepEqual(changed.body.faults, { 'Map file not found: {id}': 'placeholders' });
    const file = (await send('GET', '/cs/file')).body as LanguageFile;
    assert.equal(file.texts.Cancel, 'Zrušit');
    assert.equal(file.texts.Close, '');
    assert.deepEqual(file.texts['{n} map|{n} maps'], { one: '', few: '', other: '' });
    // The exported file can be given back: empty entries change nothing
    assert.deepEqual((await send('PATCH', '/cs', { texts: file.texts })).body.own, { Cancel: 'Zrušit' });
    assert.equal((await send('GET', '/xx')).status, 404);
    assert.deepEqual((await send('DELETE', '/cs')).body.languages.map((language: { id: string }) => language.id), ['en', 'pl']);
  } finally {
    server.close();
  }
});
