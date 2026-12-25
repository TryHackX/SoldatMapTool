import {useEffect,useRef,useState} from 'react';
import {FileUp,Play,Save,Trash2} from 'lucide-react';
import type {RatingListOptions,RatingListPlan} from '@shared/ratingList';
import type {SavedListInfo,SavedRatingList} from '@shared/savedRatingLists';
import type {TrainingCategory,TrainingEdit} from '@shared/trainingLabels';
import {locale,t} from '../i18n';
import {button,field,name,primary,StarPicker,starNumber} from './TrainingMapReview';

type Options=RatingListOptions & {list:string};
type Preview=RatingListPlan & {revision:number;selection:string};
const limit=2_000_000;

function storageError(error:unknown){
  switch(error instanceof Error?error.message:''){
    case 'conflict':return t('this_list_changed_elsewhere_reload');
    case 'duplicate':return t('a_list_with_this_name_already_exists');
    case 'invalid':return t('check_the_list_name_and_map_names');
    default:return t('could_not_access_saved_lists_your_text');
  }
}

function ListSummary({report,category,rating,overwrite,overwriteCategory}:{
  report:RatingListPlan;category?:string;rating?:number;overwrite:boolean;overwriteCategory:boolean;
}){
  const {eligible,total,unrated,duplicates,excluded,stale,invalid}=report;
  const groups=[
    [t(overwriteCategory?'earlier_categories_to_replace':'earlier_categories_protected'),report.conflicts],
    [t('missing_names'),report.missing],[t('ambiguous_names'),report.ambiguous],[t('matched_maps'),report.matched],
  ] as const;
  return <div aria-live="polite" className="grid min-w-0 gap-2 rounded-lg border border-zinc-700 bg-zinc-950/60 p-3">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <strong className={eligible?'text-emerald-200':'text-amber-200'}>{t('matched_of_total',{n:eligible,total})}</strong>
      <span>{t('unrated')} · {unrated}</span>
      <span>{t('rated_maps')} · {eligible-unrated}</span>
    </div>
    {!!(duplicates||excluded||stale||invalid)&&<p className="text-zinc-400">
      {t('duplicates_d_excluded_e_changed_files_c',{d:duplicates,e:excluded,c:stale,i:invalid})}
    </p>}
    {!!eligible&&(category||rating)&&<div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-zinc-800 pt-2">
      {category&&<span className="break-all">{t('category_changes_category',{category,n:report.categoryChanges})}</span>}
      {rating&&<span>{t('rating_changes_stars',{stars:starNumber(rating),n:report.ratingChanges})}</span>}
      {!!report.same&&<span className="text-zinc-400">{t('already_rated_the_same',{n:report.same})}</span>}
      {!!report.existing&&<span className={overwrite?'text-amber-200':'text-zinc-400'}>
        {t(overwrite?'earlier_ratings_to_replace':'earlier_ratings_protected',{n:report.existing})}
      </span>}
    </div>}
    {groups.map(([label,names])=>names.length>0&&<details key={label}>
      <summary className={'cursor-pointer '+(names===report.conflicts&&overwriteCategory?'text-amber-200':'text-cyan-200')}>
        {label} · {names.length}
      </summary>
      <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-all text-zinc-300">{names.join('\n')}</pre>
    </details>)}
  </div>;
}

/** What closing the list editor may do: never during a save, and only after a confirmation when the text differs
 * from what was loaded or saved (named or not), since the draft lives only in this editor. */
export function leaveListEditor(busy:boolean,changed:boolean):'block'|'ask'|'leave'{
  return busy?'block':changed?'ask':'leave';
}
export type ListEditorGuard={current:((leave:()=>void)=>void)|undefined};

export function TrainingRatingList({revision,disabled,inspect,categories,initialList,apply,save,close,
  saved=[],current,loadSaved,saveNamed,deleteSaved,resume,guard}:{
  revision:number;disabled:boolean;inspect:(input:Options)=>Promise<Preview>;
  categories:TrainingCategory[];initialList:string;apply:(list:string,edit?:TrainingEdit,saved?:SavedListInfo)=>void;
  saved:SavedListInfo[];current?:SavedListInfo;loadSaved:(id:string)=>Promise<SavedRatingList>;
  saveNamed:(name:string,list:string,current?:SavedListInfo)=>Promise<SavedRatingList>;
  deleteSaved:(item:SavedListInfo)=>Promise<void>;
  resume:(item:SavedRatingList)=>void;
  save:(edit:TrainingEdit)=>void;close:()=>void;
  /** Filled by the editor: the window routes Escape, the backdrop, its X and the list button through it. */
  guard?:ListEditorGuard;
}){
  const form=useRef<HTMLFieldSetElement>(null);
  const [list,setList]=useState(initialList);
  const [listName,setListName]=useState(current?.name??'');
  // Keep the exact loaded version for optimistic writes. Picking another item in
  // the menu must never retarget an edit or silently replace the pasted text.
  const [base,setBase]=useState({info:current,text:initialList});
  const [selectedId,setSelectedId]=useState(current?.id);
  const [discard,setDiscard]=useState<'resume'|'edit'|'close'>();
  const [deleting,setDeleting]=useState<SavedListInfo>();
  const leaveTo=useRef<()=>void>(undefined);
  const [notice,setNotice]=useState('');
  const [shared,setShared]=useState(false);
  const [rating,setRating]=useState(5);
  const [overwrite,setOverwrite]=useState(false);
  const [categoryId,setCategoryId]=useState<number>();
  const [overwriteCategory,setOverwriteCategory]=useState(false);
  const [report,setReport]=useState<Preview>();
  const [busy,setBusy]=useState<'check'|'file'|'save'|'resume'|'edit'|'delete'>();
  const [error,setError]=useState('');
  const choicesSaved=base.info&&!saved.some(item=>item.id===base.info?.id)?[base.info,...saved]:saved;
  const selected=choicesSaved.find(item=>item.id===selectedId)??choicesSaved[0];
  const title=listName.trim();
  const dirty=base.info?title!==base.info.name||list!==base.text:!!title;
  const invalid=!list.trim()||list.length>limit;
  const assignable=categories.filter(c=>c.mode!=='exclude');
  const category=assignable.find(c=>c.id===categoryId);
  const categoryName=category&&(category.builtIn?name(category):category.name);
  const choices={...(shared?{rating}:{}),...(category?{categoryId:category.id}:{})};
  const target={list,overwrite:shared&&overwrite,overwriteCategory:!!category&&overwriteCategory};
  const clearNotice=()=>{setNotice('');setError('');setDiscard(undefined);setDeleting(undefined);};
  const reset=()=>{setReport(undefined);clearNotice();};
  function requestLeave(leave:()=>void){
    const decision=leaveListEditor(!!busy,dirty||list!==base.text);
    if(decision==='leave')leave();
    else if(decision==='ask'){leaveTo.current=leave;setDiscard('close');}
  }
  const latestLeave=useRef(requestLeave);
  latestLeave.current=requestLeave;
  useEffect(()=>{
    if(!guard)return;
    guard.current=leave=>latestLeave.current(leave);
    return ()=>{guard.current=undefined;};
  },[guard]);
  function setSavedItem(item:SavedRatingList){
    const {list:text,...info}=item;
    if(text!==list)setReport(undefined);
    setList(text);setListName(info.name);setSelectedId(info.id);
    setBase({info,text});
  }
  async function persist(original?:SavedListInfo){
    if(invalid||!title||busy||disabled)return;
    clearNotice();setBusy('save');
    try {
      const item=await saveNamed(title,list,original);
      setSavedItem(item);
      setNotice(t('list_saved_name',{name:item.name}));
    } catch(e){setError(storageError(e));}
    finally {setBusy(undefined);}
  }
  async function remove(item:SavedListInfo){
    if(busy||disabled)return;
    clearNotice();setBusy('delete');
    try {
      await deleteSaved(item);
      // The text of the list stays here, and can be saved under a name again
      if(item.id===base.info?.id){setBase({info:undefined,text:list});setListName('');}
      setSelectedId(undefined);
      setNotice(t('list_deleted_name',{name:item.name}));
    } catch(e){setError(storageError(e));}
    finally {setBusy(undefined);}
  }
  async function openSaved(action:'resume'|'edit',confirmed=false){
    if(!selected||busy||disabled)return;
    if((dirty||list!==base.text)&&!confirmed){setDiscard(action);return;}
    clearNotice();setBusy(action);
    try {
      const item=await loadSaved(selected.id);
      if(!form.current)return;
      if(action==='resume'){resume(item);return;}
      setSavedItem(item);
      setReport(undefined);setShared(false);setOverwrite(false);
      setCategoryId(undefined);setOverwriteCategory(false);
    } catch(e){setError(storageError(e));}
    finally {setBusy(undefined);}
  }
  async function load(file:File){
    reset();setBusy('file');
    try {
      if(file.size>limit*4)throw Error();
      const text=await file.text();
      if(text.length>limit||text.includes('\0'))throw Error();
      setList(text);
    } catch {setError(t('use_a_utf_8_text_file_with_up_to_2'));}
    finally {setBusy(undefined);}
  }
  async function check(){
    reset();setBusy('check');
    try { setReport(await inspect({...target,...choices})); }
    catch {setError(t('could_not_check_the_list_try_again_when'));}
    finally {setBusy(undefined);}
  }
  const changed=report&&report.revision!==revision;
  const direct=!shared&&!category&&!report;
  function submit(){
    if(!report||changed||!report.eligible||busy||disabled||dirty)return;
    if(!shared&&!report.categoryChanges){apply(list,undefined,base.info);return;}
    if(!report.changed)return;
    const edit:TrainingEdit={kind:'assign',...choices,target:{...target,selection:report.selection}};
    if(shared)save(edit);
    else apply(list,edit,base.info);
  }
  function actionLabel(plan:RatingListPlan){
    if(!shared)return plan.categoryChanges&&categoryName
      ?t('assign_category_and_show_maps',{category:categoryName}):t('show_maps');
    if(!plan.changed)return t('no_changes_to_save');
    if(!plan.categoryChanges||!categoryName)return t('give_stars_to_maps',{stars:starNumber(rating),n:plan.ratingChanges});
    return plan.ratingChanges?t('save_ratings_and_categories_maps',{n:plan.changed})
      :t('assign_category_maps',{category:categoryName,n:plan.categoryChanges});
  }
  return <section className="min-w-0 shrink-0 p-3 sm:p-4">
    <fieldset ref={form} disabled={disabled||!!busy} aria-busy={!!busy} className="grid min-w-0 gap-3">
      {selected&&<div className="grid min-w-0 gap-2 rounded-lg border border-zinc-700 bg-zinc-950/50 p-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 basis-60 items-center gap-2">
            <span className="shrink-0 text-zinc-300">{t('saved_lists')}</span>
            <select className={field+' flex-1'} aria-label={t('saved_lists')} value={selected.id}
              onChange={e=>{clearNotice();setSelectedId(e.target.value);}}>
              {choicesSaved.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <span className="text-[11px] text-zinc-400">
            {t('lines',{n:selected.lines})} · {new Date(selected.updatedAt).toLocaleDateString(locale)}
          </span>
          <button type="button" className={button} onClick={()=>void openSaved('edit')}>{t(busy==='edit'?'loading':'load_for_editing')}</button>
          <button type="button" className={button+' text-cyan-200'} onClick={()=>void openSaved('resume')}>
            <Play size={13}/>{t(busy==='resume'?'loading':'resume')}
          </button>
          <button type="button" className={button} title={t('delete_this_list')} aria-label={t('delete_this_list')}
            onClick={()=>{clearNotice();setDeleting(selected);}}><Trash2 size={13}/></button>
        </div>
        {deleting&&<div className="flex flex-wrap items-center gap-2 text-amber-200" role="alert">
          <span className="break-words">{t('delete_the_list_name_the_maps',{name:deleting.name})}</span>
          <button type="button" className={button} onClick={()=>void remove(deleting)}>{t('delete_the_list')}</button>
          <button type="button" className={button+' text-zinc-200'} onClick={()=>setDeleting(undefined)}>{t('cancel')}</button>
        </div>}
        {discard&&discard!=='close'&&<div className="flex flex-wrap items-center gap-2 text-amber-200" role="alert">
          <span>{t('discard_the_unsaved_draft')}</span>
          <button type="button" className={button} onClick={()=>void openSaved(discard,true)}>
            {t(discard==='edit'?'discard_and_load':'discard_and_resume')}
          </button>
          <button type="button" className={button+' text-zinc-200'} onClick={()=>setDiscard(undefined)}>{t('keep_editing')}</button>
        </div>}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="mb-1 font-semibold text-zinc-100">{t('rate_a_list_of_maps')}</h3>
          <p className="text-zinc-400">{t('enter_one_map_per_line_with_or_without')}</p>
        </div>
        <label className={button+' relative cursor-pointer focus-within:ring-1 focus-within:ring-cyan-300'}>
          <FileUp size={14}/>{t(busy==='file'?'loading':'load_text_file')}
          <input type="file" className="sr-only" accept=".txt,.lst,.csv,.ini,text/plain" onChange={e=>{
            const file=e.target.files?.[0];e.target.value='';if(file)void load(file);
          }}/>
        </label>
      </div>
      <div className="grid min-w-0 gap-3 md:grid-cols-2 md:gap-5">
        <textarea className={field+' w-full resize-y font-mono leading-relaxed'} autoFocus spellCheck={false} rows={7}
          aria-label={t('map_names')} placeholder={'maxu_circle\nkz_minimal.pms\nctf_jumptestlong'}
          value={list} onChange={e=>{reset();setList(e.target.value);}}/>
        <div className="flex min-w-0 flex-col gap-2.5">
          <div role="group" aria-label={t('rating_method')} className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-950 p-1">
            {[false,true].map(batch=><button key={String(batch)} type="button" aria-pressed={shared===batch}
              className={'rounded-md px-2 py-2 font-semibold '+(shared===batch?'bg-cyan-300/15 text-cyan-200':'text-zinc-400 hover:text-white')}
              onClick={()=>{if(shared!==batch){reset();setShared(batch);setOverwrite(false);}}}>
              {t(batch?'one_rating_for_all':'rate_individually')}
            </button>)}
          </div>
          {shared?<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StarPicker value={rating} size={20} label={t('list_rating')} onPick={n=>{if(rating!==n){reset();setRating(n);}}}/>
            <label className="flex items-center gap-1.5"><input type="checkbox" className="accent-amber-300" checked={overwrite}
              onChange={e=>{reset();setOverwrite(e.target.checked);}}/>{t('replace_earlier_ratings')}</label>
          </div>:<p className="leading-relaxed text-zinc-300">{t('click_the_stars_in_each_row_or_open')}</p>}
          <label className="grid min-w-0 gap-1">{t('category_for_this_list')}
            <select className={field+' w-full'} value={category?.id??''} onChange={e=>{
              reset();setCategoryId(e.target.value?Number(e.target.value):undefined);setOverwriteCategory(false);
            }}>
              <option value="">{t('keep_categories')}</option>
              {assignable.map(c=><option key={c.id} value={c.id}>{name(c)}</option>)}
            </select>
          </label>
          {category&&<label className="flex items-center gap-1.5"><input type="checkbox" className="accent-amber-300"
            checked={overwriteCategory} onChange={e=>{reset();setOverwriteCategory(e.target.checked);}}/>
            {t('replace_earlier_categories')}</label>}
        </div>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 basis-60 items-center gap-2">
            <span className="shrink-0">{t('list_name')}</span>
            <input className={field+' flex-1'} value={listName} maxLength={120} placeholder={t('optional_2')}
              onChange={e=>{clearNotice();setListName(e.target.value);}}/>
          </label>
          <button type="button" className={button+' text-cyan-200'} disabled={!title||invalid||!dirty}
            onClick={()=>void persist(base.info)}>
            <Save size={14}/>{t(base.info?'update_list':'save_list')}
          </button>
          {base.info&&<button type="button" className={button} disabled={!title||title===base.info.name||invalid}
            title={t('enter_a_different_name_to_save_a_copy')} onClick={()=>void persist()}>{t('save_as_new')}</button>}
          {dirty&&<button type="button" className={button} onClick={()=>{
            clearNotice();setBase({text:'',info:undefined});setListName('');
          }}>{t('use_without_saving')}</button>}
        </div>
        <p className={'break-words '+(dirty?'text-amber-200':'text-zinc-400')} role="status">
          {busy==='save'?t('saving_2'):notice||t(dirty?'save_the_list_or_use_it_without_saving':'saving_a_list_keeps_your_ratings')}
        </p>
      </div>
      {(error||list.length>limit)&&<p role="alert" className="text-amber-200">{error||t('use_a_utf_8_text_file_with_up_to_2')}</p>}
      {changed&&<p role="alert" className="text-amber-200">{t('ratings_or_categories_changed_check')}</p>}
      {report&&!changed&&<ListSummary report={report} category={categoryName} rating={choices.rating}
        overwrite={target.overwrite} overwriteCategory={target.overwriteCategory}/>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className={button} onClick={()=>requestLeave(close)}>{t('cancel')}</button>
        <button type="button" className={(!report||changed)&&!direct?primary:button} disabled={invalid}
          onClick={()=>void check()}>{busy==='check'?t('loading'):t('check_list')}</button>
        {direct&&<button type="button" className={primary} disabled={invalid||dirty}
          onClick={()=>apply(list,undefined,base.info)}>{t('show_maps')}</button>}
        {report&&!changed&&
          <button type="button" className={primary+' max-w-full break-all'} disabled={dirty||!report.eligible||(shared&&!report.changed)}
            onClick={submit}>
            {actionLabel(report)}
          </button>}
      </div>
    </fieldset>
    {/* Outside the fieldset: a reload or page error disables the form, but leaving must stay possible. */}
    {discard==='close'&&<div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-amber-200" role="alert">
      <span>{t('discard_the_unsaved_draft')}</span>
      <button type="button" className={button} onClick={()=>{setDiscard(undefined);leaveTo.current?.();}}>{t('discard_and_close')}</button>
      <button type="button" className={button+' text-zinc-200'} autoFocus onClick={()=>setDiscard(undefined)}>{t('keep_editing')}</button>
    </div>}
  </section>;
}
