import type { ChoicePoint, EditorChoice } from '@shared/editorChoices';
import { terrainKey } from '@shared/terrainKey';
import { computePropAabb, fitsPascalShortString, type PmsMapData, type PmsProp } from '@shared/pmsParser';
import { hasTunnelDraft, type EditorDocumentSnapshot, type EditorHistoryEntry, type PropDrawOrderDirection, type StepName } from './EditorDocument';
import type { TextKey } from '../i18n';

export const lessonModes=['ctf','symmetric','climb','trenchwars','rscs','other'] as const;
export type LessonMode=typeof lessonModes[number];
export function probableMode(doc:EditorDocumentSnapshot,hint?:string):LessonMode {
  // The lesson API groups modes outside its six choices under Other.
  if(doc.mapAiMode)return lessonModes.find(mode=>mode===doc.mapAiMode)??'other';
  const map=doc.map;
  if(map.editorTunnels?.length||hasTunnelDraft(map))return 'climb';
  if(hint&&hint!=='other'&&lessonModes.includes(hint as LessonMode))return hint as LessonMode;
  const name=doc.currentBaseName;
  if(/^(ctf_)?(kz|climb|kree|jump|maxu)_/i.test(name))return 'climb';
  if(/^(ctf_)?t?tw_/i.test(name))return 'trenchwars';
  if(/^ctf_/i.test(name))return 'ctf';
  if(/^dm_/i.test(name)||hint==='dm')return 'symmetric';
  return 'other';
}

const usable=(s:string,n:number)=>s.trim()===s&&fitsPascalShortString(s,n)&&/^[^\\/:*?"<>|\x00-\x1f]+\.(?:png|bmp|jpe?g|gif|tga)$/i.test(s);
export function point(map:PmsMapData,p:PmsProp,b:PmsMapData['polyBounds']):ChoicePoint|undefined{
  const file=map.scenery[p.style-1]?.filename;
  if(!file||!usable(file,50)||!p.active||!Number.isInteger(p.level)||p.level<0||p.level>2)return;
  const a=computePropAabb(p);
  const x=((a.left+a.right)/2-b.left)/Math.max(1,b.width);
  const y=((a.top+a.bottom)/2-b.top)/Math.max(1,b.height);
  const width=Math.abs((p.width||64)*p.scaleX),height=Math.abs((p.height||64)*p.scaleY);
  if(!Number.isFinite(x+y+width+height+p.rotation)||Math.max(Math.abs(x),Math.abs(y))>10||
    Math.min(width,height)<.01||Math.max(width,height)>100000)return;
  const angle=p.rotation+(p.scaleY<0?Math.PI:0);
  return {file,x,y,width,height,angle:Math.atan2(Math.sin(angle),Math.cos(angle)),
    rgba:[p.color.r,p.color.g,p.color.b,p.alpha],
    flip:(p.scaleX<0)!==(p.scaleY<0),level:p.level};
}

/** The step in the history when a proposal of the Map AI is taken (decoration.ts), and the identity of the scenery it added:
 * the owner chose none of it piece by piece, so no lesson learns it. */
export const DECORATED:StepName='decorate_with_the_map_ai';
/** The same for a part of the map that was drawn again (usePartRedraw.ts), which also takes scenery away. */
export const REDRAWN:StepName='draw_a_part_again';
/** The steps that draw scenery earlier or later */
export const ORDER_STEPS={front:'scenery_order_front',forward:'scenery_order_forward',backward:'scenery_order_backward',back:'scenery_order_back'} satisfies Record<PropDrawOrderDirection,TextKey>;
const NOT_CHOSEN=-2;
export function lessonStart(doc:EditorDocumentSnapshot) {
  return Math.max(doc.undoStack.at(-1)?.id??0,doc.redoStack[0]?.id??0);
}

// A PMS has positional indices, not stable object ids. Replay just the structural
// edits to keep original identities across deletions, reordering and dragging.
export function advance(ids:number[],step:Pick<EditorHistoryEntry,'label'|'beforeMap'|'afterMap'|'beforeSelection'|'afterSelection'|'propOrigins'>){
  const before=step.beforeMap.props,after=step.afterMap.props;
  if(before===after)return ids;
  const redrawn=step.label===REDRAWN,fresh=step.label===DECORATED||redrawn?NOT_CHOSEN:-1;
  // An edit of both halves puts images between the props: the step itself records where each one came from.
  if(step.propOrigins?.length===after.length)return step.propOrigins.map(origin=>origin<0?fresh:ids[origin]??-1);
  if(Object.values<StepName>(ORDER_STEPS).includes(step.label)){
    const old=new Set(step.beforeSelection.props),next=new Set(step.afterSelection.props);
    const chosen=ids.filter((_,i)=>old.has(i)),rest=ids.filter((_,i)=>!old.has(i));
    let i=0,j=0;
    return after.map((_,k)=>next.has(k)?chosen[i++]:rest[j++]);
  }
  // What was drawn again comes after all that stayed.
  if(after.length<before.length||redrawn){
    const removed=new Set(step.beforeSelection.props);
    if(!redrawn&&before.length-removed.size===after.length)
      return ids.filter((_,i)=>!removed.has(i));
    // Bulk cleanup can remove invalid entries outside of the selection.
    let cursor=0;
    return after.map(p=>{
      while(cursor<before.length){
        const index=cursor++,q=before[index];
        if(p.x===q.x&&p.y===q.y&&p.rotation===q.rotation&&p.scaleX===q.scaleX&&p.scaleY===q.scaleY)return ids[index];
      }
      return fresh;
    });
  }
  if(after.length===before.length)return ids;
  return ids.concat(Array(after.length-before.length).fill(fresh));
}
function same(a:ChoicePoint,b:ChoicePoint){
  return a.file.toLowerCase()===b.file.toLowerCase()&&a.level===b.level&&a.flip===b.flip&&Math.abs(a.x-b.x)<1e-7&&Math.abs(a.y-b.y)<1e-7&&
    Math.abs(a.width-b.width)<.0001&&Math.abs(a.height-b.height)<.0001&&Math.abs(a.angle-b.angle)<1e-6&&
    a.rgba?.join()===b.rgba?.join();
}
/** Steps that put another whole map in the place of the open one */
const WHOLE_MAP:StepName[]=['rebuild_climb_tunnel','open_an_earlier_save','put_back_an_earlier_save'];
export function collectChoices(history:EditorHistoryEntry[],start:number,mode:string){
  const changes=history.filter(e=>e.id>start&&e.beforeMap.props!==e.afterMap.props);
  // Whole-map rebuilds must never teach hundreds of unintended rejections.
  const steps=changes.slice(changes.findLastIndex(e=>WHOLE_MAP.includes(e.label))+1);
  const examples:EditorChoice[]=[];
  let skipped=0;
  if(!steps.length)return {examples,skipped};
  const base=steps[0].beforeMap,final=steps[steps.length-1].afterMap;
  // What a redrawn part took away was not taken out by the owner.
  const seen=new Set<number>();
  const ids=steps.reduce((now,step)=>{
    const next=advance(now,step),left=new Set(next);
    if(step.label===REDRAWN)for(const id of now)if(!left.has(id))seen.add(id);
    return next;
  },base.props.map((_,i)=>i));
  for(const id of ids)seen.add(id);
  const texture=usable(final.texture,24)?final.texture:'';
  const terrain=terrainKey(final);
  function emit(p?:PmsProp,q?:PmsProp){
    if(p===q)return;
    const before=p&&point(base,p,final.polyBounds),after=q&&point(final,q,final.polyBounds);
    if((p&&!before)||(q&&!after)){skipped++;return;}
    if(before&&after&&same(before,after))return;
    examples.push({terrain,mode,texture,before,after});
  }
  base.props.forEach((p,i)=>{if(!seen.has(i))emit(p);});
  final.props.forEach((q,i)=>{if(ids[i]!==NOT_CHOSEN)emit(base.props[ids[i]],q);});
  return {examples,skipped};
}

export function countChoices(rows:EditorChoice[]){
  const counts={added:0,removed:0,replaced:0,moved:0};
  for(const {before,after} of rows){
    if(!before)counts.added++;
    else if(!after)counts.removed++;
    else if(before.file.toLowerCase()!==after.file.toLowerCase())counts.replaced++;
    else counts.moved++;
  }
  return counts;
}
export type ChoiceStats=ReturnType<typeof countChoices>&{examples:number;sessions:number;terrains:number};

// Only run on request. Check actual transformed bounds and consider transparent
// padding a prompt for the author to inspect, never a reason to delete a prop.
export function nextSceneryReview(map:PmsMapData,visible:(i:number)=>boolean,seen:Set<string>){
  const rows=map.props.flatMap((p,index)=>{
    const file=map.scenery[p.style-1]?.filename;
    if(!p.active||!file||p.alpha<45||!visible(index))return [];
    const area=computePropAabb(p);
    if(Math.min(area.width,area.height)<3)return [];
    return [{index,p,area,key:[file,p.x,p.y,p.rotation,p.scaleX,p.scaleY].join('|')}];
  });
  let best:{index:number;reason:'marker'|'overlap'|'inspect';key:string;score:number}|undefined;
  for(const {index,p,area:a,key} of rows){
    if(seen.has(key))continue;
    const marker=map.spawnpoints.some(s=>s.active&&s.team<=6&&s.x>=a.left&&s.x<=a.right&&s.y>=a.top&&s.y<=a.bottom);
    let overlap=0;
    for(const {index:j,area:b} of rows){
      if(j===index||Math.max(b.width,b.height)>4*Math.max(a.width,a.height))continue;
      const w=Math.min(a.right,b.right)-Math.max(a.left,b.left);
      const h=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
      if(w>0&&h>0)overlap=Math.max(overlap,(w*h)/(a.width*a.height));
    }
    const score=(marker?1.2:0)+overlap+(p.level===2 ? .35:0)+.1*p.alpha/255;
    if(!best||best.score<score)best={key,index,score,reason:marker?'marker':overlap>.38?'overlap':'inspect'};
  }
  return best;
}
