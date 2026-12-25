// Texts of the interface. The code names a text by a key; languages/en.json holds the English words of every key, languages/<id>.json those of another language.
//   node scripts/texts.mjs new "Keep both"                                             a key for a text, or the one it has already
//   node scripts/texts.mjs set keep_both "Keep both" "Zostaw obie"
//   node scripts/texts.mjs set maps "{n} map|{n} maps" "{n} mapa" "{n} mapy" "{n} map"  a counted text: one|other, then a form per plural group (Polish: 1, 2-4, 5+)
//   node scripts/texts.mjs set --file texts.json                                       {"keep_both": ["Keep both", "Zostaw obie"], ...}
//   node scripts/texts.mjs remove keep_both
//   node scripts/texts.mjs words "crate" "skrzynia, paczka"                            words to search English descriptions of pictures by; "" removes them
//   node scripts/texts.mjs words --file words.json                                    {"crate": "skrzynia, paczka", ...}
//   node scripts/texts.mjs find words                                                  texts with the words in their key, in English or in the other language
//   node scripts/texts.mjs check                                                       missing, damaged and unused texts, other words than the fixed ones
// `fixed` in a language file holds the one word for a thing, the forms not to use for it and the English texts where they may stand.
// `filters` holds what a filter of the map search can be called when it is typed, `folders` the names of the folders the program makes,
// `marks` the words that mark a copy or a draft in the name of a file. These three short lists are changed in the files.
// A sentence whose English words change stays in languages/earlier-keys.json: older data and translations of the owner are found by it.
// --lang de works on another language file than the Polish one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fileOf = id => path.join(root, 'languages', `${id}.json`);
export const readLanguage = (id = 'pl') => JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));

const order = ([a], [b]) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0; };

/** Tries again for five seconds: another call holds the lock, or Windows refuses because a program reads the file. */
function patiently(work) {
  for (let tries = 0; ; tries++) {
    try { return work(); } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries > 200) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

const EARLIER = 'earlier-keys';
/** The English text in one line: of a counted one both forms */
const lineOf = words => (typeof words === 'string' ? words : `${words.one}|${words.other}`);

/** Changes the file in one step, also while others change it: a folder stands as a lock for the moment of writing. */
function change(id, work) {
  const lock = fileOf(id) + '.lock';
  patiently(() => fs.mkdirSync(lock));
  try {
    let language = readLanguage(id);
    const sorted = entries => Object.fromEntries(Object.entries(entries).sort(order));
    if (id === EARLIER) { work(language); language = sorted(language); } else {
      work(language.texts, language.locale, language.search ??= {});
      for (const part of ['texts', 'search']) language[part] = sorted(language[part]);
    }
    const next = fileOf(id) + '.tmp';
    fs.writeFileSync(next, JSON.stringify(language, null, 2) + '\n');
    patiently(() => fs.renameSync(next, fileOf(id)));
  } finally {
    patiently(() => fs.rmdirSync(lock));
  }
}

export const groupsOf = locale => {
  const rules = new Intl.PluralRules(locale);
  return [...new Set(Array.from({ length: 201 }, (_, n) => rules.select(n)))].sort((a, b) => 'zero one two few many other'.indexOf(a) - 'zero one two few many other'.indexOf(b));
};

const named = text => [...new Set(text.match(/\{\w+\}/g) ?? [])];

/** Words that only lead to the next one: a key that is cut short does not end in them */
const SMALL = new Set('a an and are as at be but by for from has have if in into is it its of on or that the their this to was were which with you your'.split(' '));
const KEY = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

/** A key for an English text, made from its first words; the one it has when it is there already. */
export function newKey(line, texts, earlier = {}) {
  const known = Object.keys(texts).find(key => lineOf(texts[key]) === line);
  if (known) return known;
  const cut = text => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), text = line.split('|').at(-1);
  const plain = cut(text.replace(/\{(?:n|count)\}/g, ' ').replace(/['’]/g, '').normalize('NFKD')), words = plain.length ? plain : cut(text), some = [];
  for (const word of words) { if (some.length && some.join('_').length + 1 + word.length > 40) break; some.push(word); }
  if (some.length < words.length) while (some.length > 2 && SMALL.has(some.at(-1))) some.pop();
  const first = some.join('_').slice(0, 40) || 'text', others = new Set([...Object.values(texts).map(lineOf), ...Object.keys(earlier)]);
  let key = first;
  for (let n = 2; key in texts || (key !== line && others.has(key)); n++) key = `${first}_${n}`;
  return key;
}

/** What is wrong with the words of one entry, or nothing. */
export function faultOf(english, words, locale) {
  const allowed = named(lineOf(english));
  if ((typeof english === 'object') !== (typeof words === 'object')) return typeof english === 'object' ? 'needs a form for each plural group' : 'needs one text';
  if (typeof words === 'string') {
    if (!words) return 'empty';
    const used = named(words);
    return used.length === allowed.length && used.every(name => allowed.includes(name)) ? undefined : 'other placeholders than the English text';
  }
  if (!words || typeof words !== 'object' || Array.isArray(words)) return 'neither a text nor forms';
  const missing = groupsOf(locale).filter(group => !words[group]);
  if (missing.length) return `no form for ${missing.join(', ')}`;
  return Object.values(words).every(form => named(form).every(name => allowed.includes(name))) ? undefined : 'a placeholder the English text does not have';
}

/**
 * Every key the code hands to t, tr, tp and inEnglish, and every literal, because some keys travel through a constant.
 * Their type (TextKey, CountedKey) says that they are in the English file; what a program in another language sends has none.
 */
export async function readCode() {
  const { default: ts } = await import('typescript');
  const calls = [], literals = new Set();
  const walk = (dir, kind) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full, kind) : kind.test(entry.name) ? [full] : [];
  });
  const texts = node => {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return texts(node.expression);
    return ts.isBinaryExpression(node) && ['??', '||', '&&'].includes(node.operatorToken.getText()) ? [...texts(node.left), ...texts(node.right)] : [];
  };
  for (const full of walk(path.join(root, 'src'), /\.tsx?$/)) {
    const file = path.relative(root, full).replaceAll('\\', '/');
    const source = ts.createSourceFile(file, fs.readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = node => {
      if (ts.isStringLiteralLike(node)) literals.add(node.text);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text, key = node.arguments[name === 'tp' ? 1 : 0], line = () => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        if (['t', 'tr', 'tp', 'inEnglish'].includes(name) && key) for (const text of texts(key)) calls.push({ key: text, file, line: line(), counted: name === 'tp' });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  // The steps the drawing program reports while a map is made, and why a training written in Python ends
  for (const full of walk(path.join(root, 'scripts', 'ai'), /\.py$/)) fs.readFileSync(full, 'utf8').split('\n').forEach((text, i) => {
    const key = (full.endsWith('worker.py') ? /\bprogress\(.*'([^']+)'\)/ : /\bin_english\('([^']+)'/).exec(text)?.[1];
    if (key) calls.push({ key, file: path.relative(root, full).replaceAll('\\', '/'), line: i + 1, counted: false });
  });
  return { calls, literals };
}

/** Entries that call a thing by another word than the one the language file fixes for it. */
export function otherWords({ fixed = {}, texts }, english = {}) {
  return Object.entries(fixed).flatMap(([word, { not, except = [] }]) => {
    const wrong = new RegExp(not, 'iu');
    return Object.entries(texts).filter(([key, entry]) => !except.includes(lineOf(english[key] ?? '')) && Object.values(typeof entry === 'string' ? [entry] : entry).some(text => wrong.test(text.replace(/\{\w+\}/g, ''))))
      .map(([key]) => `${JSON.stringify(key)}: say ${word}`);
  });
}

/** Compares the code with a language file: texts without words, damaged entries, entries nobody asks for, other words than the fixed ones. */
export async function checkLanguage(id = 'pl') {
  const language = readLanguage(id), pattern = readLanguage('en'), earlier = readLanguage(EARLIER);
  const { texts, locale, search = {}, fixed } = language, { texts: english } = pattern;
  const { calls, literals } = await readCode();
  const missing = calls.filter(({ key, counted }) => !(key in english) || (typeof english[key] === 'object') !== counted)
    .map(({ key, file, line, counted }) => `${file}:${line} ${key}${key in english ? (counted ? ' is no counted text' : ' is a counted text') : ''}`);
  for (const key of Object.keys(texts)) if (!(key in english)) missing.push(`languages/en.json ${key}`);
  for (const key of Object.keys(english)) if (!(key in texts)) missing.push(`languages/${id}.json ${key}`);
  const damaged = Object.entries(texts).flatMap(([key, words]) => { const fault = key in english && faultOf(english[key], words, locale); return fault ? [`${key}: ${fault}`] : []; });
  for (const [word, words] of Object.entries(search)) if (typeof words !== 'string' || !words.trim()) damaged.push(`${JSON.stringify(word)}: no words to search by`);
  for (const part of ['filters', 'folders', 'marks']) for (const name of Object.keys(language[part] ?? {})) if (!(name in pattern[part])) damaged.push(`${part}: the program knows no ${name}`);
  // Files with sentences as keys are still read, so a key must never be the sentence of another text
  for (const [key, words] of Object.entries(english)) {
    if (!KEY.test(key)) damaged.push(`${key}: not written like a key`);
    if (lineOf(words) !== key && lineOf(words) in english) damaged.push(`${key}: its English text is the key of another one`);
  }
  for (const [sentence, key] of Object.entries(earlier)) if (!(key in english)) damaged.push(`languages/${EARLIER}.json ${JSON.stringify(sentence)}: no such key ${key}`);
  const asked = new Set(calls.map(call => call.key));
  const unused = Object.keys(english).filter(key => !asked.has(key) && !literals.has(key));
  return { missing: [...new Set(missing)], damaged, unused, other: otherWords({ fixed, texts }, english) };
}

async function main(args) {
  const at = args.indexOf('--lang');
  const id = at >= 0 ? args.splice(at, 2)[1] : 'pl';
  const [command, ...rest] = args;
  if (command === 'set') {
    const given = rest[0] === '--file' ? JSON.parse(fs.readFileSync(rest[1], 'utf8')) : { [rest[0]]: rest.slice(1) };
    const refused = [], { locale, texts } = readLanguage(id), groups = groupsOf(locale), { texts: before } = readLanguage('en'), set = {}, own = {};
    for (const [key, [line, ...words]] of Object.entries(given)) {
      const [one, other] = (line ?? '').split('|'), english = other === undefined ? one : { one, other };
      const entry = !words.length ? texts[key] : typeof english === 'object' ? Object.fromEntries(groups.map((group, i) => [group, words[i]])) : words[0];
      const others = Object.entries(before).filter(([name]) => name !== key).map(([, text]) => lineOf(text));
      const fault = !KEY.test(key) || key.length > 45 ? 'not written like a key' : others.includes(key) ? 'this is the English text of another key'
        : line !== key && line in before ? 'the English text is the key of another one' : !line ? 'no English text' : entry === undefined ? 'no words' : faultOf(english, entry, locale);
      if (fault) refused.push(`${key}: ${fault}`); else { set[key] = english; own[key] = entry; }
    }
    if (id !== 'en') change(id, entries => { Object.assign(entries, own); });
    change('en', entries => { Object.assign(entries, set); });
    change(EARLIER, earlier => {
      for (const [key, english] of Object.entries(set)) {
        const line = lineOf(english), first = Object.keys(before).find(name => name !== key && lineOf(before[name]) === line);
        if (key in before && lineOf(before[key]) !== line) earlier[lineOf(before[key])] ??= key;
        if (first) earlier[line] ??= first;
      }
    });
    console.log(`${Object.keys(set).length} written to languages/en.json${id === 'en' ? '' : ` and languages/${id}.json`}`);
    if (refused.length) { console.error(refused.join('\n')); process.exitCode = 1; }
  } else if (command === 'new') {
    console.log(newKey(rest.join(' '), readLanguage('en').texts, readLanguage(EARLIER)));
  } else if (command === 'words') {
    const given = rest[0] === '--file' ? JSON.parse(fs.readFileSync(rest[1], 'utf8')) : { [rest[0]]: rest[1] };
    if (Object.entries(given).some(([english, words]) => !english || typeof words !== 'string')) throw Error('An English word and the words for it are needed');
    change(id, (_texts, _locale, search) => { for (const [english, words] of Object.entries(given)) if (words) search[english] = words; else delete search[english]; });
    console.log(`${Object.keys(given).length} written to languages/${id}.json`);
  } else if (command === 'remove') {
    const { texts } = readLanguage('en');
    for (const key of rest) if (key in texts) console.log(`removed ${key}`); else { console.error(`not there: ${key}`); process.exitCode = 1; }
    for (const name of new Set([id, 'en'])) change(name, entries => { for (const key of rest) delete entries[key]; });
    change(EARLIER, earlier => { for (const [sentence, key] of Object.entries(earlier)) if (rest.includes(key)) delete earlier[sentence]; });
  } else if (command === 'find') {
    const words = rest.join(' ').toLowerCase(), { texts } = readLanguage(id);
    for (const [key, english] of Object.entries(readLanguage('en').texts)) if (JSON.stringify([key, english, texts[key]]).toLowerCase().includes(words)) console.log(key, '·', JSON.stringify(english), '→', JSON.stringify(texts[key]));
  } else if (command === 'check') {
    const { missing, damaged, unused, other } = await checkLanguage(id);
    for (const [title, list] of [['without words', missing], ['damaged', damaged], ['unused', unused], ['other words than the fixed ones', other]]) console.log(`${title}: ${list.length}${list.map(line => '\n  ' + line).join('')}`);
    if (missing.length || damaged.length || other.length) process.exitCode = 1;
  } else {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, ''));
    process.exitCode = 1;
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
