import type { MapIndexEntry } from '../shared/apiTypes';
import type { RatingListOptions, RatingListPlan, RatingListReport } from '../shared/ratingList';
import { isStarRating, type TrainingSourceLabel } from '../shared/trainingLabels';
import { loadable } from './climbCollections';

const key=(name:string)=>name.toLowerCase().normalize('NFC');

// Windows "Copy as path" quotes each path. Also accept quoted fields within
// lists, leaving apostrophes inside names (e.g. King's Hill) untouched.
function fields(line:string,separator:RegExp):string[] {
  const values:string[]=[];
  let start=0,quote='',boundary=true;
  for(let i=0;i<line.length;i++){
    const c=line[i];
    if(quote){
      if(c===quote)quote='';
    }else if(boundary&&(c==='"'||c==="'")){
      quote=c;
      boundary=false;
    }else if(separator.test(c)){
      values.push(line.slice(start,i));
      start=i+1;
      boundary=true;
    }else if(c===',')boundary=true;
    else if(c.trim())boundary=false;
  }
  values.push(line.slice(start));
  return values;
}

function basename(raw:string){
  let value=raw.trim();
  if(value.length>1&&(value[0]==='"'||value[0]==="'")&&value.at(-1)===value[0]){
    value=value.slice(1,-1).trim();
  }
  const i=Math.max(value.lastIndexOf('/'),value.lastIndexOf('\\'));
  return value.slice(i+1).replace(/\.pms$/i,'').trim();
}

function safeMatches(
  text:string,library:readonly MapIndexEntry[],rows:ReadonlyMap<string,TrainingSourceLabel>,
  stale:ReadonlyMap<string,unknown>
):{entries:MapIndexEntry[];report:RatingListReport}{
  const report:RatingListReport={total:0,duplicates:0,eligible:0,existing:0,same:0,
    excluded:0,stale:0,invalid:0,missing:[],ambiguous:[],matched:[]};
  const entries:MapIndexEntry[]=[];
  // Index the complete library, including excluded and stale files. A path
  // is a convenient spelling of a name, never a way to resolve a collision.
  const byName=new Map<string,MapIndexEntry|null>();
  for(const entry of library){
    const name=key(entry.baseName);
    const existing=byName.get(name);
    if(existing===undefined)byName.set(name,entry);
    else if(existing?.id!==entry.id)byName.set(name,null);
  }
  const seen=new Set<string>();
  function visit(raw:string){
    if(!raw.trim())return;
    report.total++;
    const name=basename(raw),normalized=key(name);
    if(!name){report.invalid++;return;}
    if(seen.has(normalized)){report.duplicates++;return;}
    seen.add(normalized);
    const entry=byName.get(normalized);
    if(entry===undefined){report.missing.push(name);return;}
    if(entry===null){report.ambiguous.push(name);return;}
    const label=rows.get(entry.id);
    if(stale.has(entry.id)){report.stale++;return;}
    if(label?.mode==='exclude'||label?.categoryId===6){report.excluded++;return;}
    if(!loadable(entry)){report.invalid++;return;}
    entries.push(entry);
    report.matched.push(entry.baseName);
  }
  for(const line of text.split(/\r\n?|\n/)){
    for(const field of fields(line,/[;\t]/)){
      // A comma can be part of a filename. Preserve exact matches, even
      // ambiguous ones, before interpreting the field as a list.
      const name=basename(field);
      if(name.includes(',')&&byName.has(key(name)))visit(field);
      else for(const item of fields(field,/,/))visit(item);
    }
  }
  report.eligible=entries.length;
  return {entries,report};
}

function checkStars(rating:number){
  if(!isStarRating(rating))throw new RangeError('Expected 0.5–5 stars');
}

function changeRating(report:RatingListReport,old:number|undefined,rating:number,overwrite:boolean){
  if(old===rating){report.same++;return false;}
  if(!old)return true;
  report.existing++;
  return overwrite;
}

type LabelChange={categoryId?:number;rating?:number};

export function planRatingList(
  text:string,library:readonly MapIndexEntry[],rows:ReadonlyMap<string,TrainingSourceLabel>,
  stale:ReadonlyMap<string,unknown>,options:RatingListOptions
):{entries:MapIndexEntry[];report:RatingListPlan;changes:Map<string,LabelChange>}{
  const {rating,categoryId,overwrite,overwriteCategory}=options;
  if(rating!==undefined)checkStars(rating);
  const {entries,report:matches}=safeMatches(text,library,rows,stale);
  const report:RatingListPlan={...matches,unrated:0,categoryChanges:0,categoryConflicts:0,
    ratingChanges:0,changed:0,conflicts:[]};
  const changes=new Map<string,LabelChange>();
  for(const entry of entries){
    const label=rows.get(entry.id);
    if(!label?.rating)report.unrated++;
    const patch:LabelChange={};
    if(rating!==undefined&&changeRating(report,label?.rating,rating,overwrite)){
      patch.rating=rating;
      report.ratingChanges++;
    }
    if(categoryId!==undefined&&categoryId!==label?.categoryId){
      if(label?.categoryId){
        report.categoryConflicts++;
        report.conflicts.push(entry.baseName);
      }
      if(!label?.categoryId||overwriteCategory){
        patch.categoryId=categoryId;
        report.categoryChanges++;
      }
    }
    if(patch.rating!==undefined||patch.categoryId!==undefined)changes.set(entry.id,patch);
  }
  report.changed=changes.size;
  return {entries,report,changes};
}
