import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGLISH, placeholders, pluralGroups, type Forms, type Language, type LanguageFile, type LanguageInfo, type Texts } from '../shared/i18n';
import { readJsonStoreFile } from './jsonStoreFile';
import { writeFileAtomic } from './safeFileWriter';

const BUILT_IN = fileURLToPath(new URL('../../languages', import.meta.url));
const ID = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const LONGEST_TEXT = 4000;
const LONGEST_WORDS = 300;

/** Why a language or a text was refused, in English for `t()`. */
export class LanguageError extends Error {}

export type TextFault = 'unknown' | 'placeholders' | 'forms';

const clean = (name: unknown): string => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

function checkedLocale(locale: unknown, fallback: string): string {
  const wanted = typeof locale === 'string' && locale.trim() ? locale.trim() : fallback;
  try {
    return Intl.getCanonicalLocales(wanted)[0];
  } catch {
    throw new LanguageError('This is not a language code: {code}');
  }
}

/** The usable part of a list of words for searching. */
function checkedSearch(search: unknown): Record<string, string> {
  if (!search || typeof search !== 'object' || Array.isArray(search)) return {};
  return Object.fromEntries(Object.entries(search).filter((entry): entry is [string, string] =>
    Boolean(entry[0].trim()) && typeof entry[1] === 'string' && Boolean(entry[1].trim()) && entry[1].length <= LONGEST_WORDS));
}

/** What is wrong with the words for a text; nothing when they can be used. `counted` texts have one form per plural group. */
export function faultOf(key: string, words: unknown, locale: string, counted: boolean): TextFault | undefined {
  const allowed = new Set(placeholders(key));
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
 * corrects himself lies in `data/languages/<id>.json`, so an update never touches it. The keys of the Polish file,
 * which a test keeps complete, are the list of all texts.
 */
export class LanguageStore {
  /** Grows with every change, so that readers know when to load again */
  version = 0;
  private readonly files = new Map<string, { stamp: string; file: LanguageFile | null }>();

  constructor(private readonly ownDir?: string, private readonly builtInDir = BUILT_IN) {}

  private read(dir: string | undefined, id: string): LanguageFile | null {
    if (!dir || !ID.test(id)) return null;
    const name = path.join(dir, `${id}.json`);
    const stat = fs.statSync(name, { throwIfNoEntry: false });
    const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : '';
    const known = this.files.get(name);
    if (known?.stamp === stamp) return known.file;
    const raw = stat ? readJsonStoreFile(name) as Partial<LanguageFile> | null : null;
    let file: LanguageFile | null = null;
    if (raw && typeof raw === 'object') {
      const texts = raw.texts && typeof raw.texts === 'object' ? raw.texts : {};
      try {
        file = { name: clean(raw.name) || id, locale: checkedLocale(raw.locale, id), texts, search: checkedSearch(raw.search) };
      } catch {
        console.warn(`[Soldat Map Studio] ${name} names no language: ${String(raw.locale)}`);
      }
    }
    this.files.set(name, { stamp, file });
    return file;
  }

  private ids(dir: string | undefined): string[] {
    try {
      return dir ? fs.readdirSync(dir).filter(name => /\.json$/i.test(name)).map(name => name.slice(0, -5)).filter(id => ID.test(id)) : [];
    } catch {
      return [];
    }
  }

  private all(): Texts {
    return this.read(this.builtInDir, 'pl')?.texts ?? {};
  }

  /** Every English text of the application that can be translated, with true for the counted ones. */
  keys(): Array<[key: string, counted: boolean]> {
    return Object.entries(this.all()).map(([key, words]) => [key, typeof words === 'object']);
  }

  get(id: string): Language | null {
    if (id === ENGLISH.id) {
      const own = this.read(this.ownDir, id);
      return own ? { ...ENGLISH, texts: own.texts, search: own.search } : ENGLISH;
    }
    const builtIn = this.read(this.builtInDir, id);
    const own = this.read(this.ownDir, id);
    const base = builtIn ?? own;
    return base && { id, name: own?.name || base.name, locale: base.locale, texts: { ...builtIn?.texts, ...own?.texts }, search: { ...builtIn?.search, ...own?.search } };
  }

  /** What the owner wrote himself, without the words that come with the application. */
  own(id: string): Texts {
    return this.read(this.ownDir, id)?.texts ?? {};
  }

  list(): LanguageInfo[] {
    const builtIn = new Set(['en', ...this.ids(this.builtInDir)]);
    const total = this.keys();
    return [...new Set([...builtIn, ...this.ids(this.ownDir)])].flatMap(id => {
      const language = this.get(id);
      if (!language) return [];
      return [{
        id, name: language.name, locale: language.locale, builtIn: builtIn.has(id), own: Object.keys(this.own(id)).length,
        translated: id === ENGLISH.id ? total.length : total.filter(([key]) => language.texts[key]).length, total: total.length,
      }];
    }).sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
  }

  private write(id: string, file: LanguageFile): void {
    if (!this.ownDir) throw new LanguageError('Languages cannot be changed here.');
    fs.mkdirSync(this.ownDir, { recursive: true });
    const sorted = <T>(entries: Record<string, T>) => Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    writeFileAtomic(path.join(this.ownDir, `${id}.json`), Buffer.from(JSON.stringify({
      name: file.name, locale: file.locale, texts: sorted(file.texts), ...(Object.keys(file.search ?? {}).length ? { search: sorted(file.search!) } : {}),
    }, null, 2) + '\n'));
    this.version++;
  }

  add(id: string, name: string): Language {
    const code = id.trim();
    if (!ID.test(code)) throw new LanguageError('This is not a language code: {code}');
    if (this.get(code)) throw new LanguageError('This language is already in the list.');
    this.write(code, { name: clean(name) || code, locale: checkedLocale(code, code), texts: {} });
    return this.get(code)!;
  }

  /**
   * Takes over words for the given texts; null gives a text back to the application. Words that cannot be used
   * (unknown text, lost placeholder, missing plural form) are left out and returned with the reason. `search` are
   * words for searching; an empty one gives its English word back to the application.
   */
  change(id: string, texts: Record<string, string | Forms | null>, name?: string, search: Record<string, unknown> = {}): Record<string, TextFault> {
    const language = this.get(id);
    if (!language) throw new LanguageError('This language is not in the list.');
    const known = new Map(this.keys());
    const builtIn = id === ENGLISH.id ? {} : this.read(this.builtInDir, id)?.texts ?? {};
    const own: Texts = { ...this.own(id) };
    const faults: Record<string, TextFault> = {};
    for (const [key, words] of Object.entries(texts)) {
      const empty = words === null || words === '' || (typeof words === 'object' && Object.values(words).every(form => !form));
      if (empty) { delete own[key]; continue; }
      const counted = known.get(key);
      const fault = counted === undefined ? 'unknown' : faultOf(key, words, language.locale, counted);
      if (fault || JSON.stringify(words).length > LONGEST_TEXT) { faults[key] = fault ?? 'forms'; continue; }
      if (JSON.stringify(words) === JSON.stringify(builtIn[key])) delete own[key];
      else own[key] = words;
    }
    const words = { ...this.read(this.ownDir, id)?.search };
    const given = checkedSearch(search);
    for (const english of Object.keys(search)) {
      if (given[english] && given[english] !== this.read(this.builtInDir, id)?.search?.[english]) words[english] = given[english];
      else if (given[english] || !String(search[english] ?? '').trim()) delete words[english];
    }
    this.write(id, { name: clean(name) || language.name, locale: language.locale, texts: own, search: words });
    return faults;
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
    const noForms = Object.fromEntries(pluralGroups(language.locale).map(({ group }) => [group, '']));
    const texts = this.keys().map(([key, counted]) => [key, language.texts[key] ?? (counted ? noForms : '')]);
    const english = Object.keys(this.read(this.builtInDir, 'pl')?.search ?? {});
    const search = { ...Object.fromEntries(english.map(word => [word, ''])), ...language.search };
    return { name: language.name, locale: language.locale, texts: Object.fromEntries(texts), search };
  }
}
