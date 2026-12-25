/** What the page about the training says of the models of the Map AI: the finished one that waits beside the installed
 * one, how a training went, and the extra lessons in single modes. */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  mapAiPairFile, MAP_AI_FEW_TESTED, MAP_AI_LESSON_MAPS, MAP_AI_MODE_NAMES, MAP_AI_MODES, type LearningCurve, type MapAiCompared, type MapAiMode,
  type MapAiModelInfo, type MapAiOther, type MapAiPair, type MapAiWaiting,
} from '@shared/mapgen/api';
import { LEARNING_ADVICE, learningTrend } from '@shared/mapgen/learning';
import { locale, t, tp } from '../i18n';
import { useModalDismiss } from '../utils/useModalDismiss';

const percent=(n:number,digits=0)=>n.toLocaleString(locale,{style:'percent',maximumFractionDigits:digits});
const day=(time:string)=>new Date(time).toLocaleString(locale,{dateStyle:'long',timeStyle:'short'});
const few=(maps:number)=>maps<MAP_AI_FEW_TESTED?' text-zinc-500':'';
const FewTested=()=><p className="text-zinc-400">{t('Grey rows were tested on fewer than {n} maps, so their numbers say little.',{n:MAP_AI_FEW_TESTED})}</p>;
const change=({installed,now}:{installed:number;now:number})=>{
  const part=(installed-now)/installed,much=percent(Math.abs(part));
  return Math.abs(part)<.005?t('the same'):part>0?t('{much} better',{much}):t('{much} worse',{much});
};

/** A new Map AI beside the one before it, as a whole and for every mode. */
export function Compared({compared:{terrain,scenery,outlines,colours}}:{compared:MapAiCompared}) {
  const rows=MAP_AI_MODES.flatMap(mode=>{
    const row={name:t(MAP_AI_MODE_NAMES[mode]),terrain:terrain?.modes?.[mode],scenery:scenery?.modes?.[mode]};
    return row.terrain||row.scenery?[row]:[];
  });
  return <>
    {outlines&&<p>{t('Collision types next to outlines are right on {now} of the pixels, with the earlier Map AI on {installed}.',{now:percent(outlines.now,2),installed:percent(outlines.installed,2)})}</p>}
    {colours&&<p>{t('The colours are off by {now}, with the earlier Map AI by {installed}.',{now:percent(colours.now,2),installed:percent(colours.installed,2)})}</p>}
    {(terrain||scenery)&&<>
      <table className="w-full text-right tabular-nums">
        <thead className="text-zinc-400"><tr><th className="text-left">{t('Game mode')}</th><th>{t('Test maps')}</th><th>{t('Terrain')}</th><th>{t('Scenery')}</th></tr></thead>
        <tbody>{[{name:t('All modes'),terrain,scenery},...rows].map(row=>{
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
      <span>{t('After {n} min',{n:Math.round(seconds/60).toLocaleString(locale)})}</span>
      <span><i aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{background:unknownColour}}/>{t('new maps {loss}',{loss:loss(unknown)})}</span>
      <span><i aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{background:knownColour}}/>{t('maps it learns from {loss}',{loss:loss(known)})}</span>
    </p>
  </figure>;
}
/** How the two long networks got on. The lower a line, the better. */
export function LearningCurves({curves}:Pick<MapAiModelInfo,'curves'>) {
  if(!curves?.terrain?.length&&!curves?.scenery?.length)return null;
  return <details>
    <summary className="cursor-pointer text-cyan-300">{t('Would a longer training help?')}</summary>
    <div className="mt-1 space-y-2">
      <Learning name={t('Terrain')} curve={curves.terrain}/>
      <Learning name={t('Scenery')} curve={curves.scenery}/>
      <p className="text-zinc-400">{t('Every few minutes the network was tested on maps it never learned from and, in the same way, on as many it learns from. The lower the line, the better.')}</p>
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
      <thead className="text-zinc-400"><tr><th className="text-left">{t('Game mode')}</th><th>{t('Test maps')}</th><th>{t('Terrain')}</th><th>{t('Scenery')}</th></tr></thead>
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
    {[ground&&t('Terrain {change}',{change:change(ground)}),things&&t('scenery {change}',{change:change(things)})].filter(Boolean).join(', ')}
    {' · '+tp(maps,'measured on {n} map neither learned from','measured on {n} maps neither learned from')}</p>;
}

const pairName=({mode,seed,layoutOf}:MapAiPair)=>t(MAP_AI_MODE_NAMES[mode])+' · '+t('seed {seed}',{seed})+(layoutOf?' · '+t('layout of {map}',{map:layoutOf}):'');
function Picture({pair,side,of,className}:{pair:MapAiPair;side:'old'|'new';of:string;className:string}) {
  return <img loading="lazy" className={className} src={'/api/admin/generator/pair/'+mapAiPairFile(pair,side)+'?of='+encodeURIComponent(of)}
    alt={(side==='old'?t('Installed Map AI'):t('New Map AI'))+' · '+pairName(pair)}/>;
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
  return createPortal(<div {...backdrop} aria-label={t('The same map from both')} className="fixed inset-0 z-[160] flex flex-col bg-black/90 p-3 text-xs text-zinc-200">
    <header className="flex items-center gap-2 pb-2">
      <button type="button" className={button} aria-label={t('Previous')} title={t('Previous')} onClick={()=>go(-1)}><ChevronLeft size={18}/></button>
      <button type="button" className={button} aria-label={t('Next')} title={t('Next')} onClick={()=>go(1)}><ChevronRight size={18}/></button>
      <strong>{pairName(pair)}</strong><span className="tabular-nums text-zinc-400">{at+1} / {pairs.length}</span>
      <button type="button" className={button+' ml-auto'} aria-label={t('Close')} title={t('Close')} onClick={onClose}><X size={18}/></button>
    </header>
    <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">{(['old','new'] as const).map(side=><figure key={side} className="flex min-h-0 flex-col">
      <figcaption className="pb-1 text-center font-semibold">{side==='old'?t('Installed Map AI'):t('New Map AI')}</figcaption>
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
  return <section aria-label={t('New Map AI')} className="space-y-2 rounded-md border border-cyan-600 p-2 text-cyan-50">
    <p><strong>{t('The new Map AI of {time} is ready.',{time:day(created)})}</strong> {t('You decide which one draws from now on. The other one stays beside it, so you can change your mind.')}</p>
    {worse.length>0&&<p role="alert" className="text-amber-200">{t('In the test it came out clearly worse than the installed one.')}</p>}
    <Measured compared={compared}/>
    {pairs.length?<>
      <div className="flex flex-wrap gap-1">{modes.map(name=><button type="button" key={name} aria-pressed={name===mode} onClick={()=>choose(name)}
        className="rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 aria-pressed:border-cyan-500 aria-pressed:bg-cyan-950">{t(MAP_AI_MODE_NAMES[name])}</button>)}</div>
      <div className="text-zinc-300"><Measured compared={compared} mode={mode}/></div>
      <div className="grid grid-cols-2 gap-2 text-center font-semibold"><span>{t('Installed Map AI')}</span><span>{t('New Map AI')}</span></div>
      {pairs.map((pair,i)=>pair.mode===mode&&<button type="button" key={pair.seed} onClick={()=>setLarge(i)} title={t('Show it large')} aria-label={pairName(pair)}
        className="grid w-full grid-cols-2 items-center gap-2 rounded bg-zinc-950 p-1 hover:outline hover:outline-cyan-600">
        {(['old','new'] as const).map(side=><Picture key={side} pair={pair} side={side} of={created} className="max-h-80 w-full object-contain"/>)}
      </button>)}
      <p className="text-zinc-400">{t('Both drew the same seeds on the same layout maps. The dots are starts, flags and kits.')}</p>
    </>:<p className="text-amber-200">{t('There are no drawings of both to compare this time. The log of the training says why.')}</p>}
    <details><summary className="cursor-pointer text-cyan-300">{t('The numbers for every mode')}</summary><Compared compared={compared}/></details>
    <LearningCurves curves={curves}/>
    {blocked&&<p className="text-amber-200">{t('Finish or discard the unfinished training first.')}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled||blocked} onClick={install} className="rounded-md bg-cyan-700 px-3 py-2 font-semibold text-white hover:bg-cyan-600 disabled:opacity-50">{t('Install the new one')}</button>
      <button type="button" disabled={disabled||blocked} onClick={decline} className="rounded-md border border-zinc-600 px-3 py-2 hover:bg-zinc-800 disabled:opacity-50">{t('Keep the old one')}</button>
    </div>
    {large!==undefined&&<LargePair pairs={pairs} start={large} of={created} onClose={()=>setLarge(undefined)}/>}
  </section>;
}

/** The model that can take the place of the installed one. */
export function OtherMapAi({other:{created,newer},disabled,swap}:{other:MapAiOther;disabled:boolean;swap:()=>void}) {
  return <p className="flex flex-wrap items-center gap-2 text-zinc-300">
    {newer?t('You kept the older Map AI. The newer one of {time} is still there.',{time:day(created)}):t('The Map AI before it, of {time}, is still there.',{time:day(created)})}
    <button type="button" disabled={disabled} onClick={swap} className="rounded-md border border-zinc-600 px-2 py-1 hover:bg-zinc-800 disabled:opacity-50">
      {newer?t('Install the newer one after all'):t('Put it back')}</button>
  </p>;
}

/** Extra lessons of the installed map network, one row for every mode that has enough maps to judge them. */
export function Lessons({info:{modes,tested,lessons,tried},disabled,teach,drop}:{info:MapAiModelInfo;disabled:boolean;teach:(mode:MapAiMode)=>void;drop:(mode:MapAiMode)=>void}) {
  // A model from before the count of its test maps was kept: one map in twenty is a test map.
  const testMaps=(mode:MapAiMode)=>tested?.[mode]?.maps??Math.floor((modes[mode]?.maps??0)/19);
  const rows=MAP_AI_MODES.filter(mode=>testMaps(mode)>=MAP_AI_LESSON_MAPS||lessons?.[mode]);
  if(!rows.length)return null;
  const button='rounded-md border border-zinc-600 px-2 py-1 hover:bg-zinc-800 disabled:opacity-50';
  return <details>
    <summary className="cursor-pointer text-cyan-300">{t('Extra lessons in one mode')}</summary>
    <p className="mt-1 text-zinc-400">{t('For 20 minutes the installed Map AI learns above all from maps of one mode. Reading the maps before that takes about as long again. The lessons stay only when it then does at least 2% better on maps of that mode it never learned from. The other modes stay as they are. The next training of the whole Map AI ends the lessons.')}</p>
    <table className="mt-1 w-full">
      <tbody>{rows.map(mode=>{
        const lesson=lessons?.[mode],last=tried?.[mode],result=(of:NonNullable<typeof lesson>)=>change({installed:of.shared,now:of.now});
        return <tr key={mode} className="border-t border-zinc-800">
          <td className="py-1">{t(MAP_AI_MODE_NAMES[mode])}</td>
          <td className={lesson?'text-emerald-300':'text-zinc-400'}>
            {lesson&&<span className="block">{t('taught on {time}: {change}',{time:day(lesson.at),change:result(lesson)})}</span>}
            {last&&<span className="block text-amber-200">{t('The lessons of {time} brought too little: {change}.',{time:day(last.at),change:result(last)})}</span>}
          </td>
          <td className="space-x-1 py-1 text-right">
            <button type="button" className={button} disabled={disabled} onClick={()=>teach(mode)} aria-label={t('Teach {mode}',{mode:t(MAP_AI_MODE_NAMES[mode])})}>{lesson||last?t('Teach again'):t('Teach')}</button>
            {lesson&&<button type="button" className={button} disabled={disabled} onClick={()=>drop(mode)}>{t('Draw without the lessons')}</button>}
          </td>
        </tr>;
      })}</tbody>
    </table>
  </details>;
}
