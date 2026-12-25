import type { SceneryRole } from './courseScenery';
import type { VisualItem } from './visualModel';

export const SCENERY_LABELS=['tree','canopy','bush','grass','vine','rock','base','supply','fence','landmark',
  'beam','wall','bridge','ladder','light','cloud','sun','moon','glow','shadow','landscape','water','surface',
  'sign','lettering','sprite','symbol','weapon','mask','scene','vehicle','aircraft','furniture','machine','cable',
  'decal','remains','animal','door'] as const;
export type SceneryLabel=typeof SCENERY_LABELS[number];
export const SCENERY_MOUNTS=['tree','canopy','landmark','bush','grass','rock','base','supply','fence','cloud',
  'sun','moon','shadow','vine','glow','panel','girder','ladder','panorama'] as const satisfies readonly SceneryRole[];
const mapping:Partial<Record<SceneryLabel,SceneryRole>>={
  light:'landmark',surface:'panel',wall:'panel',beam:'girder',bridge:'girder',water:'panel',landscape:'panorama',
  sign:'landmark',mask:'panel',lettering:'supply',sprite:'supply',symbol:'supply',weapon:'supply',scene:'supply',
  vehicle:'base',aircraft:'cloud',furniture:'supply',machine:'landmark',cable:'vine',decal:'panel',
  remains:'supply',animal:'supply',door:'panel',
};
export function mountForLabel(label:SceneryLabel):SceneryRole {
  return mapping[label]??label as SceneryRole;
}

/** What the owner says about a picture. `usage`: `manual` and `exclude` keep it out of generated maps; the
 * window writes `manual`, and `exclude` from an older version also hides it from the editor's suggestions. */
export interface SceneryReview { label:SceneryLabel; mount:SceneryRole; usage:'auto'|'manual'|'exclude';
  /** The owner only said whether the picture may be used, on a map where he saw it. What it shows is a guess,
   * so nothing learns from it, and the picture still counts as not reviewed. */
  guessed?:true }
/** A stored review as it was before a change, to put it back. `stored` is null where there was none, `made` is what the
 * change wrote: only while that still stands there may the old one come back. */
export interface ReviewBefore { name:string; size:number; mtime:number; stored:string|null; made:string }
/** What the program knows of a picture that a map draws. `count`: how many pictures of this computer are left out in all. */
export interface PictureUse { barred:boolean; count:number; undo?:ReviewBefore[] }

/** What the review window starts with. Whether an unreviewed picture is used is what the Map AI does with it
 * (`barred`), so confirming a description changes nothing else. */
export function defaultReview(a:VisualItem):SceneryReview {
  if(a.review)return {...a.review};
  const usage=a.barred?'manual':'auto';
  if(a.learnedReview)return {...a.learnedReview,usage};
  const mount=a.mount??a.roles?.[0]?.role??'supply';
  const label=SCENERY_LABELS.find(l=>l===a.label)??SCENERY_LABELS.find(l=>mountForLabel(l)===mount)??'supply';
  return {label,mount,usage};
}

/** Only these fields are ever stored. Reviews of older versions hold more, which is passed over. */
export function parseReview(value:unknown):SceneryReview|undefined {
  const v=value as SceneryReview;
  if(!v||!SCENERY_LABELS.includes(v.label)||!SCENERY_MOUNTS.includes(v.mount)||!['auto','manual','exclude'].includes(v.usage))return;
  return {label:v.label,mount:v.mount,usage:v.usage,...(v.guessed===true?{guessed:true as const}:{})};
}

// Edges of the supervised nearest-neighbour graph, learned from image embeddings.
// Only persist references. A deleted or edited example must stop influencing matches.
export interface SceneryLesson {from:string;target:string;fingerprint:string;confidence:number}
