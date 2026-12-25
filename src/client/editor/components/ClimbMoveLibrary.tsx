import {useEffect,useRef,useState} from 'react';
import {CLIMB_MOVES,type ClimbMove,type DrillAttempt} from '../climbMoveDrills';
import {startJob} from '../workerJob';
import {drawTunnelPreview} from './drawTunnelPreview';
import {locale,t,type TextKey} from '../../i18n';
import {SOLDIER_COLLISION} from '@shared/soldatConstants';

interface DrillView {
  attempts:DrillAttempt[]; total:number; url:string; draft:Parameters<typeof drawTunnelPreview>[1];
}
const format=new Intl.NumberFormat(locale,{maximumFractionDigits:2});
function range(numbers:number[]) {
  const a=format.format(Math.min(...numbers)), b=format.format(Math.max(...numbers));
  return a===b ? a : a+'–'+b;
}

function MovePreview({move}:{move:ClimbMove}) {
  const [result,setResult]=useState<DrillView|null>(null), [error,setError]=useState(false);
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    let job:Worker|undefined, url:string|undefined;
    try {
      job=startJob<Omit<DrillView,'url'>&{bytes:Uint8Array<ArrayBuffer>}>(new Worker(new URL('../climbMoveDrills.worker.ts',import.meta.url),{type:'module'}),move,(data,worker)=>{
        url=URL.createObjectURL(new Blob([data.bytes],{type:'application/octet-stream'}));
        setResult({...data,url}); worker.terminate();
      },()=>setError(true));
    } catch {setError(true);}
    return ()=>{job?.terminate();if(url) URL.revokeObjectURL(url);};
  },[move]);
  useEffect(()=>{
    if (!canvas.current || !result) return;
    const best=result.attempts[0];
    const trial=best ? {reached:true,progress:1,ticks:best.ticks,trace:best.trace} : null;
    // Include the arc above the platforms in the camera bounds.
    const points=[...result.draft.polygons.flatMap(p=>p.vertices),...(best?.trace ?? [])];
    drawTunnelPreview(canvas.current,{...result.draft,centerline:points},false,trial,undefined,6);
  },[result]);
  if (!result) return <p role="status">{t(error?'the_movement_of_the_soldier_could_not':'trying_the_moves')}</p>;
  const {attempts}=result;
  const landing=CLIMB_MOVES[move].pads.at(-1)!;
  const speedUnit=t('u_tick');
  return <>
    <canvas ref={canvas} width={600} height={220} className="block w-full rounded" aria-label={t('training_platforms_and_pilot_trajectory')}/>
    <p role="status">{t('passed_total_pilot_runs_reached_the_flag',{passed:attempts.length,total:result.total})}</p>
    {!!attempts.length && <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-xs tabular-nums">
      {([
        ['run_up_used',range(attempts.map(a=>a.runup))+' u'],
        [move==='spring'?'speed_after_rebound':'takeoff_speed',range(attempts.map(a=>a.launchSpeed))+' '+speedUnit],
        ['usable_landing_zone_x',range([landing.left+SOLDIER_COLLISION.halfWidth,landing.right-SOLDIER_COLLISION.halfWidth])+' u'],
        ['landing_position_x',range(attempts.map(a=>a.landingX))+' u'],
        ['horizontal_landing_speed',range(attempts.map(a=>a.arrivalSpeed))+' '+speedUnit],
        ['time_to_flag',range(attempts.map(a=>a.ticks/60))+' s'],
      ] as [TextKey,string][]).map(([label,value])=><div className="contents" key={label}><dt className="text-zinc-400">{t(label)}</dt><dd>{value}</dd></div>)}
    </dl>}
    <p className="text-[11px] text-zinc-400">{t('the_ranges_show_with_which_key_presses')}</p>
    <a className="inline-block rounded border border-zinc-700 px-2 py-1 hover:border-cyan-700"
      href={result.url} download={'ctf_kz_drill_'+move+'.pms'}>{t('download_training_pms')}</a>
  </>;
}

export function ClimbMoveLibrary() {
  const [open,setOpen]=useState(false), [move,setMove]=useState<ClimbMove>('jump');
  return <details className="rounded-md border border-zinc-700 bg-zinc-950/60 px-2.5 py-2 text-xs text-zinc-200"
    onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold text-cyan-200">{t('moves_for_climbs')}</summary>
    {open && <div className="mt-2 space-y-2">
      <select aria-label={t('training_move')} value={move} onChange={e=>setMove(e.target.value as ClimbMove)}
        className="w-full rounded border border-zinc-700 bg-zinc-950 p-1.5">
        {(Object.keys(CLIMB_MOVES) as ClimbMove[]).map(key=><option value={key} key={key}>{t(CLIMB_MOVES[key].label)}</option>)}
      </select>
      <MovePreview key={move} move={move}/>
    </div>}
  </details>;
}

