import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react';
import type { PolyTypeMeta, SpawnTypeMeta } from '@shared/soldatConstants';
import { ENGLISH, Translator, type Language, type Vars } from '@shared/i18n';

// Texts are written in English in the code; the words of the chosen language come from its language file.

const STORAGE_KEY = 'sms.lang';
let active = new Translator(ENGLISH);

/** Chosen language, fixed for the page's lifetime: changing it reloads the page */
export let lang = ENGLISH.id;
/** For numbers and dates (`toLocaleString(locale)`) */
export let locale = ENGLISH.locale;

/** The texts the page has asked for since it was opened, to find the one behind a click */
export const usedTexts = { plain: new Set<string>(), counted: new Set<string>() };

const redraws = new Set<() => void>();
export function speak(language: Language): void {
  active = new Translator(language);
  lang = language.id;
  locale = language.locale;
  for (const redraw of redraws) redraw();
}
export const speaker = (): Translator => active;
/** Draws a component again when the words change. It gives what changes with them. */
export const useWords = (): Translator => useSyncExternalStore(onNewWords, speaker);
const onNewWords = (redraw: () => void) => {
  redraws.add(redraw);
  return () => { redraws.delete(redraw); };
};
const used = (en: string): string => {
  usedTexts.plain.add(en);
  return en;
};

function chosen(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) || ENGLISH.id;
  } catch {
    return ENGLISH.id;
  }
}

// The server reads the same choice from this cookie (its messages, generated files)
const writeCookie = (id: string) => {
  document.cookie = `sms_lang=${encodeURIComponent(id)}; path=/; max-age=31536000; SameSite=Strict`;
};

/**
 * Loads the chosen language. It has to be there before any other module of the interface is read, because many of
 * them keep translated constants. Without an answer the interface stays English.
 */
export async function loadLanguage(): Promise<void> {
  const id = chosen();
  writeCookie(id);
  if (id !== ENGLISH.id) {
    try {
      const response = await fetch(`/api/languages/${encodeURIComponent(id)}`);
      if (response.ok) speak(await response.json() as Language);
    } catch {
      // The server is starting; the page tells about that itself
    }
  }
  document.documentElement.lang = lang;
}

export function setLanguage(next: string): void {
  if (next === lang) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // The cookie still carries the choice for this session
  }
  writeCookie(next);
  window.location.reload();
}

/** UI text: `t('Moved {count} files', { count })` */
export const t = (en: string, vars?: Vars): string => active.t(used(en), vars);

/** Counted text: `tp(n, '{n} map', '{n} maps')`; the language file has the forms under "{n} map|{n} maps" */
export const tp = (n: number, one: string, other: string, vars?: Vars): string => {
  usedTexts.counted.add(`${one}|${other}`);
  return active.tp(n, one, other, vars);
};

/** English words with the words of the chosen language for them, to search English descriptions by */
export const searchWords = (): Readonly<Record<string, string>> => active.language.search ?? {};

/** A finished English sentence that was not built here, such as a warning saved during a scan */
export const tText = (text: string): string => active.finished(text);

/** A name that is translated when the application gave it and left alone when the owner did */
export const tName = (name: string): string => active.words(used(name));

/** Like t(), with React nodes as placeholder values: `tr('Saved to {path}', { path: <code>{p}</code> })` */
export function tr(en: string, nodes: Record<string, ReactNode>): ReactNode {
  const parts = active.words(used(en)).split(/(\{\w+\})/g).filter(part => part !== '');
  return createElement(Fragment, null, ...parts.map(part => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return name && name in nodes ? nodes[name] : part;
  }));
}

/** Name of a polygon type in the chosen language */
export const polyTypeName = (meta: PolyTypeMeta): string => tName(meta.nameEn);
/** Name of a start, flag or bonus in the chosen language */
export const spawnTypeName = (meta: SpawnTypeMeta): string => tName(meta.nameEn);
