import { AlertTriangle, ChevronDown, FilePenLine, Flag, Loader2, Save, Sparkles } from 'lucide-react';
import { MAP_AI_KEPT, MAP_AI_MODE_NAMES, MAP_AI_POLYGONS, type MapAiDetail } from '@shared/mapgen/api';
import type { AssembleReport } from '@shared/mapgen/assemble';
import { drawingChecked, movedStarts } from '@shared/mapgen/drawingCheck';
import type { PmsMapData } from '@shared/pmsParser';
import { MenuButton, MenuItem } from '../../components/Menu';
import { locale, t, tp, type TextKey } from '../../i18n';
import { checkSentences, mapAiLayoutNote, mapAiPictureUrl, mapAiWarnings } from '../mapAiClient';
import { botPathsWanted, useBotPathsWanted, type Drawn } from '../mapAiSession';
import { MapAiPreview } from './MapAiPreview';

/** One line under a drawn map; the flag count includes the yellow flag, which the report keeps apart from the team flags */
export function mapAiReportLine(report:AssembleReport,seed:number):string {
  return [t('seed_seed',{seed}),tp(report.polygons,'polygons_6'),tp(report.props,'objects_2'),
    tp(report.scenery,'pictures_2'),tp(report.starts,'start_points'),
    tp(report.flags+(report.yellowFlags||0),'flags_2')].join(' · ');
}

const LEVELS:[MapAiDetail,TextKey][]=[['low','low'],['normal','usual'],['high','high'],['hand','for_editing_by_hand']];
const byHand=()=>t('mostly_a_few_hundred_polygons');
/** The levels of polygon detail with how many polygons they give, for the choice before drawing. */
export const detailChoices=():[MapAiDetail,string][]=>[
  ['low',t('low_up_to_polygons',{n:MAP_AI_POLYGONS.low.toLocaleString(locale)})],
  ['normal',t('normal_up_to_polygons',{n:MAP_AI_POLYGONS.normal.toLocaleString(locale)})],
  ['high',t('high_up_to_polygons',{n:MAP_AI_POLYGONS.high.toLocaleString(locale)})],
  ['hand',t('for_editing_by_hand_a_few_hundred')],
];

/** Whether a map gets the paths for bots that were laid on it, when it is opened or saved. */
export function BotPathsChoice() {
  const wanted=useBotPathsWanted();
  return <label className="flex items-start gap-2">
    <input type="checkbox" className="mt-0.5 accent-emerald-500" checked={wanted} onChange={e=>botPathsWanted.set(e.target.checked)}/>
    <span>{t('paths_for_bots')}<span className="block text-[11px] leading-snug text-zinc-500">{t('so_that_bots_move_when_you_try_the_map')}</span></span>
  </label>;
}

export const drawingName=(d:Pick<Drawn,'request'|'seed'>)=>t(MAP_AI_MODE_NAMES[d.request.mode])+' · '+t('seed_seed',{seed:d.seed});
/** What became of a drawing. */
const markOf=(d:Drawn)=>d.savedAs?t('saved_as_name',{name:d.savedAs}):d.opened?t('opened_in_the_editor'):'';
export const pictureOf=(d:Drawn,pictures:Record<string,string>)=>pictures[d.id]??(d.kept&&d.picture?mapAiPictureUrl(d.id):undefined);

/** What stands under a finished drawing: the number of polygons, more like it, what is in it and what to look at. */
export function DrawingFacts({drawing:d,making,onDetail,onMore,moreTitle}:{
  drawing:Drawn;
  /** Its map is being made again. */
  making:boolean;
  onDetail:(detail:MapAiDetail)=>void;
  /** Missing while nothing can be drawn. */
  onMore?:(use:'plan'|'near')=>void; moreTitle?:string;
}) {
  const note=mapAiLayoutNote(d.request,d.layoutOf,d.layoutStars),mark=markOf(d);
  // A drawing that was asked to stay close to a map, or keeps the layout of one, is close to one on purpose.
  const warnings=d.report?mapAiWarnings(d.report,d.request.mode,d.request.like||d.layoutOf?undefined:d.nearest,d.detail):[];
  const light=d.report?.light,check=d.checked?.check,moved=check?.moved?.length;
  return <>
    {d.kept?<div className="flex flex-wrap items-center gap-1 text-[11px]">
      <span className="text-zinc-400">{t('polygons_4')}</span>
      <div role="group" aria-label={t('polygon_detail')} className="flex flex-wrap gap-0.5">
        {LEVELS.map(([level,name])=><button key={level} type="button" aria-pressed={d.detail===level} disabled={making}
          title={level==='hand'?byHand():t('up_to_polygons',{n:MAP_AI_POLYGONS[level].toLocaleString(locale)})}
          onClick={()=>{if(d.detail!==level)onDetail(level);}}
          className={'rounded px-1.5 py-0.5 disabled:opacity-60 '+(d.detail===level?'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40':'text-zinc-300 hover:bg-zinc-800')}>
          {t(name)}</button>)}
      </div>
      {onMore&&<MenuButton title={moreTitle??t('draw_more_maps_like_this_one')} className="ml-auto flex items-center gap-1 rounded border border-zinc-700 px-1.5 py-0.5 text-zinc-200 hover:bg-zinc-800"
        button={<><Sparkles size={11} className="text-cyan-300"/>{t('more_like_this')}<ChevronDown size={11}/></>}>
        <MenuItem title={t('the_plan_the_style_and_the_colours')} onSelect={()=>onMore('plan')}>{t('new_maps_on_the_same_plan')}</MenuItem>
        <MenuItem title={t('almost_this_map_with_a_few_things')} onSelect={()=>onMore('near')}>{t('only_small_changes')}</MenuItem>
      </MenuButton>}
    </div>:<p className="text-[11px] text-zinc-500">{t('this_drawing_is_not_kept_any_more_so')}</p>}
    <p className="font-mono text-[10px] leading-snug text-zinc-400">
      {d.report&&mapAiReportLine(d.report,d.seed)}
      {note&&<span className={'block '+(note.warn?'text-amber-200':'text-zinc-500')}>{note.text}</span>}
      {light!==undefined&&<span className="block text-zinc-500">{t('colours_made_lighter_because_the_ground',{n:Math.round(100*light-100)})}</span>}
      {!!check?.points&&<span className="block text-zinc-500">{tp(check.points,'paths_for_bots_with_points')}</span>}
      {!!moved&&<span className="block text-zinc-500">{tp(moved,'start_points_led_nowhere_and_stand')}</span>}
      {mark&&<span className="block text-emerald-300">{mark}</span>}
    </p>
    {check?.problems&&(check.problems.length?<ul className="space-y-0.5 text-[11px] leading-snug text-amber-200">
      {checkSentences(check).map(sentence=><li key={sentence} className="flex gap-1"><Flag size={12} className="mt-0.5 shrink-0"/>{sentence}</li>)}
    </ul>:<p className="flex gap-1 text-[11px] text-emerald-300"><Flag size={12} className="mt-0.5 shrink-0"/>{t('all_flags_can_be_reached')}</p>)}
    {!check&&d.kept&&!!d.report&&!making&&drawingChecked(d.request.mode)&&<p role="status" className="flex gap-1 text-[11px] text-zinc-500">
      <Loader2 size={12} className="mt-0.5 shrink-0 animate-spin"/>{t('looking_at_the_ways_to_the_flags')}</p>}
    {warnings.length>0&&<ul className="space-y-0.5 text-[11px] leading-snug text-amber-200">
      {warnings.map(w=><li key={w} className="flex gap-1"><AlertTriangle size={12} className="mt-0.5 shrink-0"/>{w}</li>)}
    </ul>}
  </>;
}

/** A finished drawing: its map and what is known of it. */
export function DrawingCard({map,label,picked,small,onPick,onPicture,...facts}:Parameters<typeof DrawingFacts>[0]&{
  map?:PmsMapData; label:string; picked:boolean; small:boolean;
  onPick:()=>void;
  onPicture:(url:string,finished:boolean)=>void;
}) {
  return <div className="min-w-0 space-y-1">
    <button type="button" aria-pressed={picked} aria-label={label} onClick={onPick}
      className={'relative block w-full overflow-hidden rounded-lg border-2 transition-colors '+(picked?'border-cyan-300 ring-2 ring-cyan-300/50':'border-zinc-700 hover:border-zinc-500')}>
      <div className={small?'aspect-[16/10]':'aspect-[16/9]'}>{map&&<MapAiPreview map={map} label={label} spawnpoints={movedStarts(map.spawnpoints,facts.drawing.checked?.check.moved)}
        places={facts.drawing.checked?.check.problems} onPicture={onPicture}/>}</div>
      {facts.making&&<span role="status" className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-zinc-950/85 px-1.5 py-0.5 text-[10px] text-cyan-100">
        <Loader2 size={11} className="animate-spin"/>{t('making_the_map')}</span>}
    </button>
    <DrawingFacts {...facts}/>
  </div>;
}

/** The drawings that are not shown large, newest first. */
export function EarlierDrawings({drawings,pictures,selected,onPick}:{drawings:Drawn[];pictures:Record<string,string>;selected?:string;onPick:(d:Drawn)=>void}) {
  return <div className="space-y-1">
    <p className="font-semibold text-zinc-300">{t('drawn_earlier')}
      <span className="ml-2 font-normal text-[11px] text-zinc-500">{t('the_last_drawings_stay_here_also_after',{n:MAP_AI_KEPT.drawings})}</span></p>
    <div role="group" aria-label={t('drawn_earlier')} className="flex gap-2 overflow-x-auto pb-1">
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
