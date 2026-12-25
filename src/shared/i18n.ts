// The code names a text by its key. languages/en.json holds the English words of every key, another file the words of its
// language. The English ones are built into the interface, so there are always words for the screen.
import earlier from '../../languages/earlier-keys.json';
import english from '../../languages/en.json';

/** Words of a counted text for the plural groups of the language: English has one and other, Polish one, few and many. */
export type Forms = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Texts = Record<string, string | Forms>;

type English = typeof english.texts;
/** The key of a text that counts something and has a form for each plural group */
export type CountedKey = { [K in keyof English]: English[K] extends string ? never : K }[keyof English];
/** The key of any other text */
export type TextKey = Exclude<keyof English, CountedKey>;

/** Parts of a language file beside the texts, each a list of words by a name */
export const LANGUAGE_PARTS = ['search', 'filters', 'folders', 'marks'] as const;
export type LanguageParts = Partial<Record<(typeof LANGUAGE_PARTS)[number], Record<string, string>>>;

export interface LanguageFile {
  /** What the language calls itself */
  name: string;
  /** Decides about numbers, dates and plural groups, for example pl-PL */
  locale: string;
  texts: Texts;
  /** For searching pictures by what they show: an English word and the words for it, separated by commas */
  search?: Record<string, string>;
  /** What a filter of the map search can be called when it is typed (searchQuery.ts), separated by commas */
  filters?: Record<string, string>;
  /** Folders the application makes itself (folderNames.ts) */
  folders?: Record<string, string>;
  /** Words that mark a copy or a draft in the name of a file, and those typed for "no prefix" (nameMarks.ts) */
  marks?: Record<string, string>;
}

export interface Language extends LanguageFile {
  id: string;
}

/** A line of the list of languages. */
export interface LanguageInfo {
  id: string;
  name: string;
  locale: string;
  /** It comes with the application and cannot be deleted, only corrected */
  builtIn: boolean;
  /** Texts the owner wrote himself */
  own: number;
  translated: number;
  total: number;
}

export type Vars = Record<string, string | number>;

export const ENGLISH: Language = { id: 'en', ...english };

export function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (found, key: string) => (key in vars ? String(vars[key]) : found));
}

export const placeholders = (text: string): string[] => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();

/** The plural groups whole numbers fall into, each with a few of its numbers: Polish gives one 1, few 2 3 4, many 0 5 6. */
export function pluralGroups(locale: string): Array<{ group: Intl.LDMLPluralRule; numbers: number[] }> {
  const rules = new Intl.PluralRules(locale);
  const groups = new Map<Intl.LDMLPluralRule, number[]>();
  for (let n = 0; n <= 200; n++) {
    const group = rules.select(n);
    const numbers = groups.get(group) ?? [];
    if (numbers.length < 3) groups.set(group, [...numbers, n]);
  }
  return [...groups].map(([group, numbers]) => ({ group, numbers })).sort((a, b) => a.numbers.at(-1)! - b.numbers.at(-1)!);
}

/** Placeholders that hold a sentence of the application, such as why a file could not be read, never a name */
const SENTENCES = new Set(['error', 'message', 'reason', 'warning']);
/** Placeholders that hold a size, which finished English sentences write with a decimal point */
const SIZES = new Set(['free', 'need', 'needed']);

/** The English words of a key in one line: of a counted text the form for many */
export function englishText(key: string): string {
  const words = ENGLISH.texts[key];
  return (typeof words === 'object' ? words.other : words) ?? key;
}

/** A finished English sentence or name: for what is stored or sent as such and shown through `finished` later, and for the terminal */
export const inEnglish = (key: TextKey, vars?: Vars): string => fill(englishText(key), vars);

/** Speaks one language: finds the words of a key and falls back to the English ones. */
export class Translator {
  private readonly rules: Intl.PluralRules;
  private sentences: Map<string, string> | undefined;
  private patterns: Array<{ re: RegExp; names: string[]; key: string }> | undefined;
  // Lists ask for the same few finished texts in thousands of rows
  private readonly finishedTexts = new Map<string, string>();

  constructor(readonly language: Language, private readonly english = ENGLISH, private readonly before: Record<string, string> = earlier) {
    this.rules = new Intl.PluralRules(language.locale);
  }

  /** The English texts with their keys, those of earlier versions after the present ones */
  private lines(): Array<[line: string, key: string]> {
    const { texts } = this.english;
    return [...Object.entries(texts).map(([key, words]): [string, string] => [typeof words === 'string' ? words : `${words.one}|${words.other}`, key]), ...Object.entries(this.before).filter(([, key]) => key in texts)];
  }

  words(key: string): string {
    for (const { texts } of [this.language, this.english]) {
      const found = Object.hasOwn(texts, key) ? texts[key] : undefined;
      if (typeof found === 'string' && found) return found;
    }
    return key;
  }

  t(key: string, vars?: Vars): string {
    return fill(this.words(key), vars);
  }

  /** `{n}` and `{count}` are filled with the number unless `vars` sets them, for example to a formatted number. */
  tp(n: number, key: string, vars?: Vars): string {
    const forms = this.language.texts[key];
    const words = typeof forms === 'object'
      ? forms[this.rules.select(Math.abs(n))] || forms.other || forms.many || forms.few || forms.one
      : undefined;
    const { one = key, other = key } = (this.english.texts[key] ?? {}) as Forms;
    return fill(words || (Math.abs(n) === 1 ? one : other), { n, count: n, ...vars });
  }

  /**
   * The key of an English text of the program, also of one that has other words since; nothing for any other text, such as a
   * name the owner gave. A counted text is called by both of its forms: "{n} map|{n} maps".
   */
  keyOf(text: string): string | undefined {
    this.sentences ??= new Map(this.lines());
    return this.sentences.get(text);
  }

  /**
   * For finished English sentences that were not built here, such as warnings saved during a scan: exact texts
   * first, then texts with placeholders. Not for names the owner may have given himself, use `name` for those.
   */
  finished(text: string): string {
    if (!text) return text;
    let done = this.finishedTexts.get(text);
    if (done === undefined) {
      done = this.match(text);
      if (this.finishedTexts.size < 5000) this.finishedTexts.set(text, done);
    }
    return done;
  }

  /** A name the program gave, in the language; any other name stays as it is. */
  name(text: string): string {
    const key = this.keyOf(text);
    return key === undefined ? text : this.words(key);
  }

  private match(text: string): string {
    const exact = this.keyOf(text);
    if (exact !== undefined) return this.words(exact);
    // The English of the program needs no other words
    const { texts } = this.english, plain = () => Object.keys(texts).every(key => typeof texts[key] !== 'string' || this.words(key) === texts[key]);
    this.patterns ??= plain() ? [] : this.lines().flatMap(([line, key]) => {
      if (typeof texts[key] !== 'string' || !/\{\w+\}/.test(line)) return [];
      const names: string[] = [];
      const source = line.split(/(\{\w+\})/g).map(part => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        names.push(name);
        return '(.+?)';
      }).join('');
      return [{ re: new RegExp(`^${source}$`), names, key }];
      // The text with the most words of its own first: "{done} of {total}" fits into many others
    }).sort((a, b) => b.re.source.length - a.re.source.length);
    for (const { re, names, key } of this.patterns) {
      const found = re.exec(text);
      if (found) return fill(this.words(key), Object.fromEntries(names.map((name, i) => [name, SENTENCES.has(name) ? this.finished(found[i + 1])
        : SIZES.has(name) ? found[i + 1].replace(/^\d+\.\d+/, n => Number(n).toLocaleString(this.language.locale, { minimumFractionDigits: 1 })) : found[i + 1]])));
    }
    return text;
  }
}
