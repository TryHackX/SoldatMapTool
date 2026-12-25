import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { fill, pluralGroups, Translator, type LanguageFile, type TextKey } from '../src/shared/i18n';
import { TRAINING_REASONS } from '../src/shared/trainingReasons';
import { currentLang, i18nMiddleware, t, tp, useLanguages } from '../src/server/i18n';
import { faultOf, LanguageStore } from '../src/server/languages';
import { languagesRouter } from '../src/server/languagesRouter';
import { checkArchiveGameplay } from '../src/server/archiveGameplayCheck';
import { issueText } from '../src/client/editor/issueText';
import { speak, t as say, tp as count } from '../src/client/i18n';
import { ENGLISH } from '../src/shared/i18n';
import { pmsWriteIssues } from '../src/shared/mapValidator';
import { parsePmsFull, parsePmsSummary, serializePms } from '../src/shared/pmsParser';
import { checkLanguage, newKey, otherWords } from '../scripts/texts.mjs';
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

test('the code holds no word of another language than English', async () => {
  const { default: ts } = await import('typescript');
  const store = new LanguageStore(), english = store.file('en')!, polish = store.file('pl')!;
  const words = (text: string, least: number) => (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter(word => word.length >= least);
  const every = (parts: Array<object | undefined>, least: number) => new Set(parts.flatMap(part => Object.values(part ?? {})).flatMap(entry => (typeof entry === 'string' ? [entry] : Object.values(entry as object) as string[])).flatMap(entry => words(entry.replace(/\{\w+\}/g, ' '), least)));
  const spoken = new Set([...every([english.texts, english.filters, english.folders, english.marks], 1), ...Object.keys(polish.search!).flatMap(word => words(word, 1))]);
  // Words both languages have, and the choice of the language, which everybody has to understand
  const alike = new Set(['element', 'monitor', 'panorama', 'problem', 'strata', 'język']);
  const foreign = new Set([...every([polish.texts, polish.search], 5), ...every([polish.filters, polish.folders, polish.marks], 4)].filter(word => !spoken.has(word) && !alike.has(word)));
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? files(path.join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : []));
  const found: string[] = [];
  for (const file of files('src')) {
    const text = fs.readFileSync(file, 'utf8');
    const said = [...text.matchAll(/\/\*[^]*?\*\/|(?<!:)\/\/.*/g)].map(([comment]) => comment);
    const visit = (node: import('typescript').Node): void => {
      if (ts.isLiteralExpression(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) said.push(node.text);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
    for (const word of new Set(said.flatMap(part => words(part, 4)))) if (foreign.has(word)) found.push(`${file}: ${word}`);
  }
  assert.deepEqual(found, []);
});

test('a word that was given up is found in every form and case, but not in a placeholder or in a named exception', () => {
  const language = {
    fixed: { prefiks: { not: 'prefix', except: ['Folder {name}'] } },
    texts: { none: 'Bez prefixu', series: 'Seria {prefix}', folder: 'Folder bez_prefixu {name}', prefixes: { one: '{n} prefiks', few: '{n} Prefixy', many: '{n} prefiksów' } },
  };
  assert.deepEqual(otherWords(language, { folder: 'Folder {name}' }), ['"none": say prefiks', '"prefixes": say prefiks']);
  assert.deepEqual(otherWords({ texts: language.texts }), []);
});

test('a new text gets a short key from its first words, and never one that is a text itself', () => {
  const texts = { keep_both: 'Keep both', maps: 'maps', open_name: 'Open {name}' };
  const key = (line: string) => newKey(line, texts, { crates: 'keep_both' });
  assert.equal(key('Keep both'), 'keep_both');
  assert.equal(key('{n} map removed|{n} maps removed'), 'maps_removed');
  assert.equal(key('Open {name}...'), 'open_name_2');
  assert.deepEqual([key('Maps'), key('Crates')], ['maps_2', 'crates_2']);
  assert.equal(key("It isn't there: choose another folder for the pictures of the maps"), 'it_isnt_there_choose_another_folder');
  assert.equal(key('{n} / {total}'), 'total');
});

test('messages of the server follow the language chosen in the interface, English by default', () => {
  assert.equal(inRequest(undefined, currentLang), 'en');
  assert.equal(inRequest('sms_lang=pl', () => t('map_file_not_found_id', { id: 'ctf_x' })), 'Nie znaleziono pliku mapy: ctf_x');
  assert.equal(inRequest('theme=dark; sms_lang=en', () => t('map_file_not_found_id', { id: 'ctf_x' })), 'Map file not found: ctf_x');
  assert.equal(inRequest('sms_lang=pl', () => t('no_such_key' as TextKey, { x: 1 })), 'no_such_key');
  assert.equal(inRequest('sms_lang=xx', () => t('map_file_not_found_id', { id: 'a' })), 'Map file not found: a');
});

test('counted texts take the form of their number: Polish 1 / 2–4 / 5+, English 1 / other', () => {
  const forms = (lang: string) => (n: number) => inRequest(`sms_lang=${lang}`, () => tp(n, 'files_2'));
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
  const polish = new Translator({ id: 'pl', name: 'Polski', locale: 'pl-PL', texts: { test: 'Test · {effect}', open: 'Otwórz {name}', snow: 'Śnieg' } },
    { ...ENGLISH, texts: { test: 'Test {effect}', open: 'Open {name}', snow: 'Snow', rain: 'Rain' } });
  assert.equal(polish.finished('Open ctf_x'), 'Otwórz ctf_x');
  assert.equal(polish.finished('Snow'), 'Śnieg');
  assert.equal(polish.finished('Open Snow'), 'Otwórz Snow');
  assert.equal(polish.finished('Rain'), 'Rain');
  assert.deepEqual(['Snow', 'Open maps', 'snow', 'toString'].map(name => polish.name(name)), ['Śnieg', 'Open maps', 'snow', 'toString']);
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
  assert.equal(issueText({ messageKey: 'label_value_at_most_limit', messageParams: { label: 'Colliders', value: 200, limit: 128 } }), 'Kolidery: 200, najwyżej 128.');
});

test('a language of the owner starts empty, falls back to English and survives beside the built-in ones', () => {
  const own = folder();
  const store = new LanguageStore(own);
  store.add('de', 'Deutsch');
  assert.deepEqual(store.list().map(({ id, builtIn, translated }) => [id, builtIn, translated > 0]), [['en', true, true], ['pl', true, true], ['de', false, false]]);
  assert.deepEqual(store.change('de', { cancel: 'Abbrechen', maps_4: { one: '{n} Karte', other: '{n} Karten' } }), {});
  useLanguages(store);
  try {
    assert.deepEqual(inRequest('sms_lang=de', () => [t('cancel'), t('close'), tp(1, 'maps_4'), tp(5, 'maps_4')]), ['Abbrechen', 'Close', '1 Karte', '5 Karten']);
    store.change('de', { cancel: 'Abbruch' });
    assert.equal(inRequest('sms_lang=de', () => t('cancel')), 'Abbruch');
  } finally {
    useLanguages(new LanguageStore());
  }
  assert.throws(() => store.add('de', 'again'), /already/);
  assert.throws(() => store.add('../x', 'x'), /language code/);
  store.forget('de');
  assert.equal(store.get('de'), null);
  assert.deepEqual(fs.readdirSync(own), []);
});

test('a language file that is missing, damaged or older than the program gives English words and never a key', (context) => {
  context.after(() => { useLanguages(new LanguageStore()); speak(ENGLISH); });
  const said = (files: Record<string, string>, shown: string[]) => {
    const builtIn = folder(), store = new LanguageStore(folder(), builtIn);
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(builtIn, name), text);
    useLanguages(store);
    const three = (say: typeof t, count: typeof tp) => [say('cancel'), say('map_file_not_found_id', { id: 'x' }), count(1, 'maps_4'), count(5, 'maps_4')];
    assert.deepEqual(inRequest('sms_lang=pl', () => three(t, tp)), shown, 'server');
    // The page asks for the language and speaks the English it was built with when there is no answer
    speak(store.get('pl') ?? ENGLISH);
    assert.deepEqual(three(say, count), shown, 'page');
    assert.equal(store.keys().length > 4000, !('en.json' in files) || files['en.json'] === '{');
  };
  const english = ['Cancel', 'Map file not found: x', '1 map', '5 maps'];
  said({}, english);
  said({ 'pl.json': '{"texts":{"cancel":"Anuluj",}}', 'en.json': '{' }, english);
  said({ 'pl.json': '{"name":"Polski","locale":"pl-PL","texts":{"cancel":"Anuluj","maps_4":""}}' }, ['Anuluj', ...english.slice(1)]);
  said({ 'pl.json': '{"name":"Polski","locale":"pl-PL","texts":{"Cancel":"Anuluj"}}', 'en.json': '{"texts":{"close":"Close"}}' }, ['Anuluj', ...english.slice(1)]);
  said({ 'pl.json': '[]', 'en.json': '{"name":"English"}' }, english);
});

test('the English file is the pattern for a translation: it has every text, and its words are the ones the interface shows', () => {
  const store = new LanguageStore(folder()), english = store.get('en')!, polish = store.get('pl')!;
  assert.deepEqual(Object.keys(english.texts).sort(), Object.keys(polish.texts).sort());
  assert.deepEqual(store.keys().map(([key]) => key), Object.keys(english.texts));
  assert.equal(english.texts.keep_both, 'Keep both');
  assert.deepEqual(store.change('en', { keep_both: 'Both stay' }), {});
  assert.equal(store.get('en')!.texts.keep_both, 'Both stay');
  assert.deepEqual(store.own('en'), { keep_both: 'Both stay' });
});

test('a corrected Polish text lies in the folder of the owner, the rest stays as it comes with the program', () => {
  const own = folder();
  const store = new LanguageStore(own);
  const before = store.get('pl')!.texts;
  store.change('pl', { cancel: 'Zostaw' });
  assert.equal(store.get('pl')!.texts.cancel, 'Zostaw');
  assert.deepEqual((JSON.parse(fs.readFileSync(path.join(own, 'pl.json'), 'utf8')) as LanguageFile).texts, { cancel: 'Zostaw' });
  // The same words as the program has are no correction, and null takes one back
  store.change('pl', { cancel: before.cancel as string });
  assert.deepEqual(store.own('pl'), {});
  store.change('pl', { cancel: 'Zostaw', close: 'Zamknij to' });
  store.change('pl', { cancel: null });
  assert.deepEqual(store.own('pl'), { close: 'Zamknij to' });
});

test('the files of 2.27.0, with English texts for keys, are read, written with keys once, and kept as they were', () => {
  const own = folder(), name = (id: string) => path.join(own, `${id}.json`);
  const old: Record<string, object> = {
    de: { name: 'Deutsch', locale: 'de', texts: { 'New map': 'Neue Karte', '{n} map|{n} maps': { one: '{n} Karte', other: '{n} Karten' } }, search: { crate: 'Kiste' } },
    pl: { name: 'Polski', locale: 'pl-PL', texts: { Cancel: 'Zostaw', 'Review status': 'Stan', maps: 'mapki' } },
    en: { name: 'English', locale: 'en-US', texts: { 'Keep both': 'Both stay' } },
  };
  for (const [id, file] of Object.entries(old)) fs.writeFileSync(name(id), JSON.stringify(file));
  const store = new LanguageStore(own), read = (id: string) => JSON.parse(fs.readFileSync(name(id), 'utf8')) as LanguageFile;
  assert.deepEqual([store.get('de')!.texts.new_map, store.get('de')!.texts.maps_4, store.get('de')!.search!.crate], ['Neue Karte', { one: '{n} Karte', other: '{n} Karten' }, 'Kiste']);
  assert.deepEqual([store.get('pl')!.texts.cancel, store.get('pl')!.texts.maps, store.get('en')!.texts.keep_both], ['Zostaw', 'mapki', 'Both stay']);
  // A text that is gone stays in the file, and the next correction keeps it too
  store.change('pl', { close: 'Zamknij to' });
  assert.deepEqual(read('pl').texts, { cancel: 'Zostaw', close: 'Zamknij to', maps: 'mapki', 'Review status': 'Stan' });
  assert.deepEqual(read('de').texts, { maps_4: { one: '{n} Karte', other: '{n} Karten' }, new_map: 'Neue Karte' });
  const kept = fs.readdirSync(own).filter(file => !file.endsWith('.json'));
  assert.deepEqual(kept.map(file => file.split('.')[0]).sort(), ['de', 'en', 'pl']);
  for (const file of kept) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(own, file), 'utf8')), old[file.split('.')[0]]);
  // Read again, also by a new start, nothing is written any more
  const next = new LanguageStore(own);
  assert.deepEqual(next.list().map(({ id, own: n }) => [id, n]), [['en', 1], ['pl', 4], ['de', 2]]);
  assert.equal(fs.readdirSync(own).length, 6);
});

test('a sentence that has other words since is still found: saved by an earlier version, as a name and in a file of the owner', () => {
  const polish = new Translator({ id: 'pl', name: 'Polski', locale: 'pl-PL', texts: { no_room: 'Brakuje miejsca: {free}', climb: 'Wspinaczka' } },
    { ...ENGLISH, texts: { no_room: 'There is no room: {free}', climb: 'Climbing' } }, { 'The disk is full: {free} free': 'no_room', Climb: 'climb' });
  assert.deepEqual(['There is no room: 3.5 GB', 'The disk is full: 3.5 GB free'].map(text => polish.finished(text)), ['Brakuje miejsca: 3,5 GB', 'Brakuje miejsca: 3,5 GB']);
  assert.deepEqual(['Climb', 'Climbing', 'climb'].map(name => polish.name(name)), ['Wspinaczka', 'Wspinaczka', 'climb']);
  assert.equal(new Translator(ENGLISH).keyOf('{n} map|{n} maps'), 'maps_4');
});

test('the pattern for a translator has the English words beside empty ones, and what is filled in is loaded without touching the rest', () => {
  const store = new LanguageStore(folder());
  store.add('cs', 'Čeština');
  store.change('cs', { close: 'Zavřít' });
  const pattern = store.pattern('cs') as { texts: Record<string, { english: unknown; words: unknown }>; filters: typeof pattern.texts; folders: typeof pattern.texts; search: typeof pattern.texts };
  assert.equal(Object.keys(pattern.texts).length, store.keys().length);
  assert.deepEqual([pattern.texts.close, pattern.texts.maps_4], [{ english: 'Close', words: '' }, { english: { one: '{n} map', other: '{n} maps' }, words: { one: '', few: '', other: '' } }]);
  assert.deepEqual([pattern.search.crate, pattern.filters.width, pattern.folders.packs_by_mode], [{ english: 'crate', words: '' }, { english: 'width, w', words: '' }, { english: 'by_mode', words: '' }]);
  pattern.texts.cancel.words = 'Zrušit';
  pattern.texts.maps_4.words = { one: '{n} mapa', few: '{n} mapy', other: '{n} map' };
  pattern.texts.map_file_not_found_id.words = 'bez';
  pattern.folders.packs_by_mode.words = 'podle_rezimu';
  assert.deepEqual(store.load('cs', JSON.parse(JSON.stringify(pattern))), { map_file_not_found_id: 'placeholders' });
  assert.deepEqual(store.own('cs'), { cancel: 'Zrušit', close: 'Zavřít', maps_4: { one: '{n} mapa', few: '{n} mapy', other: '{n} map' } });
  assert.equal(store.get('cs')!.folders!.packs_by_mode, 'podle_rezimu');
  // A file somebody saved with 2.27.0
  assert.deepEqual(store.load('cs', { texts: { 'New map': 'Nová mapa', Cancel: '' } }), {});
  assert.deepEqual([store.own('cs').new_map, store.own('cs').cancel], ['Nová mapa', 'Zrušit']);
  assert.deepEqual([null, 'x', { texts: 'x' }].map(file => store.load('cs', file)), [{}, {}, {}]);
});

test('words that would lose a number or a form are refused with the reason and nothing else is lost', () => {
  const maps = { one: '{n} map', other: '{n} maps' };
  assert.equal(faultOf('Moved {count} files', 'Przeniesiono pliki', 'pl'), 'placeholders');
  assert.equal(faultOf('Moved {count} files', 'Przeniesiono {count} plików', 'pl'), undefined);
  assert.equal(faultOf(maps, { one: 'jedna mapa', few: '{n} mapy', many: '{n} map' }, 'pl'), undefined);
  assert.equal(faultOf(maps, { one: '{n} mapa', few: '{n} mapy' }, 'pl'), 'forms');
  const store = new LanguageStore(folder());
  assert.deepEqual(store.change('pl', { cancel: 'Dobrze', map_file_not_found_id: 'Nie ma', no_such_text: 'x' }), { map_file_not_found_id: 'placeholders', no_such_text: 'unknown' });
  assert.deepEqual(store.own('pl'), { cancel: 'Dobrze' });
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
    const changed = await send('PATCH', '/cs', { texts: { cancel: 'Zrušit', map_file_not_found_id: 'bez' } });
    assert.deepEqual(changed.body.own, { cancel: 'Zrušit' });
    assert.deepEqual(changed.body.faults, { map_file_not_found_id: 'placeholders' });
    const file = (await send('GET', '/cs/file')).body as LanguageFile;
    assert.equal(file.texts.cancel, 'Zrušit');
    assert.equal(file.texts.close, '');
    assert.deepEqual(file.texts.maps_4, { one: '', few: '', other: '' });
    // The exported file can be given back: empty entries change nothing
    assert.deepEqual((await send('PATCH', '/cs', { texts: file.texts })).body.own, { cancel: 'Zrušit' });
    assert.equal((await send('GET', '/xx')).status, 404);
    assert.deepEqual((await send('DELETE', '/cs')).body.languages.map((language: { id: string }) => language.id), ['en', 'pl']);
  } finally {
    server.close();
  }
});
