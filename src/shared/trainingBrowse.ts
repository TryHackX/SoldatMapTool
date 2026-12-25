// Stepping order for the large map preview. The library list keeps its own order; only the
// preview walks a shuffled or unrated-only view of the same filtered maps.

/** current: the map on screen. It stays in the walk even when rated, so new stars stay visible
 * until the user moves on. after: the map that followed it, used if it leaves the filter. */
export interface TrainingBrowse { current:string; seed?:string; hideRated?:boolean; after?:string }
export interface TrainingBrowseStep<T> { position:number; total:number; current?:T; previous?:T; next?:T }

const SEED=/^[a-z0-9]{1,32}$/;
export const validBrowseSeed=(seed:unknown):seed is string=>typeof seed==='string'&&SEED.test(seed);
export function validBrowse(value:unknown):value is TrainingBrowse {
  const item=value as TrainingBrowse;
  const id=(x:unknown)=>typeof x==='string'&&x.length>0&&x.length<=2048;
  return !!item&&typeof item==='object'&&id(item.current)&&(item.after===undefined||id(item.after))&&
    (item.seed===undefined||validBrowseSeed(item.seed))&&(item.hideRated===undefined||typeof item.hideRated==='boolean');
}
export function newBrowseSeed(previous?:string) {
  for(;;){
    const words=crypto.getRandomValues(new Uint32Array(2));
    const seed=Array.from(words,w=>w.toString(36)).join('');
    if(seed!==previous)return seed;
  }
}
/** A stable pseudo-random key per map: the order depends only on seed and id, so it survives
 * reloads and does not reshuffle when maps are added, removed or rated. */
export function shuffleKey(seed:string,id:string) {
  let h=0x811c9dc5;
  const text=seed+'\u0000'+id;
  for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,0x01000193);}
  h^=h>>>16;h=Math.imul(h,0x85ebca6b);h^=h>>>13;h=Math.imul(h,0xc2b2ae35);h^=h>>>16;
  return h>>>0;
}
type Keyed={key:number;id:string};
const byKey=(a:Keyed,b:Keyed)=>a.key-b.key||(a.id<b.id?-1:a.id>b.id?1:0);

/** `items` (already in list order) in the order the preview and the sheet of pictures go through them. */
export function browseOrder<T extends {id:string}>(items:readonly T[],{current,seed,hideRated}:Partial<TrainingBrowse>,rated:(item:T)=>boolean):T[] {
  const order=hideRated?items.filter(item=>item.id===current||!rated(item)):[...items];
  return seed?order.map(item=>({item,id:item.id,key:shuffleKey(seed,item.id)})).sort(byKey).map(k=>k.item):order;
}

/** The walk over `items` and the current map's place in it. */
export function browseStep<T extends {id:string}>(items:readonly T[],browse:TrainingBrowse,rated:(item:T)=>boolean):TrainingBrowseStep<T> {
  const {current,seed,after}=browse;
  const order=browseOrder(items,browse,rated);
  let position=order.findIndex(item=>item.id===current);
  // The map left the filter (for example excluded from training): continue with the one after it.
  if(position<0&&after)position=order.findIndex(item=>item.id===after);
  if(position<0&&seed){
    const gone={key:shuffleKey(seed,current),id:current};
    position=order.findIndex(item=>byKey({key:shuffleKey(seed,item.id),id:item.id},gone)>0);
    if(position<0)position=order.length-1;
  }
  if(position<0)position=0;
  if(!order.length)return {position:-1,total:0};
  return {position,total:order.length,current:order[position],previous:order[position-1],next:order[position+1]};
}
