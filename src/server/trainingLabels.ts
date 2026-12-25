import {savedRatingListsRouter} from './savedRatingLists';
import {openedEstimates,qualityCache} from './mapQuality';
import {planRatingList} from './ratingList';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Router, json } from 'express';
import type { AiCategorySummary, MapCompactEntry, MapIndexEntry, MapQueryRequest } from '../shared/apiTypes';
import {
  EXTRA_MODES, extraMode, generatorMode, isStarRating, ratingMatches, type ExtraMode,
  LOW_TRAINING_CONFIDENCE, SHEET_MOST, TRAINING_MODES, TRAINING_PAGE_SIZE, type TrainingCategory, type TrainingEdit, type TrainingEditResult, type TrainingMode,
  validDeferredMaps, type JudgedMap, type MapEstimates, type MapReviewQueue, type QualityHint, type TrainingFilter, type TrainingMap, type TrainingPage, type TrainingPageRequest, type TrainingRef, type TrainingSourceLabel, type TrainingSuggestion,
} from '../shared/trainingLabels';
import type { MapWork } from '../shared/mapWork';
import { allowsOwnWord, cleanOwnWord, noOwnWords, ownWordOf, type OwnWordCounts, type OwnWordFilter } from '../shared/ownWord';
import { browseOrder, browseStep, validBrowse, validBrowseSeed } from '../shared/trainingBrowse';
import type { MapQueryLens, SoldatMapScanner } from './soldatScanner';
import { extraCandidate, sourceSuggestion } from './trainingModes';
import { getTrainingSuggestions, recognitionStamp } from './trainingSuggestions';
import { asideId, DEFAULT_CATEGORIES, excludedBytes, exclusionRule, MODE_COLUMN, openStore, RatingsMissing, recordMover, sameMap, storedRecords, storeFile } from './trainingStore';
import { copiesOfExcluded, type MapKeys, type RemovedMap } from './leftOutMaps';
import type { ExcludedCopies } from './excludedCopies';
import { logOnce } from './apiErrors';
import { WorkshopError } from './safeFileWriter';
import { t } from './i18n';
import { missingRatingsRouter } from './missingRatings';
import { clearAssignments, lastAssignment, rememberAssignment, undoAssignment, type Change, type Stored } from './trainingUndo';
import { auditKey } from './climbCollections';

type Library = Pick<SoldatMapScanner, 'isIndexReady' | 'getMapEntry' | 'getMapEntryWithUserData' | 'getAllEntries' | 'queryMatchingCompacts'>
  & Partial<Pick<SoldatMapScanner, 'getIndexStamp' | 'removedSince' | 'changing'>>;
type Predictor = (dir: string, entries: MapIndexEntry[], labels: ReadonlyMap<string, TrainingSourceLabel>,
  categories: ReadonlyMap<number, TrainingCategory>) => ReadonlyMap<string, TrainingSuggestion>;
interface SuggestionSnapshot {revision:number; predictions?:ReturnType<Predictor>}
interface Context { dir: string; scanner: Library; predict: Predictor; shown:SuggestionSnapshot; quality:ReturnType<typeof qualityCache>; opened:ReturnType<typeof openedEstimates>;
  /** Maps deleted in the program */
  removed: () => ReadonlyArray<MapKeys & Partial<Pick<RemovedMap,'path'>>>;
  /** The copies of excluded maps that were searched for by their looks */
  excludedCopies: () => Pick<ExcludedCopies,'like'|'kept'|'search'> | undefined;
  /** The library list's "by AI" filter, so the training scope matches what the list shows */
  lens?: (db: DatabaseSync, q: MapQueryRequest) => MapQueryLens | undefined }
class LabelError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function check(condition: unknown, code = 'invalid', status = 400): asserts condition {
  if (!condition) throw new LabelError(status, code);
}
const isNumber = (x: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= min && x <= max;

function readCategories(db: DatabaseSync) {
  const categories = new Map<number, TrainingCategory>();
  for (const row of db.prepare(`SELECT c.id,c.name,c.mode,c.recognition,c.specialMode,count(s.id) AS count FROM training_category c
    LEFT JOIN training_source s ON c.id=s.categoryId GROUP BY c.id ORDER BY c.id`).iterate()) {
    const {recognition,specialMode,...category} = row as Omit<TrainingCategory, 'builtIn'> & {recognition:string|null;specialMode:string|null};
    const extra=specialMode?.replace(/-base$/,'');
    if(specialMode&&!extraMode(extra))throw Error('Unknown map training mode');
    categories.set(category.id, { ...category, mode:extraMode(extra)?extra:recognition?'rscs':category.mode,
      builtIn: category.id <= DEFAULT_CATEGORIES.length || recognition==='rscs-base' || !!specialMode?.endsWith('-base') });
  }
  return categories;
}

const undamaged=(entry:MapCompactEntry)=>!entry.limitViolationCount && !entry.parseWarningCount && entry.polygonCount>0;

/** The category of the owner is not the one the AI thinks */
const isMistake=(label?:TrainingSourceLabel,ai?:TrainingSuggestion)=>!!label?.categoryId&&label.mode!=='exclude'&&!!ai&&ai.mode!==label.mode;

function currentLabels(db:DatabaseSync, scanner:Library){
  const categories = readCategories(db);
  const rows = new Map<string, TrainingSourceLabel>();
  const stale = new Map<string,{categoryId?:number;rating?:number}>();
  const judged:{crc32:number;fileSize:number;mode?:TrainingMode}[]=[];
  for (const raw of db.prepare('SELECT * FROM training_source').iterate()) {
    const stored = raw as Stored;
    const category = categories.get(stored.categoryId ?? 0);
    judged.push({crc32:stored.crc32,fileSize:stored.fileSize,mode:category?.mode});
    const current = scanner.getMapEntry(stored.id);
    if (!current) continue;
    if (!sameMap(current, stored)) {
      stale.set(stored.id,{categoryId:stored.categoryId??undefined,rating:stored.rating??undefined});
      continue;
    }
    const label: TrainingSourceLabel = {};
    if (category) { label.categoryId = category.id; label.category = category.name; label.mode = category.mode; }
    if (stored.rating) label.rating = stored.rating;
    rows.set(stored.id, label);
  }
  return {categories,rows,stale,excluded:exclusionRule(judged)};
}

function validList(list:unknown):list is string{
  return typeof list==='string' && list.length<=2_000_000 && list.trim().length>0;
}

function ratingList(db:DatabaseSync,context:Context, input:{
  list:string;rating?:number;categoryId?:number;overwrite:boolean;overwriteCategory?:boolean;
}) {
  const {list,rating,categoryId,overwrite,overwriteCategory=false}=input;
  check(validList(list)&&typeof overwrite==='boolean'&&typeof overwriteCategory==='boolean');
  check(rating===undefined||isStarRating(rating));
  const {categories,rows,stale}=currentLabels(db,context.scanner);
  check(categoryId===undefined||(isNumber(categoryId,1)&&categories.has(categoryId)&&categories.get(categoryId)?.mode!=='exclude'));
  const {entries,changes,report}=planRatingList(list,context.scanner.getAllEntries(),rows,stale,{rating,categoryId,overwrite,overwriteCategory});
  const revisionNumber=revision(db);
  const hash=createHash('sha256').update(JSON.stringify([list,rating,overwrite,revisionNumber,categoryId,overwriteCategory]));
  for(const {id,crc32,fileSize} of entries)hash.update(JSON.stringify([id,crc32,fileSize]));
  return {entries,changes,preview:{...report,revision:revisionNumber,selection:hash.digest('hex')}};
}

function filterLibrary(db: DatabaseSync, {dir, scanner, predict, quality, removed, excludedCopies, lens}: Context, f: TrainingFilter) {
  check(f && typeof f === 'object' && !Array.isArray(f));
  check(f.reviewList===undefined||validList(f.reviewList));
  check(f.qualityOrder===undefined||['best','weak','uncertain','useful','differs'].includes(f.qualityOrder));
  check(f.onlyId === undefined || (typeof f.onlyId === 'string' && f.onlyId.length > 0));
  check(f.search === undefined || (typeof f.search === 'string' && f.search.length <= 160));
  check(f.mode === undefined || TRAINING_MODES.includes(f.mode));
  check(f.suggested === undefined || TRAINING_MODES.some(m => m !== 'exclude' && m === f.suggested));
  check(f.aiMode === undefined || TRAINING_MODES.some(m => m !== 'exclude' && m === f.aiMode));
  check(f.uncertain === undefined || typeof f.uncertain === 'boolean');
  check(f.disagreement === undefined || typeof f.disagreement === 'boolean');
  check(f.noPrefix === undefined || typeof f.noPrefix === 'boolean');
  check(f.needsReview === undefined || typeof f.needsReview === 'boolean');
  check(f.stale === undefined || typeof f.stale === 'boolean');
  check(f.excludedCopies === undefined || typeof f.excludedCopies === 'boolean');
  check(f.mistakes === undefined || typeof f.mistakes === 'boolean');
  check(f.rscsCandidates === undefined || typeof f.rscsCandidates === 'boolean');
  check(f.candidatesFor === undefined || (extraMode(f.candidatesFor)&&!f.rscsCandidates));
  check(f.categoryId === undefined || isNumber(f.categoryId,1));
  check(f.rating === undefined || isStarRating(f.rating));
  check(f.corrected === undefined || typeof f.corrected === 'boolean');
  const ownWord=cleanOwnWord(f.ownWord);
  check(f.ownWord === undefined || ownWord);
  if (f.query !== undefined) {
    const q = f.query;
    check(q && typeof q === 'object' && !Array.isArray(q));
    check(q.searchQuery === undefined || (typeof q.searchQuery === 'string' && q.searchQuery.length <= 4096));
    for (const a of [q.packMapIds,q.prefixes,q.subprefixes,q.sourceIds,q.modeGroupIds,q.aiCategories,q.works]) {
      check(a === undefined || (Array.isArray(a) && a.every(s => typeof s === 'string')));
    }
  }
  const {categories,rows,stale,excluded}=currentLabels(db,scanner);
  const corrections=new Set<string>();
  if(f.corrected){
    for (const row of db.prepare('SELECT id FROM training_corrections').iterate()) corrections.add(String(row.id));
  }
  // The model sees the complete library independently of the visible search scope.
  const library = scanner.getAllEntries().map(e => scanner.getMapEntryWithUserData(e.id) ?? e);
  const copies=new Map(copiesOfExcluded(library,rows,excluded,removed(),excludedCopies()).map(({map,name,pairs})=>[map.id,{name,pairs}]));
  let taste:ReturnType<typeof quality>|undefined;
  try { taste=quality(library,revision(db),rows,stale,excluded); }
  catch (error) { logOnce('Star estimates are not available', error); } // They must never block manual reviews.
  let predictions: ReadonlyMap<string, TrainingSuggestion> = new Map();
  let aiUnavailable = false;
  try { predictions = predict(dir, library, rows, categories); }
  catch (error) { aiUnavailable = true; logOnce('Categories by the AI are not available', error); }
  // Keep the user's labels, filename groups and network suggestions separate.
  // Prefixes are leads for human inspection, never training assignments.
  const rscsCandidates=new Map<string,number>();
  const additional=Object.fromEntries(EXTRA_MODES.map(m=>[m,{assigned:0,candidates:0}])) as NonNullable<TrainingPage['additional']>;
  const candidates=new Map<string,{mode:ExtraMode;score:number}>();
  let assigned=0;
  for(const entry of library){
    const label=rows.get(entry.id);
    if(label?.categoryId){
      if(label.mode==='rscs')assigned++;
      if(extraMode(label.mode))additional[label.mode].assigned++;
      continue;
    }
    if(stale.has(entry.id))continue;
    const ai=predictions.get(entry.id);
    const confidence=ai?.mode==='rscs'?ai.confidence:
      ai?.alternative?.mode==='rscs'?ai.alternative.confidence:0;
    const group=entry.modeGroupId==='rscs';
    if(group||ai?.mode==='rscs'||confidence>=.22)
      rscsCandidates.set(entry.id,confidence+(group ? .25:0));
    const lead=extraCandidate(entry);
    const options=new Set([lead,ai?.mode,ai?.alternative?.mode]);
    for(const mode of options){
      if(!extraMode(mode))continue;
      const score=ai?.mode===mode?ai.confidence:ai?.alternative?.mode===mode?ai.alternative.confidence:0;
      if(mode!==lead&&ai?.mode!==mode&&score<.22)continue;
      additional[mode].candidates++;
      // When reviewing a particular queue its quick action should match
      // that queue. Otherwise favour a filename lead over a model runner-up.
      if(f.candidatesFor?f.candidatesFor===mode:!candidates.has(entry.id))
        candidates.set(entry.id,{mode,score:score+(mode===lead ? .25:0)});
    }
  }
  const rscs={assigned,candidates:rscsCandidates.size};
  const listed=f.reviewList?planRatingList(f.reviewList,library,rows,stale,{overwrite:false}):undefined;
  const listProgress=listed?{total:listed.entries.length,unrated:listed.report.unrated}:undefined;
  const listOmitted=listed?listed.report.total-listed.entries.length-listed.report.duplicates:undefined;
  const scoped=f.query?scanner.queryMatchingCompacts(f.query,lens?.(db,f.query)):undefined;
  const inScope=listed&&scoped?new Set(scoped.map(e=>e.id)):undefined;
  const entries=listed?.entries??scoped??library;
  const search = f.search?.trim().toLowerCase();
  function suggest(id: string) {
    const entry = scanner.getMapEntryWithUserData(id);
    return entry ? sourceSuggestion(entry) : undefined;
  }
  const priorities=f.qualityOrder==='useful'?taste?.useful?.()??new Map<string,number>():undefined;
  const ordered=f.qualityOrder==='differs'?taste?.rated:taste?.hints;
  const ownWords=noOwnWords();
  const matches = entries.filter(e => {
    if(priorities&&!priorities.has(e.id))return false;
    if (inScope&&!inScope.has(e.id))return false;
    if (f.qualityOrder && !ordered?.has(e.id)) return false;
    if (f.onlyId && f.onlyId !== e.id) return false;
    if (f.rscsCandidates && !rscsCandidates.has(e.id)) return false;
    if (f.candidatesFor && !candidates.has(e.id)) return false;
    if (f.stale && !stale.has(e.id)) return false;
    if (f.excludedCopies && !copies.has(e.id)) return false;
    if (f.noPrefix && e.prefix !== '__none__') return false;
    if (search && ![e.baseName,e.title,e.sourceLabel].some(s => s.toLowerCase().includes(search))) return false;
    const label = rows.get(e.id);
    if (f.rating !== undefined && !ratingMatches(label?.rating ?? 0, f.rating)) return false;
    if (f.categoryId !== undefined && (label?.categoryId ?? 0) !== f.categoryId) return false;
    if (f.corrected) {
      if (!label?.categoryId || label.mode==='exclude') return false;
      // The network may now agree after retraining. Keep saved corrections
      // and independently compare both available sources for older labels.
      const ai=predictions.get(e.id);
      const prediction=ai?.originalMode ?? ai?.mode;
      const rule=suggest(e.id);
      if (!corrections.has(e.id) && (!prediction || prediction===label.mode) && (!rule || rule===label.mode)) return false;
    }
    if (f.suggested || f.needsReview || f.disagreement) {
      const prediction = suggest(e.id);
      if (f.disagreement && (label?.categoryId || !prediction || !predictions.has(e.id) || predictions.get(e.id)?.mode===prediction)) return false;
      if (f.needsReview && (prediction !== undefined || label?.categoryId)) return false;
      if (f.suggested && (prediction ?? 'other') !== f.suggested) return false;
    }
    if (f.mistakes && !isMistake(label,predictions.get(e.id))) return false;
    if (f.aiMode && predictions.get(e.id)?.mode !== f.aiMode) return false;
    if (f.uncertain && (aiUnavailable || label?.categoryId || (predictions.get(e.id)?.confidence ?? 0) >= LOW_TRAINING_CONFIDENCE)) return false;
    if (f.mode && label?.mode !== f.mode) return false;
    const word=ownWordOf(label&&{...label,category:label.categoryId});
    ownWords[word]++;
    return allowsOwnWord(ownWord,word);
  });
  // Surface unreviewed disagreements with strong model support first. The
  // uncertainty queue starts with close calls and leaves missing data last.
  if(f.uncertain || f.disagreement || f.mistakes) {
    const priority = (id:string) => {
      const ai = predictions.get(id);
      return ai ? (f.uncertain ? ai.confidence : -ai.confidence) : 2;
    };
    matches.sort((a,b)=>priority(a.id)-priority(b.id));
  }
  if(f.rscsCandidates&&!f.uncertain&&!f.disagreement){
    matches.sort((a,b)=>rscsCandidates.get(b.id)!-rscsCandidates.get(a.id)!);
  }
  if(f.candidatesFor&&!f.uncertain&&!f.disagreement){
    matches.sort((a,b)=>candidates.get(b.id)!.score-candidates.get(a.id)!.score);
  }
  if(priorities){
    matches.sort((a,b)=>priorities.get(a.id)!-priorities.get(b.id)!);
  }else if(f.qualityOrder&&ordered){
    const apart=(id:string)=>Math.abs(ordered.get(id)!.stars-rows.get(id)!.rating!);
    matches.sort((a,b)=>{
      const x=ordered.get(a.id)!,y=ordered.get(b.id)!;
      const diff=f.qualityOrder==='differs'?apart(b.id)-apart(a.id):f.qualityOrder==='uncertain'?y.uncertainty-x.uncertainty:
        f.qualityOrder==='weak'?x.stars-y.stars:y.stars-x.stars;
      return diff||a.id.localeCompare(b.id);
    });
  }
  const hash = createHash('sha256');
  for (const e of matches) hash.update(JSON.stringify([e.id,e.crc32,e.fileSize]));
  return { ownWords, taste, listProgress, listOmitted, qualityOrder:f.qualityOrder, library, matches, categories, rows, suggest, predictions, aiUnavailable, rscs, rscsCandidates, additional, candidates, stale, excluded, copies, selection: hash.digest('hex') };
}

/** The two with the highest score; `before` decides between equal ones. */
function nextTwo<T>(before:(a:T,b:T)=>boolean){
  const found:T[]=[],scores:number[]=[];
  return {found,offer(item:T,score:number){
    let at=found.length;
    while(at&&(score>scores[at-1]||score===scores[at-1]&&before(item,found[at-1])))at--;
    if(at>1)return;
    found.splice(at,0,item);scores.splice(at,0,score);
    found.length=scores.length=Math.min(2,found.length);
  }};
}

// Pick across all sources independently of the visible filters. This never
// influences batch assignments. Exact copies share both decisions and skips.
function recommendMaps({library,rows,predictions,stale}:ReturnType<typeof filterLibrary>,
  deferred:Set<string>,later:ReadonlyMap<string,number>,asMap:(entry:MapCompactEntry)=>TrainingMap):MapReviewQueue {
  const blocked=new Set<string>();
  const candidates=new Map<string,{entry:MapIndexEntry;priority:number}>();
  for(const entry of library){
    const {id}=entry;
    const key=auditKey(entry);
    if(rows.get(id)?.categoryId||stale.has(id)){
      blocked.add(key);
      continue;
    }
    const ai=predictions.get(id);
    if(!ai?.alternative||ai.confidence>=LOW_TRAINING_CONFIDENCE||entry.limitViolationCount||entry.parseWarningCount)continue;
    // A close contest between the first two modes is informative. Also give
    // priority to cases where the scores spread across several plausible modes.
    const priority=.7*(ai.confidence-ai.alternative.confidence)+.3*ai.confidence;
    const other=candidates.get(key);
    if(!other||id<other.entry.id)candidates.set(key,{entry,priority});
  }
  const queue:MapReviewQueue={available:0,deferred:0};
  const front=nextTwo<string>((a,b)=>a<b);
  for(const [key,{priority}] of candidates){
    if(blocked.has(key))continue;
    if(deferred.has(key)){queue.deferred++;continue;}
    queue.available++;
    front.offer(key,later.get(key)??-priority);
  }
  const [next,following]=front.found;
  if(next)queue.next={...asMap(candidates.get(next)!.entry),reviewKey:next};
  if(following)queue.following=candidates.get(following)!.entry.id;
  return queue;
}

function revision(db: DatabaseSync) {
  return Number(db.prepare('SELECT revision FROM training_state WHERE id=1').get()!.revision);
}

// Unlike the global recognition queue, a rating session follows the user's
// visible filters, including custom categories, packs and search. Rank all
// matching pages without reordering them or changing their selection digest.
function ratingQueue({matches,rows,predictions,stale,excluded,qualityOrder,listProgress}:ReturnType<typeof filterLibrary>,
  skipped:Set<string>,later:ReadonlyMap<string,number>,queueStart?:string) {
  const rated=new Map<number,number>();
  for (const {categoryId,mode,rating} of rows.values()) {
    if (categoryId && mode!=='exclude' && rating) rated.set(categoryId,(rated.get(categoryId)??0)+1);
  }
  const queue:{entry:MapCompactEntry;score:number}[]=[];
  let deferred=0;
  const key=(entry:MapCompactEntry,categoryId:number)=>'r/'+createHash('sha256')
    .update(JSON.stringify([entry.id,entry.crc32,entry.fileSize,categoryId])).digest('hex').slice(0,24);
  // Rotate only the queue traversal. Count every matching row exactly once.
  const start=listProgress&&queueStart?Math.max(0,matches.findIndex(e=>e.id===queueStart)):0;
  for(let i=0;i<matches.length;i++) {
    const entry=matches[(start+i)%matches.length];
    const label=rows.get(entry.id),own=label?.categoryId??0,inOrder=qualityOrder||listProgress;
    if(label?.rating)continue;
    if(!inOrder&&(label?.mode==='exclude'||stale.has(entry.id)||excluded(entry)||!undamaged(entry)))continue;
    const reviewKey=skipped.size||later.size?key(entry,own):'';
    if(skipped.has(reviewKey)){deferred++;continue;}
    let score=later.get(reviewKey)??(inOrder?-i:undefined);
    if(score===undefined){
      // Maps with the user's category come first. Prioritise mistaken or uncertain
      // predictions and categories with few ratings. The classifier ranks the
      // request, never pre-fills the stars.
      const ai=predictions.get(entry.id);
      const mismatch=ai && own && (ai.originalMode ?? ai.mode)!==label?.mode;
      const signal=!ai ? .25 : !own ? 1-ai.confidence : mismatch ? .6+.4*ai.confidence : .6*(1-ai.confidence);
      score=signal+(own ? 1+.5/Math.sqrt(1+(rated.get(own)??0)) : 0);
    }
    queue.push({entry,score});
  }
  return {queue,deferred,key};
}

function recommendRatings({queue:entries,deferred,key}:ReturnType<typeof ratingQueue>,asMap:(entry:MapCompactEntry)=>TrainingMap):MapReviewQueue {
  const queue:MapReviewQueue={available:entries.length,deferred};
  const front=nextTwo<MapCompactEntry>((a,b)=>a.id<b.id);
  for(const {entry,score} of entries)front.offer(entry,score);
  const [next,following]=front.found;
  if(next){
    const map=asMap(next);
    queue.next={...map,reviewKey:key(next,map.categoryId)};
  }
  if(following)queue.following=following.id;
  return queue;
}

function page(db: DatabaseSync, context: Context, request:TrainingPageRequest): TrainingPage {
  const {filter,pin,deferred,ratingDeferred,later=[],also=[],since,resumeId,queueStart,browse,sheet}=request;
  let offset=request.offset??0;
  check(isNumber(offset));
  for(const id of [resumeId,queueStart])check(id===undefined||typeof id==='string'&&id.trim().length>0);
  check(browse===undefined||validBrowse(browse));
  check(deferred===undefined||validDeferredMaps(deferred));
  check(ratingDeferred===undefined||validDeferredMaps(ratingDeferred));
  check(validDeferredMaps({modelStamp:'',keys:later}));
  check(Array.isArray(also)&&also.length<=2*SHEET_MOST+50&&also.every(id=>typeof id==='string'));
  check(since===undefined||isNumber(since));
  check(sheet===undefined||sheet&&isNumber(sheet.size,1,SHEET_MOST)&&(sheet.seed===undefined||validBrowseSeed(sheet.seed)));
  const filtered=filterLibrary(db, context, filter);
  const { matches, categories, rows, suggest, predictions, aiUnavailable, stale, excluded, copies, selection, taste } = filtered;
  // Keep the already computed snapshot. An individual rating or correction
  // should not run a library-wide classification while holding a write lock.
  const now=revision(db);
  context.shown.revision=now;
  context.shown.predictions=predictions;
  const opened=taste&&context.opened(taste,now,since);
  const was=new Map(opened?.moved.map(({id,from})=>[id,from]));
  const total = matches.length;
  // Do not change the selection digest when pinning the currently viewed map to the first page.
  const index = pin && !filter.qualityOrder && !filter.reviewList ? matches.findIndex(e => e.id === pin) : -1;
  if (index > 0) matches.unshift(matches.splice(index, 1)[0]);
  if(resumeId){
    const resume=matches.findIndex(e=>e.id===resumeId);
    if(resume>=0)offset=resume;
  }
  offset = Math.min(offset, Math.max(0, total - 1));
  offset -= offset % TRAINING_PAGE_SIZE;
  function asMap(e:MapCompactEntry):TrainingMap {
    const label = rows.get(e.id), hint = taste?.hints.get(e.id) ?? taste?.rated.get(e.id);
    const barred = label?.mode !== 'exclude' && excluded(e) || undefined;
    const {id, crc32, fileSize, baseName, title, sourceLabel, modeGroupName, hasThumbnail} = e;
    return { id, crc32, fileSize, baseName, title, sourceLabel, modeGroupName, hasThumbnail,
      categoryId: label?.categoryId ?? 0, rating: label?.rating ?? 0,
      rscsCandidate: filtered.rscsCandidates.has(e.id) || undefined,
      candidate: filtered.candidates.get(e.id)?.mode,
      previous: stale.get(e.id), barred,
      excludedBefore: barred && ![...rows].some(([id, other]) => other.mode === 'exclude' && auditKey(context.scanner.getMapEntry(id)!) === auditKey(e)) || undefined,
      excludedCopy: copies.get(e.id), isVanillaMap: e.isVanillaMap || undefined, quality: hint && was.has(e.id) ? {...hint, was: was.get(e.id)} : hint,
      suggestion: suggest(e.id), ai: predictions.get(e.id), noPrefix: e.prefix === '__none__' };
  }
  const items = matches.slice(offset, offset + TRAINING_PAGE_SIZE).map(asMap);
  const labelled:Record<number,number>={};
  for(const {id} of matches){
    const categoryId=rows.get(id)?.categoryId??stale.get(id)?.categoryId;
    if(categoryId)labelled[categoryId]=(labelled[categoryId]??0)+1;
  }
  // Walks the same matches as the list (pin included), so unshuffled stepping keeps the list order.
  const walk=browse&&browseStep(matches,browse,e=>!!rows.get(e.id)?.rating);
  const modelStamp=aiUnavailable ? undefined : recognitionStamp(context.dir);
  const skipped=new Set(deferred&&deferred.modelStamp===modelStamp?deferred.keys:[]);
  // Behind all others, the one put aside first before the others
  const last=new Map(later.map((key,i)=>[key,-1e9-i]));
  const skippedRatings=new Set(ratingDeferred?.modelStamp===(modelStamp??'')?ratingDeferred.keys:[]);
  const queue=ratingQueue(filtered,skippedRatings,last,queueStart), asked=[...also];
  let order:string[]|undefined;
  if(sheet){
    order=(sheet.queue?queue.queue.toSorted((a,b)=>b.score-a.score||(a.entry.id<b.entry.id?-1:1)).map(({entry})=>entry)
      :browseOrder(matches,{seed:sheet.seed,hideRated:!!sheet.hideRated},e=>!!rows.get(e.id)?.rating)).map(e=>e.id);
    const at=Math.max(0,order.indexOf(sheet.from??'')),first=at-at%sheet.size;
    asked.push(...order.slice(first,first+2*sheet.size));
  }
  return { revision: now, undo:lastAssignment(db,id=>!!context.scanner.getMapEntry(id)), labelled, quality:taste?.report, listProgress:filtered.listProgress, listOmitted:filtered.listOmitted, ownWords:filtered.ownWords, total, offset, selection, items, stale:stale.size, rscs:filtered.rscs, additional:filtered.additional, modelStamp,
    review:!filtered.listProgress&&predictions.size?recommendMaps(filtered,skipped,last,asMap):undefined,
    ratings:recommendRatings(queue,asMap),
    sheet:order,
    also:asked.flatMap(id=>{ const entry=context.scanner.getMapEntryWithUserData(id); return entry?[asMap(entry)]:[]; }),
    since:opened?.since,
    moved:opened?.moved.length?{count:opened.moved.length,most:opened.moved.slice(0,2).map(({id,from,to})=>({map:asMap(context.scanner.getMapEntryWithUserData(id)!),from,to}))}:undefined,
    browse:walk?{position:walk.position,total:walk.total,
      current:walk.current&&asMap(walk.current),previous:walk.previous&&asMap(walk.previous),next:walk.next&&asMap(walk.next)}:undefined,
    aiState: aiUnavailable ? 'error' : predictions.size ? 'ready' : 'empty', categories: [...categories.values()] };
}

function judged(db: DatabaseSync, scanner: Library, id: unknown): JudgedMap {
  const entry = typeof id === 'string' ? scanner.getMapEntry(id) : undefined;
  check(entry, 'changed', 404);
  const bytes = excludedBytes(db), stored = db.prepare('SELECT * FROM training_source WHERE id=?').get(entry.id) as Stored | undefined;
  const label = stored && sameMap(entry, stored) ? stored : undefined;
  return { revision: revision(db), categories: [...readCategories(db).values()], map: {
    id: entry.id, crc32: entry.crc32, fileSize: entry.fileSize, baseName: entry.baseName, categoryId: label?.categoryId ?? 0, rating: label?.rating ?? 0,
    ...(stored && !label && { previous: { categoryId: stored.categoryId ?? undefined, rating: stored.rating ?? undefined } }),
    ...(!bytes.excludes(label) && bytes.records(entry).length > 0 && { barred: true, ...(!bytes.records(entry).some(record => { const map = scanner.getMapEntry(record.id); return map && sameMap(map, record); }) && { excludedBefore: true }) }),
  } };
}

function edit(db: DatabaseSync, context: Context, edit: TrainingEdit, expected: number): TrainingEditResult {
  check(isNumber(expected) && edit && typeof edit === 'object');
  check(expected === revision(db), 'conflict', 409);
  const categories = readCategories(db);
  const result = { revision: expected + 1, count: 0 } as TrainingEditResult;
  if (edit.kind === 'undo') {
    check(isNumber(edit.assignment));
    const undone=undoAssignment(db,edit.assignment,id=>!!context.scanner.getMapEntry(id));
    check(undone,'changed',409);
    Object.assign(result,undone);
  } else if (edit.kind === 'category' || edit.kind === 'remove') {
    const category = edit.id !== undefined ? categories.get(edit.id) : undefined;
    if (edit.id !== undefined) check(category && !category.builtIn);
    // Restored labels would mean something else after another mode, and nothing without their category.
    if (category && (edit.kind === 'remove' || edit.mode !== category.mode)) clearAssignments(db);
    if (edit.kind === 'remove') {
      check(category);
      check(!category.count, 'in-use', 409);
      db.prepare('DELETE FROM training_category WHERE id=?').run(category.id);
    } else {
      check(typeof edit.name === 'string' && TRAINING_MODES.includes(edit.mode));
      const name = edit.name.normalize('NFC').replace(/\s+/gu, ' ').trim();
      check(name.length > 0 && name.length <= 60 && !/[\u0000-\u001f\u007f]/u.test(name));
      const folded = name.toLowerCase();
      const recognition = edit.mode==='rscs' ? 'rscs' : null;
      const special = extraMode(edit.mode)?edit.mode:null;
      const generation = generatorMode(edit.mode);
      check(![...categories.values()].some(c => c.id !== edit.id && c.name.toLowerCase() === folded), 'duplicate', 409);
      if (category) {
        db.prepare('UPDATE training_category SET name=?,folded=?,mode=?,recognition=?,specialMode=? WHERE id=?').run(name,folded,generation,recognition,special,category.id);
        result.categoryId = category.id;
        result.count = category.count;
      } else {
        const row = db.prepare('INSERT INTO training_category(name,folded,mode,recognition,specialMode) VALUES(?,?,?,?,?)').run(name,folded,generation,recognition,special);
        result.categoryId = Number(row.lastInsertRowid);
      }
    }
  } else {
    check(edit.kind === 'assign');
    const { target, categoryId, rating, lift } = edit;
    check(lift === undefined || lift === true);
    check(categoryId !== undefined || rating !== undefined || lift);
    check(categoryId === undefined || categoryId === 0 || categories.has(categoryId));
    check(rating === undefined || rating === 0 || isStarRating(rating));
    let entries: TrainingRef[];
    let planned:ReturnType<typeof planRatingList>['changes']|undefined;
    let guesses=context.shown.revision===expected?context.shown.predictions:undefined;
    if (Array.isArray(target)) {
      check(target.length > 0 && target.length <= TRAINING_PAGE_SIZE);
      check(new Set(target.map(e => e?.id)).size === target.length);
      entries = target.map(e => {
        check(e && typeof e.id === 'string');
        const entry = context.scanner.getMapEntry(e.id);
        check(entry && sameMap(entry, e), 'changed', 409);
        return entry;
      });
    } else {
      check(target && typeof target.selection === 'string');
      if('list' in target){
        const snapshot=ratingList(db,context,{...target,rating,categoryId});
        check(snapshot.preview.selection===target.selection,'changed',409);
        planned=snapshot.changes;
        entries=snapshot.entries.filter(e=>snapshot.changes.has(e.id));
        check(entries.length,'changed',409);
      }else{
        const { selection, matches, predictions } = filterLibrary(db, context, target.filter);
        check(selection === target.selection && matches.length, 'changed', 409);
        entries = matches;
        guesses=predictions;
      }
    }
    // Keep an explicit correction visible after a later model learns it. The
    // ordering and prediction snapshot are identical to the page just shown.
    const corrected=new Set(db.prepare('SELECT id FROM training_corrections').all().map(row=>row.id));
    const changes:Change[]=[];
    const previous = db.prepare('SELECT * FROM training_source WHERE id=?');
    const bytes = excludedBytes(db);
    if (categoryId !== undefined && !planned && !bytes.excludes({categoryId})) {
      // Lifting exclusions is a choice of its own: among other maps they are left as they are.
      const open = entries.filter(e => !bytes.excludes(previous.get(e.id) as Stored | undefined));
      if (open.length && open.length < entries.length) {
        result.left = entries.length - open.length;
        entries = open;
      }
    }
    const put = db.prepare(`INSERT INTO training_source(id,crc32,fileSize,categoryId,rating) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET crc32=excluded.crc32,fileSize=excluded.fileSize,
      categoryId=excluded.categoryId,rating=excluded.rating`);
    const clear = db.prepare('DELETE FROM training_source WHERE id=?');
    const deleted = new Set(context.removed().map(({file}) => file)), aside = recordMover(db);
    for (const entry of entries) {
      let old = previous.get(entry.id) as Stored | undefined;
      const label = old && sameMap(entry, old) ? old : undefined;
      // Another file has the name of a deleted map: the word on that one waits until it comes back.
      if (old && !label && deleted.has(auditKey(old))) {
        aside(entry.id, asideId(entry.id, auditKey(old)));
        corrected.delete(entry.id);
        old = undefined;
      }
      // Only fields approved for this map may change, even if the other
      // value on the same row was protected in the preview.
      const fields=planned?planned.get(entry.id)!:edit;
      const nextCategory=fields.categoryId??label?.categoryId;
      const nextRating=fields.rating??label?.rating;
      const changedMode=fields.categoryId?categories.get(fields.categoryId)?.mode:undefined;
      const prediction=changedMode&&changedMode!=='exclude'?guesses?.get(entry.id):undefined;
      const wasCorrected=corrected.has(entry.id);
      const nowCorrected=!!nextCategory&&(
        (!!label&&wasCorrected)||
        (!!label?.categoryId&&label.categoryId!==nextCategory)||
        (!!prediction&&(prediction.mode!==changedMode||(prediction.originalMode!==undefined&&prediction.originalMode!==changedMode)))
      );
      const after:Stored={id:entry.id,crc32:entry.crc32,fileSize:entry.fileSize,categoryId:nextCategory||null,rating:nextRating||null};
      if (nextCategory || nextRating) put.run(after.id,after.crc32,after.fileSize,after.categoryId,after.rating);
      else clear.run(entry.id);
      const also=[...bytes.settle(old,after),
        ...(lift?bytes.records(entry).filter(record=>record.id!==entry.id).map(bytes.lift):[])];
      changes.push({before:old,after,wasCorrected,nowCorrected,also});
    }
    rememberAssignment(db,result.revision,changes);
    result.count = entries.length;
    if (bytes.excludes({categoryId:categoryId??null})) {
      const {rows,excluded}=currentLabels(db,context.scanner);
      const grounds=new Set(entries.map(e=>context.scanner.getMapEntry(e.id)?.ground));
      const copies=copiesOfExcluded(context.scanner.getAllEntries(),rows,excluded,[],context.excludedCopies()).map(({map})=>map).filter(e=>grounds.has(e.ground));
      if (copies.length) result.copies=copies.slice(0,TRAINING_PAGE_SIZE).map(({id,crc32,fileSize,baseName})=>({id,crc32,fileSize,baseName}));
    }
  }
  db.exec('UPDATE training_state SET revision=revision+1 WHERE id=1');
  return result;
}

/** One map in the library's "by AI" view: your own category and rating first, else the AI's guess */
export interface LibraryAiEntry {
  /** Missing when neither you nor the recognition model gave the map a mode */
  mode?: TrainingMode;
  /** 1 for your own category */
  confidence: number;
  own: boolean;
  /** Your rating, else the AI's estimate */
  stars?: number;
  /** What the AI thinks of the map, also when you rated it */
  quality?: QualityHint;
}

/** The sidebar category of a map: its mode, 'uncertain' when the AI is not sure enough, or 'unknown' */
export function aiCategoryId(entry: LibraryAiEntry | undefined): string {
  if (!entry?.mode) return 'unknown';
  return entry.own || entry.confidence >= LOW_TRAINING_CONFIDENCE ? entry.mode : 'uncertain';
}

function aiOptions(q: Pick<MapQueryRequest, 'aiCategories' | 'aiMinStars'>) {
  const stars = Number(q.aiMinStars);
  return {
    categories: Array.isArray(q.aiCategories) && q.aiCategories.length ? new Set(q.aiCategories.slice(0, 64).map(String)) : undefined,
    minStars: Number.isFinite(stars) ? Math.min(5, Math.max(0, stars)) : 0,
  };
}

/** Map query filter and rating order from the "by AI" view (undefined when the query uses neither) */
const needsView = (q: MapQueryRequest) => !!q.aiCategories?.length || !!q.aiMinStars || q.sortField === 'rating';
export function libraryLens(view: ReadonlyMap<string, LibraryAiEntry> | undefined, q: MapQueryRequest) {
  const {categories, minStars} = aiOptions(q);
  if (!categories && !minStars && q.sortField !== 'rating') return undefined;
  if (!view) throw new WorkshopError(t('the_map_list_is_still_loading'), 503);
  const filtered = !!categories || minStars > 0;
  const allow = filtered ? new Set<string>() : undefined, stars = new Map<string, number>();
  for (const [id, entry] of view) {
    if (entry.stars !== undefined) stars.set(id, entry.stars);
    if (!allow || (minStars > 0 && !(entry.stars !== undefined && entry.stars >= minStars))) continue;
    if (!categories || categories.has(aiCategoryId(entry))) allow.add(id);
  }
  return {allow, stars};
}

/** Map counts per "by AI" category for the sidebar */
export function aiCategorySummary(view: ReadonlyMap<string, LibraryAiEntry> | undefined,
  q: Pick<MapQueryRequest, 'aiMinStars'>, worksOf: (id: string) => readonly MapWork[]): AiCategorySummary {
  const {minStars} = aiOptions(q);
  const counts = new Map<string, {count: number; own: number}>(), works = {merged: 0, fixed: 0, renamed: 0};
  let total = 0, available = false;
  for (const [mapId, entry] of view ?? []) {
    if (entry.mode && !entry.own) available = true;
    if (minStars > 0 && !(entry.stars !== undefined && entry.stars >= minStars)) continue;
    total++;
    for (const work of worksOf(mapId)) works[work]++;
    const id = aiCategoryId(entry), count = counts.get(id) ?? {count: 0, own: 0};
    count.count++;
    if (entry.own) count.own++;
    counts.set(id, count);
  }
  return {available, total, categories: [...counts].map(([id, c]) => ({id, ...c})), works};
}

export function trainingLabelsRouter(dir: string, scanner: Library,
  predict: Predictor = getTrainingSuggestions, removed: Context['removed'] = () => [], excludedCopies: Context['excludedCopies'] = () => undefined) {
  const router = Router();
  const quality=qualityCache(dir), opened=openedEstimates();
  const shown:SuggestionSnapshot={revision:-1};
  // The library's "by AI" view reuses the training panel's caches. It is rebuilt only after a rating or
  // category change, a new recognition or quality model, or a scan that found changes.
  // Maps that were only deleted leave it, which takes no time.
  let view: {key: string; index: string; entries: Map<string, LibraryAiEntry>} | undefined;
  const libraryView = (shared?: DatabaseSync): ReadonlyMap<string, LibraryAiEntry> | undefined => {
    if (!scanner.isIndexReady()) return undefined;
    const db = shared ?? openStore(dir);
    try {
      const current = revision(db), index = scanner.getIndexStamp?.() ?? '';
      const features = statSync(join(dir, 'quality-features.json'), {throwIfNoEntry: false});
      const key = [current, recognitionStamp(dir), features?.mtimeMs ?? 0, features?.size ?? 0].join('/');
      const deleted = view?.key === key ? scanner.removedSince?.(view.index) : undefined;
      if (view && deleted) {
        for (const id of deleted) view.entries.delete(id);
        view.index = index;
        return view.entries;
      }
      const {categories, rows, stale, excluded} = currentLabels(db, scanner);
      const library = scanner.getAllEntries().map(e => scanner.getMapEntryWithUserData(e.id) ?? e);
      let predictions: ReadonlyMap<string, TrainingSuggestion> = new Map();
      try { predictions = predict(dir, library, rows, categories); }
      catch (error) { logOnce('Categories by the AI are not available', error); } // Maps without your category stay "not analysed".
      let taste: ReturnType<typeof quality> | undefined;
      try { taste = quality(library, current, rows, stale, excluded); }
      catch (error) { logOnce('Star estimates are not available', error); }
      const entries = new Map<string, LibraryAiEntry>();
      for (const e of library) {
        const label = rows.get(e.id), ai = predictions.get(e.id), hint = taste?.hints.get(e.id) ?? taste?.rated.get(e.id), stars = label?.rating || hint?.stars;
        entries.set(e.id, {mode: label?.mode ?? ai?.mode, confidence: label?.mode ? 1 : ai?.confidence ?? 0,
          own: !!label?.mode, ...(stars ? {stars} : {}), ...(hint && {quality: hint})});
      }
      view = {key, index, entries};
      return entries;
    } finally {
      if (!shared) db.close();
    }
  };
  /** What the AI thinks of single maps, for places that show them outside the ratings window */
  const estimates = (db: DatabaseSync, ids: unknown): MapEstimates => {
    check(Array.isArray(ids) && ids.length <= 200);
    const view = libraryView(db);
    return {revision: revision(db), estimates: Object.fromEntries(ids.flatMap(id => {
      const quality = view?.get(String(id))?.quality;
      return quality ? [[id, quality] as const] : [];
    }))};
  };
  /** Rows of the map list with the owner's own stars and exclusions. They come from his ratings alone, so the list never waits for the AI. */
  const withRatings = (items: MapCompactEntry[]): MapCompactEntry[] => {
    let db: DatabaseSync | undefined;
    try {
      db = openStore(dir);
      const judged = new Map((db.prepare(`SELECT s.*,${MODE_COLUMN} AS mode FROM training_source s LEFT JOIN training_category c ON c.id=s.categoryId
        WHERE s.id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(items.map(item => item.id))) as (Stored & {mode: string | null})[]).map(stored => [stored.id, stored]));
      return items.map(item => {
        const stored = judged.get(item.id);
        return stored && sameMap(item, stored) ? {...item, ...(stored.rating && {rating: stored.rating}), ...(stored.mode === 'exclude' && {excluded: true})} : item;
      });
    } catch (error) {
      logOnce('The ratings for the map list cannot be read', error);
      return items;
    } finally { db?.close(); }
  };
  /** The maps of the library with what the owner said of them himself */
  const ownWords = (db: DatabaseSync) => {
    const said = new Map(storedRecords(db).map(record => [record.id, record]));
    return scanner.getAllEntries().map(entry => {
      const record = said.get(entry.id);
      return {id: entry.id, word: ownWordOf(record && sameMap(entry, record) ? {...record, category: record.mode} : undefined)};
    });
  };
  const allowedByOwnWord = (db: DatabaseSync, filter: OwnWordFilter) =>
    new Set(ownWords(db).filter(({word}) => allowsOwnWord(filter, word)).map(({id}) => id));
  const countOwnWords = (db: DatabaseSync): OwnWordCounts => {
    const counts = noOwnWords();
    for (const {word} of ownWords(db)) counts[word]++;
    return counts;
  };
  const lens = (db: DatabaseSync, q: MapQueryRequest): MapQueryLens | undefined => {
    const byView = libraryLens(needsView(q) ? libraryView(db) : undefined, q), wanted = cleanOwnWord(q.ownWord), own = wanted && allowedByOwnWord(db, wanted);
    return own ? {...byView, allow: byView?.allow ? new Set([...own].filter(id => byView.allow!.has(id))) : own} : byView;
  };
  /** The last lists that follow the ratings, each as it was when its first page was read: the map he has just rated must
   * not push the ones behind it over the edge of a page that is read later. */
  let lists: {key: string; state: string; lens: MapQueryLens & {snapshot: number}}[] = [], snapshots = Date.now();
  const listLens = (q: MapQueryRequest): MapQueryLens | undefined => {
    const wanted = cleanOwnWord(q.ownWord);
    if (!needsView(q) && !wanted) return undefined;
    const key = JSON.stringify([q.aiCategories, q.aiMinStars, wanted, q.sortField === 'rating']);
    const begun = lists.find(list => list.key === key && list.lens.snapshot === q.snapshot);
    if (begun) return begun.lens;
    const db = openStore(dir);
    try {
      if (needsView(q)) libraryView(db);
      const state = JSON.stringify([revision(db), needsView(q) && view?.key, scanner.getIndexStamp?.()]);
      let list = lists.find(one => one.key === key && one.state === state);
      if (!list) {
        list = {key, state, lens: {...lens(db, q), snapshot: ++snapshots}};
        lists = [list, ...lists].slice(0, 6);
      }
      return list.lens;
    } finally { db.close(); }
  };
  /** How long the lists of the maps are where the owner or the name says one thing and the AI another */
  const countGuesses = () => {
    const db = openStore(dir);
    try {
      const {categories, rows} = currentLabels(db, scanner), library = scanner.getAllEntries().map(e => scanner.getMapEntryWithUserData(e.id) ?? e);
      let predictions: ReadonlyMap<string, TrainingSuggestion> = new Map();
      try { predictions = predict(dir, library, rows, categories); }
      catch (error) { logOnce('Categories by the AI are not available', error); }
      const count = {ctfOrClimb: 0, mistakes: 0};
      for (const e of library) {
        const label = rows.get(e.id), ai = predictions.get(e.id);
        if (isMistake(label, ai)) count.mistakes++;
        else if (!label?.categoryId && ai?.mode === 'climb' && sourceSuggestion(e) === 'ctf') count.ctfOrClimb++;
      }
      return count;
    } finally { db.close(); }
  };
  const context = {dir, scanner, predict, shown, quality, opened, removed, excludedCopies, lens};
  /** The word that a map is junk, as the window would give it; a map he has excluded already stays as it is */
  const exclude = ({id, crc32, fileSize}: TrainingRef, expected?: number): TrainingEditResult => {
    const db = openStore(dir), map = {id, crc32, fileSize};
    try {
      db.exec('BEGIN IMMEDIATE');
      const now = revision(db), own = db.prepare('SELECT * FROM training_source WHERE id=?').get(id) as Stored | undefined;
      check(expected === undefined || expected === now, 'conflict', 409);
      if (own && sameMap(own, map) && excludedBytes(db).excludes(own)) return {revision: now, count: 0};
      const {id: categoryId} = db.prepare("SELECT id FROM training_category WHERE mode='exclude' ORDER BY id LIMIT 1").get() as {id: number};
      const result = edit(db, context, {kind: 'assign', categoryId, target: [map]}, now);
      db.exec('COMMIT');
      if (shown.revision === now) shown.revision = result.revision;
      return result;
    } finally {
      db.close();
    }
  };
  router.use(json({ limit: '12mb' }));
  router.use('/lists',savedRatingListsRouter(dir));
  router.use('/missing',missingRatingsRouter(dir));
  // Background checks should never load every map or change the database.
  router.get('/revision',(_req,res)=>{
    res.set('Cache-Control','no-store');
    let db:DatabaseSync|undefined;
    try {
      if(existsSync(storeFile(dir)))db=new DatabaseSync(storeFile(dir),{readOnly:true});
      res.json({revision:db?revision(db):0,modelStamp:recognitionStamp(dir),index:scanner.isIndexReady()?scanner.getIndexStamp?.():undefined,...(scanner.changing?.()&&{changing:true})});
    } catch (error) { logOnce('The ratings cannot be read', error); res.status(503).json({error:'storage'}); }
    finally { db?.close(); }
  });
  for (const operation of ['own-words','map','estimates','page','edit','rating-list'] as const) {
    router.post('/' + operation, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!scanner.isIndexReady()) { res.status(503).json({error:'index'}); return; }
      let db: DatabaseSync | undefined;
      try {
        check(req.body && typeof req.body === 'object');
        if (operation === 'page' && req.body.filter?.excludedCopies === true) await excludedCopies()?.search();
        db = openStore(dir);
        db.exec(operation === 'edit' ? 'BEGIN IMMEDIATE' : 'BEGIN');
        const response = operation === 'own-words' ? countOwnWords(db)
          : operation === 'map' ? judged(db, scanner, req.body.id)
          : operation === 'estimates' ? estimates(db, req.body.ids)
          : operation === 'page' ? page(db, context, req.body)
          : operation === 'rating-list' ? ratingList(db,context,req.body).preview
          : edit(db, context, req.body.edit, req.body.revision);
        db.exec('COMMIT');
        // Edits follow one another without a page between them: he still judges the suggestions he was shown.
        if (operation === 'edit' && shown.revision === req.body.revision) shown.revision = (response as TrainingEditResult).revision;
        res.json(response);
      } catch (e) {
        if (e instanceof LabelError) res.status(e.status).json({error:e.message});
        else if (e instanceof RatingsMissing) res.status(e.status).json({error:'missing'});
        else { console.error(`[Soldat Map Studio] Ratings (${operation}):`, e); res.status(500).json({error:'storage'}); }
      } finally {
        // Closing a connection rolls back any failed batch, including a failed COMMIT.
        db?.close();
      }
    });
  }
  return Object.assign(router, {libraryView: () => libraryView(), listLens, withRatings, exclude, countGuesses});
}
