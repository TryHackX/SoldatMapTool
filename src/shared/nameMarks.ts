import type { LanguageFile } from './i18n';

type Marks = NonNullable<LanguageFile['marks']>;
const made = new WeakMap<Marks, Map<string, RegExp>>(), ONLY_ENGLISH: Marks = {};

export const markWords = (marks: Marks | undefined, kind: string): string[] => (marks?.[kind] ?? '').toLowerCase().split(',').map((word) => word.trim()).filter(Boolean);

/** A pattern for names in which `<copy>` and `<draft>` stand for the words the languages have for them, each after a `|`. */
export function markPattern(pattern: string, flags: string, marks = ONLY_ENGLISH): RegExp {
  let known = made.get(marks);
  if (!known) made.set(marks, known = new Map());
  let ready = known.get(pattern);
  if (!ready) {
    ready = new RegExp(pattern.replace(/<(\w+)>/g, (_, kind: string) => markWords(marks, kind).map((word) => '|' + word.replace(/[^\p{L}\p{N}]/gu, '\\$&')).join('')), flags);
    known.set(pattern, ready);
  }
  return ready;
}
