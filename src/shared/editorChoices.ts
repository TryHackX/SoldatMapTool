import { visualFilename } from './visualModel';

// x,y are fractions of polyBounds. Size is measured on the local axes before
// rotation. This makes a replacement transferable between different image DPIs.
export type ChoicePoint={
  file:string;x:number;y:number;width:number;height:number;angle:number;flip:boolean;level:number;
  rgba?:[number,number,number,number];
};
export type EditorChoice={terrain:string;mode:string;texture:string;before?:ChoicePoint;after?:ChoicePoint};

type Prototype={terrain:string;mode:string;texture:string;from:string;to:string;x:number;y:number};
export interface EditorChoiceModel { examples:number; prototypes:Prototype[] }

const canonical=(mode:string)=>mode==='dm'?'symmetric':mode==='tw'?'trenchwars':mode;
const lower=(file:string)=>file.toLowerCase();
const included=(p:ChoicePoint)=>p.width>0&&p.height>0&&Number.isFinite(p.x+p.y+p.angle+p.width+p.height)&&
  visualFilename(p.file,50);

// Fit a local kernel model. Merge nearly identical observations on one map
// before pooling evidence across terrains. A pasted row of 50 bushes should
// not outweigh the same choice on several independent maps. An empty target
// is a local veto, never an exclusion from the whole artwork library.
export function trainEditorChoices(examples:EditorChoice[]):EditorChoiceModel {
  const cells=new Map<string,{sum:Prototype;n:number}>();
  let count=0;
  for(const {terrain,mode,texture,before,after} of examples){
    const p=before??after;
    if(!p||!included(p)||after&&!included(after))continue;
    const source=before?lower(before.file):'',target=after?lower(after.file):'';
    const key=JSON.stringify([terrain,mode,lower(texture),source,target,p.level,Math.round(p.x*48),
      Math.round(p.y*32),Math.round(Math.log2(p.width)),Math.round(Math.log2(p.height))]);
    let row=cells.get(key);
    if(!row){
      row={n:0,sum:{terrain,mode:canonical(mode),texture:lower(texture),from:source,to:target,x:0,y:0}};
      cells.set(key,row);
    }
    row.sum.x+=p.x;row.sum.y+=p.y;
    row.n++;count++;
  }
  const prototypes=Array.from(cells.values(),({sum,n})=>({...sum,x:sum.x/n,y:sum.y/n}));
  return {examples:count,prototypes};
}

function affinity(a:Prototype,mode:string,texture:string,terrain?:string){
  const material=a.texture===texture;
  if(a.mode!==mode)return a.mode==='other'&&material ? .35 : 0;
  return a.terrain===terrain?4:material?1:.6;
}

// Scores for the ordinary editor's asset picker. Votes to swap this exact
// object carry more information than objects added independently nearby.
// Keys are for ranking candidates that the caller has already resolved.
export function rankEditorChoices(model:EditorChoiceModel|undefined,mode:string,texture:string,
  point:ChoicePoint,terrain?:string):Map<string,number>{
  const scores=new Map<string,number>();
  if(!model?.examples)return scores;
  const file=lower(point.file),material=lower(texture);
  const local=new Map<string,Map<string,number>>();
  for(const a of model.prototypes){
    const prior=affinity(a,canonical(mode),material,terrain);
    if(!prior)continue;
    const spatial=((point.x-a.x)/.115)**2+((point.y-a.y)/.2)**2;
    if(spatial>4)continue;
    const weight=Math.min(1.35,prior)*Math.exp(-spatial);
    const votes=local.get(a.terrain)??new Map<string,number>();
    function vote(name:string,value:number){
      const prev=votes.get(name)??0;
      if(name&&Math.abs(value)>Math.abs(prev))votes.set(name,value);
    }
    const match=file===a.from&&!!file;
    if(a.from!==a.to)vote(a.from,-weight);
    vote(a.to,weight*(match ? 1.6 : a.from ? .4 : .7));
    local.set(a.terrain,votes);
  }
  for(const votes of local.values())for(const [file,value] of votes)scores.set(file,(scores.get(file)??0)+value);
  for(const [name,n] of scores)scores.set(name,Math.tanh(n));
  return scores;
}
