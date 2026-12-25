import { useState } from 'react';
import { STYLE_METRICS, type ClimbLibrarySnapshot, type StyleMetric, type StyleQuantiles } from '@shared/climbLibrary';
import { locale, t, type TextKey } from '../../i18n';

const metrics: Record<StyleMetric, TextKey> = {
  gap: 'horizontal_gap', rise: 'height_difference', landingWidth: 'landing_width', rebound: 'bounce_factor',
  exposedLength: 'measured_ledge_length_per_map', jetFuel: 'starting_jet_fuel',
};
const comparisons = { library: 'profile_and_whole_library', folds: 'map_families_to_compare_with_and_set', profile: 'active_profile_only' } as const satisfies Record<string, TextKey>;
type Comparison = keyof typeof comparisons;
const geometry = new Intl.NumberFormat(locale,{maximumFractionDigits:0});
const coefficient = new Intl.NumberFormat(locale,{maximumFractionDigits:2});

function numbers(values: StyleQuantiles | null | undefined, metric: StyleMetric) {
  const format = metric === 'rebound' ? coefficient : geometry;
  return values?.map(n => format.format(n)).join(' / ') ?? '—';
}

export function ClimbDistributionTable({snapshot}: {snapshot: ClimbLibrarySnapshot}) {
  const [choice,setChoice] = useState<Comparison | null>(null);
  const options: Comparison[] = [];
  if (snapshot.collection !== 'all') options.push('library');
  if (snapshot.referenceFamilies && snapshot.holdoutFamilies) options.push('folds');
  options.push('profile');
  const comparison = choice && options.includes(choice) ? choice : options[0];
  const split = comparison === 'folds';
  const first = split ? snapshot.reference : snapshot.measured;
  const second = split ? snapshot.holdout : comparison === 'library' ? snapshot.wholeLibrary : null;
  const sameValues = second && STYLE_METRICS.every(k => numbers(first[k],k) === numbers(second[k],k));
  const firstLabel = split ? t('map_families_to_compare_with') : t('profile_in_use');
  const secondLabel = split ? t('map_families_set_aside_for_the_test') : t('whole_library_same_set');
  return <details className="border-t border-zinc-800 pt-2">
    <summary className="cursor-pointer text-cyan-300">{t('measurements_of_the_profile_in_use')}</summary>
    <div className="mt-2 space-y-2">
      {options.length>1 && <label className="block">{t('show_measurements')}
        <select className="block w-full rounded border border-zinc-700 bg-zinc-950 p-1.5 text-zinc-200"
          value={comparison} onChange={e=>setChoice(e.target.value as Comparison)}>
          {options.map(k=><option key={k} value={k}>{t(comparisons[k])}</option>)}
        </select></label>}
      {split && <p>{t('measured_map_families_in_this_collection',{
        a:geometry.format(snapshot.referenceFamilies), b:geometry.format(snapshot.holdoutFamilies),
      })}</p>}
      {sameValues && <p>{t('the_values_shown_are_the_same_in_both')}</p>}
      <table className="w-full text-left tabular-nums"><caption className="pb-1 text-left">{t('low_10_middle_high_90')}</caption>
        <thead><tr><th scope="col">{t('measurement')}</th><th scope="col">{sameValues ? t('both_groups') : firstLabel}</th>
          {second && !sameValues && <th scope="col">{secondLabel}</th>}</tr></thead>
        <tbody>{STYLE_METRICS.map(key=><tr className="border-t border-zinc-800" key={key}>
          <th scope="row" className="pr-1 font-normal">{t(metrics[key])}{key!=='rebound' && key!=='jetFuel' && ' (u)'}</th>
          <td className="pr-1">{numbers(first[key],key)}</td>{second && !sameValues && <td>{numbers(second[key],key)}</td>}
        </tr>)}</tbody>
      </table>
      <p>{t('every_map_family_counts_once_measured', {
        n:geometry.format(snapshot.unknownAuthorFamilies),
      })}</p>
    </div>
  </details>;
}
