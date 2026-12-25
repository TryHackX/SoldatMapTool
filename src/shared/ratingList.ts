export interface RatingListReport {
  /** Nonempty items, including repeated occurrences. */
  total:number;
  duplicates:number;
  eligible:number;
  /** Existing ratings different from the requested rating. */
  existing:number;
  same:number;
  excluded:number;
  stale:number;
  invalid:number;
  missing:string[];
  ambiguous:string[];
  matched:string[];
}

export interface RatingListOptions {
  rating?:number;
  overwrite:boolean;
  categoryId?:number;
  overwriteCategory?:boolean;
}

export interface RatingListPlan extends RatingListReport {
  /** The plan keeps all safe matches available for individual review. */
  unrated:number;
  categoryChanges:number;
  categoryConflicts:number;
  ratingChanges:number;
  /** Unique maps with one or both fields changing. */
  changed:number;
  /** Names with a different manual category, even if overwrite is enabled. */
  conflicts:string[];
}
