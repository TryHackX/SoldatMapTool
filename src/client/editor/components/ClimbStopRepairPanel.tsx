import {useMemo} from 'react';
import {TriangleAlert,Wrench} from 'lucide-react';
import {locale,t,type TextKey} from '../../i18n';
import type {TunnelSectionChange} from '@shared/tunnelProject';
import {locateStalledSection,polygonInTheWay,REPAIR_TITLES,type RepairReport} from '../climbStopRepair';
import type {useStopRepairs} from '../useStopRepairs';

const number=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
const button='rounded-md border border-amber-700/80 px-2 py-1.5 text-amber-200 hover:bg-amber-950 disabled:opacity-50';
const failure={
  manual:'terrain_changed_by_hand',clearance:'too_little_clearance',neighbour:'would_cut_into_another_passage',
  unchanged:'same_geometry',invalid:'faulty_shapes',
} as const satisfies Record<string,TextKey>;

interface Props {
  repairs:ReturnType<typeof useStopRepairs>;
  /** The change that is previewed on the map. */
  previewed?:TunnelSectionChange;
  onPreview:(candidate:RepairReport)=>void;
  onShowPolygon:(index:number)=>void;
}

export function ClimbStopRepairPanel({repairs,previewed,onPreview,onShowPolygon}:Props) {
  const {run,reports,phase,start,cancel}=repairs;
  const diagnosis=run && locateStalledSection(run.project,run.trial);
  const obstacle=useMemo(()=>run && polygonInTheWay(run),[run?.map,run?.project,run?.trial]);
  if(!diagnosis) return null;
  if(obstacle!==undefined) return <section aria-label={t('something_of_the_map_stands_in_the_way')} className="mt-2 space-y-2 rounded-md border border-amber-900 bg-amber-950/20 p-2.5 text-xs">
    <p className="flex items-start gap-1.5 text-amber-200"><TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden="true"/>
      {t('something_of_the_map_stands_in_the_way_2')}</p>
    <button className={button} type="button" onClick={()=>onShowPolygon(obstacle)}>{t('show_it')}</button>
  </section>;
  const {knot,rise,span,spring}=diagnosis;
  return <section aria-label={t('repair_a_stalled_jump')} className="mt-2 space-y-2 rounded-md border border-amber-900 bg-amber-950/20 p-2.5 text-xs">
    <h3 className="flex items-center gap-1.5 font-semibold text-amber-200"><Wrench size={13}/>{t('repair_a_stalled_jump')}</h3>
    <p>{t('section_k_horizontal_span_span_u_rise',{k:knot,span,rise})}
      {spring && ' · '+t('bouncy_ground')}</p>
    {phase==='idle' ? <button className={button} type="button" onClick={start}>{t('test_targeted_repairs_from_start')}</button> :
      <div className="space-y-2">
        <p role="status" className="text-zinc-400">{t(phase==='working'?'checking_repairs_from_spawn':phase==='error'?'the_movement_of_the_soldier_could_not':'full_runs_finished')}</p>
        {reports.map(r=><div key={r.kind} className="flex items-center justify-between gap-1 border-t border-zinc-700/70 pt-1">
          <div><span className="font-medium">{t(REPAIR_TITLES[r.kind])}</span>
            <p className={'text-[11px] '+(r.trial?.reached?'text-emerald-300':'text-zinc-400')}>
              {r.trial ? r.trial.reached ? t('flag_in_s',{n:number.format(r.trial.ticks/60)}) :
                t('stopped_at_pct_of_route',{pct:Math.round(r.trial.progress*100)}) : r.rejected && t(failure[r.rejected])}
            </p></div>
          {r.trial && <button type="button" className={button} disabled={r.change===previewed} onClick={()=>onPreview(r)}>{t('preview_2')}</button>}
        </div>)}
        <button type="button" className="text-zinc-400 underline" onClick={phase==='working' ? cancel : start}>{t(phase==='working'?'cancel':'run_again')}</button>
      </div>}
  </section>;
}

