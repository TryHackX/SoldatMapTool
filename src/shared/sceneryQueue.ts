import type { VisualItem, VisualModel } from './visualModel';

export const SCENERY_BATCH_SIZE=8;

/** Close scores are tied at 0.1 percentage point resolution, then the
 * more frequently used graphic goes first. Never ask about a copy of
 * anything that has been reviewed (including an exclusion). */
export function sceneryQueue(model:VisualModel, skipped:ReadonlySet<string>=new Set(), limit=SCENERY_BATCH_SIZE):VisualItem[]{
  if(limit<=0)return [];
  const blocked=new Set(skipped);
  const items=[];
  for(const item of model.items.concat(model.extra??[])){
    const s=item.suggestion;
    if(!item.roles||!s)continue;
    if(item.review||item.inspected){blocked.add(s.id);continue;}
    const gap=s.top-s.next;
    if(gap>.2)continue;
    items.push({item,s,gap,band:Math.floor(gap*1000),uses:item.counts.reduce((sum,n)=>sum+n,0)});
  }
  items.sort((a,b)=>a.band-b.band||b.uses-a.uses||a.gap-b.gap||a.item.name.localeCompare(b.item.name,'en'));
  const selected:VisualItem[]=[],later:VisualItem[]=[];
  const pairs=new Set<string>();
  for(const {item,s} of items){
    if(blocked.has(s.id))continue;
    blocked.add(s.id);
    // Mix confusions in each small batch. Keep the rest available even
    // when the entire remaining library is a single pair of categories.
    const pair=[s.first,s.second].sort().join('/');
    if(pairs.has(pair))later.push(item);
    else {pairs.add(pair);selected.push(item);}
    if(selected.length>=limit)break;
  }
  return selected.concat(later.slice(0,limit-selected.length));
}
