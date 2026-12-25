import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { ENGLISH, Translator, type Vars } from '../shared/i18n';
import { LanguageStore } from './languages';

// Messages of the server (errors, warnings, generated files) are written in English; the words of the language
// chosen in the interface (cookie `sms_lang`) come from its language file.

let languages = new LanguageStore();
const english = new Translator(ENGLISH);
let speaking: { version: number; translators: Map<string, Translator> } | undefined;

/** The application gives its own store with the translations of the owner; without it only the built-in ones speak. */
export function useLanguages(store: LanguageStore): void {
  languages = store;
  speaking = undefined;
}

function translator(id: string): Translator {
  if (id === ENGLISH.id) return english;
  if (speaking?.version !== languages.version) speaking = { version: languages.version, translators: new Map() };
  let found = speaking.translators.get(id);
  if (!found) {
    const language = languages.get(id);
    found = language ? new Translator(language) : english;
    speaking.translators.set(id, found);
  }
  return found;
}

const requestLang = new AsyncLocalStorage<string>();
// One person uses the application: work that outlives a request (streams, background jobs) speaks the language of
// the latest request
let lastLang = ENGLISH.id;

export function langOf(req: Request): string {
  return /(?:^|;\s*)sms_lang=([\w-]{2,20})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1] ?? ENGLISH.id;
}

/** Express middleware: messages created while handling a request use its language */
export function i18nMiddleware(req: Request, _res: Response, next: NextFunction): void {
  lastLang = langOf(req);
  requestLang.run(lastLang, next);
}

export function currentLang(): string {
  return requestLang.getStore() ?? lastLang;
}

/** `t('Map file not found: {id}', { id })` */
export const t = (en: string, vars?: Vars): string => translator(currentLang()).t(en, vars);

/** `tp(n, '{n} file', '{n} files')`; the language file has the forms under "{n} file|{n} files" */
export const tp = (n: number, one: string, other: string, vars?: Vars): string => translator(currentLang()).tp(n, one, other, vars);

/** A finished English sentence of the code, for example the reason a map file cannot be read */
export const tText = (text: string): string => translator(currentLang()).finished(text);
