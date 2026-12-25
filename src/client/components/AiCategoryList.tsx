import { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import type { AiCategorySummary } from '@shared/apiTypes';
import { TRAINING_MODES } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { aiCategoryName } from '../utils/modeNames';
import { SidebarRow } from './SidebarRow';

const ORDER = [...TRAINING_MODES, 'uncertain', 'unknown'] as string[];

/**
 * "AI" tab of the sidebar: library categories by the recognition model instead of file name prefixes.
 * A map with your own category from the training panel counts there; any other map counts under the
 * AI's mode when the AI is sure enough of it, else under "Uncertain".
 */
export function AiCategoryList({ selected, alone, onToggle, onSelectAll, minStars, refreshKey }: {
  selected: string[];
  /** Only one category filters the list */
  alone: boolean;
  onToggle: (id: string, multi: boolean) => void;
  onSelectAll: (id: string) => void;
  minStars: number;
  /** Changes when the library was rescanned */
  refreshKey: unknown;
}) {
  const [summary, setSummary] = useState<AiCategorySummary | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    jobRequest<AiCategorySummary>(`/api/library/ai-categories?minStars=${minStars}`, { signal: controller.signal })
      .then((data) => {
        setSummary(data);
        setProblem('');
      })
      .catch((e) => { if (!controller.signal.aborted) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => controller.abort();
  }, [minStars, refreshKey]);

  const rows = (summary?.categories ?? [])
    .filter((c) => c.count > 0 || selected.includes(c.id))
    .concat(selected.filter((id) => !summary?.categories.some((c) => c.id === id)).map((id) => ({ id, count: 0, own: 0 })))
    .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

  return <div className="space-y-0.5">
    {problem && <p className="px-1 text-[11px] text-rose-300">{problem}</p>}
    {summary && !summary.available && <p className="px-1 text-[11px] text-amber-300">{t('The AI has not analysed the library yet. Train the recognition first, under Settings → AI training.')}</p>}
    {summary && minStars > 0 && <p className="px-1 text-[11px] text-zinc-500">{tp(summary.total, '{n} map rated high enough', '{n} maps rated high enough', { n: summary.total.toLocaleString(locale) })}</p>}
    {rows.map((c) => {
      const name = aiCategoryName(c.id);
      return <SidebarRow key={c.id} active={selected.includes(c.id)} alone={alone} name={name} count={c.count}
        title={c.id === 'uncertain' ? t('Maps without your category whose mode the AI is not sure about')
          : c.own ? `${name}: ${t('{n} of them from your own categories', { n: c.own.toLocaleString(locale) })}` : undefined}
        onToggle={(multi) => onToggle(c.id, multi)} onSelectAll={() => onSelectAll(c.id)}>
        <Bot className={'h-3.5 w-3.5 shrink-0 ' + (c.id === 'uncertain' || c.id === 'unknown' ? 'text-zinc-500' : 'text-cyan-300')}/>
        <span className="truncate">{name}</span>
      </SidebarRow>;
    })}
  </div>;
}
