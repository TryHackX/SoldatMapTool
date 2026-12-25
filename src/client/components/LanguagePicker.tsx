import { useEffect, useState } from 'react';
import { Languages } from 'lucide-react';
import type { LanguageInfo } from '@shared/i18n';
import { lang, setLanguage, t } from '../i18n';

/** Language of the interface. The heading is bilingual, so it is easy to find whatever language is chosen. */
export function LanguagePicker({ disabled, beforeChange = change => change() }: {
  disabled?: boolean;
  /** The page loads again in the new language: the window may ask first */
  beforeChange?: (change: () => void) => void;
}) {
  const [languages, setLanguages] = useState<Array<Pick<LanguageInfo, 'id' | 'name'>>>([{ id: 'en', name: 'English' }, { id: 'pl', name: 'Polski' }]);
  useEffect(() => {
    fetch('/api/languages').then(response => response.json()).then(data => { if (data.languages?.length) setLanguages(data.languages); }).catch(() => {});
  }, []);
  return (
    <div>
      <p className="flex items-center gap-1.5 font-semibold text-zinc-200 mb-1.5">
        <Languages className="w-4 h-4 text-emerald-400" />
        Language / Język
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {languages.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            disabled={disabled}
            aria-pressed={lang === id}
            onClick={() => { if (id !== lang) beforeChange(() => setLanguage(id)); }}
            className={`px-3 py-1.5 rounded-md border font-medium cursor-pointer disabled:opacity-50 ${
              lang === id
                ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-200'
                : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-600'
            }`}
          >
            {name}
          </button>
        ))}
        <a href="/admin#languages" target="_blank" rel="noopener" className="text-cyan-300 hover:underline">{t('Add a language or correct texts')} ↗</a>
      </div>
      <p className="mt-1 text-[11px] text-zinc-500">{t('Changing the language loads the page again.')}</p>
    </div>
  );
}
