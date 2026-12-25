import type { LanguageFile } from './i18n';
import { markPattern } from './nameMarks';

/** Mark authored draft/version labels without matching ordinary names such as "Contest". */
export function isDraftName(name:string,marks?:LanguageFile['marks']) {
  const stem=name.split(/[\\/]/).at(-1)!.replace(/\.(?:pms|png|bmp|jpg|jpeg|gif|tga)$/i,'');
  return markPattern(String.raw`(?:^|[^a-z0-9])(?:wip|alpha|beta|draft|rough|prototype|test|tmp|temp|backup|bak<draft>)(?:[ _.-]?\d+)?(?:$|[^a-z0-9])`,'i',marks).test(stem)
    || /(?:^|[ _.-])(?:rc|rev|v)\d+(?:[._-]\d+)*(?:$|[^a-z0-9])/i.test(stem);
}

export const similarityCriteria=['names','shape','sceneryNames','sceneryImages','texture','counts'] as const;
export type SimilarityCriterion=typeof similarityCriteria[number];
export type DraftFilter = 'all' | 'only' | 'exclude';
export function matchesDraftFilter(filter: DraftFilter, hasDraft: boolean) {
  if (filter === 'only') return hasDraft;
  if (filter === 'exclude') return !hasDraft;
  return true;
}
export interface LibraryPair {
  kind?: 'scenery';
  leftId:string; rightId:string; leftName:string; rightName:string; leftCrc:number; rightCrc:number;
  leftHasThumbnail:boolean; rightHasThumbnail:boolean; score:number; reasons:SimilarityCriterion[];
  sceneries:{left:string;right:string}[];
}
