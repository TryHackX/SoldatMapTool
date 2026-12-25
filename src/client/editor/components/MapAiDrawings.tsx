import { AlertTriangle, ChevronDown, FilePenLine, Loader2, Save, Sparkles } from 'lucide-react';
import { MAP_AI_KEPT, MAP_AI_MODE_NAMES, MAP_AI_POLYGONS, type MapAiDetail } from '@shared/mapgen/api';
import type { AssembleReport } from '@shared/mapgen/assemble';
import type { PmsMapData } from '@shared/pmsParser';
import { MenuButton, MenuItem } from '../../components/Menu';
import { locale, t, tp, tText } from '../../i18n';
import { mapAiLayoutNote, mapAiPictureUrl, mapAiWarnings } from '../mapAiClient';
import type { Drawn } from '../mapAiSession';
import { MapAiPreview } from './MapAiPreview';

/** One line under a drawn map; the flag count includes the yellow flag, which the report keeps apart from the team flags */
export function mapAiReportLine(report:AssembleReport,seed:number):string {
  return [t('Seed {seed}',{seed}),tp(report.polygons,'{n} polygon','{n} polygons'),tp(report.props,'{n} object','{n} objects'),
    tp(report.scenery,'{n} picture','{n} pictures'),tp(report.starts,'{n} start point','{n} start points'),
    tp(report.flags+(report.yellowFlags||0),'{n} flag','{n} flags')].join(' · ');
}

const LEVELS:[MapAiDetail,string][]=[['low','Low'],['normal','Usual'],['high','High'],['hand','For editing by hand']];
const byHand=()=>t('Mostly a few hundred polygons, with corners only where the outline turns: easy to move and paint in the editor');
/** The levels of polygon detail with how many polygons they give, for the choice before drawing. */
export const detailChoices=():[MapAiDetail,string][]=>[
  ['low',t('Low · up to {n} polygons',{n:MAP_AI_POLYGONS.low.toLocaleString(locale)})],
  ['normal',t('Normal · up to {n} polygons',{n:MAP_AI_POLYGONS.normal.toLocaleString(locale)})],
  ['high',t('High · up to {n} polygons',{n:MAP_AI_POLYGONS.high.toLocaleString(locale)})],
  ['hand',t('For editing by hand · a few hundred polygons')],
];

export const drawingName=(d:Drawn)=>tText(MAP_AI_MODE_NAMES[d.request.mode])+' · '+t('Seed {seed}',{seed:d.seed});
/** What became of a drawing. */
const markOf=(d:Drawn)=>d.savedAs?t('Saved as {name}',{name:d.savedAs}):d.opened?t('Opened in the editor'):'';
export const pictureOf=(d:Drawn,pictures:Record<string,string>)=>pictures[d.id]??(d.kept&&d.picture?mapAiPictureUrl(d.id):undefined);

/** A finished drawing: its map, what is in it, the number of polygons and more like it. */
export function DrawingCard({drawing:d,map,label,picked,small,making,onPick,onDetail,onMore,onPicture}:{
  drawing:Drawn; map?:PmsMapData; label:string; picked:boolean; small:boolean;
  /** Its map is being made again. */
  making:boolean;
  onPick:()=>void; onDetail:(detail:MapAiDetail)=>void;
  /** Missing while nothing can be drawn. */
  onMore?:(use:'plan'|'near')=>void;
  onPicture:(url:string,finished:boolean)=>void;
}) {
  const note=mapAiLayoutNote(d.request,d.layoutOf,d.layoutStars),mark=markOf(d);
  // A drawing that was asked to stay close to a map, or keeps the layout of one, is close to one on purpose.
  const warnings=d.report?mapAiWarnings(d.report,d.request.mode,d.request.like||d.layoutOf?undefined:d.nearest,d.detail):[];
  return <div className="min-w-0 space-y-1">
    <button type="button" aria-pressed={picked} aria-label={label} onClick={onPick}
      className={'relative block w-full overflow-hidden rounded-lg border-2 transition-colors '+(picked?'border-cyan-300 ring-2 ring-cyan-300/50':'border-zinc-700 hover:border-zinc-500')}>
      <div className={small?'aspect-[16/10]':'aspect-[16/9]'}>{map&&<MapAiPreview map={map} label={label} onPicture={onPicture}/>}</div>
      {making&&<span role="status" className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-zinc-950/85 px-1.5 py-0.5 text-[10px] text-cyan-100">
        <Loader2 size={11} className="animate-spin"/>{t('Making the map…')}</span>}
    </button>
    {d.kept?<div className="flex flex-wrap items-center gap-1 text-[11px]">
      <span className="text-zinc-400">{t('Polygons:')}</span>
      <div role="group" aria-label={t('Polygon detail')} className="flex flex-wrap gap-0.5">
        {LEVELS.map(([level,name])=><button key={level} type="button" aria-pressed={d.detail===level} disabled={making}
          title={level==='hand'?byHand():t('Up to {n} polygons',{n:MAP_AI_POLYGONS[level].toLocaleString(locale)})}
          onClick={()=>{if(d.detail!==level)onDetail(level);}}
          className={'rounded px-1.5 py-0.5 disabled:opacity-60 '+(d.detail===level?'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40':'text-zinc-300 hover:bg-zinc-800')}>
          {t(name)}</button>)}
      </div>
      {onMore&&<MenuButton title={t('Draw more maps like this one')} className="ml-auto flex items-center gap-1 rounded border border-zinc-700 px-1.5 py-0.5 text-zinc-200 hover:bg-zinc-800"
        button={<><Sparkles size={11} className="text-cyan-300"/>{t('More like this')}<ChevronDown size={11}/></>}>
        <MenuItem title={t('The plan, the style and the colours of this drawing. Every shape is drawn anew.')} onSelect={()=>onMore('plan')}>{t('New maps on the same plan')}</MenuItem>
        <MenuItem title={t('Almost this map, with a few things different')} onSelect={()=>onMore('near')}>{t('Only small changes')}</MenuItem>
      </MenuButton>}
    </div>:<p className="text-[11px] text-zinc-500">{t('This drawing is not kept any more, so its number of polygons cannot be changed.')}</p>}
    <p className="font-mono text-[10px] leading-snug text-zinc-400">
      {d.report&&mapAiReportLine(d.report,d.seed)}
      {note&&<span className={'block '+(note.warn?'text-amber-200':'text-zinc-500')}>{note.text}</span>}
      {mark&&<span className="block text-emerald-300">{mark}</span>}
    </p>
    {warnings.length>0&&<ul className="space-y-0.5 text-[11px] leading-snug text-amber-200">
      {warnings.map(w=><li key={w} className="flex gap-1"><AlertTriangle size={12} className="mt-0.5 shrink-0"/>{w}</li>)}
    </ul>}
  </div>;
}

/** The drawings that are not shown large, newest first. */
export function EarlierDrawings({drawings,pictures,selected,onPick}:{drawings:Drawn[];pictures:Record<string,string>;selected?:string;onPick:(d:Drawn)=>void}) {
  return <div className="space-y-1">
    <p className="font-semibold text-zinc-300">{t('Drawn earlier')}
      <span className="ml-2 font-normal text-[11px] text-zinc-500">{t('The last {n} drawings stay here, also after you close the program.',{n:MAP_AI_KEPT.drawings})}</span></p>
    <div role="group" aria-label={t('Drawn earlier')} className="flex gap-2 overflow-x-auto pb-1">
      {drawings.map(d=>{
        const mark=markOf(d),label=[drawingName(d),mark].filter(Boolean).join(' · '),picture=pictureOf(d,pictures);
        return <button key={d.id} type="button" aria-label={label} title={label} aria-pressed={d.id===selected} onClick={()=>onPick(d)}
          className={'relative flex h-[70px] w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border-2 bg-zinc-950 text-zinc-600 '+
            (d.id===selected?'border-cyan-300':'border-zinc-700 hover:border-zinc-500')}>
          {picture?<img src={picture} alt="" className="h-full w-full object-cover"/>:<Sparkles size={16}/>}
          {mark&&<span className="absolute right-0.5 top-0.5 rounded bg-zinc-950/85 p-0.5 text-emerald-300">{d.savedAs?<Save size={11}/>:<FilePenLine size={11}/>}</span>}
        </button>;
      })}
    </div>
  </div>;
}
