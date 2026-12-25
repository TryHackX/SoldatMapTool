import { useState } from 'react';
import { ChevronRight, LayoutGrid, Minus, Star, X, ZoomIn } from 'lucide-react';
import {
  LOW_TRAINING_CONFIDENCE, MODE_NAMES, TRAINING_MODES, type TrainingCategory, type TrainingEdit,
  type MapReviewQueue, type TrainingMap, type TrainingRef,
} from '@shared/trainingLabels';
import { locale,t } from '../i18n';
import { useMapThumbnail } from '../utils/useMapThumbnail';
import { QualityBadge } from './QualityBadge';
import { StarPicker, starNumber } from './StarPicker';

export const field = 'min-w-0 max-w-full rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-zinc-100';
export const button = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 hover:bg-zinc-700 disabled:opacity-40';
export const primary = 'inline-flex items-center justify-center gap-1 rounded-md bg-cyan-300 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-cyan-200 disabled:opacity-40';
export { StarPicker, starNumber, starValues } from './StarPicker';
export const halfStarValues = [0.5,1,1.5,2,2.5,3,3.5,4,4.5,5];
export const formatStars = (n:number) => starNumber(n)+' ★';
export const modeOptions = TRAINING_MODES.map(mode => <option key={mode} value={mode}>{t(MODE_NAMES[mode])}</option>);
export const name = (category: TrainingCategory) => category.builtIn ? t(MODE_NAMES[category.mode]) : category.name + ' · ' + t(MODE_NAMES[category.mode]);
const score = (n:number) => n.toLocaleString(locale,{style:'percent',maximumFractionDigits:1});
export function Thumbnail({map,open}: {map: TrainingMap;open:()=>void}) {
  const {url,failed} = useMapThumbnail(map.id, map.crc32, map.hasThumbnail);
  const prompt=t('enlarge_name_without_leaving_the_list',{name:map.baseName});
  return <button type="button" className="group relative flex h-16 w-28 shrink-0 cursor-zoom-in items-center justify-center overflow-hidden rounded border border-zinc-700 bg-zinc-950 text-[10px] text-zinc-500 hover:border-cyan-300 focus-visible:outline-cyan-300 sm:w-36"
    title={prompt} aria-label={prompt} aria-haspopup="dialog" onClick={open}>
    {url ? <img alt="" className="h-full w-full object-contain" src={url}/> : failed ? t('no_preview') : '…'}
    <ZoomIn aria-hidden="true" size={18} className="absolute bottom-0.5 right-0.5 rounded bg-black/70 p-0.5 text-zinc-200 group-hover:text-cyan-200"/>
  </button>;
}

/** What the AI sees in a map to which the owner gave another category */
function SeenByAi({map,own}:{map:TrainingMap;own?:TrainingCategory}) {
  return map.ai&&own&&own.mode!=='exclude'&&own.mode!==map.ai.mode?<span className="text-[11px] font-normal text-amber-300">{t('the_ai_sees_mode',{mode:t(MODE_NAMES[map.ai.mode]),n:score(map.ai.confidence)})}</span>:null;
}

/** The user category that matches the AI's suggested mode, as the Confirm button would save it */
export function suggestedCategory(map: TrainingMap, categories: TrainingCategory[]) {
  const ai = map.ai;
  return ai ? categories.find(c => c.id === ai.categoryId && c.mode === ai.mode) ?? categories.find(c => c.builtIn && c.mode === ai.mode) : undefined;
}

export function TrainingChoice({map,categories,assign}: {
  map: TrainingMap;
  categories: TrainingCategory[];
  assign: (categoryId: number) => void;
}) {
  const [editing,setEditing] = useState(false);
  const [chosen,setChosen] = useState(map.categoryId);
  const manual = categories.find(c => c.id === map.categoryId);
  const rscs=map.rscsCandidate&&categories.find(c=>c.builtIn&&c.mode==='rscs');
  const candidate=map.candidate&&categories.find(c=>c.builtIn&&c.mode===map.candidate);
  const ai = map.ai;
  const suggested = suggestedCategory(map, categories);
  const prompt = t('training_category_for_name',{name:map.baseName});
  const choosing=editing||!manual&&!suggested;
  const quick=[rscs,candidate].map(c=>c&&suggested?.mode!==c.mode&&<button type="button" key={c.id}
    className="rounded border border-amber-300/30 px-1.5 py-1 text-amber-200 hover:bg-amber-400/10"
    title={t('assign_category_to_map',{category:name(c),map:map.baseName})}
    onClick={()=>assign(c.id)}>{name(c).split(' · ')[0]}{ai?.alternative?.mode===c.mode&&' · '+Math.floor(ai.alternative.confidence*100)+'%'}</button>);
  const options = <>
    <option value="0">{t('automatic')}</option>
    {categories.map(c => <option key={c.id} value={c.id}>{name(c)}</option>)}
  </>;
  return <div className="grid min-w-0 flex-1 basis-56 grid-cols-1 gap-1 md:max-w-[350px] md:basis-64">
    {ai && suggested && !manual && <div className="flex items-center gap-1.5 text-[11px]">
      <strong className="truncate text-cyan-200" title={name(suggested)}>AI · {name(suggested)}</strong>
      <span className={ai.confidence < LOW_TRAINING_CONFIDENCE ? 'text-amber-300' : 'text-emerald-300'}>
        {Math.floor(ai.confidence * 100)}%
      </span>
      <span className="truncate text-zinc-400">{ai.originalMode ? t('before_feedback_mode',{mode:t(MODE_NAMES[ai.originalMode])}) :
        ai.examples ? t('similar_confirmations',{n:ai.examples.toLocaleString(locale)}) : t('first_model')}</span>
    </div>}
    {manual && <span className="text-[11px] text-zinc-400">{t('your_category')} <SeenByAi map={map} own={manual}/></span>}
    {choosing ? <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <select aria-label={prompt} data-category-edit={editing||chosen!==map.categoryId||undefined} autoFocus={editing} className={field+' flex-1'} value={chosen}
        onChange={e => setChosen(Number(e.target.value))}>{options}</select>
      <button type="button" className={primary} disabled={chosen===map.categoryId} onClick={() => assign(chosen)}>
        {t('save_category')}
      </button>
      {editing ? <button type="button" aria-label={t('cancel')} className="p-1 text-zinc-400 hover:text-white"
        onClick={() => {setEditing(false);setChosen(map.categoryId);}}><X size={15}/></button> : quick}
    </div> : manual ? <div className="flex min-w-0 items-center gap-2">
      <span className={'truncate font-semibold '+(manual.mode==='exclude'?'text-rose-200':'text-emerald-300')} title={prompt}>
        {manual.mode==='exclude'&&manual.builtIn?t('excluded_from_training'):name(manual)}
      </span>
      <button type="button" className="text-zinc-300 underline" onClick={() => setEditing(true)}>{t('change_category')}</button>
    </div> : suggested && <div className="flex flex-wrap items-center gap-1">
      <button type="button" className="rounded border border-cyan-400/30 bg-cyan-400/10 px-2 py-1 font-medium text-cyan-200 hover:bg-cyan-400/20"
        title={t('assign_category_to_map',{category:name(suggested),map:map.baseName})}
        onClick={() => assign(suggested.id)}>{t('confirm_suggestion')}</button>
      <button type="button" className="rounded px-2 py-1 text-zinc-200 hover:bg-zinc-700"
        onClick={() => setEditing(true)}>{t('correct_suggestion')}</button>
      {quick}
    </div>}
  </div>;
}

export type Save = (edit:TrainingEdit)=>void;

/** Why no training uses a map that looks like any other, and the way out. */
export function BarredCopy({map,save}:{map:TrainingRef&Pick<TrainingMap,'barred'|'excludedBefore'>;save:Save}) {
  if(!map.barred)return null;
  return <p className="basis-full text-rose-200">{t(map.excludedBefore?'excluded_because_you_excluded':'excluded_because_an_identical_map_is')}
    <button type="button" className="ml-2 underline hover:text-white" title={t('training_then_uses_this_map_and_all')}
      onClick={()=>save({kind:'assign',target:[map],lift:true})}>{t('lift_the_exclusion')}</button>
  </p>;
}

export function ExcludedCopy({map,categories,save,keep}:{map:TrainingMap;categories:TrainingCategory[];save:Save;keep:(map:TrainingMap)=>void}) {
  const exclude=categories.find(c=>c.builtIn&&c.mode==='exclude');
  if(!map.excludedCopy||!exclude)return null;
  const {name:other}=map.excludedCopy;
  return <p className="basis-full text-amber-200">{other?t('a_copy_of_name_which_you_excluded',{name:other})
    :t('a_copy_of_a_map_you_excluded_trainings')}
    <button type="button" className="ml-2 underline hover:text-white" onClick={()=>save({kind:'assign',target:[map],categoryId:exclude.id})}>{t('exclude_it_too')}</button>
    <button type="button" className="ml-3 underline hover:text-white" title={t('trainings_go_on_learning')} onClick={()=>keep(map)}>{t('keep_it')}</button>
  </p>;
}

export function MapReviewCard({queue,open,restore,categories,stars=false,sheet}:{
  queue:MapReviewQueue;open:()=>void;restore:()=>void;categories:TrainingCategory[];stars?:boolean;
  /** Shows the maps of the queue as pictures */
  sheet?:()=>void;
}){
  const {next,deferred}=queue;
  const ai=next?.ai;
  const category=next&&categories.find(c=>c.id===next.categoryId);
  return <div className={'flex min-w-0 flex-wrap items-center gap-2 rounded-lg border p-2 '+
    (stars?'border-amber-300/20 bg-amber-300/5':'border-cyan-300/20 bg-cyan-300/5')}>
    {next&&<div className="hidden sm:block [&>button]:h-14 [&>button]:w-24"><Thumbnail map={next} open={open}/></div>}
    <div className="min-w-0 flex-1 basis-36">
      <p className={'mb-0.5 flex items-center gap-1 text-[11px] font-medium '+(stars?'text-amber-200':'text-cyan-200')}>
        {stars?<Star size={12}/>:null}
        {t(stars?'unrated_in_results':'ai_is_unsure',{n:queue.available.toLocaleString(locale)})}
      </p>
      {next?<><p className="truncate text-sm font-semibold text-zinc-100" title={next.baseName}>{next.baseName}</p>
        <p className="truncate text-[11px] text-zinc-300">{stars?<>{category&&name(category)}{category&&next.quality?' · ':''}<QualityBadge hint={next.quality} rated={false}/></>:ai?.alternative&&
          <>{t(MODE_NAMES[ai.mode])} {score(ai.confidence)} · {t(MODE_NAMES[ai.alternative.mode])} {score(ai.alternative.confidence)}</>}
        </p></>:<p className="text-zinc-300">{t(stars?'no_maps_left_to_rate_here':'no_uncertain_maps_left_to_review')}</p>}
      {deferred>0&&<button type="button" className="text-[11px] text-zinc-300 underline" onClick={restore}>
        {t('restore_skipped_maps',{n:deferred.toLocaleString(locale)})}
      </button>}
    </div>
    {next&&sheet&&<button type="button" className={button+' border-amber-300/40 text-amber-200 hover:bg-amber-400/10'} onClick={sheet} aria-label={t('unrated_maps_as_a_sheet_of_pictures')} title={t('unrated_maps_as_a_sheet_of_pictures')}><LayoutGrid size={15}/></button>}
    {next&&<button type="button" className={stars?button+' border-amber-300/40 text-amber-200 hover:bg-amber-400/10':primary} onClick={open}>
      {t(stars?'rate_these_maps':'identify_mode')}<ChevronRight size={15}/>
    </button>}
  </div>;
}

/** What Enter and Shift+Enter give a map without a category of the owner: the AI's mode and its second guess */
export function aiChoices(map:TrainingMap,categories:TrainingCategory[]){
  const {ai}=map,second=ai?.alternative;
  if(!ai||categories.some(c=>c.id===map.categoryId))return [];
  const other=second&&categories.find(c=>c.builtIn&&c.mode===second.mode);
  return [{category:suggestedCategory(map,categories),confidence:ai.confidence,shift:false},{category:other,confidence:second?.confidence??0,shift:true}]
    .filter((choice):choice is {category:TrainingCategory;confidence:number;shift:boolean}=>!!choice.category);
}
/** How many categories have a button of their own, those of the AI not counted */
const OFTEN=7;

/** One click gives a map its category: the AI's guesses first, then the categories the owner uses most, the rest in a list. */
export function CategoryButtons({map,categories,assign}:{
  map:TrainingMap;categories:TrainingCategory[];assign:(categoryId:number)=>void;
}) {
  const [chosen,setChosen]=useState('');
  const own=categories.find(c=>c.id===map.categoryId),choices=aiChoices(map,categories);
  const rest=categories.filter(c=>c.mode!=='exclude'&&!choices.some(choice=>choice.category.id===c.id));
  // What the file name points to belongs to them
  const lead=(c:TrainingCategory)=>c.builtIn&&(c.mode===map.candidate||!!map.rscsCandidate&&c.mode==='rscs')||c===own;
  const often=[...rest].sort((a,b)=>Number(lead(b))-Number(lead(a))||b.count-a.count).slice(0,OFTEN).sort((a,b)=>b.count-a.count);
  return <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5">
    <strong className={'font-medium '+(own?.mode==='exclude'?'text-rose-200':'text-zinc-200')}>
      {own?.mode==='exclude'?t('excluded_from_training'):own?t('your_category'):t('which_mode_fits_this_map')}</strong>
    <SeenByAi map={map} own={own}/>
    {choices.map(({category,confidence,shift})=>{
      const keys=shift?'⇧ Enter':'Enter';
      return <button key={category.id} type="button" onClick={()=>assign(category.id)} aria-keyshortcuts={shift?'Shift+Enter':'Enter'}
        title={t('assign_category_to_map',{category:name(category),map:map.baseName})+' ('+keys+')'}
        className={'inline-flex min-h-8 items-center justify-center gap-2 rounded-md border px-2.5 py-1 font-semibold '+
          (shift?'border-cyan-400/30 text-cyan-200 hover:bg-cyan-400/10':'border-cyan-400/50 bg-cyan-400/15 text-cyan-100 hover:bg-cyan-400/25')}>
        {name(category)} <span className={'font-normal tabular-nums '+(confidence<LOW_TRAINING_CONFIDENCE?'text-amber-300':'text-emerald-300')}>{score(confidence)}</span>
        <kbd className="hidden rounded border border-cyan-400/30 px-1 text-[11px] font-normal sm:inline">{keys}</kbd>
      </button>;
    })}
    {often.map(c=><button type="button" key={c.id} aria-pressed={c===own} onClick={()=>{if(c!==own)assign(c.id);}} title={t('assign_category_to_map',{category:name(c),map:map.baseName})}
      className={button+' min-h-8 py-1 aria-pressed:border-emerald-400/60 aria-pressed:bg-emerald-400/15 aria-pressed:text-emerald-200'}>{name(c)}</button>)}
    <select className={field} aria-label={t('different_category')} value={chosen} onChange={event=>setChosen(event.target.value)}>
      <option value="">{t('more_categories')}</option>
      {own&&<option value="0">{t('no_category_of_yours')}</option>}
      {rest.filter(c=>!often.includes(c)).map(c=><option key={c.id} value={c.id}>{name(c)}</option>)}
    </select>
    {chosen!==''&&<button type="button" className={primary} onClick={()=>assign(Number(chosen))}>{t('save_category')}</button>}
  </div>;
}

export function rateMap(map:TrainingMap,rating:number,save:Save,confirm?:TrainingCategory){
  const category=rating>0?confirm:undefined;
  if(map.rating!==rating||category)save({kind:'assign',target:[map],rating,...(category?{categoryId:category.id}:{})});
}

export function SourceRating({map,save,large=false,confirm}:{map:TrainingMap;save:Save;large?:boolean;
  /** Category saved together with the rating (quick confirmation of the AI's mode) */
  confirm?:TrainingCategory}) {
  return <div className={large?'flex flex-wrap items-center gap-x-2':'grid justify-items-center'}>
    {/* Wide enough for the arrow that joins the number later: the stars stay under the pointer */}
    {map.quality&&<span className={'min-w-44 '+(large?'text-right':'text-center')}><QualityBadge hint={map.quality} rated={!!map.rating}/></span>}
    <div className="flex items-center">
    <StarPicker value={map.rating} size={large?24:16} label={t('rating_of_name',{name:map.baseName})}
      onPick={n=>rateMap(map,n,save,confirm)}/>
    <button type="button" disabled={!map.rating} className="p-1 text-zinc-400 hover:text-white disabled:opacity-20"
      title={t('clear_the_rating')} aria-label={t('clear_the_rating')} onClick={() => rateMap(map,0,save,confirm)}>
      <Minus size={large?18:14}/>
    </button>
    </div>
  </div>;
}
