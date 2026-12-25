import {useMemo} from 'react';
import {TriangleAlert,Wrench} from 'lucide-react';
import {locale,t} from '../../i18n';
import type {TunnelSectionChange} from '@shared/tunnelProject';
import {locateStalledSection,polygonInTheWay,REPAIR_TITLES,type RepairReport} from '../climbStopRepair';
import type {useStopRepairs} from '../useStopRepairs';

const number=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
const button='rounded-md border border-amber-700/80 px-2 py-1.5 text-amber-200 hover:bg-amber-950 disabled:opacity-50';
const failure={
  manual:'Terrain changed by hand',clearance:'Too little clearance',neighbour:'Would cut into another passage',
  unchanged:'Same geometry',invalid:'Faulty shapes',
};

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
  if(obstacle!==undefined) return <section aria-label={t('Something of the map stands in the way here')} className="mt-2 space-y-2 rounded-md border border-amber-900 bg-amber-950/20 p-2.5 text-xs">
    <p className="flex items-start gap-1.5 text-amber-200"><TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden="true"/>
      {t('Something of the map stands in the way here. Move or delete it, or lead the tunnel around it.')}</p>
    <button className={button} type="button" onClick={()=>onShowPolygon(obstacle)}>{t('Show it')}</button>
  </section>;
  const {knot,rise,span,spring}=diagnosis;
  return <section aria-label={t('Repair a stalled jump')} className="mt-2 space-y-2 rounded-md border border-amber-900 bg-amber-950/20 p-2.5 text-xs">
    <h3 className="flex items-center gap-1.5 font-semibold text-amber-200"><Wrench size={13}/>{t('Repair a stalled jump')}</h3>
    <p>{t('Section {k} · horizontal span {span} u · rise {rise} u',{k:knot,span,rise})}
      {spring && ' · '+t('Bouncy ground')}</p>
    {phase==='idle' ? <button className={button} type="button" onClick={start}>{t('Test targeted repairs from start')}</button> :
      <div className="space-y-2">
        <p role="status" className="text-zinc-400">{t(phase==='working'?'Checking repairs from spawn…':phase==='error'?'The movement of the soldier could not be tried.':'Full runs finished.')}</p>
        {reports.map(r=><div key={r.kind} className="flex items-center justify-between gap-1 border-t border-zinc-700/70 pt-1">
          <div><span className="font-medium">{t(REPAIR_TITLES[r.kind])}</span>
            <p className={'text-[11px] '+(r.trial?.reached?'text-emerald-300':'text-zinc-400')}>
              {r.trial ? r.trial.reached ? t('Flag in {n} s',{n:number.format(r.trial.ticks/60)}) :
                t('Stopped at {pct}% of route',{pct:Math.round(r.trial.progress*100)}) : r.rejected && t(failure[r.rejected])}
            </p></div>
          {r.trial && <button type="button" className={button} disabled={r.change===previewed} onClick={()=>onPreview(r)}>{t('Preview')}</button>}
        </div>)}
        <button type="button" className="text-zinc-400 underline" onClick={phase==='working' ? cancel : start}>{t(phase==='working'?'Cancel':'Run again')}</button>
      </div>}
  </section>;
}

