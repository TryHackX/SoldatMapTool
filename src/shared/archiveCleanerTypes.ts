export interface ArchiveCleanerIssue {
  path: string;
  reason: string;
}

/** Why a map of the source is not in the clean copy: deleted in the program, or in the Exclude category */
export type LeftOutReason = 'removed' | 'excluded';

export interface ArchiveCleanerProgress {
  phase?: string;
  entries?: number;
  maps?: number;
}

export interface ArchiveCleanerSummary {
  maps: number;
  readyMaps: number;
  incompleteMaps?: number;
  unresolvedMaps: number;
  duplicateMaps: number;
  leftOutMaps?: number;
  assets: number;
  duplicateAssets: number;
  renamedAssets: number;
  issues: number;
  coverageIssues?: number;
  repairedProps?: number;
  repairedSectorMaps?: number;
  rewrittenReferences?: number;
  removedUnusedScenery?: number;
  /** Bytes the analysis keeps on the disk, and bytes the export writes */
  storedBytes?: number;
  exportBytes?: number;
}

export type ArchiveCleanerStatus = 'scanning' | 'ready' | 'exporting' | 'complete' | 'cancelled' | 'failed';

export interface ArchiveCleanerJob {
  id: string;
  source: string;
  includeMissing?: boolean;
  includeInstalledMaps?: boolean;
  /** Also the maps the user deleted or excluded; otherwise they are left out and counted */
  includeRemoved?: boolean;
  versionsReport?: boolean;
  includeLoose: boolean;
  includeArchives: boolean;
  portableAssetNames?: boolean;
  shortMapNames?: boolean;
  status: ArchiveCleanerStatus;
  /** The user asked to stop, and the job has not ended yet */
  cancelling?: boolean;
  progress?: ArchiveCleanerProgress;
  summary?: ArchiveCleanerSummary;
  examples?: ArchiveCleanerIssue[];
  /** Maps of the Soldat installation that could not be read and are not in the clean copy */
  skippedInstalled?: ArchiveCleanerIssue[];
  outputPath?: string;
  /** The exported folder is no longer where it was written */
  outputMissing?: boolean;
  error?: string;
}

/** File name of the map versions report in the report/ folder of an exported clean copy */
export const MAP_VERSIONS_REPORT = 'map-versions.csv';
