/** What the page about the training says of the models of the Map AI: the finished one that waits beside the installed
 * one, how a training went, and the extra lessons in single modes. */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  mapAiPairFile, MAP_AI_FEW_TESTED, MAP_AI_LESSON_MAPS, MAP_AI_MODE_NAMES, MAP_AI_MODES, MAP_AI_PAIRS, type LearningCurve, type MapAiCompared, type MapAiLesson, type MapAiMode,
  type MapAiModelInfo, type MapAiOther, type MapAiPair, type MapAiWaiting,
} from '@shared/mapgen/api';
import { LEARNING_ADVICE, learningTrend } from '@shared/mapgen/learning';
import { locale, t, tp } from '../i18n';
import { useModalDismiss } from '../utils/useModalDismiss';

const percent=(n:number,digits=0)=>n.toLocaleString(locale,{style:'percent',maximumFractionDigits:digits});
const day=(time:string)=>new Date(time).toLocaleString(locale,{dateStyle:'long',timeStyle:'short'});
const few=(maps:number)=>maps<MAP_AI_FEW_TESTED?' text-zinc-500':'';
const FewTested=()=><p className="text-zinc-400">{t('grey_rows_were_tested_on_fewer_than_maps',{n:MAP_AI_FEW_TESTED})}</p>;
const change=({installed,now}:{installed:number;now:number})=>{
  const part=(installed-now)/installed,much=percent(Math.abs(part));
  return Math.abs(part)<.005?t('the_same'):part>0?t('much_better',{much}):t('much_worse',{much});
};

/** A new Map AI beside the one before it, as a whole and for every mode. */
export function Compared({compared:{terrain,scenery,outlines,colours}}:{compared:MapAiCompared}) {
  const rows=MAP_AI_MODES.flatMap(mode=>{
    const row={name:t(MAP_AI_MODE_NAMES[mode]),terrain:terrain?.modes?.[mode],scenery:scenery?.modes?.[mode]};
    return row.terrain||row.scenery?[row]:[];
  });
  return <>
    {outlines&&<p>{t('collision_types_next_to_outlines',{now:percent(outlines.now,2),installed:percent(outlines.installed,2)})}</p>}
    {colours&&<p>{t('the_colours_are_off_by_now',{now:percent(colours.now,2),installed:percent(colours.installed,2)})}</p>}
    {(terrain||scenery)&&<>
      <table className="w-full text-right tabular-nums">
        <thead className="text-zinc-400"><tr><th className="text-left">{t('game_mode')}</th><th>{t('test_maps')}</th><th>{t('terrain')}</th><th>{t('scenery_2')}</th></tr></thead>
        <tbody>{[{name:t('all_modes'),terrain,scenery},...rows].map(row=>{
          const {maps}=(row.terrain??row.scenery)!;
          return <tr key={row.name} className={'border-t border-zinc-800'+few(maps)}>
            <td className="py-0.5 text-left">{row.name}</td><td>{maps.toLocaleString(locale)}</td>
            <td>{row.terrain?change(row.terrain):'–'}</td><td>{row.scenery?change(row.scenery):'–'}</td>
          </tr>;
        })}</tbody>
      </table>
      <FewTested/>
    </>}
  </>;
}

const unknownColour='#0891b2',knownColour='#d97706';
/** Both curves of one network and what they say about a longer training. */
function Learning({name,curve}:{name:string;curve?:LearningCurve}) {
  const [at,setAt]=useState<number>();
  const trend=learningTrend(curve);
  if(!curve||curve.length<2)return null;
  const width=320,height=90,values=curve.flatMap(([,unknown,known])=>[unknown,known]);
  const least=Math.min(...values),span=Math.max(...values)-least||1,first=curve[0][0],whole=curve.at(-1)![0]-first||1;
  const x=(seconds:number)=>4+(width-8)*(seconds-first)/whole,y=(loss:number)=>height-5-(height-10)*(loss-least)/span;
  const line=(which:1|2)=>curve.map(row=>x(row[0]).toFixed(1)+','+y(row[which]).toFixed(1)).join(' ');
  const [seconds,unknown,known]=curve[at??curve.length-1],loss=(n:number)=>n.toLocaleString(locale,{minimumFractionDigits:3,maximumFractionDigits:3});
  const advice=trend&&t(LEARNING_ADVICE[trend.verdict],{unknown:percent(trend.unknown,1),known:percent(trend.known,1)});
  return <figure className="space-y-1">
    <figcaption><strong>{name}</strong>{advice&&' · '+advice}</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={name+(advice?': '+advice:'')} className="block w-full max-w-md rounded bg-zinc-950"
      onPointerLeave={()=>setAt(undefined)} onPointerMove={e=>{
        const box=e.currentTarget.getBoundingClientRect(),here=first+whole*(e.clientX-box.left)/box.width;
        setAt(curve.reduce((best,row,i)=>Math.abs(row[0]-here)<Math.abs(curve[best][0]-here)?i:best,0));
      }}>
      {at!==undefined&&<line x1={x(seconds)} x2={x(seconds)} y1={0} y2={height} stroke="#52525b" strokeWidth={1}/>}
      <polyline points={line(1)} fill="none" stroke={unknownColour} strokeWidth={2} strokeLinejoin="round"/>
      <polyline points={line(2)} fill="none" stroke={knownColour} strokeWidth={2} strokeLinejoin="round"/>
    </svg>
    <p className="flex flex-wrap gap-x-3 tabular-nums text-zinc-400">
      <span>{t('after_min',{n:Math.round(seconds/60).toLocaleString(locale)})}</span>
      <span><i aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{background:unknownColour}}/>{t('new_maps_loss',{loss:loss(unknown)})}</span>
      <span><i aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{background:knownColour}}/>{t('maps_it_learns_from_loss',{loss:loss(known)})}</span>
    </p>
  </figure>;
}
/** How the two long networks got on. The lower a line, the better. */
export function LearningCurves({curves}:Pick<MapAiModelInfo,'curves'>) {
  if(!curves?.terrain?.length&&!curves?.scenery?.length)return null;
  return <details>
    <summary className="cursor-pointer text-cyan-300">{t('would_a_longer_training_help')}</summary>
    <div className="mt-1 space-y-2">
      <Learning name={t('terrain')} curve={curves.terrain}/>
      <Learning name={t('scenery_2')} curve={curves.scenery}/>
      <p className="text-zinc-400">{t('every_few_minutes_the_network_was_tested')}</p>
    </div>
  </details>;
}

/** The scores for every mode, with the number of maps behind them. */
export function TestedModes({tested}:Pick<MapAiModelInfo,'tested'>) {
  const rows=MAP_AI_MODES.flatMap(mode=>tested?.[mode]?[{mode,...tested[mode]}]:[]);
  if(!rows.length)return null;
  const loss=(n?:number)=>n===undefined?'–':n.toLocaleString(locale,{minimumFractionDigits:3,maximumFractionDigits:3});
  return <>
    <table className="w-full text-right tabular-nums">
      <thead className="text-zinc-400"><tr><th className="text-left">{t('game_mode')}</th><th>{t('test_maps')}</th><th>{t('terrain')}</th><th>{t('scenery_2')}</th></tr></thead>
      <tbody>{rows.map(({mode,maps,terrain,scenery})=><tr key={mode} className={'border-t border-zinc-800'+few(maps)}>
        <td className="py-0.5 text-left">{t(MAP_AI_MODE_NAMES[mode])}</td><td>{maps.toLocaleString(locale)}</td><td>{loss(terrain)}</td><td>{loss(scenery)}</td>
      </tr>)}</tbody>
    </table>
    <FewTested/>
  </>;
}

/** What the test says about one mode, or about all of them, in one line. */
function Measured({compared:{terrain,scenery},mode}:{compared:MapAiCompared;mode?:MapAiMode}) {
  const [ground,things]=[terrain,scenery].map(part=>mode?part?.modes?.[mode]:part),maps=(ground??things)?.maps;
  if(maps===undefined)return null;
  return <p className={'tabular-nums'+(mode?few(maps):'')}>
    {[ground&&t('terrain_change',{change:change(ground)}),things&&t('scenery_change',{change:change(things)})].filter(Boolean).join(', ')}
    {' · '+tp(maps,'measured_on_maps_neither_learned_from')}</p>;
}

const pairName=({mode,seed,layoutOf}:MapAiPair)=>t(MAP_AI_MODE_NAMES[mode])+' · '+t('seed_seed_2',{seed})+(layoutOf?' · '+t('layout_of_map',{map:layoutOf}):'');
function Picture({pair,side,of,className}:{pair:MapAiPair;side:'old'|'new';of:string;className:string}) {
  return <img loading="lazy" className={className} src={'/api/admin/generator/pair/'+mapAiPairFile(pair,side)+'?of='+encodeURIComponent(of)}
    alt={(side==='old'?t('installed_map_ai'):t('new_map_ai'))+' · '+pairName(pair)}/>;
}
/** One pair as large as the window, with the arrow keys to the next one. */
function LargePair({pairs,start,of,onClose}:{pairs:MapAiPair[];start:number;of:string;onClose:()=>void}) {
  const [at,setAt]=useState(start),backdrop=useModalDismiss(true,onClose),pair=pairs[at];
  const go=(step:number)=>setAt(now=>(now+step+pairs.length)%pairs.length);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      const step=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0;
      if(step){e.preventDefault();go(step);}
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[pairs.length]);
  const button='rounded p-1 hover:bg-zinc-700';
  return createPortal(<div {...backdrop} aria-label={t('the_same_map_from_both')} className="fixed inset-0 z-[160] flex flex-col bg-black/90 p-3 text-xs text-zinc-200">
    <header className="flex items-center gap-2 pb-2">
      <button type="button" className={button} aria-label={t('previous')} title={t('previous')} onClick={()=>go(-1)}><ChevronLeft size={18}/></button>
      <button type="button" className={button} aria-label={t('next')} title={t('next')} onClick={()=>go(1)}><ChevronRight size={18}/></button>
      <strong>{pairName(pair)}</strong><span className="tabular-nums text-zinc-400">{at+1} / {pairs.length}</span>
      <button type="button" className={button+' ml-auto'} aria-label={t('close')} title={t('close')} onClick={onClose}><X size={18}/></button>
    </header>
    <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">{(['old','new'] as const).map(side=><figure key={side} className="flex min-h-0 flex-col">
      <figcaption className="pb-1 text-center font-semibold">{side==='old'?t('installed_map_ai'):t('new_map_ai')}</figcaption>
      <Picture pair={pair} side={side} of={of} className="min-h-0 w-full flex-1 object-contain"/>
    </figure>)}</div>
  </div>,document.body);
}

/** A finished Map AI beside the installed one: the same maps from both, and the question which of the two stays. */
export function WaitingMapAi({waiting:{created,worse,compared,pairs,curves},disabled,blocked,install,decline}:{waiting:MapAiWaiting;disabled:boolean;
  /** Another training has to be finished or thrown away first. */
  blocked:boolean;install:()=>void;decline:()=>void}) {
  const modes=MAP_AI_MODES.filter(mode=>pairs.some(pair=>pair.mode===mode));
  const [chosen,choose]=useState(modes[0]),[large,setLarge]=useState<number>();
  const mode=modes.includes(chosen)?chosen:modes[0];
  return <section aria-label={t('new_map_ai')} className="space-y-2 rounded-md border border-cyan-600 p-2 text-cyan-50">
    <p><strong>{t('the_new_map_ai_of_time_is_ready',{time:day(created)})}</strong> {t('you_decide_which_one_draws_from_now')}</p>
    {worse.length>0&&<p role="alert" className="text-amber-200">{t('in_the_test_it_came_out_clearly_worse')}</p>}
    <Measured compared={compared}/>
    {pairs.length?<>
      <div className="flex flex-wrap gap-1">{modes.map(name=><button type="button" key={name} aria-pressed={name===mode} onClick={()=>choose(name)}
        className="rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 aria-pressed:border-cyan-500 aria-pressed:bg-cyan-950">{t(MAP_AI_MODE_NAMES[name])}</button>)}</div>
      <div className="text-zinc-300"><Measured compared={compared} mode={mode}/></div>
      <div className="grid grid-cols-2 gap-2 text-center font-semibold"><span>{t('installed_map_ai')}</span><span>{t('new_map_ai')}</span></div>
      {pairs.map((pair,i)=>pair.mode===mode&&<button type="button" key={pair.seed} onClick={()=>setLarge(i)} title={t('show_it_large')} aria-label={pairName(pair)}
        className="grid w-full grid-cols-2 items-center gap-2 rounded bg-zinc-950 p-1 hover:outline hover:outline-cyan-600">
        {(['old','new'] as const).map(side=><Picture key={side} pair={pair} side={side} of={created} className="max-h-80 w-full object-contain"/>)}
      </button>)}
      <p className="text-zinc-400">{t('both_drew_the_same_seeds_on_the_same')}</p>
    </>:<p className="text-amber-200">{t('there_are_no_drawings_of_both_to_compare')}</p>}
    <details><summary className="cursor-pointer text-cyan-300">{t('the_numbers_for_every_mode')}</summary><Compared compared={compared}/></details>
    <LearningCurves curves={curves}/>
    {blocked&&<p className="text-amber-200">{t('finish_or_discard_the_unfinished')}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled||blocked} onClick={install} className="rounded-md bg-cyan-700 px-3 py-2 font-semibold text-white hover:bg-cyan-600 disabled:opacity-50">{t('install_the_new_one')}</button>
      <button type="button" disabled={disabled||blocked} onClick={decline} className="rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50">{t('keep_the_old_one')}</button>
    </div>
    {large!==undefined&&<LargePair pairs={pairs} start={large} of={created} onClose={()=>setLarge(undefined)}/>}
  </section>;
}

/** The model that can take the place of the installed one. */
export function OtherMapAi({other:{created,newer},disabled,swap}:{other:MapAiOther;disabled:boolean;swap:()=>void}) {
  return <p className="flex flex-wrap items-center gap-2 text-zinc-300">
    {newer?t('you_kept_the_older_map_ai_the_newer_one',{time:day(created)}):t('the_map_ai_before_it_of_time_is_still',{time:day(created)})}
    <button type="button" disabled={disabled} onClick={swap} className="rounded-md border border-zinc-600 px-2 py-1 hover:bg-zinc-800 disabled:opacity-50">
      {newer?t('install_the_newer_one_after_all'):t('put_it_back')}</button>
  </p>;
}

/** What extra lessons brought, and the buttons to give them and to draw without them. */
function LessonRow({name,label,lesson,last,disabled,teach,drop}:{name:string;label:string;lesson?:MapAiLesson;last?:MapAiLesson;disabled:boolean;teach?:()=>void;drop:()=>void}) {
  const button='rounded-md border border-zinc-600 px-2 py-1 hover:bg-zinc-800 disabled:opacity-50',result=(of:MapAiLesson)=>change({installed:of.shared,now:of.now});
  return <tr className="border-t border-zinc-800">
    <td className="py-1">{name}</td>
    <td className={lesson?'text-emerald-300':'text-zinc-400'}>
      {lesson&&<span className="block">{t('taught_on_time_change',{time:day(lesson.at),change:result(lesson)})}</span>}
      {last&&<span className="block text-amber-200">{t('the_lessons_of_time_brought_too_little',{time:day(last.at),change:result(last)})}</span>}
    </td>
    <td className="space-x-1 py-1 text-right">
      {teach&&<button type="button" className={button} disabled={disabled} onClick={teach} aria-label={label}>{lesson||last?t('teach_again'):t('teach')}</button>}
      {lesson&&<button type="button" className={button} disabled={disabled} onClick={drop}>{t('draw_without_the_lessons')}</button>}
    </td>
  </tr>;
}

/** How many drawings he corrected a little, and the lesson that can be made of them once there are enough. */
export function Corrections({count,info:{lessons,tried},disabled,teach,drop}:{count?:number;info:MapAiModelInfo;disabled:boolean;teach:()=>void;drop:()=>void}) {
  const lesson=lessons?.corrections,last=tried?.corrections,enough=(count??0)>=MAP_AI_PAIRS;
  if(count===undefined&&!lesson)return null;
  return <div>
    {count!==undefined&&<p className="text-zinc-300" title={t('maps_the_map_ai_drew')}>
      {enough?tp(count,'corrections_maps_a_lesson_of_its_own_can'):
        tp(count,'corrections_maps_from_needed_on_a_lesson',{needed:MAP_AI_PAIRS})}</p>}
    {(enough||lesson)&&<details>
      <summary className="cursor-pointer text-cyan-300">{t('a_lesson_from_your_corrections')}</summary>
      <p className="mt-1 text-zinc-400">{t('for_20_minutes_the_installed_map_ai_2')}</p>
      <table className="mt-1 w-full"><tbody>
        <LessonRow name={t('your_corrections')} label={t('teach_your_corrections')} lesson={lesson} last={last} disabled={disabled} teach={enough?teach:undefined} drop={drop}/>
      </tbody></table>
    </details>}
  </div>;
}

/** Extra lessons of the installed map network, one row for every mode that has enough maps to judge them. */
export function Lessons({info:{modes,tested,lessons,tried},disabled,teach,drop}:{info:MapAiModelInfo;disabled:boolean;teach:(mode:MapAiMode)=>void;drop:(mode:MapAiMode)=>void}) {
  // A model from before the count of its test maps was kept: one map in twenty is a test map.
  const testMaps=(mode:MapAiMode)=>tested?.[mode]?.maps??Math.floor((modes[mode]?.maps??0)/19);
  const rows=MAP_AI_MODES.filter(mode=>testMaps(mode)>=MAP_AI_LESSON_MAPS||lessons?.[mode]);
  if(!rows.length)return null;
  return <details>
    <summary className="cursor-pointer text-cyan-300">{t('extra_lessons_in_one_mode')}</summary>
    <p className="mt-1 text-zinc-400">{t('for_20_minutes_the_installed_map_ai')}</p>
    <table className="mt-1 w-full">
      <tbody>{rows.map(mode=><LessonRow key={mode} name={t(MAP_AI_MODE_NAMES[mode])} label={t('teach_mode',{mode:t(MAP_AI_MODE_NAMES[mode])})} lesson={lessons?.[mode]} last={tried?.[mode]}
        disabled={disabled} teach={()=>teach(mode)} drop={()=>drop(mode)}/>)}</tbody>
    </table>
  </details>;
}
