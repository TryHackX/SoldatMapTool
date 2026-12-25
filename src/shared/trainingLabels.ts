import type { MapCompactEntry, MapQueryRequest } from './apiTypes';
import type { OwnWordCounts, OwnWordFilter } from './ownWord';
import type { TrainingBrowse, TrainingBrowseStep } from './trainingBrowse';
import type { TextKey } from './i18n';

// Append only. The first six positions are the original category IDs.
// Recognition classes are independent of the four playable generator modes.
export const EXTRA_MODES = ['db','inf','htf','sniper','hns','zombie','rpg','weapon_arena','sports_fun','realistic','volleyball','kb'] as const;
export type ExtraMode = typeof EXTRA_MODES[number];
export const EXTRA_NAMES:Record<ExtraMode,TextKey> = {
  db:'db_dodgeball', inf:'inf_infiltration', htf:'htf_hold_the_flag',
  sniper:'longshot_sniper', hns:'hns_hide_seek', zombie:'zombie', rpg:'rpg',
  weapon_arena:'weapon_arenas', sports_fun:'sports_fun', realistic:'realistic_tactical',
  volleyball:'volleyball', kb:'kb_knife_basketball',
};
export function extraMode(mode:unknown):mode is ExtraMode {
  return typeof mode==='string' && Object.hasOwn(EXTRA_NAMES,mode);
}
/** Source ratings use half-star steps from 0.5 to 5. Zero or no value means unrated. */
export function isStarRating(x:unknown):x is number {
  return typeof x==='number' && Number.isFinite(x) && x>=0.5 && x<=5 && Number.isInteger(x*2);
}
/** A whole star also matches the half above it (4 matches 4 and 4.5),
 * and a half value matches exactly. */
export function ratingMatches(rating:number,filter:number) {
  return Number.isInteger(filter) ? rating>=filter && rating<filter+1 : rating===filter;
}
export const TRAINING_MODES = ['ctf', 'symmetric', 'trenchwars', 'climb', 'other', 'exclude', 'rscs', ...EXTRA_MODES] as const;
export const RECOGNITION_MODES = ['ctf','symmetric','climb','trenchwars','other','rscs', ...EXTRA_MODES] as const;
export const RSCS_CATEGORY = 'RSCS (Counter-Strike)';
export type TrainingMode = typeof TRAINING_MODES[number];
export type SuggestedMode = Exclude<TrainingMode, 'exclude'>;
/** What every window calls a mode. The Map AI (mapgen/api.ts) also says what the short ones stand for. */
export const MODE_NAMES:Record<TrainingMode,TextKey> = {
  ctf:'ctf', symmetric:'dm', trenchwars:'trenchwars', climb:'climb', other:'other_modes', exclude:'exclude_from_training', rscs:'rscs',
  ...EXTRA_NAMES,
};
export function generatorMode(mode:TrainingMode) {
  return mode==='rscs'||extraMode(mode)?'other':mode;
}
export interface TrainingLabel { mode?: TrainingMode; rating?: number; category?: string }
export interface TrainingSourceLabel extends TrainingLabel { categoryId?: number }
/** 'differs': the maps with stars where these and the estimate are furthest apart. The others order the maps without stars. */
export type QualityOrder='best'|'weak'|'uncertain'|'useful'|'differs';
/** An estimate as the screen shows it */
export const shownStars=(stars:number)=>Math.round(stars*10)/10;
/** What the AI thinks of a map. For one with stars of the owner: what it would think if he had not given them. */
export interface QualityHint {
  stars:number;
  /** The estimate when the ratings window was opened, when the screen showed another number then */
  was?:number;
  mode:SuggestedMode;
  inMode:number;
  uncertainty:number;
  tentative:boolean;
}
interface QualityValidation { count:number; error:number; baseline:number; withinOne:number }
export interface QualityReport {
  ratings:number;
  families:number;
  detailed:boolean;
  suggested:number;
  validation?:QualityValidation;
  byMode?:Partial<Record<SuggestedMode,QualityValidation>>;
}
export interface TrainingSuggestion {
  mode: SuggestedMode;
  confidence: number;
  alternative?: { mode: SuggestedMode; confidence: number };
  examples: number;
  categoryId?: number;
  originalMode?: SuggestedMode;
}
export const LOW_TRAINING_CONFIDENCE = 0.65;
export interface TrainingCategory {
  id: number;
  name: string;
  mode: TrainingMode;
  builtIn: boolean;
  count: number;
}
export type TrainingRef = Pick<MapCompactEntry, 'id' | 'crc32' | 'fileSize'>;
export type TrainingMap = TrainingRef & Pick<MapCompactEntry,
  'baseName' | 'sourceLabel' | 'title' | 'modeGroupName' | 'hasThumbnail'> & {
    categoryId: number;
    rating: number;
    quality?:QualityHint;
    suggestion?: SuggestedMode;
    ai?: TrainingSuggestion;
    rscsCandidate?: boolean;
    candidate?: ExtraMode;
    previous?: { categoryId?: number; rating?: number };
    /** Not excluded itself, but a map with the same bytes is, so no training uses it */
    barred?: boolean;
    /** Barred by what the owner excluded before: no map of the library has these bytes and is excluded */
    excludedBefore?: boolean;
    /** Not judged, and a copy of a map the owner excluded (leftOutMaps.ts: copiesOfExcluded): the name of that one, and the
     * file keys of all such pairs, by which "keep it in the training" is remembered */
    excludedCopy?: { name?: string; pairs: Array<[string, string]> };
    /** It came with the game: the junk key asks before it takes it */
    isVanillaMap?: boolean;
    noPrefix: boolean;
  };
export interface TrainingFilter {
  reviewList?:string;
  qualityOrder?:QualityOrder;
  query?: MapQueryRequest;
  onlyId?: string;
  search?: string;
  ownWord?: OwnWordFilter;
  categoryId?: number;
  rating?: number;
  /** Maps whose category of the owner differs from the original suggestion */
  corrected?: boolean;
  mode?: TrainingMode;
  suggested?: SuggestedMode;
  aiMode?: SuggestedMode;
  uncertain?: boolean;
  disagreement?: boolean;
  noPrefix?: boolean;
  needsReview?: boolean;
  stale?: boolean;
  excludedCopies?: boolean;
  /** Maps whose category of the owner is another one than the AI thinks, the surest guesses first */
  mistakes?: boolean;
  rscsCandidates?: boolean;
  candidatesFor?: ExtraMode;
}
export const TRAINING_PAGE_SIZE = 18;
// Recognition skips use the content key. Rating skips are per labelled
// file, since two copies can have different ratings or categories.
// Neither kind of skip changes batch selections or the training database.
export interface DeferredMaps { modelStamp: string; keys: string[] }
export function validDeferredMaps(value:unknown): value is DeferredMaps {
  const item=value as DeferredMaps;
  return !!item&&typeof item.modelStamp==='string'&&Array.isArray(item.keys)&&
    item.keys.every(key=>typeof key==='string'&&/^(?:[a-f0-9]{1,8}\/\d{1,16}|r\/[a-f0-9]{24})$/.test(key));
}
/** How many maps, or groups of maps, the lists worth looking through have */
export interface LookThrough { ctfOrClimb: number; mistakes: number; sameGround: number }

/** What the owner said of one map, for its details in the library */
export interface JudgedMap {
  revision: number;
  categories: TrainingCategory[];
  map: TrainingRef & Pick<TrainingMap, 'baseName' | 'categoryId' | 'rating' | 'previous' | 'barred' | 'excludedBefore'>;
}
/** What the AI thinks of the maps asked for, by their id; the revision is that of the ratings it learned from */
export interface MapEstimates { revision: number; estimates: Record<string, QualityHint> }
export interface MapReviewQueue {
  available: number;
  deferred: number;
  next?: TrainingMap & { reviewKey: string };
  /** The map that most likely comes after it */
  following?: string;
}
/** The order of the sheet of pictures: that of the list or of the queue of maps without stars */
export interface SheetRequest { seed?: string; hideRated?: boolean; queue?: boolean;
  /** Pictures on one sheet, and the map whose sheet is shown first */
  size: number; from?: string }
/** So many pictures one sheet has at most */
export const SHEET_MOST = 40;
export interface TrainingPageRequest {
  filter: TrainingFilter;
  offset?: number;
  pin?: string|null;
  deferred?: DeferredMaps;
  ratingDeferred?: DeferredMaps;
  /** Keys of maps that come last in their queue, in this order */
  later?: string[];
  /** The order of the sheet is wanted. `also` in the answer then holds the maps of its first two sheets. */
  sheet?: SheetRequest;
  /** Maps to answer with as well, wherever they stand */
  also?: string[];
  /** `since` of the first page this window got */
  since?: number;
  /** Show the page containing this map. Missing IDs fall back to offset. */
  resumeId?: string;
  /** In list review, start the rating queue here and wrap around once. */
  queueStart?: string;
  /** The preview's own walk (shuffled or without rated maps). The page items keep list order. */
  browse?: TrainingBrowse;
}
export interface TrainingPage {
  quality?:QualityReport;
  listProgress?:{total:number;unrated:number};
  listOmitted?:number;
  undo?: { revision:number; count:number; id:string; categoryId?:number|null; rating?:number|null };
  revision: number;
  selection: string;
  /** Maps of the whole selection that have a category of the owner, by its id */
  labelled?: Record<number, number>;
  total: number;
  /** What the owner said of the maps that pass every other filter */
  ownWords?: OwnWordCounts;
  offset: number;
  items: TrainingMap[];
  categories: TrainingCategory[];
  aiState: 'ready' | 'empty' | 'error';
  /** Labelled maps whose file changed */
  stale?: number;
  rscs?: { assigned: number; candidates: number };
  additional?: Record<ExtraMode,{assigned:number;candidates:number}>;
  review?: MapReviewQueue;
  ratings?: MapReviewQueue;
  modelStamp?: string;
  browse?: TrainingBrowseStep<TrainingMap>;
  also?: TrainingMap[];
  /** The ids of all maps of the sheet in their order */
  sheet?: string[];
  /** The revision whose estimates `was` and `moved` start from */
  since?: number;
  /** How many maps the screen shows another estimate for since then, and the ones that moved most */
  moved?: { count: number; most: { map: TrainingMap; from: number; to: number }[] };
}
export type TrainingEdit =
  | { kind: 'undo'; assignment: number }
  | { kind: 'category'; id?: number; name: string; mode: TrainingMode }
  | { kind: 'remove'; id: number }
  | { kind: 'assign'; categoryId?: number; rating?: number;
      /** Takes the exclusion off all other maps with the same bytes */
      lift?: true;
      target: TrainingRef[] | { filter: TrainingFilter; selection: string } | { list: string; overwrite: boolean; selection: string; overwriteCategory?: boolean } };
export interface TrainingEditResult { revision: number; count: number; categoryId?: number;
  /** Maps of the target that were left as they are: excluded ones, or for an undo those changed or deleted since */
  left?: number;
  /** After an exclusion: maps with the same ground that the owner has not judged, for the question about them */
  copies?: (TrainingRef & Pick<MapCompactEntry, 'baseName'>)[] }

export interface RatingCount { records: number; excluded: number }
/** Many ratings and categories the last training knew are gone from the store: an older or an empty file took
 * its place. Trainings wait until the owner adds them again or says that they are meant to be gone. */
export interface MissingRatings {
  trainedAt: number;
  /** Records the last training knew */
  total: number;
  lost: number;
  /** Maps the last training knew as excluded, which it would learn from now */
  freed: number;
  /** The file itself cannot be read */
  damaged?: true;
  /** Records that are there, with another rating or category than the last training knew */
  changed: number;
  now: RatingCount;
  /** With the lost records and exclusions added */
  added: RatingCount;
  /** With the changed ones as the last training knew them as well */
  full: RatingCount;
}
