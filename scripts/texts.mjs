// Texts of the interface: languages/en.json holds every text in English, languages/<id>.json the words of another language.
//   node scripts/texts.mjs set "Keep both" "Zostaw obie"
//   node scripts/texts.mjs set "{n} map|{n} maps" "{n} mapa" "{n} mapy" "{n} map"     one form per plural group (Polish: 1, 2-4, 5+)
//   node scripts/texts.mjs set --file texts.json                                       {"Keep both": "Zostaw obie", ...}
//   node scripts/texts.mjs remove "Keep both"
//   node scripts/texts.mjs words "crate" "skrzynia, paczka"                            words to search English descriptions of pictures by; "" removes them
//   node scripts/texts.mjs words --file words.json                                    {"crate": "skrzynia, paczka", ...}
//   node scripts/texts.mjs find words                                                  entries that contain the words, in either language
//   node scripts/texts.mjs check                                                       missing, damaged and unused entries, other words than the fixed ones
// `fixed` in a language file holds the one word for a thing, the forms not to use for it and the English texts where they may stand.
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

/** The English words of a text: a counted one is called by both of its forms. */
const englishOf = (key, counted) => { const [one, other = one] = counted ? key.split('|') : [key]; return counted ? { one, other } : key; };

/** Changes the file in one step, also while others change it: a folder stands as a lock for the moment of writing. */
function change(id, work) {
  const lock = fileOf(id) + '.lock';
  patiently(() => fs.mkdirSync(lock));
  try {
    const language = readLanguage(id);
    work(language.texts, language.locale, language.search ??= {});
    for (const part of ['texts', 'search']) language[part] = Object.fromEntries(Object.entries(language[part]).sort(order));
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

/** What is wrong with the words of one entry, or nothing. */
export function faultOf(key, words, locale) {
  const allowed = named(key);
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
 * Every text the code hands to t, tr, tp, tText and tName, and every literal, because some texts travel through a
 * field (`label`, `messageKey`, `nameEn`) before they are translated.
 */
export async function readCode() {
  const { default: ts } = await import('typescript');
  const calls = [], literals = new Set(), templates = [], byField = [];
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : /\.tsx?$/.test(entry.name) ? [full] : [];
  });
  const texts = node => {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return texts(node.expression);
    if (ts.isBinaryExpression(node)) {
      const sign = node.operatorToken.getText();
      if (['??', '||', '&&'].includes(sign)) return [...texts(node.left), ...texts(node.right)];
      if (sign === '+') { const a = texts(node.left), b = texts(node.right); if (a.length === 1 && b.length === 1) return [a[0] + b[0]]; }
    }
    return [];
  };
  for (const full of walk(path.join(root, 'src'))) {
    const file = path.relative(root, full).replaceAll('\\', '/');
    const source = ts.createSourceFile(file, fs.readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = node => {
      const line = () => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      if (ts.isStringLiteralLike(node)) literals.add(node.text);
      if (ts.isTemplateExpression(node)) templates.push([node.head.text, ...node.templateSpans.map(span => span.literal.text)]);
      if (ts.isPropertyAssignment(node) && /^(?:messageKey|labelEn|hintEn|nameEn|descriptionEn)$/.test(node.name.getText()))
        for (const key of texts(node.initializer)) byField.push({ key, file, line: line() });
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const [first, second, third] = node.arguments;
        const name = node.expression.text;
        if (['t', 'tr', 'tText', 'tName'].includes(name) && first) for (const key of texts(first)) calls.push({ key, file, line: line(), counted: false });
        if (name === 'tp' && third) {
          const one = texts(second), other = texts(third);
          one.forEach((text, i) => calls.push({ key: `${text}|${other[i] ?? other[0]}`, file, line: line(), counted: true }));
        }
        if (name === 'commitMutation' && first) for (const key of texts(first)) byField.push({ key, file, line: line() });
      }
      // Errors whose text is translated where they are answered
      if (ts.isNewExpression(node) && node.expression.getText() === 'LanguageError' && node.arguments?.[0])
        for (const key of texts(node.arguments[0])) byField.push({ key, file, line: line() });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  // The steps the drawing program reports while a map is made
  const worker = 'scripts/ai/mapgen/worker.py';
  fs.readFileSync(path.join(root, worker), 'utf8').split('\n').forEach((text, i) => {
    const step = /\bprogress\(.*'([^']+)'\)/.exec(text)?.[1];
    if (step) byField.push({ key: step, file: worker, line: i + 1 });
  });
  return { calls: [...calls, ...byField.map(entry => ({ ...entry, counted: false }))].filter(call => /[A-Za-z]{2}/.test(call.key)), literals, templates };
}

/** Entries that call a thing by another word than the one the language file fixes for it. */
export function otherWords({ fixed = {}, texts }) {
  return Object.entries(fixed).flatMap(([word, { not, except = [] }]) => {
    const wrong = new RegExp(not, 'iu');
    return Object.entries(texts).filter(([key, entry]) => !except.includes(key) && Object.values(typeof entry === 'string' ? [entry] : entry).some(text => wrong.test(text.replace(/\{\w+\}/g, ''))))
      .map(([key]) => `${JSON.stringify(key)}: say ${word}`);
  });
}

/** Compares the code with a language file: texts without words, damaged entries, entries nobody asks for, other words than the fixed ones. */
export async function checkLanguage(id = 'pl') {
  const { texts, locale, search = {}, fixed } = readLanguage(id);
  const { calls, literals, templates } = await readCode();
  const missing = calls.filter(({ key, counted }) => !(key in texts) || (typeof texts[key] === 'object') !== counted)
    .map(({ key, file, line, counted }) => `${file}:${line} ${JSON.stringify(key)}${key in texts ? (counted ? ' needs forms' : ' needs one text') : ''}`);
  const damaged = Object.entries(texts).flatMap(([key, words]) => { const fault = faultOf(key, words, locale); return fault ? [`${JSON.stringify(key)}: ${fault}`] : []; });
  for (const [english, words] of Object.entries(search)) if (typeof words !== 'string' || !words.trim()) damaged.push(`${JSON.stringify(english)}: no words to search by`);
  const asked = new Set(calls.map(call => call.key));
  const built = key => templates.some(parts => {
    if (parts.join('').trim().length < 4 || !key.startsWith(parts[0]) || !key.endsWith(parts.at(-1))) return false;
    let from = 0;
    return parts.every(part => { const at = key.indexOf(part, from); from = at + part.length; return at >= 0; });
  });
  const unused = Object.keys(texts).filter(key => !asked.has(key) && !literals.has(key) && !built(key));
  // The English file is the pattern for every translation, so it has exactly the texts of the others
  const pattern = readLanguage('en').texts;
  for (const key of Object.keys(texts)) if (!(key in pattern)) missing.push(`languages/en.json ${JSON.stringify(key)}`);
  for (const key of Object.keys(pattern)) if (!(key in texts)) missing.push(`languages/${id}.json ${JSON.stringify(key)}`);
  return { missing: [...new Set(missing)], damaged, unused, other: otherWords({ fixed, texts }) };
}

async function main(args) {
  const at = args.indexOf('--lang');
  const id = at >= 0 ? args.splice(at, 2)[1] : 'pl';
  const [command, ...rest] = args;
  if (command === 'set') {
    const given = rest[0] === '--file' ? JSON.parse(fs.readFileSync(rest[1], 'utf8')) : { [rest[0]]: rest.length > 2 ? rest.slice(1) : rest[1] };
    const refused = [];
    change(id, (texts, locale) => {
      const groups = groupsOf(locale);
      for (const [key, words] of Object.entries(given)) {
        const entry = Array.isArray(words) ? Object.fromEntries(groups.map((group, i) => [group, words[i]])) : words;
        const fault = !key ? 'no English text' : faultOf(key, entry, locale);
        if (fault) refused.push(`${JSON.stringify(key)}: ${fault}`); else texts[key] = entry;
      }
    });
    if (id !== 'en') {
      const { texts: own } = readLanguage(id);
      change('en', texts => { for (const key of Object.keys(given)) if (key in own) texts[key] ??= englishOf(key, typeof own[key] === 'object'); });
    }
    console.log(`${Object.keys(given).length - refused.length} written to languages/${id}.json`);
    if (refused.length) { console.error(refused.join('\n')); process.exitCode = 1; }
  } else if (command === 'words') {
    const given = rest[0] === '--file' ? JSON.parse(fs.readFileSync(rest[1], 'utf8')) : { [rest[0]]: rest[1] };
    if (Object.entries(given).some(([english, words]) => !english || typeof words !== 'string')) throw Error('An English word and the words for it are needed');
    change(id, (_texts, _locale, search) => { for (const [english, words] of Object.entries(given)) if (words) search[english] = words; else delete search[english]; });
    console.log(`${Object.keys(given).length} written to languages/${id}.json`);
  } else if (command === 'remove') {
    change(id, texts => { for (const key of rest) { if (key in texts) { delete texts[key]; console.log(`removed ${JSON.stringify(key)}`); } else { console.error(`not there: ${JSON.stringify(key)}`); process.exitCode = 1; } } });
    if (id !== 'en') change('en', texts => { for (const key of rest) delete texts[key]; });
  } else if (command === 'find') {
    const words = rest.join(' ').toLowerCase();
    for (const entry of Object.entries(readLanguage(id).texts)) if (JSON.stringify(entry).toLowerCase().includes(words)) console.log(JSON.stringify(entry[0]), '→', JSON.stringify(entry[1]));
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
