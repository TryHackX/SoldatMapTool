import { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import type { AiCategorySummary } from '@shared/apiTypes';
import { MAP_WORKS, type MapWork } from '@shared/mapWork';
import { TRAINING_MODES } from '@shared/trainingLabels';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { aiCategoryName, WORK_NAMES } from '../utils/modeNames';
import { FilterCheck } from './FilterCheck';
import { SidebarRow } from './SidebarRow';

const ORDER = [...TRAINING_MODES, 'uncertain', 'unknown'] as string[];

/**
 * "AI" tab of the sidebar: library categories by the recognition model instead of file name prefixes.
 * A map with your own category from the training panel counts there; any other map counts under the
 * AI's mode when the AI is sure enough of it, else under "Uncertain". Below the list, always in sight, stands what the program did
 * with maps, to be asked together with a category.
 */
export function AiCategoryList({ selected, alone, onToggle, onSelectAll, works, onChangeWorks, minStars, refreshKey }: {
  selected: string[];
  /** Only one category filters the list */
  alone: boolean;
  onToggle: (id: string, multi: boolean) => void;
  onSelectAll: (id: string) => void;
  works: readonly MapWork[];
  onChangeWorks: (works: MapWork[]) => void;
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

  return <>
    <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
      {problem && <p className="px-1 text-[11px] text-rose-300">{problem}</p>}
      {summary && !summary.available && <p className="px-1 text-[11px] text-amber-300">{t('the_ai_has_not_analysed_the_library_yet')}</p>}
      {summary && minStars > 0 && <p className="px-1 text-[11px] text-zinc-500">{tp(summary.total, 'maps_rated_high_enough', { n: summary.total.toLocaleString(locale) })}</p>}
      {rows.map((c) => {
        const name = aiCategoryName(c.id);
        return <SidebarRow key={c.id} active={selected.includes(c.id)} alone={alone} name={name} count={c.count}
          title={c.id === 'uncertain' ? t('maps_without_your_category_whose_mode')
            : c.own ? `${name}: ${t('of_them_from_your_own_categories', { n: c.own.toLocaleString(locale) })}` : undefined}
          onToggle={(multi) => onToggle(c.id, multi)} onSelectAll={() => onSelectAll(c.id)}>
          <Bot className={'h-3.5 w-3.5 shrink-0 ' + (c.id === 'uncertain' || c.id === 'unknown' ? 'text-zinc-500' : 'text-cyan-300')}/>
          <span className="truncate">{name}</span>
        </SidebarRow>;
      })}
    </div>
    {summary && <div role="group" aria-label={t('changed_by_the_program')} className="mt-1.5 shrink-0 space-y-1 border-t border-zinc-800/80 px-1.5 pt-2">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">{t('changed_by_the_program')}</div>
      {MAP_WORKS.map((work) => {
        const [name, how] = WORK_NAMES[work];
        return <FilterCheck key={work} title={t(how)} checked={works.includes(work)}
          onChange={(on) => onChangeWorks(MAP_WORKS.filter((one) => (one === work ? on : works.includes(one))))}>
          <span className="min-w-0 flex-1 truncate">{t(name)}</span>
          <span className="font-mono text-[10px] text-zinc-400">{summary.works[work].toLocaleString(locale)}</span>
        </FilterCheck>;
      })}
    </div>}
  </>;
}
