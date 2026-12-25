import { useEffect, useState } from 'react';
import { Ban, Star, Tag } from 'lucide-react';
import { askOwnWord, countOwnWord, GIVEN, type Given, type OwnWordCounts, type OwnWordFilter } from '@shared/ownWord';
import { locale, t } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { ownWordParts } from '../utils/useLibraryFilters';

type Question = 'stars' | 'category';
const questions = () => [
  { of: 'stars' as const, name: t('my_stars'), with: t('given'), without: t('no_stars'), Icon: Star },
  { of: 'category' as const, name: t('my_category'), with: t('chosen'), without: t('no_category'), Icon: Tag },
];

interface Props {
  value?: OwnWordFilter;
  counts?: OwnWordCounts;
}
const answerOf = (value: OwnWordFilter | undefined, of: Question) => (value && value !== 'excluded' ? value[of] : undefined);
/** How many maps the list would show after this choice */
const numberOf = (counts: OwnWordCounts | undefined, filter?: OwnWordFilter) => (counts && filter ? countOwnWord(counts, filter).toLocaleString(locale) : '');

/** The two questions and the excluded maps as buttons, for a wide window */
export function OwnWordButtons({ value, counts, onAnswer, onExcluded }: Props & {
  onAnswer: (of: Question, given?: Given) => void;
  onExcluded: (on: boolean) => void;
}) {
  const box = 'flex items-center gap-0.5 rounded-lg border border-zinc-700 bg-zinc-950 p-0.5';
  const choice = (label: string, on: boolean, choose: () => void, number = '', title?: string) =>
    <button type="button" key={label} aria-pressed={on} title={title} onClick={choose}
      className="flex items-baseline gap-1.5 rounded-md px-2 py-1.5 font-medium text-zinc-300 hover:bg-zinc-800 aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-200">
      {label}{number && ' '}{number && <span className="text-[10px] font-normal tabular-nums text-zinc-500">{number}</span>}
    </button>;
  return <>
    {questions().map(({ of, name, Icon, ...labels }) => {
      const answer = answerOf(value, of);
      return <div key={of} role="group" aria-label={name} className={box}>
        <span className="flex items-center gap-1 px-1.5 text-zinc-400"><Icon size={13} aria-hidden/>{name}</span>
        {choice(t('every_map'), !answer && value !== 'excluded', () => onAnswer(of))}
        {GIVEN.map((given) => choice(labels[given], answer === given, () => onAnswer(of, given), numberOf(counts, askOwnWord(value, { [of]: given })), ownWordParts({ [of]: given })[0].label))}
      </div>;
    })}
    <div className={box}>{choice(t('excluded_maps'), value === 'excluded', () => onExcluded(value !== 'excluded'), numberOf(counts, 'excluded'))}</div>
  </>;
}

/** The same choices in the narrow sidebar of the library */
export function OwnWordFields({ value, onChange, refreshKey }: Props & { onChange: (value?: OwnWordFilter) => void; refreshKey: unknown }) {
  const [counts, setCounts] = useState<OwnWordCounts>();
  useEffect(() => {
    let live = true;
    postJob<OwnWordCounts>('/api/library/training/own-words', {}).then((found) => { if (live) setCounts(found); }).catch(() => { /* The filter works without its numbers. */ });
    return () => { live = false; };
  }, [refreshKey]);
  const counted = (label: string, number: string) => (number ? `${label} · ${number}` : label);
  return <>
    {questions().map(({ of, name, Icon, ...labels }) => {
      const answer = answerOf(value, of);
      return <label key={of} className="flex items-center gap-2 text-xs text-zinc-300">
        <Icon className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
        <span className="shrink-0">{name}</span>
        <select aria-label={name} value={answer ?? ''} onChange={(e) => onChange(askOwnWord(value, { [of]: GIVEN.find((given) => given === e.target.value) }))}
          className={`min-w-0 flex-1 rounded border bg-zinc-950 px-1.5 py-0.5 text-zinc-200 focus:outline-none focus:border-emerald-500/60 ${answer ? 'border-emerald-500/40' : 'border-zinc-800'}`}>
          <option value="">{t('every_map')}</option>
          {GIVEN.map((given) => <option key={given} value={given}>{counted(labels[given], numberOf(counts, askOwnWord(value, { [of]: given })))}</option>)}
        </select>
      </label>;
    })}
    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer hover:text-zinc-100" title={t('excluded_maps_are_only_here_not_among')}>
      <Ban className="h-3.5 w-3.5 shrink-0 text-red-400" />
      <input type="checkbox" checked={value === 'excluded'} onChange={(e) => onChange(e.target.checked ? 'excluded' : undefined)} className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-0" />
      {t('excluded_maps')} <span className="font-mono text-[10px] text-zinc-500">{numberOf(counts, 'excluded')}</span>
    </label>
  </>;
}
