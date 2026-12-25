import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultReview, parseReview, type ReviewBefore, type SceneryReview } from '../shared/sceneryReview';
import { visualFilename, type VisualItem, type VisualModel } from '../shared/visualModel';
import { t } from './i18n';
import { readSceneryDescriptions } from './sceneryDescriptions';

interface RecordRow {
  name:string; size:number; mtime:number; review:SceneryReview; fingerprint:string;
  /** The review as it stands in the file. */
  stored:string;
}
export interface LabelState {revision:number;rows:Map<string,RecordRow>}
const filename=(dir:string)=>join(dir,'scenery-labels.sqlite');

function readRows(db:DatabaseSync):LabelState{
  const revision=Number(db.prepare('SELECT revision FROM state WHERE id=1').get()?.revision);
  if(!Number.isSafeInteger(revision)||revision<0)throw Error('Missing scenery revision');
  const rows=new Map<string,RecordRow>();
  for(const row of db.prepare('SELECT * FROM reviews ORDER BY name').iterate()){
    const name=String(row.name),size=Number(row.size),mtime=Number(row.mtime);
    const stored:unknown=JSON.parse(String(row.review)),review=parseReview(stored);
    if(!review||!visualFilename(name,50)||!Number.isSafeInteger(size)||size<=0||!Number.isFinite(mtime))
      throw Error('Invalid scenery review');
    // Of what is stored, so that a review of an older version stays the one the last training learned from.
    const fingerprint=createHash('sha256').update(JSON.stringify([name,size,mtime,stored])).digest('hex');
    rows.set(name,{name,size,mtime,review,fingerprint,stored:String(row.review)});
  }
  return {revision,rows};
}

export function readSceneryLabels(dir:string):LabelState{
  if(!existsSync(filename(dir)))return {revision:0,rows:new Map()};
  const db=new DatabaseSync(filename(dir),{readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN');
    return readRows(db);
  } finally {db.close();}
}

/** A scenery picture as maps and reviews both name it: lower case, without the extension. A map
 * stores `tree.bmp` whatever the file on disk is. */
export const artworkStem=(file:string)=>file.replace(/\.[^.\\/]+$/,'').toLowerCase();

/** Pictures the Map AI neither learns to place nor places, by `artworkStem`. What the owner says about a
 * picture counts first, then what he says about an identical copy of it, then the description that calls it
 * unsuitable. An installation without reviews and descriptions bars nothing. A file that exists but cannot be
 * read throws: an empty list would let the Map AI learn and place exactly the pictures that are to stay out.
 * The error carries status 503, so a drawing request answers with this message. */
export function barredArtwork(dir:string):Set<string>{
  try { return barredBy(dir,readSceneryLabels(dir)); }
  catch(error) {
    const reason=error instanceof Error?error.message:String(error);
    throw Object.assign(Error(t('Your scenery reviews or the descriptions of the pictures could not be read, so it is not known which pictures stay out of generated maps. Nothing is trained or drawn until they can be read: {reason}',{reason}),{cause:error}),{status:503});
  }
}

/** `barredArtwork` for reviews that have been read already. */
export function barredBy(dir:string,{rows}:LabelState):Set<string>{
  const said=new Map([...rows].map(([name,row])=>[name.toLowerCase(),row.review.usage!=='auto']));
  const pictures=readSceneryDescriptions(dir),copies=new Map<string,boolean>();
  for(const {name,group} of pictures){
    const barred=said.get(name);
    if(barred!==undefined)copies.set(group,copies.get(group)||barred);
  }
  // Maps name a picture without telling tree.bmp from tree.png, so one word about either holds for both.
  const barred=new Set<string>(),reviewed=new Set([...said.keys()].map(artworkStem));
  for(const [name,no] of said)if(no)barred.add(artworkStem(name));
  for(const {name,group,unsuitable} of pictures)
    if((copies.get(group)??unsuitable)&&!reviewed.has(artworkStem(name)))barred.add(artworkStem(name));
  return barred;
}

/** Tells the review window and the catalogue which pictures the Map AI leaves out. */
export const markBarred=(barred:ReadonlySet<string>)=>(a:VisualItem):VisualItem=>
  a.roles&&barred.has(artworkStem(a.name))?{...a,barred:true}:a;

export function sceneryTrainingKeys(dir:string):Record<string,string>{
  return Object.fromEntries([...readSceneryLabels(dir).rows].flatMap(([key,row])=>row.review.guessed?[]:[[key,row.fingerprint]]));
}

/** The other names of a picture: its identical copies, and the same name with another extension. */
function otherNames(dir:string,name:string,among:Iterable<string>):string[]{
  const groups=new Map(readSceneryDescriptions(dir).map(a=>[a.name,a.group])),group=groups.get(name.toLowerCase());
  return [...among].filter(other=>other!==name&&(artworkStem(other)===artworkStem(name)||
    group!==undefined&&groups.get(other.toLowerCase())===group));
}

type PictureFile=Pick<VisualItem,'name'|'size'|'mtime'>;
/** Runs `edit` on the reviews in one transaction. It answers false when nothing is to be changed, and nothing at all
 * is done when the reviews are not at `expected` any more. */
function change(dir:string,expected:number|undefined,edit:(db:DatabaseSync,before:LabelState)=>boolean):LabelState|undefined{
  mkdirSync(dir,{recursive:true});
  const db=new DatabaseSync(filename(dir));
  try{
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL) STRICT;
      INSERT OR IGNORE INTO state VALUES(1,0);
      CREATE TABLE IF NOT EXISTS reviews(
        name TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, review TEXT NOT NULL
      ) STRICT;
      BEGIN IMMEDIATE;`);
    const before=readRows(db);
    if(expected!==undefined&&before.revision!==expected)return;
    if(!edit(db,before))return before;
    db.exec('UPDATE state SET revision=revision+1 WHERE id=1');
    const result=readRows(db);
    db.exec('COMMIT');
    return result;
  } finally {db.close();}
}
const putRow=(db:DatabaseSync,{name,size,mtime}:PictureFile,review:string)=>
  db.prepare('INSERT OR REPLACE INTO reviews(name,size,mtime,review) VALUES(?,?,?,?)').run(name,size,mtime,review);
const dropRow=(db:DatabaseSync,name:string)=>db.prepare('DELETE FROM reviews WHERE name=?').run(name);
function putReview(dir:string,db:DatabaseSync,before:LabelState,item:PictureFile,review:SceneryReview){
  putRow(db,item,JSON.stringify(review));
  // The last word about a picture holds for the copies he reviewed before as well. Their descriptions stay.
  const follow=db.prepare("UPDATE reviews SET review=json_set(review,'$.usage',?) WHERE name=?");
  for(const other of otherNames(dir,item.name,before.rows.keys()))
    if((before.rows.get(other)!.review.usage!=='auto')!==(review.usage!=='auto'))follow.run(review.usage==='auto'?'auto':'manual',other);
}

// The same revision check covers edits from another window and resets.
export function editSceneryLabel(dir:string,expected:number,item:PictureFile,review:SceneryReview|null):LabelState|undefined{
  return change(dir,expected,(db,before)=>{
    const old=before.rows.get(item.name);
    if(!review&&!old || review&&old?.size===item.size&&old.mtime===item.mtime&&JSON.stringify(old.review)===JSON.stringify(review))return false;
    if(review)putReview(dir,db,before,item,review);else dropRow(db,item.name);
    return true;
  });
}

/** Leave a picture out of generated maps, or allow it, where the owner sees it on a map. What he said it shows stays;
 * where he said nothing, `guess` is only written down. `undo` puts back every review this changed. */
export function usePicture(dir:string,item:VisualItem|PictureFile,barred:boolean):{state:LabelState;undo:ReviewBefore[]}{
  let undo:ReviewBefore[]=[];
  const usage=barred?'manual':'auto';
  let before:LabelState|undefined;
  const state=change(dir,undefined,(db,now)=>{
    before=now;
    const said=now.rows.get(item.name)?.review;
    const guess='roles' in item?defaultReview(item):{label:'supply' as const,mount:'supply' as const};
    putReview(dir,db,now,item,said?{...said,usage}:{label:guess.label,mount:guess.mount,usage,guessed:true});
    return true;
  })!;
  undo=[...state.rows.values()].flatMap(({name,size,mtime,stored})=>{
    const old=before!.rows.get(name);
    return old?.stored===stored&&old.size===size&&old.mtime===mtime?[]:[old?{name,size:old.size,mtime:old.mtime,stored:old.stored}:{name,size,mtime,stored:null}];
  });
  return {state,undo};
}
/** Put reviews back as they were before `usePicture`. Nothing is done when one of them has been changed since. */
export function restoreReviews(dir:string,reviews:ReviewBefore[],usage:'auto'|'manual'):LabelState|undefined{
  let changed=false;
  const state=change(dir,undefined,(db,now)=>{
    changed=reviews.some(({name})=>(now.rows.get(name)?.review.usage==='auto')!==(usage==='auto'));
    if(changed)return false;
    for(const review of reviews)if(review.stored===null)dropRow(db,review.name);else putRow(db,review,review.stored);
    return true;
  });
  return changed?undefined:state;
}

function override(a:VisualItem,review:SceneryReview,from?:string):VisualItem{
  return {...a,label:review.label,mount:review.mount,...(from?{learnedFrom:from,learnedReview:review}:{review})};
}

export function reviewOverlay(model:VisualModel,state:LabelState){
  const files=new Map(model.items.concat(model.extra??[]).filter(a=>a.roles).map(a=>[a.name,a]));
  const edits=new Map<string,VisualItem>();
  for(const [name,row] of state.rows){
    const a=files.get(name);
    if(a&&!row.review.guessed&&a.size===row.size&&a.mtime===row.mtime)edits.set(name,override(a,row.review));
  }
  for(const lesson of model.lessons??[]){
    const a=files.get(lesson.target),source=edits.get(lesson.from);
    const label=source?.review;
    if(!a||edits.has(a.name)||!label||label.usage==='exclude'||
        state.rows.get(lesson.from)?.fingerprint!==lesson.fingerprint)continue;
    // What is left out of generated maps is decided for a picture and its copies, never for similar ones.
    edits.set(a.name,override(a,{...label,usage:'auto'},lesson.from));
  }
  return (a:VisualItem)=>a.roles?edits.get(a.name)??a:a;
}
