import { COURSE_BIOMES, type CourseBiome, type SceneryRole } from './courseScenery';
import { fitsPascalShortString } from './pmsParser';
import { SCENERY_LABELS, type SceneryLabel, type SceneryLesson, type SceneryReview } from './sceneryReview';

export interface VisualReport {
  reviewedScenery?:number;
  learnedScenery?:number;
  semantic?: {
    inspected?:number;
    rows:number;device:string;storage:'cuda'|'cpu';bankMiB:number;resolution:number;params:number;
    seconds:number;peakMiB:number;reservedMiB:number;reused:boolean;classes:Record<string,number>;
    recognized:number;manual:number;pairedEdges:number;
    local:{labels?:number;held?:number;matches?:number};
  };
  trainingMemory?:TrainingMemory; expanded?:number; linked?:number;
  hardware:string; device:'cpu'|'cuda'; files:number[]; decoded:number[]; eligible:number[];
  imageParams:number; contextParams:number; imageMse:number; imageBaseline:number;
  heldImages:number; maps:number; props:number; pairs:number; pairWin:number; imageWin:number;
  heldPairs:number; placeMse:number; placeBaseline:number; heldPlacements:number;
  novelPairs?:number; novelWin?:number; novelImageWin?:number;
  transferred:number; peakMiB:number; seconds:number; reusedImages:boolean;
  missing?:number; excluded?:number; created?:string;
}
export interface TrainingMemory {
  storage:'cuda-f32'|'cuda-u8'|'cpu-f32'|'cpu-u8'|'cpu-features'|'cuda-features';
  rows:number;datasetMiB:number;gpuTotalMiB:number;gpuFreeMiB:number;peakReservedMiB:number;
}
export interface VisualFile {name:string; size:number; mtime:number; code:string}
export interface ScenerySuggestion {
  id:string; first:SceneryLabel; second:SceneryLabel; top:number; next:number;
}
export interface VisualItem extends VisualFile {
  suggestion?:ScenerySuggestion;
  inspected?:boolean;
  review?:SceneryReview;learnedReview?:SceneryReview;learnedFrom?:string;
  /** The Map AI leaves this picture out (sceneryLabels.ts: barredArtwork). Never stored in the model. */
  barred?:boolean;
  mates?:string[];
  width:number;height:number;rgb:number[];counts:number[];
  edge?:VisualFile;
  roles?:{biome:CourseBiome;role:SceneryRole}[];
  footX?:number;footY?:number;origin?:'stock'|'hint'|'vision'|'semantic';
  label?:string;manual?:boolean;mount?:SceneryRole;
}
export interface VisualModel {
  version:1; report:VisualReport; items:VisualItem[]; extra?:VisualItem[];
  reviewRevision?:number;lessons?:SceneryLesson[];
}
const roles = new Set(['tree','canopy','landmark','bush','grass','rock','base','supply','fence','cloud','sun','moon','shadow','vine','glow','panel','girder','ladder','panorama']);
const vector=(v:number[],n:number,min:number,max:number)=>Array.isArray(v)&&v.length===n&&v.every(k=>Number.isFinite(k)&&k>=min&&k<=max);
const unit=(v:number|undefined)=>typeof v==='number'&&v>=0&&v<=1;
const validSuggestion=(s:ScenerySuggestion)=>!!s&&typeof s.id==='string'&&/^[a-f0-9]{64}$/.test(s.id)&&
  SCENERY_LABELS.includes(s.first)&&SCENERY_LABELS.includes(s.second)&&s.first!==s.second&&
  unit(s.top)&&unit(s.next)&&s.top>=1/SCENERY_LABELS.length-.000001&&s.top>=s.next&&s.top+s.next<=1.000001;
export const visualFilename=(name:string,n:number)=>typeof name==='string' && /^[^\\/:*?"<>|\x00-\x1f]+\.(?:png|bmp|jpe?g|gif|tga)$/i.test(name) &&
  name.trim()===name && fitsPascalShortString(name,n);
const file=(f:VisualFile,n:number)=>!!f && visualFilename(f.name,n) &&
  Number.isSafeInteger(f.size)&&f.size>0&&Number.isFinite(f.mtime)&&
  typeof f.code==='string'&&/^[a-zA-Z0-9+/]{64}$/.test(f.code);

export function validVisualModel(v:VisualModel){
  if(v?.version!==1||!v.report||!Array.isArray(v.items)||!v.items.length||v.items.length>50000)return false;
  const r=v.report;
  const s=r.semantic;
  if(s && (!s.local || !s.classes || !['cuda','cpu'].includes(s.storage) || s.resolution!==224 ||
    ![s.rows,s.bankMiB,s.params,s.seconds,s.peakMiB,s.reservedMiB,s.recognized,s.manual,
      s.pairedEdges,...Object.values(s.classes)].every(k=>Number.isFinite(k)&&k>=0) ||
      s.recognized<s.manual || s.recognized>r.decoded?.[0] || s.pairedEdges>r.decoded?.[2]))return false;
  if(!['cpu','cuda'].includes(r.device)||typeof r.hardware!=='string'||r.hardware.length>180||
    ![r.files,r.decoded,r.eligible].every(a=>vector(a,3,0,5000000)&&a.every(Number.isSafeInteger))||
    ![r.maps,r.props,r.pairs,r.heldImages,r.heldPairs,r.heldPlacements,r.imageParams,r.contextParams,r.peakMiB,r.seconds,r.transferred]
      .every(n=>Number.isSafeInteger(n)&&n>=0)||
    ![r.imageMse,r.imageBaseline,r.placeMse,r.placeBaseline,r.pairWin,r.imageWin].every(unit)||
    (r.novelPairs!==undefined && (!Number.isSafeInteger(r.novelPairs)||r.novelPairs<1||
      r.novelPairs>r.heldPairs||!unit(r.novelWin)||!unit(r.novelImageWin)))||
    !r.heldImages||!r.heldPairs||!r.heldPlacements||r.imageMse>=r.imageBaseline||r.pairWin<=.5||
    r.files.some((n,i)=>n<r.decoded[i]||r.decoded[i]<r.eligible[i])||
    !r.eligible[0]||!r.eligible[1]||r.eligible[0]!==v.items.filter(a=>a?.roles).length||
    r.eligible[1]!==v.items.filter(a=>!a?.roles).length||r.eligible[2]!==v.items.filter(a=>a?.edge).length)return false;
  if(v.extra!==undefined){
    if(!Array.isArray(v.extra)||v.extra.length+r.eligible[0]>r.decoded[0]||v.extra.length>50000||
      !v.extra.every(a=>a?.roles&&typeof a.name==='string'))return false;
    const names=new Set(v.items.filter(a=>a?.roles).map(a=>String(a.name).toLowerCase()));
    for(const a of v.extra){
      const key=a.name.toLowerCase();
      if(names.has(key))return false;
      names.add(key);
    }
  }
  const all=v.items.concat(v.extra??[]);
  const names=new Set(all.filter(a=>a?.roles).map(a=>a.name));
  if(v.lessons!==undefined&&(!Array.isArray(v.lessons)||v.lessons.length>names.size||
    !v.lessons.every(l=>l&&l.from!==l.target&&names.has(l.from)&&names.has(l.target)&&
      /^[0-9a-f]{64}$/.test(l.fingerprint)&&unit(l.confidence))||
    new Set(v.lessons.map(l=>l.target)).size!==v.lessons.length))return false;
  if(all.some(a=>a?.review!==undefined||a?.learnedReview!==undefined||a?.learnedFrom!==undefined||a?.barred!==undefined))return false;
  return all.every(a=>a&&file(a,a.roles?50:24)&&vector(a.counts,5,0,1e8)&&
    (a.suggestion===undefined||a.roles&&validSuggestion(a.suggestion))&&
    (a.mates===undefined||a.roles&&Array.isArray(a.mates)&&a.mates.length<=12&&a.mates.every(n=>n!==a.name&&names.has(n)))&&
    (a.mount===undefined||a.roles&&roles.has(a.mount))&&
    (a.label===undefined||typeof a.label==='string'&&/^[a-z]{1,24}$/.test(a.label))&&
    (a.manual===undefined||typeof a.manual==='boolean')&&
    vector(a.rgb,3,0,255)&&[a.width,a.height].every(n=>Number.isInteger(n)&&n>0&&n<=8192)&&
    (a.roles ? !a.edge&&Array.isArray(a.roles)&&a.roles.length>0&&a.roles.length<=75&&
      a.roles.every(t=>t&&COURSE_BIOMES.includes(t.biome)&&roles.has(t.role))&&unit(a.footX)&&unit(a.footY)
      : !a.edge||file(a.edge,64)&&a.edge.name.replace(/\.[^.]+$/,'').toLowerCase()===a.name.replace(/\.[^.]+$/,'').toLowerCase()));
}

const unpacked = new WeakMap<VisualItem, Float32Array>();
/** The picture as the image model sees it, for `compatibility`. A texture takes a quarter from its edge. */
export function visualCode(item:VisualItem):Float32Array{
  let code=unpacked.get(item);
  if(!code){
    const vector=(s:string)=>Float32Array.from(atob(s),x=>(x.charCodeAt(0)<<24>>24)/127);
    code=vector(item.code);
    if(item.edge){
      const edge=vector(item.edge.code);
      for(let i=0;i<48;i++)code[i]=.74*code[i]+.26*edge[i];
    }
    unpacked.set(item,code);
  }
  return code;
}

export function compatibility(a:Float32Array,b:Float32Array) {
  let total=0;
  for(let i=0;i<a.length;i++)total+=a[i]*b[i];
  return total;
}
