import type { SceneryContent } from '@shared/apiTypes';

/** Small letters without marks, so that "zolw" finds "żółw" */
const fold = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text.toLowerCase() : text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l'));
const wordsOf = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const stemOf = (file: string) => file.toLowerCase().replace(/\.[^.]+$/, '');

/** "crates" and "crate" are one word */
function singular(word: string): string {
  if (/(?:ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (/[^aeiou]ies$/.test(word)) return word.slice(0, -3) + 'y';
  return /[^sui]s$/.test(word) && word.length > 3 ? word.slice(0, -1) : word;
}

const EXACT = 4, OTHER_ENDING = 3, BEGINNING = 2, PART = 1;

/** How well a typed word fits a word of a picture; 0 when it does not */
function closeness(typed: string, word: string): number {
  if (typed === word) return EXACT;
  if (word.startsWith(typed)) return BEGINNING;
  return typed.length > 2 && word.includes(typed) ? PART : 0;
}

/** Languages with cases and genders change the end of a word: "drewniana" is "drewniany", "skrzynie" is "skrzynia" */
function sameWord(typed: string, word: string): boolean {
  const shorter = Math.min(typed.length, word.length), longer = Math.max(typed.length, word.length);
  let same = 0;
  while (same < shorter && typed[same] === word[same]) same++;
  return (same >= 4 && longer - same <= 2) || (same === 3 && longer <= 4);
}

interface Row {
  content?: SceneryContent;
  /** Numbers of words in the vocabulary: what the picture is, and what else its description and name say */
  subject: number[];
  shown: number[];
  name: string;
}

/**
 * Finds scenery pictures by file name and by what they show. The descriptions are English; `ownWords` of the
 * language file gives the words of another language for an English one ("crate": "skrzynia, paczka").
 */
export class SceneryIndex {
  private readonly vocabulary = new Map<string, number>();
  /** Own words with the English ones they stand for, and how well they can fit at most */
  private readonly translated: Array<{ word: string; number: number; most: number }> = [];
  private readonly rows: Row[];

  constructor(files: string[], contents: readonly SceneryContent[], ownWords: Readonly<Record<string, string>>) {
    const byName = new Map(contents.map(content => [content.name, content]));
    // tree.bmp and tree.png are one picture in the game
    const byStem = new Map(contents.map(content => [stemOf(content.name), content]));
    this.rows = files.map(file => {
      const content = byName.get(file.toLowerCase()) ?? byStem.get(stemOf(file));
      return {
        content, name: fold(file),
        subject: content ? this.numbers([content.subcategory, ...wordsOf(content.subcategory), content.category]) : [],
        shown: this.numbers([...(content ? [...content.tags.flatMap(wordsOf), ...wordsOf(content.caption)] : []), ...wordsOf(stemOf(file)).flatMap(word => [word, ...(word.match(/\p{L}{3,}/gu) ?? [])])]),
      };
    });
    for (const [english, own] of Object.entries(ownWords)) {
      const number = this.vocabulary.get(singular(english.toLowerCase()));
      if (number === undefined) continue;
      for (const phrase of own.split(',').map(wordsOf)) {
        // "dead tree" says less about a tree than "tree"
        for (const word of phrase) this.translated.push({ word, number, most: phrase.length > 1 ? BEGINNING : EXACT });
      }
    }
  }

  private numbers(words: string[]): number[] {
    return [...new Set(words.map(word => {
      const base = singular(word);
      const known = this.vocabulary.get(base) ?? this.vocabulary.size;
      this.vocabulary.set(base, known);
      return known;
    }))];
  }

  contentOf(row: number): SceneryContent | undefined {
    return this.rows[row].content;
  }

  /** The largest categories of the pictures, the largest first */
  categories(count: number): string[] {
    const sizes = new Map<string, number>();
    for (const { content } of this.rows) if (content && content.category !== 'other') sizes.set(content.category, (sizes.get(content.category) ?? 0) + 1);
    return [...sizes].sort((a, b) => b[1] - a[1]).slice(0, count).map(([category]) => category);
  }

  /** For each word of the vocabulary how well the typed one fits it */
  private fit(typed: string): Uint8Array {
    const fits = new Uint8Array(this.vocabulary.size);
    const english = singular(typed);
    for (const [word, number] of this.vocabulary) fits[number] = Math.max(closeness(english, word), closeness(typed, word));
    for (const { word, number, most } of this.translated) {
      fits[number] = Math.max(fits[number], Math.min(most, Math.max(closeness(typed, word), sameWord(typed, word) ? OTHER_ENDING : 0)));
    }
    return fits;
  }

  /** The rows of the pictures that fit, the best first; those that fit equally well keep their order. */
  find(query: string): number[] {
    const typed = wordsOf(query), whole = fold(query).trim();
    if (!whole) return this.rows.map((_, i) => i);
    // "s_tree2" is a file name
    const named = /[_.\d]/.test(whole) ? this.rows.flatMap((row, i) => (row.name.includes(whole) ? [i] : [])) : [];
    if (named.length) return named;
    const asked = typed.map(word => ({ word, fits: this.fit(word) }));
    // "z" and "of" help to sort but must not stand in the way
    const long = asked.filter(({ word }) => word.length > 2);
    const needed = new Set(long.length ? long : asked);
    const found: Array<[row: number, score: number]> = [];
    this.rows.forEach((row, i) => {
      let score = 0, missing = !asked.length;
      for (const word of asked) {
        let best = row.name.includes(word.word) ? PART * 2 : 0;
        // What the picture is counts a little more than what else is on it
        for (const number of row.subject) if (word.fits[number]) best = Math.max(best, word.fits[number] * 2 + 1);
        for (const number of row.shown) best = Math.max(best, word.fits[number] * 2);
        if (!best && needed.has(word)) missing = true;
        score += best;
      }
      if (missing) score = row.name.includes(whole) ? PART : 0;
      if (score) found.push([i, row.content?.unsuitable ? score - 1000 : score]);
    });
    return found.sort((a, b) => b[1] - a[1]).map(([row]) => row);
  }
}
