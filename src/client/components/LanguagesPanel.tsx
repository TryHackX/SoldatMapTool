import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Download, Languages, Pencil, RotateCcw, Trash2, Upload } from 'lucide-react';
import { ENGLISH, englishText, pluralGroups, type Forms, type Language, type LanguageInfo, type Texts } from '@shared/i18n';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';

const PAGE = 40;
const field = 'w-full rounded-md bg-zinc-950 border border-zinc-700 px-2 py-1.5';
const button = 'inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 hover:bg-zinc-800 cursor-pointer disabled:opacity-50';

export type Words = string | Forms;
export type Fault = 'unknown' | 'placeholders' | 'forms';
export interface State { language: Language; own: Texts; keys: Array<[key: string, counted: boolean]>; faults?: Record<string, Fault> }

export const ask = <T,>(url: string, method = 'GET', body?: unknown) => jobRequest<T>(`/api/languages${url}`, body === undefined ? { method } : {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const byEnglish = (keys: State['keys']) => keys.map((line): [string, State['keys'][number]] => [englishText(line[0]).toLowerCase(), line]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, line]) => line);

/** What a text is found by: its key and its words in every form, in small letters */
const allWords = (...texts: Array<Words | undefined>) => texts.flatMap(words => (typeof words === 'object' ? Object.values(words) : words ?? [])).join('\n').toLowerCase();

export const reason = (key: string, fault: Fault) => (fault === 'forms' ? t('every_field_needs_words')
  : fault === 'unknown' ? t('the_program_does_not_have_this_text_any')
    : t('these_parts_have_to_stay_in_the_text', { parts: [...new Set(englishText(key).match(/\{\w+\}/g))].join(' ') }));

/** Languages of the interface: the list, own translations and corrections, files for somebody who translates. */
export function LanguagesPanel() {
  const [languages, setLanguages] = useState<LanguageInfo[]>([]);
  const [open, setOpen] = useState<string>();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [changed, setChanged] = useState(false);
  const [asked, setAsked] = useState<string>();
  const [round, setRound] = useState(0);

  const load = () => ask<{ languages: LanguageInfo[] }>('').then(data => setLanguages(data.languages));
  const run = (work: () => Promise<string | void>) => {
    setMessage('');
    work().then(text => { if (text) setMessage(text); return load(); }).catch(error => setMessage(error instanceof Error ? error.message : String(error)));
  };
  useEffect(() => { run(async () => {}); }, []);

  const add = (event: FormEvent) => {
    event.preventDefault();
    run(async () => {
      const language = await ask<Language>('', 'POST', { id: code, name });
      setName('');
      setCode('');
      setOpen(language.id);
    });
  };
  const loadFile = (id: string, file: File | undefined) => file && run(async () => {
    let given: { texts?: unknown } | undefined;
    try { given = JSON.parse(await file.text()); } catch { /* told below */ }
    if (!given?.texts || typeof given.texts !== 'object') throw new Error(t('this_file_holds_no_texts_of_a_language'));
    const { faults = {} } = await ask<State>(`/${id}/file`, 'POST', given);
    setChanged(true);
    setRound(value => value + 1);
    const refused = Object.keys(faults).length;
    return refused
      ? tp(refused, 'loaded_texts_did_not_fit_and_were_left')
      : t('loaded');
  });
  const forget = (language: LanguageInfo) => run(async () => {
    setAsked(undefined);
    await ask(`/${language.id}`, 'DELETE');
    if (!language.builtIn && open === language.id) setOpen(undefined);
    setChanged(true);
    setRound(value => value + 1);
  });

  return (
    <section id="languages" className="rounded-xl border border-zinc-700 bg-zinc-900 p-5 space-y-4 text-sm">
      <h2 className="flex items-center gap-2 font-semibold"><Languages className="h-4 w-4 text-emerald-400" />{t('languages')}</h2>
      <p className="text-zinc-400">{t('your_translations_and_corrections')}</p>
      <p className="text-zinc-400">{t('a_text_can_also_be_corrected_where')}</p>
      <ul className="divide-y divide-zinc-800">
        {languages.map(language => (
          <li key={language.id} className="py-2 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-32 flex-1 font-medium text-zinc-100">{language.name} <span className="text-zinc-500">{language.id}</span></span>
              <span className="text-zinc-400">
                {t('done_of_all_texts', { done: language.translated.toLocaleString(locale), all: language.total.toLocaleString(locale) })}
                {language.own > 0 && ` · ${t('yours', { n: language.own.toLocaleString(locale) })}`}
              </span>
              <button type="button" className={button} aria-expanded={open === language.id} onClick={() => setOpen(open === language.id ? undefined : language.id)}>
                <Pencil className="h-3.5 w-3.5" />{t('texts')}
              </button>
              <a className={button} href={`/api/languages/${language.id}/file`} download={`${language.id}.json`} aria-label={t('save_name_to_a_file', { name: language.name })} title={t('save_to_a_file')}>
                <Download className="h-3.5 w-3.5" />
              </a>
              <label className={button} title={t('load_from_a_file')}>
                <Upload className="h-3.5 w-3.5" />
                <input type="file" accept=".json,application/json" className="sr-only" aria-label={t('load_name_from_a_file', { name: language.name })}
                  onChange={event => { loadFile(language.id, event.target.files?.[0]); event.target.value = ''; }} />
              </label>
              {(!language.builtIn || language.own > 0) && (
                <button type="button" className={button} onClick={() => setAsked(asked === language.id ? undefined : language.id)}
                  aria-label={language.builtIn ? t('take_back_my_corrections_in_name', { name: language.name }) : t('delete_name', { name: language.name })}
                  title={language.builtIn ? t('take_back_my_corrections') : t('delete')}>
                  {language.builtIn ? <RotateCcw className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
            {asked === language.id && (
              <p role="alert" className="flex flex-wrap items-center gap-2 text-amber-200">
                {tp(language.own, 'texts_you_wrote_will_be_lost')}
                <button type="button" className={button} onClick={() => forget(language)}>{language.builtIn ? t('take_back_my_corrections') : t('delete')}</button>
                <button type="button" className={button} onClick={() => setAsked(undefined)}>{t('cancel')}</button>
              </p>
            )}
            {open === language.id && <LanguageTexts key={`${language.id}:${round}`} id={language.id} onSaved={() => { setChanged(true); void load(); }} />}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <label className="flex-1 min-w-40">{t('new_language')}<input required maxLength={60} className={field} value={name} placeholder="Deutsch" onChange={event => setName(event.target.value)} /></label>
        <label className="w-28">{t('code')}<input required maxLength={20} className={field} value={code} placeholder="de" onChange={event => setCode(event.target.value)} /></label>
        <button type="submit" className={button}>{t('add')}</button>
      </form>
      <p role="status" className="text-amber-200">{message}</p>
      {changed && (
        <p className="flex items-center gap-2 text-zinc-300">
          {t('the_program_shows_changed_texts_after')}
          <button type="button" className={button} onClick={() => window.location.reload()}>{t('reload')}</button>
        </p>
      )}
    </section>
  );
}

type Show = 'all' | 'missing' | 'own';

function LanguageTexts({ id, onSaved }: { id: string; onSaved: () => void }) {
  const [state, setState] = useState<State>();
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');
  const [faults, setFaults] = useState<Record<string, Fault>>({});
  useEffect(() => {
    let gone = false;
    ask<State>(`/${id}/texts`).then(data => { if (!gone) setState(data); }).catch(reasonOf => setError(String(reasonOf.message ?? reasonOf)));
    return () => { gone = true; };
  }, [id]);

  const groups = useMemo(() => pluralGroups(state?.language.locale ?? 'en'), [state?.language.locale]);
  // A text that has just got its words stays in view until the filter changes
  const kept = useRef(new Set<string>());
  const keys = useMemo(() => byEnglish(state?.keys ?? []), [state?.keys]);
  const found = useMemo(() => {
    if (!state) return [];
    const words = search.trim().toLowerCase();
    return keys.filter(([key]) => {
      const here = state.language.texts[key];
      if (show === 'missing' && here && !kept.current.has(key)) return false;
      if (show === 'own' && !(key in state.own) && !kept.current.has(key)) return false;
      return !words || allWords(key, ENGLISH.texts[key], here).includes(words);
    });
  }, [state, keys, search, show]);
  const choose = (next: Show) => { kept.current.clear(); setShow(next); setPage(0); };

  const save = async (key: string, words: Words | null) => {
    kept.current.add(key);
    try {
      const { faults: bad = {}, ...next } = await ask<State>(`/${id}`, 'PATCH', { texts: { [key]: words } });
      setFaults(({ [key]: _old, ...rest }) => ({ ...rest, ...bad }));
      setError('');
      if (!bad[key]) { setState(next); onSaved(); }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  if (!state) return <p className="text-zinc-400">{error || t('loading')}</p>;
  const pages = Math.max(1, Math.ceil(found.length / PAGE));
  const at = Math.min(page, pages - 1);
  const filters: Array<[Show, string]> = [['all', t('all')], ['missing', t('not_translated')], ['own', t('mine')]];
  return (
    <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input type="search" className={`${field} flex-1 min-w-48`} aria-label={t('search_texts')} placeholder={t('search_texts')} value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
        {filters.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={show === value} onClick={() => choose(value)} className={`${button} ${show === value ? 'border-emerald-500/50 bg-emerald-600/20 text-emerald-200' : ''}`}>{label}</button>
        ))}
        {id !== ENGLISH.id && (
          <a className={button} href={`/api/languages/${id}/pattern`} download={`${id}-english.json`} title={t('a_file_with_every_text_its_key')}>
            <Download className="h-3.5 w-3.5" />{t('save_the_english_texts_as_a_pattern')}
          </a>
        )}
      </div>
      {error && <p role="alert" className="text-red-300">{error}</p>}
      <ul className="space-y-2">
        {found.slice(at * PAGE, (at + 1) * PAGE).map(([key, counted]) => (
          <li key={key} className="grid gap-2 border-t border-zinc-800 pt-2 sm:grid-cols-[8rem_1fr_1fr]">
            <code className="break-all pt-0.5 text-[11px] text-zinc-400">{key}</code>
            <span className="break-words text-zinc-300" lang="en">{englishText(key)}</span>
            <span className="space-y-1">
              <TextFields id={id} name={englishText(key)} words={state.language.texts[key]} groups={counted ? groups : undefined} onSave={words => save(key, words)} />
              {faults[key] && <span role="alert" className="block text-amber-200">{reason(key, faults[key])}</span>}
              {key in state.own && <button type="button" className="text-xs text-cyan-300 hover:underline" onClick={() => void save(key, null)}>{t('back_to_the_text_of_the_program')}</button>}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-2 text-zinc-400">
        <span>{tp(found.length, 'texts_2', { n: found.length.toLocaleString(locale) })}</span>
        <span className="flex items-center gap-2">
          <button type="button" className={button} disabled={at === 0} onClick={() => setPage(at - 1)}>{t('previous')}</button>
          {at + 1} / {pages}
          <button type="button" className={button} disabled={at + 1 >= pages} onClick={() => setPage(at + 1)}>{t('next')}</button>
        </span>
      </div>
    </div>
  );
}

/** One field, or one for each plural group with the numbers it is for. What was typed is saved when the field is left. */
function TextFields({ id, name, words, groups, onSave }: {
  id: string; name: string; words: Words | undefined; groups?: ReturnType<typeof pluralGroups>; onSave: (words: Words) => void;
}) {
  const stored = groups ? { ...(typeof words === 'object' ? words : {}) } : typeof words === 'string' ? words : '';
  const [typed, setTyped] = useState<Words>();
  const now = typed ?? stored;
  useEffect(() => { setTyped(undefined); }, [words]);
  const leave = () => { if (typed !== undefined && JSON.stringify(typed) !== JSON.stringify(stored) && (!groups || groups.every(({ group }) => (typed as Forms)[group]))) onSave(typed); };
  const box = (value: string, label: string, change: (value: string) => void) => (
    <textarea lang={id} rows={Math.min(5, Math.ceil(Math.max(value.length, name.length) / 48))} className={field} aria-label={label} value={value}
      onChange={event => change(event.target.value)} onBlur={leave}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.blur(); } }} />
  );
  if (!groups) return box(now as string, name, setTyped);
  return <>{groups.map(({ group, numbers }) => (
    <label key={group} className="flex items-start gap-2">
      <span className="w-16 shrink-0 pt-1.5 text-xs text-zinc-500">{numbers.join(', ')}</span>
      {box((now as Forms)[group] ?? '', `${name} (${numbers.join(', ')})`, value => setTyped({ ...(now as Forms), [group]: value }))}
    </label>
  ))}</>;
}

