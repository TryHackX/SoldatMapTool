import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGLISH, inEnglish, LANGUAGE_PARTS, placeholders, pluralGroups, Translator,
  type Forms, type Language, type LanguageFile, type LanguageInfo, type LanguageParts, type TextKey, type Texts,
} from '../shared/i18n';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic } from './safeFileWriter';

const BUILT_IN = fileURLToPath(new URL('../../languages', import.meta.url));
const ID = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const LONGEST_TEXT = 4000;
const LONGEST_WORDS = 300;

/** Why a language or a text was refused, as a key for `t()`. */
export class LanguageError extends Error {
  constructor(readonly key: TextKey) { super(inEnglish(key)); }
}

export type TextFault = 'unknown' | 'placeholders' | 'forms';

const stampOf = (name: string): string => {
  const stat = fs.statSync(name, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : '';
};
const clean = (name: unknown): string => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

function checkedLocale(locale: unknown, fallback: string): string {
  const wanted = typeof locale === 'string' && locale.trim() ? locale.trim() : fallback;
  try {
    return Intl.getCanonicalLocales(wanted)[0];
  } catch {
    throw new LanguageError('this_is_not_a_language_code_code');
  }
}

/** The usable part of a list of words: for searching, for the filters or for the folders. */
function checkedWords(list: unknown): Record<string, string> {
  if (!list || typeof list !== 'object' || Array.isArray(list)) return {};
  return Object.fromEntries(Object.entries(list).filter((entry): entry is [string, string] =>
    Boolean(entry[0].trim()) && typeof entry[1] === 'string' && Boolean(entry[1].trim()) && entry[1].length <= LONGEST_WORDS));
}

const checkedParts = (file: LanguageParts): LanguageParts => Object.fromEntries(LANGUAGE_PARTS.map(part => [part, checkedWords(file[part])]));
const isEmpty = (words: unknown) => words === null || words === '' || (typeof words === 'object' && Object.values(words).every(form => !form));

/** What is wrong with the words for an English text; nothing when they can be used. Counted texts have one form per plural group. */
export function faultOf(english: string | Forms, words: unknown, locale: string): TextFault | undefined {
  const counted = typeof english === 'object', allowed = new Set(placeholders(counted ? Object.values(english).join() : english));
  // A counted text may leave its number out ("one map"), any other text has to keep all its placeholders.
  const fits = (text: string) => {
    const used = placeholders(text);
    return used.every(name => allowed.has(name)) && (counted || used.length === allowed.size);
  };
  if (typeof words === 'string') return counted ? 'forms' : fits(words) ? undefined : 'placeholders';
  if (!counted || !words || typeof words !== 'object') return 'forms';
  const forms = words as Record<string, unknown>;
  if (pluralGroups(locale).some(({ group }) => typeof forms[group] !== 'string' || !forms[group])) return 'forms';
  return Object.values(forms).every(text => typeof text === 'string' && fits(text)) ? undefined : 'placeholders';
}

/**
 * The languages of the interface. `languages/<id>.json` comes with the application; what the owner translates or
 * corrects himself lies in `data/languages/<id>.json`, so an update never touches it. The English file,
 * which a test keeps complete, is the list of all texts and the pattern for a translation.
 */
export class LanguageStore {
  /** Grows with every change, so that readers know when to load again */
  version = 0;
  private readonly files = new Map<string, { stamp: string; file: LanguageFile | null }>();
  private readonly english = new Translator(ENGLISH);

  constructor(private readonly ownDir?: string, private readonly builtInDir = BUILT_IN) {}

  private read(dir: string | undefined, id: string): LanguageFile | null {
    if (!dir || !ID.test(id)) return null;
    const name = path.join(dir, `${id}.json`);
    let stamp = stampOf(name);
    const known = this.files.get(name);
    if (known?.stamp === stamp) return known.file;
    const raw = stamp ? readJsonStoreFile(name) as Partial<LanguageFile> | null : null;
    let file: LanguageFile | null = null;
    if (raw && typeof raw === 'object') {
      const given = raw.texts && typeof raw.texts === 'object' ? raw.texts : {}, texts = id === ENGLISH.id && dir === this.builtInDir ? given : this.byKeys(given);
      if (dir === this.ownDir && Object.keys(texts).some(key => !(key in given))) stamp = this.writeByKeys(name, stamp, { ...raw, texts });
      try {
        file = { name: clean(raw.name) || id, locale: checkedLocale(raw.locale, id), texts, ...checkedParts(raw) };
      } catch {
        console.warn(`[Soldat Map Studio] ${name} names no language: ${String(raw.locale)}`);
      }
    }
    this.files.set(name, { stamp, file });
    return file;
  }

  /** Up to 2.27.0 the English text stood in the place of its key. What is no text of the application any more stays as it is. */
  private byKeys(texts: Texts): Texts {
    const known = this.all(), lines = Object.entries(texts), isKey = ([name]: [string, unknown]) => Object.hasOwn(known, name);
    return Object.fromEntries([...lines.filter(line => !isKey(line)).map(([name, words]) => [this.english.keyOf(name) ?? name, words]), ...lines.filter(isKey)]);
  }

  /** The file as it was stays beside the one that is written with keys. */
  private writeByKeys(name: string, stamp: string, file: Partial<LanguageFile>): string {
    try {
      fs.copyFileSync(name, `${name}.sentences-${parseInt(stamp)}`);
      writeFileAtomic(name, Buffer.from(JSON.stringify(file, null, 2) + '\n'));
      return stampOf(name);
    } catch (error) {
      console.warn(`[Soldat Map Studio] ${name} could not be written with keys and is read as it is:`, error);
      return stamp;
    }
  }

  private ids(dir: string | undefined): string[] {
    try {
      return dir ? fs.readdirSync(dir).filter(name => /\.json$/i.test(name)).map(name => name.slice(0, -5)).filter(id => ID.test(id)) : [];
    } catch {
      return [];
    }
  }

  private all(): Texts {
    return this.read(this.builtInDir, ENGLISH.id)?.texts ?? ENGLISH.texts;
  }

  /** The key of every text of the application, with true for the counted ones. */
  keys(): Array<[key: string, counted: boolean]> {
    return Object.entries(this.all()).map(([key, words]) => [key, typeof words === 'object']);
  }

  get(id: string): Language | null {
    const builtIn = this.read(this.builtInDir, id);
    const own = this.read(this.ownDir, id);
    const base = builtIn ?? (id === ENGLISH.id ? ENGLISH : own);
    if (!base) return null;
    const parts = Object.fromEntries(LANGUAGE_PARTS.map(part => [part, { ...builtIn?.[part], ...own?.[part] }]));
    return { id, name: own?.name || base.name, locale: base.locale, texts: { ...builtIn?.texts, ...own?.texts }, ...parts, filters: this.ofEvery(id, 'filters', parts.filters), marks: this.ofEvery(id, 'marks', parts.marks) };
  }

  /** The words of a part with those of the other languages after them: a view saved in one is opened in another, and names of files are in any. */
  private ofEvery(id: string, part: 'filters' | 'marks', chosen: Record<string, string>): Record<string, string> {
    const all: Record<string, string> = {}, taken = new Set<string>();
    const others = this.everyId().filter(other => other !== id && other !== ENGLISH.id).flatMap(other => [this.read(this.builtInDir, other)?.[part], this.read(this.ownDir, other)?.[part]]);
    for (const list of [chosen, ...others]) for (const [name, words] of Object.entries(list ?? {})) for (const word of words.split(',')) {
      const place = name.replace(/[^:]*$/, '') + word.trim();
      if (taken.has(place)) continue;
      taken.add(place);
      all[name] = all[name] ? `${all[name]}, ${word.trim()}` : word.trim();
    }
    return all;
  }

  /** What the owner wrote himself, without the words that come with the application. */
  own(id: string): Texts {
    return this.read(this.ownDir, id)?.texts ?? {};
  }

  private everyId(): string[] {
    return [...new Set([ENGLISH.id, ...this.ids(this.builtInDir), ...this.ids(this.ownDir)])];
  }

  list(): LanguageInfo[] {
    const builtIn = new Set([ENGLISH.id, ...this.ids(this.builtInDir)]);
    const total = this.keys();
    return this.everyId().flatMap(id => {
      const language = this.get(id);
      if (!language) return [];
      return [{
        id, name: language.name, locale: language.locale, builtIn: builtIn.has(id), own: Object.keys(this.own(id)).length,
        translated: total.filter(([key]) => language.texts[key]).length, total: total.length,
      }];
    }).sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
  }

  private write(id: string, file: LanguageFile): void {
    if (!this.ownDir) throw new LanguageError('languages_cannot_be_changed_here');
    fs.mkdirSync(this.ownDir, { recursive: true });
    const sorted = <T>(entries: Record<string, T>) => Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    writeFileAtomic(path.join(this.ownDir, `${id}.json`), Buffer.from(JSON.stringify({
      name: file.name, locale: file.locale, texts: sorted(file.texts), ...Object.fromEntries(LANGUAGE_PARTS.flatMap(part => (Object.keys(file[part] ?? {}).length ? [[part, sorted(file[part]!)]] : []))),
    }, null, 2) + '\n'));
    this.version++;
  }

  add(id: string, name: string): Language {
    const code = id.trim();
    if (!ID.test(code)) throw new LanguageError('this_is_not_a_language_code_code');
    if (this.get(code)) throw new LanguageError('this_language_is_already_in_the_list');
    this.write(code, { name: clean(name) || code, locale: checkedLocale(code, code), texts: {} });
    return this.get(code)!;
  }

  /**
   * Takes over words for the given texts; null gives a text back to the application. Words that cannot be used
   * (unknown text, lost placeholder, missing plural form) are left out and returned with the reason. `parts` are
   * the other lists of the file; an empty entry goes back to the application.
   */
  change(id: string, texts: Record<string, string | Forms | null>, name?: string, parts: { [part in keyof LanguageParts]?: Record<string, unknown> } = {}): Record<string, TextFault> {
    const language = this.get(id);
    if (!language) throw new LanguageError('this_language_is_not_in_the_list');
    const english = this.all();
    const builtIn = this.read(this.builtInDir, id)?.texts ?? {};
    const own: Texts = { ...this.own(id) };
    const faults: Record<string, TextFault> = {};
    for (const [key, words] of Object.entries(texts)) {
      if (words === null || isEmpty(words)) { delete own[key]; continue; }
      const fault = Object.hasOwn(english, key) ? faultOf(english[key], words, language.locale) : 'unknown';
      if (fault || JSON.stringify(words).length > LONGEST_TEXT) { faults[key] = fault ?? 'forms'; continue; }
      if (JSON.stringify(words) === JSON.stringify(builtIn[key])) delete own[key];
      else own[key] = words;
    }
    const lists = Object.fromEntries(LANGUAGE_PARTS.map(part => {
      const words = { ...this.read(this.ownDir, id)?.[part] }, given = checkedWords(parts[part]);
      for (const word of Object.keys(parts[part] ?? {})) {
        if (given[word] && given[word] !== this.read(this.builtInDir, id)?.[part]?.[word]) words[word] = given[word];
        else if (given[word] || !String(parts[part]![word] ?? '').trim()) delete words[word];
      }
      return [part, words];
    }));
    this.write(id, { name: clean(name) || language.name, locale: language.locale, texts: own, ...lists });
    return faults;
  }

  /** Takes over what stands in a file of a language, also one with the English beside the words or with English texts for keys. Empty entries change nothing. */
  load(id: string, file: unknown): Record<string, TextFault> {
    const wordsOf = (list: unknown) => (list && typeof list === 'object' && !Array.isArray(list) ? Object.fromEntries(Object.entries(list)
      .map(([key, entry]) => [key, entry && typeof entry === 'object' && 'words' in entry ? entry.words : entry]).filter(([, words]) => !isEmpty(words))) : {});
    const given = file as Partial<LanguageFile> | null;
    return this.change(id, this.byKeys(wordsOf(given?.texts)), undefined, Object.fromEntries(LANGUAGE_PARTS.map(part => [part, wordsOf(given?.[part])])));
  }

  /** Forgets the owner's words: a language of his own disappears, a built-in one is as it came. */
  forget(id: string): void {
    if (!this.ownDir || !ID.test(id)) return;
    fs.rmSync(path.join(this.ownDir, `${id}.json`), { force: true });
    this.version++;
  }

  /** The complete file for a translator: every text of the application, empty where words are missing. */
  file(id: string): LanguageFile | null {
    const language = this.get(id);
    if (!language) return null;
    const own = (part: keyof LanguageParts) => ({ ...this.read(this.builtInDir, id)?.[part], ...this.read(this.ownDir, id)?.[part] });
    return {
      name: language.name, locale: language.locale, texts: Object.fromEntries(this.keys().map(([key]) => [key, language.texts[key] ?? this.noWords(key, language.locale)])),
      ...Object.fromEntries(LANGUAGE_PARTS.map(part => [part, { ...Object.fromEntries(Object.keys(this.names(part)).map(name => [name, ''])), ...own(part) }])),
    };
  }

  /** The English texts for somebody who translates: every key with its English words and an empty place for those of the language. */
  pattern(id: string): object | null {
    const language = this.get(id), english = this.all();
    if (!language) return null;
    return {
      name: language.name, locale: language.locale, texts: Object.fromEntries(this.keys().map(([key]) => [key, { english: english[key], words: this.noWords(key, language.locale) }])),
      ...Object.fromEntries(LANGUAGE_PARTS.map(part => [part, Object.fromEntries(Object.entries(this.names(part)).map(([name, words]) => [name, { english: words, words: '' }]))])),
    };
  }

  private noWords(key: string, locale: string): string | Forms {
    return typeof this.all()[key] === 'object' ? Object.fromEntries(pluralGroups(locale).map(({ group }) => [group, ''])) : '';
  }

  /** What a part of a language file can hold, with the English words: those to search by are the ones the Polish file has. */
  private names(part: keyof LanguageParts): Record<string, string> {
    return part === 'search' ? Object.fromEntries(Object.keys(this.read(this.builtInDir, 'pl')?.search ?? {}).map(word => [word, word])) : ENGLISH[part] ?? {};
  }
}
