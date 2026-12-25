import { fill, type Language, type Translator } from '@shared/i18n';
import { speaker, speak, usedTexts } from './index';

/** Marks the window for correcting: its own words are left alone */
export const CORRECTING = 'data-correcting-text';
const MOST_FOUND = 8, LONGEST = 400;

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const letters = (text: string) => text.replace(/\{\w+\}/g, '').replace(/[^\p{L}]/gu, '').length;

export const isCounted = (key: string, { language }: Translator = speaker()) => typeof language.texts[key] === 'object' || usedTexts.counted.has(key);

/** The ways a text can stand on the screen: one, or one for each plural group */
function wordings(key: string, by: Translator): Array<[group: string, words: string]> {
  if (!isCounted(key, by)) return [['', by.words(key)]];
  const forms = by.language.texts[key];
  return typeof forms === 'object' ? Object.entries(forms) as Array<[string, string]> : key.split('|').map((words, i) => [i ? 'other' : 'one', words]);
}

/** Finds the words in a text of the page, with what stands in the places of their placeholders */
function pattern(words: string, whole: boolean): { re: RegExp; names: string[] } {
  const names: string[] = [];
  const source = words.split(/(\{\w+\})/g).map((part) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (!name) return escaped(part);
    names.push(name);
    return '([^]*?)';
  }).join('');
  return { re: new RegExp(whole ? `^\\s*${source}\\s*$` : `(?<![\\p{L}\\d])${source}(?![\\p{L}\\d])`, 'u'), names };
}

/** The keys of the texts that stand in what was clicked, the best fit first: a whole text before one with a part of it,
 * and among those the longest words. */
function keysIn(texts: string[], keys: Iterable<string>, by: Translator): string[] {
  const found = new Map<string, number>();
  for (const key of keys) for (const [, words] of wordings(key, by)) {
    const count = letters(words);
    if (count < 2) continue;
    const parts = words.split(/\{\w+\}/).map(tidy);
    texts.forEach((text, at) => {
      // Thousands of texts are looked through: most of them are ruled out without a pattern
      if (!parts.every((part) => text.includes(part))) return;
      const plain = tidy(words) === text;
      const fits = plain ? 0 : /\{\w+\}/.test(words) && pattern(words, true).re.test(text) ? 1 : count > 3 && pattern(words, false).re.test(text) ? 2 : -1;
      if (fits < 0) return;
      const rank = fits * 1e6 + at * 1e4 - Math.min(count, 5000);
      if (rank < (found.get(key) ?? Infinity)) found.set(key, rank);
    });
  }
  const best = [...found].sort((a, b) => a[1] - b[1]);
  // Words inside a longer text are only a guess where the whole text was found
  return best.filter(([, rank]) => best[0][1] >= 1.5e6 || rank < 1.5e6).slice(0, MOST_FOUND).map(([key]) => key);
}

/** What an element says itself: its own text, the chosen entry of a list, its tooltip and its name */
function said(element: Element): string[] {
  const own = [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent ?? '');
  const chosen = element instanceof HTMLSelectElement ? [element.selectedOptions[0]?.textContent ?? ''] : [];
  const whole = element.children.length && element.textContent!.length <= LONGEST ? [element.textContent ?? ''] : [];
  return [...own, ...chosen, ...whole, ...['title', 'aria-label', 'placeholder'].map((name) => element.getAttribute(name) ?? '')].map(tidy).filter(Boolean);
}

/** Whether a text stands where was clicked, and not the picture of a map */
export const hasText = (element: Element): boolean =>
  element.tagName !== 'CANVAS' && (said(element).length > 0 || !!element.closest('button, a, label, summary, [role^=menuitem]'));

/** The texts of the program behind an element. Those shown since the page was opened come first; the others are for sentences the server sends. */
export function textsBehind(element: Element, by = speaker()): string[] {
  let at: Element | null = element;
  for (let step = 0; at && step < 5; step++, at = at.parentElement) {
    const texts = [...new Set(said(at))];
    if (!texts.length) continue;
    const used = keysIn(texts, [...usedTexts.plain, ...usedTexts.counted], by);
    const found = used.length ? used : keysIn(texts, Object.keys(by.language.texts), by);
    if (found.length) return found;
  }
  return [];
}

/** The same place with the new words, or nothing when the old ones do not stand there */
function replaced(text: string, key: string, before: Translator, after: Translator): string | undefined {
  const next = new Map(wordings(key, after));
  for (const [group, words] of wordings(key, before)) {
    const { re, names } = pattern(words, true), hit = re.exec(text);
    if (!hit) continue;
    const vars = Object.fromEntries(names.map((name, i) => [name, hit[i + 1]])), now = fill(next.get(group) ?? words, vars);
    return /^\s*/.exec(text)![0] + now + /\s*$/.exec(text)![0];
  }
}

/** Speaks with the corrected words at once. React draws again what asks for its words while it draws; what keeps them, such as a
 * list that is not drawn again, gets them here. */
export function takeCorrection(language: Language, key: string): void {
  const before = speaker();
  speak(language);
  const after = speaker();
  const walker = document.createTreeWalker(document.body, 4 /* texts */);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest(`[${CORRECTING}], textarea, pre, code`)) continue;
    const text = node.data.trim() && replaced(node.data, key, before, after);
    if (text) node.data = text;
  }
  for (const name of ['title', 'aria-label', 'placeholder']) for (const element of document.querySelectorAll(`[${name}]`)) {
    if (element.closest(`[${CORRECTING}]`)) continue;
    const text = replaced(element.getAttribute(name)!, key, before, after);
    if (text) element.setAttribute(name, text);
  }
}

