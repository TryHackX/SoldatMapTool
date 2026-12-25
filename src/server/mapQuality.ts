import {statSync} from 'node:fs';
import {join} from 'node:path';
import type {MapIndexEntry} from '../shared/apiTypes';
import {isStarRating,shownStars,type QualityHint,type QualityReport,type SuggestedMode,type TrainingLabel,type TrainingMode} from '../shared/trainingLabels';
import {auditKey, groupFamilies, hazardShare, loadable, stableOrder, type LibraryFamily} from './climbCollections';
import type {Excluded} from './trainingStore';
import {modeReader, type ModeOf} from './trainingModes';
import {recognitionStamp} from './trainingSuggestions';
import {loadQualityFeatures, QUALITY_FEATURE_COUNT} from './qualityFeatures';

type Source = {entry:MapIndexEntry; mode:SuggestedMode; family:number; x:Float64Array; rating?:number};
type Vote = Source & {rating:number; fold:number};
type Trial = {mode:SuggestedMode; actual:number; estimate:number; baseline:number; overall:number;fold:number};
/** `hints`: maps without stars. `rated`: what the estimate of a map with stars would be if those stars had never been given. */
type Fit = {report:QualityReport; hints:Map<string,QualityHint>; rated:Map<string,QualityHint>; useful?:()=>Map<string,number>;
  /** The files the estimates come from */ version?:string};
const mean=(a:number[])=>a.reduce((s,n)=>s+n,0)/Math.max(1,a.length);
const median=(a:number[])=>{
  const b=a.slice().sort((x,y)=>x-y),i=Math.floor(b.length/2);
  return b.length%2?b[i]:(b[i]+b[i-1])/2;
};
const clamp=(x:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,x));
const log=(n:number)=>Math.log1p(Math.max(0,n||0));

// Inputs are properties of the PMS, independent of the mode classifier, which
// may have already been trained with star weights.
function describe(e:MapIndexEntry){
  const kinds=e.polyTypeCounts??{}, polys=Math.max(1,e.polygonCount), props=e.activePropCount||0;
  const w=Math.max(1,e.polyWidth||1),h=Math.max(1,e.polyHeight||1);
  const a=e.bgColorTop,b=e.bgColorBtm;
  return [log(polys),log(props),log(e.sceneryAssets?.length??0),log(e.activeWaypointCount),
    log(e.activeColliderCount),log(e.activeSpawnCount),log(w),log(h),Math.log(w/h),
    log(polys*1e5/(w*h)),log(props*1e5/(w*h)), log(props/(e.sceneryAssets?.length||1)),
    Math.sqrt((kinds[0]||0)/polys),Math.sqrt(hazardShare(e)),
    log(Object.values(kinds).filter(n=>n>0).length),log(e.startJetGame),
    a&&b?Math.hypot(a.r-b.r,a.g-b.g,a.b-b.b)/255:0,
    log(e.missingAssetsCount),log(e.unusedSceneryCount),
    ...(e.propLevelCounts??[0,0,0]).map(n=>n/Math.max(1,props))];
}

const NO_INPUTS=new Float64Array();
type Features=ReadonlyMap<string,number[]>;
// The same from star to star: only another file or newly read features give a map other inputs.
const described=new WeakMap<MapIndexEntry,{features?:Features;x?:Float64Array}>();
/** Nothing for a map whose features are missing or damaged. */
function inputs(entry:MapIndexEntry,features?:Features){
  let known=described.get(entry);
  if(!known||known.features!==features){
    const extra=features?features.get(auditKey(entry)):[];
    const x=extra?.length===(features?QUALITY_FEATURE_COUNT:0)?Float64Array.from(describe(entry).concat(extra)):undefined;
    known={features,x:x?.every(Number.isFinite)?x:undefined};
    described.set(entry,known);
  }
  return known.x;
}

// Positive definite normal equations for ridge regression. With a few dozen
// features this is a small CPU fit even as the number of reviewed maps grows.
function solve(a:Float64Array[],b:Float64Array) {
  const d=b.length;
  for(let i=0;i<d;i++){
    const diag=a[i][i];
    for(let j=i+1;j<d;j++){
      const delta=a[j][i]/diag;
      for(let k=i+1;k<d;k++)a[j][k]-=delta*a[i][k];
      b[j]-=delta*b[i];
    }
  }
  for(let i=d-1;i>=0;i--){
    for(let k=i+1;k<d;k++)b[i]-=a[i][k]*b[k];
    b[i]/=a[i][i];
  }
  return b;
}

function regress(rows:Vote[]){
  const d=rows[0].x.length;
  const averages=new Float64Array(d),sd=new Float64Array(d);
  const byMode=new Map<SuggestedMode,number[]>();
  for(const s of rows){
    if(!byMode.has(s.mode))byMode.set(s.mode,[]);
    byMode.get(s.mode)!.push(s.rating);
    for(let j=0;j<d;j++)averages[j]+=s.x[j]/rows.length;
  }
  for(const s of rows)for(let j=0;j<d;j++)sd[j]+=(s.x[j]-averages[j])**2/rows.length;
  for(let j=0;j<d;j++)sd[j]=Math.max(.05,Math.sqrt(sd[j]));
  const values=rows.map(s=>s.rating),center=mean(values),overall=median(values);
  const offset=new Map<SuggestedMode,number>(),base=new Map<SuggestedMode,number>();
  for(const [mode,y] of byMode){
    offset.set(mode,(mean(y)*y.length+center*10)/(y.length+10));
    base.set(mode,y.length>=5?median(y):overall);
  }
  const penalty=50+Math.sqrt(rows.length);
  const matrix=Array.from({length:d},()=>new Float64Array(d));
  const rhs=new Float64Array(d);
  const scaled=(s:Source)=>s.x.map((v,j)=>clamp((v-averages[j])/sd[j],-2.5,2.5));
  for(let j=0;j<d;j++)matrix[j][j]=penalty;
  for(const r of rows){
    const z=scaled(r);
    const residual=r.rating-offset.get(r.mode)!;
    for(let i=0;i<d;i++){
      const row=matrix[i],zi=z[i];
      rhs[i]+=zi*residual;
      for(let j=i;j<d;j++)row[j]+=zi*z[j];
    }
  }
  for(let i=0;i<d;i++)for(let j=0;j<i;j++)matrix[i][j]=matrix[j][i];
  const coef=solve(matrix.map(row=>row.slice()),rhs);
  const predictor=(coef:Float64Array,offset:ReadonlyMap<SuggestedMode,number>,center:number,left?:Vote)=>(s:Source)=>{
    let value=offset.get(s.mode)??center,norm=0;
    for(let j=0;j<d;j++){
      const z=clamp((s.x[j]-averages[j])/sd[j],-2.5,2.5);
      value+=coef[j]*z; norm+=z*z;
    }
    // Apply the same shrinkage to validation folds and to displayed hints.
    // Avoid a pile-up at 1 and 5 for extrapolations from small categories.
    const novel=Math.sqrt(norm/d), support=(byMode.get(s.mode)?.length??0)-Number(left?.mode===s.mode);
    const delta=(value-3)*Math.sqrt((support+4)/(support+10))*Math.min(1,1.35/Math.max(.1,novel));
    const estimated=3+(Math.abs(delta)<=1?delta:Math.sign(delta)*(1+Math.tanh(Math.abs(delta)-1)));
    return {estimated,baseline:base.get(s.mode)??overall,overall,novel};
  };
  /** The same model without one of its rows (Sherman-Morrison formula): what it would say if that map had no stars.
   * Only the inputs of the row stay in the scaling, which knows no stars. */
  function leavingOut(){
    const inverse=matrix.map((_,i)=>solve(matrix.map(row=>row.slice()),Float64Array.from(matrix,(_,j)=>Number(i===j))));
    const taught=new Float64Array(d),seen=[...byMode].map(([mode,y])=>({mode,sum:mean(y)*y.length,count:y.length,z:new Float64Array(d)}));
    const of=new Map(seen.map(group=>[group.mode,group.z]));
    for(const r of rows){
      const z=scaled(r),group=of.get(r.mode)!;
      for(let j=0;j<d;j++){taught[j]+=z[j]*r.rating;group[j]+=z[j];}
    }
    return (left:Vote)=>{
      const z=scaled(left),others=(center*rows.length-left.rating)/(rows.length-1);
      const offset=new Map<SuggestedMode,number>(),rest=taught.map((sum,j)=>sum-z[j]*left.rating);
      for(const group of seen){
        const own=Number(group.mode===left.mode),value=(group.sum-own*left.rating+others*10)/(group.count-own+10);
        offset.set(group.mode,value);
        for(let j=0;j<d;j++)rest[j]-=value*(group.z[j]-own*z[j]);
      }
      const coef=new Float64Array(d),pull=new Float64Array(d);
      let known=0,own=0;
      for(let i=0;i<d;i++){
        const row=inverse[i];
        for(let j=0;j<d;j++){coef[i]+=row[j]*rest[j];pull[i]+=row[j]*z[j];}
        known+=coef[i]*z[i];own+=pull[i]*z[i];
      }
      for(let i=0;i<d;i++)coef[i]+=pull[i]*known/(1-own);
      return predictor(coef,offset,others,left);
    };
  }
  return Object.assign(predictor(coef,offset,center),{leavingOut});
}

/** Active review uses five seeded bootstrap fits on training families only.
 * The ordinary predictions, validation folds and training weights stay unchanged.
 * Spread the first hundred queries per mode over standardized map features. */
function ratingPriorities(votes:Vote[],targets:Source[],families:LibraryFamily[]){
  const train=votes.filter(s=>!families[s.family].holdout);
  const priorities=new Map<string,number>();
  if(train.length<20)return priorities;
  const committee=[149,1039,2243,4451,7507].map(seed=>{
    let state=seed;
    return regress(train.map(()=>{
      state=(Math.imul(state,1664525)+1013904223)>>>0;
      return train[Math.floor(state/4294967296*train.length)];
    }));
  });
  const busy=new Set(votes.map(s=>s.family));
  const modes=['ctf','symmetric','trenchwars'] as const;
  for(const [slot,mode] of modes.entries()){
    const available=targets.filter(s=>s.mode===mode&&s.x.length&&!busy.has(s.family)&&!families[s.family].holdout);
    if(!available.length)continue;
    const scale=available[0].x.map((_,j)=>{
      const center=mean(available.map(s=>s.x[j]));
      return Math.max(.05,Math.sqrt(mean(available.map(s=>(s.x[j]-center)**2))));
    });
    const ranked=available.map(s=>{
      const y=committee.map(f=>f(s).estimated),center=mean(y);
      return {s,spread:Math.sqrt(mean(y.map(v=>(v-center)**2))),gap:1};
    }).sort((a,b)=>b.spread-a.spread||a.s.entry.id.localeCompare(b.s.entry.id));
    const pool=ranked.slice(0,600);
    let position=0;
    const assign=(s:Source)=>{
      priorities.set(s.entry.id,position++*modes.length+slot);
      busy.add(s.family);
    };
    while(position<100){
      let best=-1,pick:Source|undefined;
      for(const {s,spread,gap} of pool){
        const score=(spread+.001)*(.3+.7*gap);
        if(!busy.has(s.family)&&score>best){best=score;pick=s;}
      }
      if(!pick)break;
      assign(pick);
      for(const item of pool){
        let distance=0;
        for(let j=0;j<scale.length;j++)distance+=((item.s.x[j]-pick.x[j])/scale[j])**2;
        item.gap=Math.min(item.gap,Math.sqrt(distance/scale.length));
      }
    }
    for(const {s} of ranked)if(!busy.has(s.family))assign(s);
  }
  return priorities;
}

// A family contributes one observation. Keep related authors together as well.
// Assign folds without looking at quality or the number of stars.
function folds(rows:Vote[],families:LibraryFamily[]){
  const roots=new Map<string,number>(),parent=rows.map((_,i)=>i);
  function root(i:number){while(i!==parent[i]){parent[i]=parent[parent[i]];i=parent[i];}return i;}
  rows.forEach((v,i)=>{
    for(const author of families[v.family].authors){
      const other=roots.get(author);
      if(other===undefined)roots.set(author,i);
      else parent[root(i)]=root(other);
    }
  });
  const blocks=new Map<number,Vote[]>();
  rows.forEach((r,i)=>{
    const k=root(i);
    if(!blocks.has(k))blocks.set(k,[]);
    blocks.get(k)!.push(r);
  });
  const sizes=[0,0,0,0,0];
  const order=new Map([...blocks.values()].map(block=>[block,stableOrder(families[block[0].family].name)]));
  for(const block of [...blocks.values()].sort((a,b)=>b.length-a.length||order.get(a)!-order.get(b)!)){
    const fold=sizes.indexOf(Math.min(...sizes));
    for(const vote of block)vote.fold=fold;
    sizes[fold]+=block.length;
  }
  return sizes.every(n=>n>0&&n<=rows.length*.45);
}

function metrics(rows:Trial[]){
  const baseline=Math.min(mean(rows.map(s=>Math.abs(s.overall-s.actual))),mean(rows.map(s=>Math.abs(s.baseline-s.actual))));
  return {count:rows.length,error:mean(rows.map(s=>Math.abs(s.estimate-s.actual))),baseline,
    withinOne:rows.filter(s=>Math.abs(s.estimate-s.actual)<=1).length};
}

/** `excluded`: the owner's exclusions (trainingStore.ts), identical copies included. */
export function fitQuality(families:LibraryFamily[],labels:ReadonlyMap<string,TrainingLabel>,
    features:Features,modeOf:ModeOf,excluded:Excluded,
    stale:ReadonlySet<string>=new Set()):Fit{
  const report:QualityReport={ratings:0,families:0,detailed:false,suggested:0};
  const result:Fit={report,hints:new Map(),rated:new Map()};
  const votes:Vote[]=[],targets:Source[]=[],judged:Source[]=[];
  for(let f=0;f<families.length;f++){
    const family=families[f];
    const rated=new Map<string,Source[]>(), pending:Source[]=[];
    for(const entry of family.entries){
      const label=labels.get(entry.id);
      if(label?.mode==='exclude'||excluded(entry)||stale.has(entry.id))continue;
      if(!loadable(entry))continue;
      const mode=modeOf(entry,label) as SuggestedMode;
      const source:Source={entry,family:f,mode,x:NO_INPUTS,rating:label?.rating};
      if(!source.rating){pending.push(source);continue;}
      if(!isStarRating(source.rating))continue;
      report.ratings++;
      const key=auditKey(entry);
      if(!rated.has(key))rated.set(key,[]);
      rated.get(key)!.push(source);
    }
    targets.push(...pending);
    if(!rated.size)continue;
    // Average repeats by file first. Ambiguous copies with conflicting modes
    // or widely different ratings should not teach a confident preference.
    const all=[...rated.values()].flat();
    judged.push(...all);
    const stars=all.map(s=>s.rating!);
    if(new Set(all.map(s=>s.mode)).size>1||Math.max(...stars)-Math.min(...stars)>1)continue;
    const y=mean([...rated.values()].map(group=>mean(group.map(v=>v.rating!))));
    votes.push({...all[0],rating:y,fold:0});
  }
  report.families=votes.length;
  if(votes.length<20||!folds(votes,families)||new Set(votes.map(r=>Math.round(r.rating))).size<2)return result;
  const detailed=votes.filter(v=>features.has(auditKey(v.entry))).length>=.95*votes.length;
  report.detailed=detailed;
  const build=(s:Source)=>{
    const x=inputs(s.entry,detailed?features:undefined);
    if(x)s.x=x;
    return !!x;
  };
  const clean=votes.filter(build);
  if(clean.length<20||!folds(clean,families))return result;
  const models=Array.from({length:5},(_,i)=>regress(clean.filter(v=>v.fold!==i)));
  const tests:Trial[]=clean.map(s=>{
    const {estimated,baseline,overall}=models[s.fold](s);
    return {mode:s.mode,actual:s.rating,estimate:estimated,baseline,overall,fold:s.fold};
  });
  const val=report.validation=metrics(tests);
  const modes=new Map<SuggestedMode,number>();
  for(const s of clean)modes.set(s.mode,(modes.get(s.mode)??0)+1);
  report.byMode={};
  for(const mode of modes.keys()){
    report.byMode[mode]=metrics(tests.filter(s=>s.mode===mode));
  }
  const supported=new Set<SuggestedMode>();
  for(const [mode,count] of modes){
    if(count<12)continue;
    const sample=tests.filter(t=>t.mode===mode),score=report.byMode[mode]!;
    const good=sample.filter(t=>t.actual>=4),poor=sample.filter(t=>t.actual<=2);
    if(score.error<score.baseline&&good.length>=2&&poor.length>=2&&
       mean(good.map(t=>t.estimate))-mean(poor.map(t=>t.estimate))>.25)supported.add(mode);
  }
  const model=regress(clean);
  const estimate=(s:Source,by:(s:Source)=>ReturnType<typeof model>):QualityHint|undefined=>{
    if(!build(s))return;
    const inMode=modes.get(s.mode)??0;
    const {estimated,novel}=by(s);
    let variance=0;
    for(const part of models)variance+=(part(s).estimated-estimated)**2/models.length;
    const spread=Math.sqrt(variance);
    const uncertainty=spread+.18*novel+1/Math.sqrt(1+inMode);
    if(!Number.isFinite(estimated+uncertainty))return;
    const tentative=val.error>=val.baseline||!supported.has(s.mode)||uncertainty>.85||novel>1.55;
    return {stars:estimated,mode:s.mode,inMode,uncertainty,tentative};
  };
  for(const s of targets){
    const hint=estimate(s,model);
    if(hint)result.hints.set(s.entry.id,hint);
  }
  // A rated map is judged by the model without its own family. The model never learned from families with contradicting stars.
  const taught=new Map(clean.map(s=>[s.family,s])),without=model.leavingOut();
  for(const s of judged){
    const own=taught.get(s.family),hint=estimate(s,own?without(own):model);
    if(hint)result.rated.set(s.entry.id,hint);
  }
  report.suggested=result.hints.size;
  let priorities:Map<string,number>|undefined;
  result.useful=()=>priorities??=ratingPriorities(clean,targets.filter(s=>result.hints.has(s.entry.id)),families);
  return result;
}

// Reuse the family grouping and the modes across clicks. A changed star/category
// revision refits the small regression locally, without reading any PMS file.
export function qualityCache(dir:string){
  const signature=(e:MapIndexEntry)=>[e.modeGroupId,e.missingAssetsCount,e.limitViolationCount,e.parseWarningCount,...(e.tags??[])].join('\0');
  let refs:{id:string;crc32:number;fileSize:number;signature:string}[]=[];
  let families:LibraryFamily[]=[];
  let stamp='',lastRevision=-1,previous:Fit|undefined;
  let features:Features=new Map();
  let modeOf:ModeOf=()=>'other';
  return (entries:MapIndexEntry[],revision:number,labels:ReadonlyMap<string,TrainingLabel>,stale:ReadonlyMap<string,unknown>,
    excluded:Excluded)=>{
    const stat=statSync(join(dir,'quality-features.json'),{throwIfNoEntry:false});
    const version=(stat?[stat.mtimeMs,stat.size,stat.ino,stat.ctimeMs].join('/'):'')+'|'+recognitionStamp(dir);
    const changed=entries.length!==refs.length||entries.some((e,i)=>{
      const r=refs[i];
      return e.id!==r.id||e.crc32!==r.crc32||e.fileSize!==r.fileSize||signature(e)!==r.signature;
    });
    if(changed){
      families=groupFamilies(entries);
      refs=entries.map(e=>({id:e.id,crc32:e.crc32,fileSize:e.fileSize,signature:signature(e)}));
    }
    const same=!changed&&stamp===version;
    if(same&&previous&&revision===lastRevision)return previous;
    if(!same){
      if(version!==stamp)features=loadQualityFeatures(dir);
      const read=modeReader(dir),known=new Map<MapIndexEntry,TrainingMode>();
      modeOf=(entry,label)=>{
        if(label?.mode)return label.mode;
        let mode=known.get(entry);
        if(!mode)known.set(entry,mode=read(entry,undefined));
        return mode;
      };
    }
    const fit=fitQuality(families,labels,features,modeOf,excluded,new Set(stale.keys()));
    fit.version=version;
    previous=fit;lastRevision=revision;stamp=version;
    return fit;
  };
}

/** The estimates of the moment a ratings window was opened, known by the revision the ratings had then: the window shows
 * how the owner's stars move them. After a training, or when the server was started anew, it begins again. */
export function openedEstimates(){
  const kept=new Map<number,{version?:string;stars:Map<string,number>}>();
  return (fit:Fit,revision:number,since=revision)=>{
    let opened=kept.get(since);
    if(!opened||opened.version!==fit.version){
      since=revision;
      opened={version:fit.version,stars:new Map([...fit.hints,...fit.rated].map(([id,hint])=>[id,hint.stars]))};
    }
    kept.delete(since);kept.set(since,opened);
    if(kept.size>4)kept.delete(kept.keys().next().value!);
    const moved:{id:string;from:number;to:number}[]=[];
    if(since!==revision)for(const hints of [fit.hints,fit.rated])for(const [id,{stars}] of hints){
      const from=opened.stars.get(id);
      if(from!==undefined&&shownStars(from)!==shownStars(stars))moved.push({id,from,to:stars});
    }
    return {since,moved:moved.sort((a,b)=>Math.abs(b.to-b.from)-Math.abs(a.to-a.from))};
  };
}
