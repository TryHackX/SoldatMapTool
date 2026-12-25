/** Ticked maps made ready for a game server in one run: repaired copies, checked, in one pack */

/** One portion of the run; the page sends the next one until every map has had its turn */
export interface ServerMapsRequest {
  maps: Array<{
    id: string;
    /** The layers of this map were merged into this folder of the run */
    merged?: string;
    /** Why they were not, although it was asked for */
    notMerged?: string;
  }>;
}

export interface ServerMap {
  id: string;
  name: string;
  /** Name of the file in the pack; none for a map that is left out */
  fileName?: string;
  state: 'fine' | 'repaired' | 'left-out';
  /** What was done, in finished sentences */
  done: string[];
  /** What the owner should know, or why the map is left out */
  notes: string[];
}

export interface ServerPack {
  outputPath: string;
  fileName: string;
  sizeBytes: number;
  fileCount: number;
  downloadUrl: string | null;
  /** The list of all maps as a text file beside the pack */
  reportPath: string;
  warnings: string[];
}

export interface ServerMapsAdded {
  added: string[];
  failed: Array<{ name: string; error: string }>;
}
