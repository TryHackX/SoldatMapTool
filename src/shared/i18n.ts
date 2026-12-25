// Texts are written in English in the code. A language file gives the words of another language, keyed by the English text.

/** Words of a counted text for the plural groups of the language: English has one and other, Polish one, few and many. */
export type Forms = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Texts = Record<string, string | Forms>;

export interface LanguageFile {
  /** What the language calls itself */
  name: string;
  /** Decides about numbers, dates and plural groups, for example pl-PL */
  locale: string;
  texts: Texts;
  /** For searching pictures by what they show: an English word and the words for it, separated by commas */
  search?: Record<string, string>;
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

export const ENGLISH: Language = { id: 'en', name: 'English', locale: 'en-US', texts: {} };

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

/** Speaks one language: finds the words of a text and falls back to the English of the code. */
export class Translator {
  private readonly rules: Intl.PluralRules;
  private patterns: Array<{ re: RegExp; names: string[]; words: string }> | undefined;
  // Lists ask for the same few finished texts in thousands of rows
  private readonly finishedTexts = new Map<string, string>();

  constructor(readonly language: Language) {
    this.rules = new Intl.PluralRules(language.locale);
  }

  words(en: string): string {
    const found = Object.hasOwn(this.language.texts, en) ? this.language.texts[en] : undefined;
    return typeof found === 'string' && found ? found : en;
  }

  t(en: string, vars?: Vars): string {
    return fill(this.words(en), vars);
  }

  /** `{n}` and `{count}` are filled with the number unless `vars` sets them, for example to a formatted number. */
  tp(n: number, one: string, other: string, vars?: Vars): string {
    const forms = this.language.texts[`${one}|${other}`];
    const words = typeof forms === 'object'
      ? forms[this.rules.select(Math.abs(n))] || forms.other || forms.many || forms.few || forms.one
      : undefined;
    return fill(words || (Math.abs(n) === 1 ? one : other), { n, count: n, ...vars });
  }

  /**
   * For finished English sentences that were not built here, such as warnings saved during a scan: exact entries
   * first, then entries with placeholders. Not for names the owner may have given himself, use `words` for those.
   */
  finished(text: string): string {
    if (!text || this.language.id === ENGLISH.id) return text;
    let done = this.finishedTexts.get(text);
    if (done === undefined) {
      done = this.match(text);
      if (this.finishedTexts.size < 5000) this.finishedTexts.set(text, done);
    }
    return done;
  }

  private match(text: string): string {
    const exact = this.words(text);
    if (exact !== text) return exact;
    this.patterns ??= Object.entries(this.language.texts).flatMap(([en, words]) => {
      if (typeof words !== 'string' || !words || !/\{\w+\}/.test(en)) return [];
      const names: string[] = [];
      const source = en.split(/(\{\w+\})/g).map(part => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        names.push(name);
        return '(.+?)';
      }).join('');
      return [{ re: new RegExp(`^${source}$`), names, words }];
    });
    for (const { re, names, words } of this.patterns) {
      const found = re.exec(text);
      if (found) return fill(words, Object.fromEntries(names.map((name, i) => [name, SENTENCES.has(name) ? this.finished(found[i + 1])
        : SIZES.has(name) ? found[i + 1].replace(/^\d+\.\d+/, n => Number(n).toLocaleString(this.language.locale, { minimumFractionDigits: 1 })) : found[i + 1]])));
    }
    return text;
  }
}
