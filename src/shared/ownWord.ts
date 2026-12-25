export const GIVEN = ['with', 'without'] as const;
export type Given = typeof GIVEN[number];
/** What the owner has said of a map himself; guesses of the AI do not count. Excluded maps are found only by 'excluded', whatever stars they have. */
export type OwnWordFilter = 'excluded' | { stars?: Given; category?: Given };
export type OwnWord = 'excluded' | 'both' | 'stars' | 'category' | 'neither';
/** So many maps of each kind */
export type OwnWordCounts = Record<OwnWord, number>;

export const noOwnWords = (): OwnWordCounts => ({ excluded: 0, both: 0, stars: 0, category: 0, neither: 0 });

export const ownWordOf = (map?: { rating?: number | null; category?: unknown; mode?: string | null }): OwnWord =>
  map?.mode === 'exclude' ? 'excluded' : map?.rating ? (map.category ? 'both' : 'stars') : map?.category ? 'category' : 'neither';

export function allowsOwnWord(filter: OwnWordFilter | undefined, word: OwnWord): boolean {
  if (!filter) return true;
  if (filter === 'excluded' || word === 'excluded') return filter === word;
  const fits = (wanted: Given | undefined, has: boolean) => !wanted || (wanted === 'with') === has;
  return fits(filter.stars, word === 'both' || word === 'stars') && fits(filter.category, word === 'both' || word === 'category');
}

export const countOwnWord = (counts: OwnWordCounts, filter: OwnWordFilter): number =>
  (Object.keys(counts) as OwnWord[]).reduce((n, word) => n + (allowsOwnWord(filter, word) ? counts[word] : 0), 0);

const given = (value: unknown): Given | undefined => GIVEN.find((one) => one === value);

/** Only what the filter can be. Views saved up to 2.27 hold one word instead of the two questions. */
export function cleanOwnWord(value: unknown): OwnWordFilter | undefined {
  if (value === 'excluded') return value;
  if (value === 'rated') return { stars: 'with' };
  if (value === 'unrated') return { stars: 'without' };
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>, stars = given(raw.stars), category = given(raw.category);
  return stars || category ? { ...(stars && { stars }), ...(category && { category }) } : undefined;
}

/** The filter after one of its two questions was answered anew, the other one as it was */
export const askOwnWord = (filter: OwnWordFilter | undefined, change: { stars?: Given; category?: Given }): OwnWordFilter | undefined =>
  cleanOwnWord({ ...(filter === 'excluded' ? undefined : filter), ...change });
