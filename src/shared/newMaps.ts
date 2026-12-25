/** Maps of a downloaded pack (ZIP, RAR, 7z or loose files) that can be added to the game folder */
import type { LibraryUndo } from './apiTypes';

/** Files the window for new maps takes: archives with their further volumes, and loose maps with their pictures */
export const PACK_FILE = /\.(?:zip|smap|rar|7z|r\d\d|7z\.\d{3}|pms|bmp|png|jpe?g|gif|tga)$/i;

/** A map of a pack that is not offered: the library has it, he deleted or excluded it, or no game loads it */
export interface LeftOutMap {
  name: string;
  why: 'library' | 'deleted' | 'excluded' | 'broken';
  /** The map of the library it is a copy of, when that has another name */
  as?: string;
  /** What is wrong with a broken one */
  reason?: string;
}

export interface NewMap {
  /** It is called by this wherever a map of the library is called by its id */
  id: string;
  /** The name it gets in the library, and the one it has in the pack when that is another one */
  name: string;
  inPack?: string;
  size: number;
  polygons: number;
  /** Pictures neither the pack nor the game has */
  missing: string[];
  /** So many of its pictures get another name, because the game has other pictures under theirs */
  renamed: number;
  /** The map of the library it is most like, 0 to 1 */
  like?: { id: string; name: string; score: number };
  /** The game may not load it: it is over a limit or partly damaged */
  doubtful?: true;
  /** It is in the library by now */
  added?: true;
}

/** What is known of a pack so far */
export interface NewMapsReading {
  id: string;
  step: 'waiting' | 'reading' | 'comparing' | 'ready' | 'failed';
  /** Files of the pack that were read */
  files: number;
  /** Those that are like no map of the library first */
  maps: NewMap[];
  leftOut: LeftOutMap[];
  /** Parts of the pack that could not be read, and why */
  unread: Array<{ path: string; reason: string }>;
  error?: string;
}

/** A pack that was added some time ago and can still be taken back */
export interface AddedPack {
  /** What `LibraryUndo.added` takes */
  folder: string;
  name: string;
  at: number;
  /** So many of its maps are still where they were put */
  maps: number;
  /** The program ended before all its maps were there */
  unfinished?: true;
  /** It was being taken back, and not everything could be removed */
  takingBack?: true;
}

export interface NewMapsAdded {
  /** `from` is the id the map had in the pack */
  added: Array<{ id: string; name: string; from: string }>;
  /** Everything that was written, with its folder */
  files: string[];
  failed: Array<{ name: string; error: string }>;
  undo?: LibraryUndo;
}
