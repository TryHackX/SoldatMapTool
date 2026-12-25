import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Languages, X } from 'lucide-react';
import { ENGLISH, pluralGroups, type Forms } from '@shared/i18n';
import { lang, locale, speaker, t } from '../i18n';
import { CORRECTING, hasText, isCounted, takeCorrection, textsBehind } from '../i18n/shownTexts';
import { useModalDismiss } from '../utils/useModalDismiss';
import { ask, reason, type State, type Words } from './LanguagesPanel';

const field = 'w-full rounded-md bg-zinc-950 border border-zinc-700 px-2 py-1.5 text-zinc-100';
const button = 'rounded-md border border-zinc-700 px-2.5 py-1.5 hover:bg-zinc-800 cursor-pointer disabled:opacity-50';
const WIDTH = 380, HEIGHT = 300;

/** Alt+Shift and a click on a text opens a field with its words. The better ones are seen at once and kept with the owner's own. */
export function CorrectText() {
  const [found, setFound] = useState<{ keys: string[]; x: number; y: number; round: number }>();
  useEffect(() => {
    // The click belongs to the text and not to the button it stands on. A button that is switched off gets no click, only the pointer.
    let taken = false;
    const onPointer = (e: PointerEvent) => {
      taken = false;
      const target = e.target;
      if (!e.altKey || !e.shiftKey || e.button !== 0 || !(target instanceof Element) || target.closest(`[${CORRECTING}]`) || !hasText(target)) return;
      taken = true;
      swallow(e);
      setFound((now) => ({ keys: lang === ENGLISH.id ? [] : textsBehind(target), x: e.clientX, y: e.clientY, round: (now?.round ?? 0) + 1 }));
    };
    const swallow = (e: Event) => {
      if (!taken) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const rest = ['mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick'];
    window.addEventListener('pointerdown', onPointer, true);
    for (const name of rest) window.addEventListener(name, swallow, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      for (const name of rest) window.removeEventListener(name, swallow, true);
    };
  }, []);
  return found ? <CorrectWindow key={found.round} {...found} onClose={() => setFound(undefined)} /> : null;
}

function CorrectWindow({ keys, x, y, onClose }: { keys: string[]; x: number; y: number; onClose: () => void }) {
  const [key, setKey] = useState(keys[0]);
  const [state, setState] = useState<State>();
  const [typed, setTyped] = useState<Words>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dismiss = useModalDismiss(true, onClose);
  useEffect(() => {
    if (key) ask<State>(`/${lang}/texts`).then(setState, (err) => setError(String(err?.message ?? err)));
  }, [key]);
  const groups = useMemo(() => (key && isCounted(key) ? pluralGroups(locale) : undefined), [key]);
  const words = key ? speaker().language.texts[key] : undefined;
  const now: Words = typed ?? (groups ? { ...(typeof words === 'object' ? words : {}) } : typeof words === 'string' ? words : key ?? '');

  const save = async (next: Words | null) => {
    setBusy(true);
    try {
      const { faults = {}, language } = await ask<State>(`/${lang}`, 'PATCH', { texts: { [key]: next } });
      if (faults[key]) setError(reason(key, faults[key]));
      else {
        takeCorrection(language, key);
        onClose();
        return;
      }
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    setBusy(false);
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void save(now); };
  const box = (value: string, label: string, change: (value: string) => void, first: boolean) => (
    <textarea lang={lang} autoFocus={first} rows={Math.min(6, Math.ceil(Math.max(value.length, 1) / 44))} className={field} aria-label={label} value={value} onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save(now); } }} />
  );
  const place = { left: Math.max(8, Math.min(x, window.innerWidth - WIDTH - 8)), top: Math.max(8, Math.min(y + 12, window.innerHeight - HEIGHT - 8)), width: WIDTH };

  return (
    <div {...dismiss} {...{ [CORRECTING]: '' }} aria-label={t('Correct a text')} className="fixed inset-0 z-[90]">
      <form onSubmit={submit} style={place} className="fixed max-h-[calc(100vh-1rem)] space-y-2.5 overflow-y-auto rounded-xl border border-emerald-500/40 bg-zinc-900 p-3 text-xs text-zinc-200 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 font-bold text-zinc-100"><Languages className="h-4 w-4 text-emerald-400" />{t('Correct a text')}</h2>
          <button type="button" onClick={onClose} aria-label={t('Close')} title={t('Close')} className="text-zinc-400 hover:text-zinc-100 cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
        {lang === ENGLISH.id ? <p>{t('The English texts are part of the program. Choose another language in Settings, then Alt, Shift and a click correct a text where it stands.')}</p>
          : !key ? <p>{t('This is not a text of the program. It is a name, or something that was read from a file.')}</p>
            : <>
              {keys.length > 1 ? (
                <label className="block text-zinc-400">{t('Which text')}
                  <select value={key} className={field} onChange={(e) => { setKey(e.target.value); setTyped(undefined); setError(''); }}>
                    {keys.map((one) => <option key={one} value={one}>{one.split('|').at(-1)}</option>)}
                  </select>
                </label>
              ) : <p lang="en" className="break-words text-zinc-400">{groups ? key.split('|')[1] : key}</p>}
              {groups ? groups.map(({ group, numbers }, i) => (
                <label key={group} className="flex items-start gap-2">
                  <span className="w-16 shrink-0 pt-1.5 text-zinc-500">{numbers.join(', ')}</span>
                  {box((now as Forms)[group] ?? '', t('Words for {numbers}', { numbers: numbers.join(', ') }), (value) => setTyped({ ...(now as Forms), [group]: value }), i === 0)}
                </label>
              )) : box(now as string, t('Better words'), setTyped, true)}
              {/\{\w+\}/.test(key) && <p className="text-[11px] text-zinc-500">{t('What stands in curly brackets is filled in by the program and has to stay.')}</p>}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {state && key in state.own && <button type="button" disabled={busy} className={button + ' mr-auto'} onClick={() => void save(null)}>{t('Back to the text of the program')}</button>}
                <button type="submit" disabled={busy || typed === undefined} className="rounded-md bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 cursor-pointer disabled:opacity-50">{t('Save')}</button>
              </div>
            </>}
        {error && <p role="alert" className="text-amber-200">{error}</p>}
      </form>
    </div>
  );
}
