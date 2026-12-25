import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, GraduationCap, ListPlus, Search, Undo2, X } from 'lucide-react';
import type { MapQueryRequest } from '@shared/apiTypes';
import {
  TRAINING_PAGE_SIZE, type TrainingEdit, type TrainingEditResult,
  validDeferredMaps, type DeferredMaps, type TrainingFilter, type TrainingMap, type TrainingPage, type TrainingPageRequest,
} from '@shared/trainingLabels';
import { newBrowseSeed, validBrowseSeed, type TrainingBrowse } from '@shared/trainingBrowse';
import type {ListPosition,SavedListInfo,SavedRatingList} from '@shared/savedRatingLists';
import {loadSaved,useSavedRatingLists} from './useSavedRatingLists';
import { locale, t, tp } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { changeFilter, filterRequest, NO_FILTERS, rememberedFilters, rememberFilters, type RatingFilters } from '../utils/ratingFilters';
import { useModalDismiss } from '../utils/useModalDismiss';
import {TrainingRatingList,type ListEditorGuard} from './TrainingRatingList';
import { TrainingProgress } from './TrainingProgress';
import { MissingRatings, useMissingRatings } from './MissingRatings';

import { CategoryManager } from './CategoryManager';
import type { LastRated } from './QualityBadge';
import { RatingFilterBar } from './RatingFilterBar';
import { button, field, primary, name, halfStarValues, starNumber, formatStars, MapReviewCard } from './TrainingMapReview';
import { TrainingPreview } from './TrainingPreview';
import { TrainingRow } from './TrainingRow';

/** The pasted list he looked through last without saving it. Its text stands in the editor again when that opens without a list. */
let unsavedList='';
const skipStorage='sms.deferredMaps';
const ratingStorage='sms.deferredRatings';
// One seed for every list: the order is a hash of seed and map ID, so any filter gets a stable shuffle.
const seedStorage='sms.training.browseSeed';
const hideRatedStorage='sms.training.hideRated';
function stored(key:string) {
  try { return localStorage.getItem(key)??undefined; } catch { return undefined; }
}
function store(key:string,value?:string) {
  try { if(value)localStorage.setItem(key,value);else localStorage.removeItem(key); } catch { /* Storage is optional. */ }
}
function savedDeferrals(storage:string):DeferredMaps|undefined {
  try {
    const saved=JSON.parse(localStorage.getItem(storage)??'null');
    if(validDeferredMaps(saved))return saved;
  } catch { /* Storage is optional. */ }
}
const post = <T,>(operation: string, body: unknown, signal: AbortSignal) =>
  jobRequest<T>('/api/library/training/' + operation, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });

const stayExcluded = (n:number) => tp(n,'{n} excluded map stays as it is','{n} excluded maps stay as they are');
function errorText(error: unknown) {
  switch ((error as Error)?.message) {
    case 'conflict': return t('Training labels changed in another window. Reload and check your selection.');
    case 'changed': return t('The map files or results changed. Reload before assigning labels.');
    case 'index': return t('Wait for the library scan to finish, then reload.');
    case 'duplicate': return t('This category name already exists.');
    case 'in-use': return t('Reassign the maps before removing a category.');
    case 'invalid': return t('Check the category name and the selected maps.');
    case 'missing': return t('Your ratings and categories are missing. Choose at the top of this window what to do.');
    default: return t('Could not confirm the training labels. Reload to check the saved state.');
  }
}

type Props = {
  query: MapQueryRequest; ids: string[]; activeId: string | null;
  onClose: (openMapId?: string) => void;
};

// A successful write can remove the current map from the filter. Keep the
// preview and its edits together until the last write has been acknowledged.
export class TrainingEdits {
  private queue:TrainingEdit[]=[];
  private sending=false;
  private acknowledged:number|undefined;
  get pending(){return this.sending||this.queue.length>0;}
  /** Edits wait but none is being written: after a failed page load they can be given up. */
  get unsent(){return !this.sending&&this.queue.length>0;}
  /** The revision a queued edit is checked against: the one this queue's last write produced, else the one on
   * screen. A page read in between may already carry another window's change, and adopting its revision would let
   * the queued edit overwrite that change without the conflict the server is meant to report. */
  revision(shown:number){return this.acknowledged??shown;}
  /** The page on screen now includes every write of this queue. */
  settle(){this.acknowledged=undefined;}
  start(edit:TrainingEdit){
    if(this.pending){
      this.queue.push(edit);
      return false;
    }
    this.sending=true;
    return true;
  }
  next(){
    if(this.sending||!this.queue.length)return;
    this.sending=true;
    return this.queue.shift();
  }
  /** `acknowledged`: the revision the server returned for a successful write (none after a failure). */
  finish(acknowledged?:number){this.sending=false;this.acknowledged=acknowledged;}
  /** After a failed write the edits that waited behind it are given up: the page shows what is
   * really saved, the reason is on screen, and the window must not stay locked for good. */
  clear(){this.queue=[];this.acknowledged=undefined;}
  exit(close:()=>void){if(!this.pending)close();}
}

/** Where a saved list resumes. The preview can walk past the rows of this page (next page, shuffle, hide rated),
 * so the map on screen is kept even when it is not among the rows: on resume the server finds it in the list again
 * and opens the page that holds it. Only without a focus does the bookmark fall back to the first row. */
export function listBookmark(page:Pick<TrainingPage,'items'|'ratings'>,focus?:Pick<ListPosition,'resumeId'|'view'>):Pick<ListPosition,'resumeId'|'view'>{
  const queue=focus?.view==='queue'&&page.ratings?.next;
  if(queue)return {view:'queue',resumeId:queue.id};
  if(focus?.resumeId)return {view:focus.view==='preview'?'preview':'rows',resumeId:focus.resumeId};
  return {view:'rows',resumeId:page.items[0]?.id};
}

export function TrainingLibraryModal({query,ids,activeId,onClose}: Props) {
  const [start]=useState(()=>rememberedFilters({query,ids,activeId}));
  const [filters,setFilters]=useState(start.filters);
  const [ratingList,setRatingList]=useState(false);
  const [reviewList,setReviewList]=useState('');
  const [listState,setListState]=useState<'all'|'unrated'|'rated'>('all');
  const [listSearch,setListSearch]=useState('');
  const [listDeferred,setListDeferred]=useState<DeferredMaps>();
  const priorOffset=useRef(start.offset);
  const [activeList,setActiveList]=useState<SavedListInfo>();
  const [anchor,setAnchor]=useState<Pick<ListPosition,'resumeId'|'view'>>();
  const resumeAt=useRef<string|undefined>(undefined);
  const queueStart=useRef<string|undefined>(undefined);
  const scrollToRow=useRef<string|undefined>(undefined);
  const updatedActive=useRef<SavedRatingList|undefined>(undefined);
  const [previewId,setPreviewId] = useState<string>();
  const [browseSeed,setBrowseSeed]=useState(()=>{const seed=stored(seedStorage);return validBrowseSeed(seed)?seed:undefined;});
  const [hideRated,setHideRated]=useState(()=>stored(hideRatedStorage)==='1');
  const browseAfter=useRef<string|undefined>(undefined);
  const previewPosition=useRef<number|undefined>(undefined);
  const ownEdit=useRef(false);
  /** The edit of the ticked maps: after it the ticks have served */
  const batch=useRef<TrainingEdit | undefined>(undefined);
  /** Maps a queue has shown, oldest first, for the arrow back */
  const past=useRef<TrainingMap[]>([]);
  /** A map in the preview that is not the one of the list or queue: fetched back, or opened from the line under the stars */
  const [visit,setVisit]=useState<TrainingMap>();
  const visiting=useRef<TrainingMap | undefined>(undefined);
  visiting.current=visit;
  /** Maps put at the end of their queue while this window is open */
  const [later,setLater]=useState<string[]>([]);
  const [lastRated,setLastRated]=useState<LastRated>();
  /** The revision whose estimates the arrows beside the numbers start from */
  const since=useRef<number | undefined>(undefined);
  const [reviewing,setReviewing] = useState<'mode'|'stars'>();
  const [deferred,setDeferred] = useState(()=>savedDeferrals(skipStorage));
  const [ratingDeferred,setRatingDeferred] = useState(()=>savedDeferrals(ratingStorage));
  const [undoConfirm,setUndoConfirm]=useState<number>();
  const [externalChange,setExternalChange] = useState(false);
  const [offset,setOffset] = useState(start.offset);
  const [refresh,setRefresh] = useState(0);
  const [edits] = useState(()=>new TrainingEdits());
  const [sending,setSending] = useState(false);
  const saving = sending || edits.pending;
  const [problem,setProblem] = useState('');
  const [categoryError,setCategoryError] = useState('');
  const [notice,setNotice] = useState('');
  /** Copies of the map just excluded, still used for training: the owner is asked about them. */
  const [copies,setCopies] = useState<TrainingEditResult['copies']>();
  const [manage,setManage] = useState(false);
  const [picked,setPicked] = useState<Set<string>>(new Set());
  const [all,setAll] = useState(false);
  const [batchCategory,setBatchCategory] = useState('');
  const [batchRating,setBatchRating] = useState('');
  const [confirm,setConfirm] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  function exit(openMapId?:string){
    edits.exit(()=>onClose(openMapId));
  }
  // The list editor keeps its draft to itself; every way out of it asks the editor first
  const listGuard=useRef<ListEditorGuard['current']>(undefined);
  function leaveEditor(leave:()=>void){
    if(ratingList&&listGuard.current)listGuard.current(leave);else leave();
  }
  const backdrop = useModalDismiss(true,ratingList?()=>leaveEditor(closeListEditor):reviewList?()=>switchList(''):exit,saving);
  // List reviews have their own scope. Keep the library filters, pagination
  // and deferred ratings untouched so the user can return to them.
  const filter = useMemo<TrainingFilter>(() => reviewList?{
    reviewList,search:listSearch,rating:listState==='unrated'?0:undefined,
    labelState:listState==='rated'?'rated':undefined,
  }:filterRequest(filters,{query,ids,activeId}),[filters,query,ids,activeId,reviewList,listSearch,listState]);
  // The list review has its own place; the library's one is kept for the way back
  useEffect(()=>rememberFilters(filters,filterRequest(filters,{query,ids,activeId}),reviewList?priorOffset.current:offset),[filters,query,ids,activeId,offset,reviewList]);
  const [response,setResponse] = useState<{request: TrainingPageRequest&{refresh:number}; page: TrainingPage}>();
  const page = (response?.request.filter.reviewList??'')===reviewList?response?.page:undefined;
  // The server walks the preview only while shuffling or hiding rated maps, or while the map on
  // screen came from that walk and is not on the list page (so it does not close when both are off).
  const offPage=!!previewId&&!!page&&!page.items.some(m=>m.id===previewId);
  const browse=useMemo<TrainingBrowse|undefined>(()=>previewId&&!reviewing&&(browseSeed||hideRated||offPage)?
    {current:previewId,seed:browseSeed,hideRated:hideRated||undefined}:undefined,[previewId,reviewing,browseSeed,hideRated,offPage]);
  const request = useMemo(() => ({filter,offset,pin:activeId,refresh,deferred:reviewList?undefined:deferred,
    ratingDeferred:reviewList?listDeferred:ratingDeferred,later,browse}),[filter,offset,activeId,refresh,deferred,ratingDeferred,reviewList,listDeferred,later,browse]);
  const queue=reviewing==='stars'?page?.ratings:page?.review;
  const walk=page?.browse;
  const live=reviewing ? queue?.next : page?.items.find(m=>m.id===previewId)??[walk?.current,walk?.previous,walk?.next].find(m=>m&&m.id===previewId);
  const preview=visit?[...page?.items??[],...page?.also??[]].find(m=>m.id===visit.id)??visit:live;
  const waiting = response?.request !== request;
  const [missing,askMissing]=useMissingRatings(problem);
  const locked = waiting || saving || !!problem || externalChange;
  // The map in the preview, for an answer that comes after a step to another one
  const onScreen=useRef<string|undefined>(undefined);
  onScreen.current=reviewing?undefined:previewId;
  // With one of these filters an edit can take the map out of the list, and the page says which map comes next.
  const sifted=Object.entries(filter).some(([key,value])=>
    value!==undefined&&value!==false&&!['query','onlyId','search','noPrefix','reviewList'].includes(key));
  // Single-map edits made while the previous edit saves wait in order; the stars show them at once.
  const [optimistic,setOptimistic] = useState<Record<string,{categoryId?:number;rating?:number}>>({});
  const withPending = (m:TrainingMap):TrainingMap => optimistic[m.id] ? {...m,...optimistic[m.id]} : m;
  // A bookmark refers to a map, not just its ordinal. Reordering the text or
  // rating a map in another window need not strand the queue on the wrong page.
  const position=useMemo<ListPosition|undefined>(()=>{
    if(!activeList||!page||locked||ratingList)return;
    const focus=live?{view:reviewing==='stars'?'queue' as const:'preview' as const,resumeId:live.id}:anchor;
    return {...listBookmark(page,focus),offset:page.offset,state:listState,search:listSearch,skipped:listDeferred?.keys??[]};
  },[activeList,page,locked,ratingList,live,reviewing,anchor,listState,listSearch,listDeferred]);
  const storage=useSavedRatingLists(ratingList,activeList,position);
  useEffect(()=>{
    if(!page||!activeList||locked||ratingList||!scrollToRow.current||!list.current)return;
    const target=scrollToRow.current;
    scrollToRow.current=undefined;
    const row=Array.from(list.current.querySelectorAll<HTMLElement>('[data-list-row]')).find(el=>el.dataset.listRow===target);
    row?.scrollIntoView({block:'nearest'});
  },[page,activeList,locked,ratingList]);
  const categories = page?.categories ?? [];
  const batchChoice = categories.find(c=>String(c.id)===batchCategory);
  const count = all ? page?.total ?? 0 : picked.size;
  // What a new category for the selection meets: excluded maps, which only a selection of nothing else changes, and
  // maps with another category of the owner
  const met = {excluded:0,other:0};
  if(batchCategory!=='')for(const {id,mode} of categories){
    const n=all?page?.labelled?.[id]??0:page?.items.filter(m=>picked.has(m.id)&&(m.categoryId||m.previous?.categoryId)===id).length??0;
    if(mode==='exclude'&&batchChoice?.mode!=='exclude')met.excluded+=n;
    else if(String(id)!==batchCategory)met.other+=n;
  }
  if(met.excluded===count){met.other=count;met.excluded=0;}
  const showModes=!filters.order&&!!page?.review&&!filters.candidates&&!filters.mode&&!filters.category&&!filters.labels&&!filters.stale
    &&filters.show!=='rated'&&filters.show!=='excluded';
  const showStars=!!page?.ratings&&(page.ratings.available>0||page.ratings.deferred>0);
  const options = categories.map(c => <option key={c.id} value={c.id}>{name(c)}</option>);

  function reset() { setPicked(new Set()); setAll(false); setConfirm(false); }
  function switchList(text:string,saved?:SavedListInfo,restore=false){
    if(!reviewList&&text)priorOffset.current=offset;
    if(text&&!saved)unsavedList=text;
    else if(text===unsavedList)unsavedList='';
    endVisits();
    const here=restore?saved?.position:undefined;
    changePage(text?here?.offset??0:priorOffset.current);
    updatedActive.current=undefined;
    setBatchCategory('');setBatchRating('');
    setListState(here?.state??'all');setListSearch(here?.search??'');
    setListDeferred(here?.skipped.length?{keys:here.skipped,modelStamp:page?.modelStamp??''}:undefined);
    resumeAt.current=here?.resumeId;
    queueStart.current=here?.view==='queue'?here.resumeId:undefined;
    scrollToRow.current=here?.resumeId;
    setReviewing(here?.view==='queue'?'stars':undefined);
    setPreviewId(here?.view==='preview'?here.resumeId:undefined);
    setAnchor(here?.view==='rows'?here:undefined);
    setActiveList(saved);
    setRatingList(false);setReviewList(text);
    setManage(false);
    setRefresh(n=>n+1);
  }
  function applyList(text:string,edit?:TrainingEdit,saved?:SavedListInfo){
    if(locked)return;
    if(edit)void save(edit,text,saved);
    else switchList(text,saved);
  }
  function resumeList(item:SavedRatingList){
    const {list:text,...info}=item;
    switchList(text,info,true);
  }
  async function saveNamed(name:string,text:string,current?:SavedListInfo){
    const item=await storage.saveNamed(name,text,current);
    if(item.id===activeList?.id)updatedActive.current=item;
    return item;
  }
  async function deleteSaved(item:SavedListInfo){
    await storage.deleteSaved(item);
    if(item.id!==activeList?.id)return;
    // The maps stay on screen as a list without a name
    updatedActive.current=undefined;
    setActiveList(undefined);
  }
  function toggleList(){
    setManage(false);setUndoConfirm(undefined);
    if(ratingList)leaveEditor(closeListEditor);else setRatingList(true);
  }
  function closeListEditor(){
    if(updatedActive.current)resumeList(updatedActive.current);
    else setRatingList(false);
  }
  function endVisits(){past.current=[];setVisit(undefined);setLastRated(undefined);}
  function closePreview(){
    if(activeList&&live){
      setAnchor({resumeId:live.id,view:reviewing==='stars'?'queue':'preview'});
      if(reviewing==='stars')queueStart.current=live.id;
    }
    setPreviewId(undefined);setReviewing(undefined);endVisits();
  }
  function enlarge(map:TrainingMap){setNotice('');setPreviewId(map.id);}
  function startQueue(kind:'mode'|'stars'){setNotice('');endVisits();setReviewing(kind);}
  /** The map on the screen leaves the queue, for now or for good: the arrow back finds it. */
  function leaveQueue(){
    if(reviewing&&live&&!visit)past.current=[...past.current.filter(m=>m.id!==live.id),live].slice(-20);
  }
  function wander(step:-1|1){
    const maps=past.current.filter(m=>m.id!==live?.id),at=visit?maps.findIndex(m=>m.id===visit.id):maps.length;
    // From a map that was never in the queue both arrows lead back to where he was
    setVisit(visit&&at<0?undefined:maps[Math.max(0,at+step)]);
    if(!live&&(at<0||at+step>=maps.length))closePreview();
  }
  function putAside(key:string){
    leaveQueue();
    setLater(keys=>[...keys.filter(k=>k!==key),key]);
  }
  function deferMap(stars:boolean,key?:string) {
    if(locked||!page)return;
    if(key)leaveQueue();
    const modelStamp=page.modelStamp??'';
    const current=reviewList?listDeferred:stars?ratingDeferred:deferred;
    const keys=current?.modelStamp===modelStamp?current.keys:[];
    const next={modelStamp,keys:key?[...keys,key]:[]};
    if(reviewList){
      if(!key){queueStart.current=undefined;setAnchor(undefined);}
      setListDeferred(next);setNotice(key?t('Skipped for this list review.'):'');return;
    }
    if(stars)setRatingDeferred(next);else setDeferred(next);
    setNotice(key?t('Skipped until the next map training run.'):'');
    try { localStorage.setItem(stars?ratingStorage:skipStorage,JSON.stringify(next)); }
    catch { /* Continue with this window's in-memory queue. */ }
  }
  function change(next:Partial<RatingFilters>){
    changePage();
    setFilters(now=>changeFilter(now,next,id=>categories.some(c=>String(c.id)===id&&c.mode==='exclude')));
  }
  // A category that was removed since would leave an empty list
  useEffect(()=>{
    if(page&&filters.category&&!page.categories.some(c=>String(c.id)===filters.category))change({category:''});
  },[page?.categories,filters.category]);
  function changePage(next = 0) {
    resumeAt.current=undefined;queueStart.current=undefined;scrollToRow.current=undefined;setAnchor(undefined);
    reset(); setNotice(''); setOffset(next);setUndoConfirm(undefined);
    list.current?.scrollTo(0,0);
  }
  useEffect(() => {
    // Nobody waits for the page after an own edit in the list or in an unsifted preview: the next edit may come first
    // and then one page is read for both.
    const own=ownEdit.current,pause=own&&!reviewing&&!(previewId&&sifted);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(),20000);
    setProblem('');
    let live = true;
    const timer = window.setTimeout(() => {
      const stay=request.browse||previewPosition.current!==undefined?undefined:onScreen.current;
      const also=[...past.current,...visiting.current?[visiting.current]:[]].map(m=>m.id);
      const cursors={resumeId:resumeAt.current??stay,queueStart:queueStart.current,since:since.current,also:also.length?also:undefined};
      const browse=request.browse&&{...request.browse,after:browseAfter.current};
      post<TrainingPage>('page',{...request,...cursors,browse},controller.signal).then(result => {
        if (live) {
          resumeAt.current=undefined;
          setExternalChange(false);
          if(edits.pending||edits.revision(result.revision)>result.revision){
            // Keep the page the queued edits were made on: they are sent with that page's revision or with the
            // one their own previous write returned, never with this read's (it may include another window's change,
            // or be older than the last write).
            setResponse(current=>current&&{request,page:current.page});
            return;
          }
          const seen=onScreen.current,listed=(id:string)=>result.items.some(m=>m.id===id);
          if(stay&&seen&&seen!==stay&&!listed(seen)){
            // Stepped on while this page was read, and in its order that map stands on another one.
            setRefresh(n=>n+1);
            return;
          }
          edits.settle();
          ownEdit.current=false;
          since.current=result.since;
          if(result.selection!==page?.selection){
            // The ticks of the maps that are still on the page stay. "All results" were other maps, unless his own edit changed them.
            setPicked(ids=>new Set([...ids].filter(listed)));
            if(!own)setAll(false);
            setConfirm(false);
          }
          const position=previewPosition.current;
          previewPosition.current=undefined;
          const walked=result.browse;
          if(walked){
            browseAfter.current=walked.next?.id;
            if(!walked.current&&request.browse?.hideRated)setNotice(t('No unrated maps left in this list.'));
          }
          const gone=seen&&!walked&&position===undefined&&!listed(seen)?page?.items.findIndex(m=>m.id===seen)??-1:-1;
          // It left the list without him, for instance after a training: it stays in the picture.
          if(gone>=0&&!own&&!visiting.current)setVisit(page!.items[gone]);
          setPreviewId(id=>{
            if(id&&walked)return walked.current?.id;
            if(id&&position!==undefined)return result.items[position-result.offset]?.id;
            if(!id||listed(id))return id;
            // The edit took it out of the list: the map that followed it there comes next
            if(gone>=0)return result.items[Math.min(page!.items.slice(0,gone).filter(m=>listed(m.id)).length,result.items.length-1)]?.id;
          });
          setReviewing(kind=>visiting.current||(kind==='stars'?result.ratings:result.review)?.next?kind:undefined);
          setResponse({request,page:result});
          setOptimistic({});
          if (offset!==result.offset) setOffset(result.offset);
        }
      }).catch(e => { if (live) setProblem(errorText(e)); }).finally(() => window.clearTimeout(timeout));
    },pause?300:previewId||reviewing?0:145);
    return () => { live = false; controller.abort(); window.clearTimeout(timer); window.clearTimeout(timeout); };
  },[request]);

  // Own edits trigger an immediate reload. Detect corrections in another
  // tab and completed full-model runs without resetting an in-progress edit.
  useEffect(()=>{
    if(!page||locked||externalChange)return;
    const abort=new AbortController();
    const check=async()=>{
      if(document.hidden)return;
      try {
        const next=await jobRequest<Pick<TrainingPage,'revision'|'modelStamp'>>('/api/library/training/revision',{signal:abort.signal});
        if(abort.signal.aborted || (next.revision===page.revision && next.modelStamp===page.modelStamp))return;
        if(!preview&&!count&&!manage&&!list.current?.querySelector('select[data-category-edit]')){setNotice('');setRefresh(n=>n+1);}
        // After a training alone every edit is still valid: the next page brings the new suggestions.
        else if(next.revision!==page.revision)setExternalChange(true);
      } catch { /* Retry on focus. Revision checks on write still protect changes. */ }
    };
    const interval=window.setInterval(check,20000);
    window.addEventListener('focus',check);
    return ()=>{abort.abort();window.clearInterval(interval);window.removeEventListener('focus',check);};
  },[page,locked,externalChange,preview,count,manage]);

  function save(edit: TrainingEdit, openList?:string,saved?:SavedListInfo) {
    if (!page || problem || externalChange) return;
    const single = edit.kind==='assign'&&Array.isArray(edit.target)&&edit.target.length===1 ? edit.target[0] : undefined;
    if((!single||openList)&&(waiting||edits.pending))return;
    if (single && edit.kind==='assign') setOptimistic(o=>({...o,[single.id]:{...o[single.id],
      ...(edit.categoryId!==undefined?{categoryId:edit.categoryId}:{}),...(edit.rating!==undefined?{rating:edit.rating}:{})}}));
    if(single&&preview?.id===single.id&&edit.kind==='assign'){
      if(edit.rating!==undefined)setLastRated(edit.rating?{id:preview.id,baseName:preview.baseName,expected:preview.quality?.stars}:undefined);
      leaveQueue();
      // What opens the next map in this queue also ends a visit to an earlier one
      if(visit&&reviewing&&(edit.categoryId!==undefined||reviewing==='stars'))setVisit(undefined);
    }
    if(edits.start(edit))void send(page,edit,openList,saved);
  }
  async function send(page:TrainingPage,edit:TrainingEdit,openList?:string,saved?:SavedListInfo){
    setSending(true); setNotice(''); setCopies(undefined); setCategoryError('');setUndoConfirm(undefined);
    let acknowledged:number|undefined;
    try {
      const result = await post<TrainingEditResult>('edit',{revision:edits.revision(page.revision),edit},AbortSignal.timeout(30000));
      acknowledged=result.revision;
      setCopies(result.copies);
      if(openList)switchList(openList,saved);
      if(edit.kind==='undo'){
        setNotice([result.count||!result.left?t('Changes undone · {n}',{n:result.count}):'',result.left?
          tp(result.left,'{n} map was changed or deleted since and stays as it is','{n} maps were changed or deleted since and stay as they are'):'',
        ].filter(Boolean).join(' · '));
      } else if (edit.kind === 'assign') {
        const {target}=edit;
        if(!Array.isArray(target)&&'list' in target&&!openList)closeListEditor();
        const single=Array.isArray(target)&&target.length===1?target[0]:undefined;
        const changed=single&&(preview?.id===single.id?preview:page.items.find(m=>m.id===single.id));
        if(activeList&&changed&&!preview){
          setAnchor({resumeId:changed.id,view:'rows'});
          queueStart.current=undefined;
        }
        const chosen=categories.find(c=>c.id===edit.categoryId);
        if(changed&&edit.lift){
          setNotice(t('Exclusion lifted · {map}',{map:changed.baseName}));
        }else if(changed&&chosen){
          setNotice(t('Saved {map} as {mode}',{map:changed.baseName,mode:name(chosen)}));
        }else if(changed&&edit.rating!==undefined){
          setNotice(edit.rating?changed.baseName+' · '+formatStars(edit.rating):t('Rating cleared · {map}',{map:changed.baseName}));
        }else if(!Array.isArray(target)&&'list' in target){
          if(chosen&&edit.rating===undefined)setNotice(tp(result.count,'Assigned {mode} · {n} map. Ratings kept.','Assigned {mode} · {n} maps. Ratings kept.',{mode:name(chosen)}));
          else if(chosen)setNotice(tp(result.count,'Saved list changes · {n} map','Saved list changes · {n} maps'));
          else setNotice(tp(result.count,'Rated from list · {n} map · {stars} ★','Rated from list · {n} maps · {stars} ★',{stars:starNumber(edit.rating!)}));
        }
        else setNotice(t('Saved training labels for {n} maps.',{n:result.count})+(result.left?' '+stayExcluded(result.left):''));
      } else {
        setManage(false);
        if (edit.kind === 'remove') {
          if (batchCategory === String(edit.id)) setBatchCategory('');
        } else if (result.categoryId) setBatchCategory(String(result.categoryId));
        setNotice(edit.kind === 'remove' ? t('Category removed.') : t('Category saved. Assign it to maps below.'));
      }
      if(edit.kind==='assign'&&result.count>1){setBatchCategory('');setBatchRating('');}
      if (edit===batch.current || edit.kind==='undo' || edit.kind==='remove' || openList) reset();
      else setConfirm(false);
      ownEdit.current=true;
      setRefresh(n => n+1);
    } catch (e) {
      if (edit.kind === 'category' && e instanceof Error && ['duplicate','invalid'].includes(e.message))
        setCategoryError(errorText(e));
      else setProblem(errorText(e));
      edits.clear();
      setOptimistic({});
    } finally { edits.finish(acknowledged); setSending(false); }
  }
  // Edits left waiting by a page that failed would hold the window forever: once nothing is being written the
  // owner may give them up, see the saved state after Reload, and leave
  const discardUnsent=problem&&edits.unsent?()=>{edits.clear();setOptimistic({});}:undefined;
  useEffect(() => {
    if (sending || problem || externalChange || !page) return;
    const next=edits.next();
    if(next)void send(page,next);
  });
  function assign() {
    if (!page || !count) return;
    if (!confirm && count > 1) { setConfirm(true); return; }
    save(batch.current={
      kind:'assign',
      categoryId:batchCategory === '' ? undefined : Number(batchCategory),
      rating:batchRating === '' ? undefined : Number(batchRating),
      target:all ? {filter,selection:page.selection} : page.items.filter(e => picked.has(e.id)),
    });
  }

  const excludeId=categories.find(c=>c.builtIn&&c.mode==='exclude')?.id;
  const copyQuestion=copies&&excludeId&&!externalChange&&<p role="status" className="min-w-0 basis-full break-words text-amber-200">
    {tp(copies.length,'{n} more map has the same ground, without your rating or category: {names}.',
      '{n} more maps have the same ground, without your rating or category: {names}.',{names:copies.map(c=>c.baseName).join(', ')})}
    <button type="button" className={button+' ml-2'} disabled={locked}
      onClick={()=>save({kind:'assign',target:copies,categoryId:excludeId})}>{tp(copies.length,'Exclude it too','Exclude them too')}</button>
  </p>;
  const last=page?.undo;
  const undoCategory=last&&categories.find(c=>c.id===last.categoryId);
  const description=last?[
    last.count===1 ? last.id : t('Maps · {n}',{n:last.count}),
    undoCategory?name(undoCategory):last.categoryId===null?t('Automatic classification'):'',
    last.rating?formatStars(last.rating):last.rating===null?t('Rating removed'):'',
  ].filter(Boolean).join(' · '):'';
  const undoReview=last&&!externalChange&&!count&&!manage&&<div className="flex min-w-0 max-w-full items-center gap-1">
    <button type="button" className="inline-flex min-w-0 items-center gap-1 text-cyan-200 hover:underline disabled:opacity-40"
      disabled={locked} title={description} onClick={()=>{
        if(last.count>1&&undoConfirm!==last.revision){setUndoConfirm(last.revision);return;}
        void save({kind:'undo',assignment:last.revision});
      }}>
      <Undo2 size={13} className="shrink-0"/><span className="max-w-72 truncate">
        {undoConfirm===last.revision?tp(last.count,'Confirm undo · {n} map','Confirm undo · {n} maps'):t('Undo · {map}',{map:description})}
      </span>
    </button>
    {undoConfirm===last.revision&&<button type="button" className="p-1 text-zinc-300" aria-label={t('Cancel')} onClick={()=>setUndoConfirm(undefined)}><X size={14}/></button>}
  </div>;

  return <div {...backdrop} aria-label={t('Ratings')}
    className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-2 text-xs text-zinc-200 sm:p-5">
    <div className="flex max-h-[95dvh] w-full max-w-[1080px] flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-700 p-3">
        <GraduationCap className="text-cyan-300" size={20}/>
        <h2 className={'min-w-0 flex-1 text-sm font-bold text-white'+(reviewList?' max-sm:basis-[70%]':'')}>
          {reviewList?<span className="block truncate" title={activeList?.name}>{activeList?.name??t('Your map list')}</span>:t('Ratings')}
        </h2>
        {(reviewList||ratingList)&&<button type="button" className={button+' text-amber-200 max-sm:order-last'} aria-expanded={ratingList} disabled={saving||(!ratingList&&(locked||!!count))}
          onClick={toggleList}>
          <ListPlus size={15}/>{t(reviewList?'Edit map list':'Rate from list')}
        </button>}
        {reviewList&&!ratingList&&<button type="button" className={button+' max-sm:order-last'} disabled={saving} onClick={()=>switchList('')}>
          {t('Leave list')}
        </button>}
        <button className="rounded p-1.5 hover:bg-zinc-700" disabled={saving} aria-label={t('Close')} onClick={()=>leaveEditor(()=>exit())}><X size={18}/></button>
      </header>
      <div className="flex min-h-0 flex-col overflow-y-auto">
        {missing&&<div className="px-3 pt-3"><MissingRatings missing={missing} onDone={count=>{
          askMissing();setRefresh(n=>n+1);
          if(count)setNotice(t('Ratings and categories put back · {n}',{n:count.toLocaleString(locale)}));
        }}/></div>}
        {ratingList&&saving&&<p role="status" className="px-3 pt-2 text-emerald-300">{t('Saving locally…')}</p>}
        {ratingList&&storage.unavailable&&<p role="alert" className="px-3 pt-2 text-amber-200">{t('Could not access saved lists. Your text is still here.')}</p>}
        {ratingList&&page&&<TrainingRatingList revision={page.revision} disabled={locked} save={save} close={closeListEditor}
          saved={storage.saved} current={activeList} loadSaved={loadSaved} saveNamed={saveNamed} deleteSaved={deleteSaved} resume={resumeList}
          initialList={reviewList||unsavedList} categories={categories} apply={applyList} guard={listGuard}
          inspect={input=>post('rating-list',input,AbortSignal.timeout(30000))}/>}
        {!ratingList&&reviewList&&<section className="shrink-0 space-y-3 border-b border-zinc-800 px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {page?.listProgress&&<div className="flex min-w-48 flex-1 items-center gap-3">
              <strong className="shrink-0 text-amber-100">{t('Rated on this list · {done} of {total}',{
                done:page.listProgress.total-page.listProgress.unrated,total:page.listProgress.total})}</strong>
              <progress aria-label={t('List rating progress')} className="h-1.5 min-w-16 max-w-48 flex-1 overflow-hidden rounded-full accent-amber-300"
                value={page.listProgress.total-page.listProgress.unrated} max={page.listProgress.total||1}/>
            </div>}
            {!preview&&undoReview}
          </div>
          {activeList&&<div className="text-[11px] text-zinc-400">
            {storage.status==='error'?<span role="alert" className="text-amber-200">{t('Could not save your place.')}
              <button type="button" className="ml-2 underline" onClick={storage.retry}>{t('Retry')}</button></span>:
             storage.status==='conflict'?<span role="alert" className="text-amber-200">{t('This list changed elsewhere. Resume the latest version to keep saving your place.')}</span>:
             t(storage.status==='saving'?'Saving your place…':'Your place is saved locally.')}
          </div>}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-0.5 rounded-lg border border-zinc-700 bg-zinc-950 p-0.5">
              {(['all','unrated','rated'] as const).map(state=><button type="button" key={state}
                className="rounded-md px-2.5 py-1.5 text-zinc-300 hover:bg-zinc-800 aria-pressed:bg-cyan-400/15 aria-pressed:text-cyan-200"
                disabled={saving} aria-pressed={listState===state}
                onClick={()=>{changePage();setListState(state);}}>
                {t(state==='all'?'Entire list':state==='unrated'?'Unrated':'Rated maps')}
              </button>)}
            </div>
            <label className={'flex min-w-32 flex-1 items-center gap-2 '+field}>
              <Search size={14} className="shrink-0 text-zinc-500"/>
              <input aria-label={t('Find in this list')} placeholder={t('Find in this list')}
                className="min-w-0 flex-1 bg-transparent" type="search" maxLength={160} value={listSearch} disabled={saving}
                onChange={e=>{changePage();setListSearch(e.target.value);}}/>
            </label>
            {!!page?.ratings?.deferred&&<button type="button" className={button} disabled={locked||!!count} onClick={()=>deferMap(true)}>
              {t('Restore skipped maps · {n}',{n:page.ratings.deferred})}</button>}
            {listState!=='rated'&&<button type="button" className={primary} disabled={locked||!!count||!page?.ratings?.next}
              onClick={()=>startQueue('stars')}>
              {t('Rate in order · {n}',{n:page?.ratings?.available??0})}<ChevronRight size={14}/>
            </button>}
          </div>
          <p className="text-[11px] text-zinc-400">{t('Click a star in a row or rate unrated maps in list order with keys 1–5.')}</p>
          {!!page?.listOmitted&&<p className="text-amber-200">{t('Skipped entries · {n}. Select Edit map list and Check list to see details.',{n:page.listOmitted})}</p>}
        </section>}
        {!ratingList&&!reviewList&&<fieldset disabled={saving} className="grid min-w-0 shrink-0 gap-2 p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <TrainingProgress kind="maps" revision={page?.revision}/>
            {!preview&&undoReview}
            {!preview&&copyQuestion}
          </div>
          <RatingFilterBar page={page} filters={filters} change={change} clear={()=>{changePage();setFilters({...NO_FILTERS,scope:'library'});}} activeId={activeId} packed={!!ids.length}
            locked={locked} manage={manage} onManage={()=>{setCategoryError('');setManage(v=>!v);}} onList={toggleList}/>
          {!manage&&(showModes||showStars)&&<fieldset disabled={locked||!!count||externalChange} className={'grid min-w-0 gap-2 '+(showModes&&showStars?'lg:grid-cols-2':'')}>
            {showModes&&<MapReviewCard queue={page!.review!} categories={categories}
              open={()=>startQueue('mode')} restore={()=>deferMap(false)}/>}
            {showStars&&<MapReviewCard queue={page!.ratings!} stars categories={categories}
              open={()=>startQueue('stars')} restore={()=>deferMap(true)}/>}
          </fieldset>}
        </fieldset>}
        {externalChange && !problem && <div role="status" className="flex items-center justify-between gap-2 px-3 py-1 text-amber-200">
          {t('Your ratings or categories were changed in another window.')}
          <button type="button" className={button} onClick={()=>{reset();setManage(false);setRefresh(n=>n+1);}}>{t('Reload')}</button>
        </div>}
        {problem && <div role="alert" className="flex items-center justify-between gap-3 bg-amber-900/20 px-3 py-2 text-amber-200">
          {problem}
          <span className="flex flex-wrap gap-2">
            {discardUnsent&&<button type="button" className={button} onClick={discardUnsent}>{t('Discard unsent changes')}</button>}
            <button type="button" className={button} onClick={() => {reset();setManage(false);setRefresh(n => n+1);}}>{t('Reload')}</button>
          </span>
        </div>}
        {!ratingList&&<><fieldset disabled={locked} className="min-w-0 shrink-0">
          {manage && <CategoryManager categories={categories} save={save}/>}
          {manage && categoryError && <p className="px-3 py-1 text-amber-300" role="alert">{categoryError}</p>}
          {!!count && <div className="flex flex-wrap items-center gap-2 bg-cyan-950/50 px-3 py-2">
            <strong className="text-cyan-100">{t('Selected maps · {n}',{n:count.toLocaleString(locale)})}</strong>
            <select className={field} aria-label={t('Assign category to selection')} value={batchCategory}
              onChange={e => {setConfirm(false);setBatchCategory(e.target.value);}}>
              <option value="">{t('Keep categories')}</option><option value="0">{t('Automatic classification')}</option>{options}
            </select>
            <select className={field} aria-label={t('Rate selection')} value={batchRating}
              onChange={e => {setConfirm(false);setBatchRating(e.target.value);}}>
              <option value="">{t('Keep ratings')}</option><option value="0">{t('Clear source rating')}</option>
              {halfStarValues.map(n => <option key={n} value={n}>{formatStars(n)}</option>)}
            </select>
            {confirm&&<span className="font-semibold text-amber-200" role="status">
              {batchCategory==='0'?t('Automatic classification'):batchChoice&&name(batchChoice)}
              {batchCategory!==''&&batchRating!==''?' · ':''}
              {batchRating!==''&&(batchRating==='0'?t('Clear source rating'):formatStars(Number(batchRating)))}
              {met.other>0&&' · '+tp(met.other,'{n} map already has a category from you and changes it','{n} maps already have a category from you and change it')}
              {met.excluded>0&&' · '+stayExcluded(met.excluded)}
            </span>}
            <button type="button" className={primary} disabled={(!batchCategory&&!batchRating)||(!!Number(batchCategory)&&!batchChoice)}
              onClick={assign}>{t(confirm ? 'Confirm changes for {n} maps' : 'Apply to selection',{n:count-met.excluded})}</button>
            <button type="button" className={button} onClick={reset}>{t('Clear selection')}</button>
          </div>}
        </fieldset>
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-zinc-400">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" className="accent-cyan-400" disabled={locked || !page?.items.length}
              checked={!!page?.items.length && (all || picked.size === page.items.length)}
              onChange={e => {reset();if(e.target.checked)setPicked(new Set(page?.items.map(m => m.id)));}}/>
            {t('This page')}
          </label>
          {page && page.total > page.items.length && <button type="button" disabled={locked} className="text-cyan-200 hover:underline"
            onClick={() => {reset();setAll(true);}}>{t('Select all {n} results',{n:page.total.toLocaleString(locale)})}</button>}
          <span role="status" className="text-emerald-300">{saving ? t('Saving locally…') : waiting && !problem ? t('Loading…') : notice}</span>
          <div className="ml-auto flex items-center gap-2 tabular-nums">
            <button className="p-1 disabled:opacity-30" aria-label={t('Previous page')} disabled={locked || !page?.offset}
              onClick={() => changePage(page!.offset-TRAINING_PAGE_SIZE)}><ChevronLeft size={16}/></button>
            {page && <span>{page.total ? page.offset+1 : 0}–{page.offset+page.items.length} / {page.total.toLocaleString(locale)}</span>}
            <button className="p-1 disabled:opacity-30" aria-label={t('Next page')} disabled={locked || !page || page.offset+page.items.length>=page.total}
              onClick={() => changePage(page!.offset+TRAINING_PAGE_SIZE)}><ChevronRight size={16}/></button>
          </div>
        </div>
        <div ref={list} className="min-h-32 overflow-y-auto border-t border-zinc-800 bg-zinc-950/40">
          {!waiting && !page?.total && <p className="p-6 text-center text-zinc-400">{t('No matching maps. Change the scope or filters.')}</p>}
          <fieldset disabled={!!problem||externalChange} className="min-w-0 divide-y divide-zinc-800">
            {page?.items.map(withPending).map(m => <TrainingRow key={m.id} map={m} current={m.id===activeId} named={!!activeList} categories={categories}
              ticked={all||picked.has(m.id)} tickable={!locked&&!all} save={save} open={()=>enlarge(m)} leave={()=>exit(m.id)} onTick={on=>{
                const next = new Set(picked);
                if (on) next.add(m.id); else next.delete(m.id);
                setPicked(next);setConfirm(false);
              }}/>)}
          </fieldset>
        </div></>}
      </div>
    </div>
    {preview&&page&&<TrainingPreview page={page} map={withPending(preview)} save={save} locked={locked} frozen={!!problem||externalChange}
      undo={<>{undoReview}{copyQuestion}</>}
      order={reviewing||visit?undefined:{seed:browseSeed,hideRated,
        shuffle:()=>{const seed=newBrowseSeed(browseSeed);setBrowseSeed(seed);store(seedStorage,seed);},
        plain:()=>{setBrowseSeed(undefined);store(seedStorage);},
        hide:on=>{setHideRated(on);store(hideRatedStorage,on?'1':undefined);}}}
      queue={reviewing} skip={reviewing&&queue?.next&&!visit?()=>deferMap(reviewing==='stars',queue.next!.reviewKey):undefined}
      aside={queue?.next&&(()=>putAside(queue.next!.reviewKey))} back={visit||past.current.some(m=>m.id!==live?.id)?()=>wander(-1):undefined} forward={()=>wander(1)}
      visiting={!!visit} last={lastRated} open={setVisit}
      reload={problem||externalChange?()=>{reset();setRefresh(n=>n+1);}:undefined} discard={discardUnsent}
      notice={problem || (externalChange?t('Your ratings or categories were changed in another window.'):saving?t('Saving locally…'):notice)}
      saving={saving} close={()=>edits.exit(closePreview)}
      // Step through every filtered map: crossing a page edge loads the next or previous page.
      jumpTo={position=>{
        previewPosition.current=position;changePage(Math.floor(position/TRAINING_PAGE_SIZE)*TRAINING_PAGE_SIZE);
      }}
      inList={!!reviewList}
      navigate={map=>{setNotice('');setPreviewId(map.id);}}/>}
  </div>;
}
