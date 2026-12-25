import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { auditKey } from '../src/server/climbCollections';
import { QUALITY_FEATURE_COUNT, saveQualityFeatures } from '../src/server/qualityFeatures';
import { labelledLibrary } from '../src/server/trainingStore';
import type { RatingListOptions, RatingListPlan } from '../src/shared/ratingList';
import {
  TRAINING_PAGE_SIZE, type MapEstimates, type QualityOrder, type TrainingPage,
} from '../src/shared/trainingLabels';
import { listedMap, ratingRoutes } from './ratingRoutes';

type Plan = RatingListPlan & Pick<TrainingPage,'revision'|'selection'>;

async function fixture(t:TestContext, size:number) {
  const routes=await ratingRoutes(t,Array.from({length:size},(_,i)=>listedMap(i,{
    id:'local:'+i, baseName:'ctf_Slice'+String(i).padStart(3,'0'), polyWidth:1200, polyHeight:800,
    activePropCount:20, propLevelCounts:[12,6,2], activeWaypointCount:0, activeColliderCount:0,
  })));
  const plan=(list:string,options:RatingListOptions={overwrite:false})=>routes.post<Plan>('rating-list',{list,...options});
  return {...routes,plan,labels:()=>labelledLibrary(routes.dir).labels};
}

test('list preview is read-only and a multi-page rating can be undone without losing categories or protected rows',async t=>{
  const {maps,edit,plan,page,labels}=await fixture(t,TRAINING_PAGE_SIZE+9);
  await edit({kind:'assign',categoryId:4,target:[maps[0],maps[5]]});
  await edit({kind:'assign',categoryId:1,target:[maps[1],maps[2]]});
  await edit({kind:'assign',rating:2,target:[maps[2]]});
  await edit({kind:'assign',rating:5,target:[maps[3]]});
  await edit({kind:'assign',categoryId:6,target:[maps[4]]});
  maps[5].crc32++; // Preserve the saved choice for the previous version.
  maps[6].parseWarningCount=1;
  maps[8].baseName=maps[7].baseName;
  const before=labels(),initial=await page();
  const list=[...maps.map(m=>m.baseName),maps[0].baseName.toUpperCase()+'.PMS','NoSuchMap'].join('\r\n');
  const report=await plan(list,{rating:5,overwrite:false});
  const eligible=TRAINING_PAGE_SIZE+2;
  assert.equal(report.total,maps.length+2);
  assert.equal(report.changed,eligible);
  assert.equal(report.duplicates,2);
  for(const key of ['existing','same','invalid','stale','excluded'] as const)assert.equal(report[key],1,key);
  assert.deepEqual(report.missing,['NoSuchMap']);
  assert.deepEqual(report.ambiguous,[maps[7].baseName]);
  assert.equal(report.revision,initial.revision);
  assert.deepEqual(await plan(list,{rating:5,overwrite:false}),report);
  assert.deepEqual(labels(),before);
  assert.deepEqual((await page()).undo,initial.undo);

  const bulk=await edit({kind:'assign',rating:5,target:{list,overwrite:false,selection:report.selection}});
  assert.equal(bulk.count,eligible);
  const after=labels();
  assert.deepEqual(after.get(maps[0].id),{mode:'climb',category:'Climb',rating:5});
  assert.deepEqual(after.get(maps[1].id),{mode:'ctf',category:'CTF',rating:5});
  for(const m of maps.slice(2,9))assert.deepEqual(after.get(m.id),before.get(m.id));
  for(const m of maps.slice(9))assert.deepEqual(after.get(m.id),{rating:5});
  const undo=(await page()).undo!;
  assert.equal(undo.revision,bulk.revision);
  assert.equal(undo.count,eligible);
  assert.equal(undo.rating,5);

  const overwrite=await plan(list,{rating:5,overwrite:true});
  assert.equal(overwrite.changed,1);
  assert.equal(overwrite.existing,1);
  assert.equal(overwrite.same,eligible+1);
  const change=await edit({kind:'assign',rating:5,target:{list,overwrite:true,selection:overwrite.selection}});
  assert.equal(change.count,1);
  assert.deepEqual(labels().get(maps[2].id),{mode:'ctf',category:'CTF',rating:5});
  await edit({kind:'undo',assignment:change.revision});
  assert.deepEqual(labels(),after);
  assert.equal((await edit({kind:'undo',assignment:bulk.revision})).count,eligible);
  assert.deepEqual(labels(),before);
});

test('list confirmation is bound to the exact preview, revision, choices and file identities',async t=>{
  const {maps,plan,post,edit,labels}=await fixture(t,4);
  const list=maps.slice(0,3).map(m=>m.baseName).join(';');
  for(const invalid of [{list:' '},{rating:0},{rating:6},{rating:4.3},{overwrite:'yes'}]){
    await post('rating-list',{list,overwrite:false,rating:4,...invalid},400);
  }
  const {revision,selection}=await plan(list,{rating:4,overwrite:false});
  const target={list,overwrite:false,selection};
  const confirm=(changes:object={},status=409)=>post('edit',{
    revision,edit:{kind:'assign',rating:4,target,...changes},
  },status);
  await confirm({categoryId:4});
  await confirm({rating:3});
  await confirm({target:{...target,overwrite:true}});
  await confirm({target:{...target,list:list.toUpperCase()}});
  maps[1].fileSize++;
  await confirm();
  assert.equal(labels().size,0);
  maps[1].fileSize--;
  await edit({kind:'assign',rating:2,target:[maps[3]]});
  await confirm();
  assert.deepEqual(labels(),new Map([[maps[3].id,{rating:2}]]));
});

async function mixedList(t:TestContext){
  const context=await fixture(t,10);
  const {maps,edit}=context;
  await edit({kind:'assign',categoryId:4,target:[maps[2],maps[5],maps[7]]});
  await edit({kind:'assign',categoryId:1,target:[maps[3],maps[4]]});
  await edit({kind:'assign',rating:2,target:[maps[1],maps[4]]});
  await edit({kind:'assign',rating:5,target:[maps[5]]});
  await edit({kind:'assign',categoryId:6,target:[maps[6]]});
  maps[7].crc32++;
  maps[8].limitViolationCount=1;
  const list=[...maps.slice(0,9).map(m=>m.baseName),maps[1].baseName,'NoSuchMap'].join('\n');
  return {...context,list};
}

test('a list plan can preview every safe match and fill only missing categories without touching stars',async t=>{
  const {maps,list,plan,post,page,edit,labels}=await mixedList(t);
  const before=labels(),initial=await page();
  const dry=await plan(list);
  assert.deepEqual(dry.matched,maps.slice(0,6).map(m=>m.baseName));
  assert.equal(dry.unrated,3);
  assert.equal(dry.changed,0);
  assert.equal(dry.ratingChanges,0);
  assert.equal(dry.categoryChanges,0);
  assert.equal(dry.excluded,1);
  assert.equal(dry.stale,1);
  assert.equal(dry.invalid,1);
  assert.equal(dry.duplicates,1);
  assert.deepEqual(dry.missing,['NoSuchMap']);
  for(const categoryId of [0,6,999999]){
    await post('rating-list',{list,overwrite:false,categoryId},400);
  }
  const choices={categoryId:4,overwrite:false,overwriteCategory:false};
  const fill=await plan(list,choices);
  assert.equal(fill.changed,2);
  assert.equal(fill.categoryChanges,2);
  assert.equal(fill.ratingChanges,0);
  assert.equal(fill.categoryConflicts,2);
  assert.deepEqual(fill.conflicts,maps.slice(3,5).map(m=>m.baseName));
  assert.deepEqual(fill.matched,dry.matched);
  assert.equal(fill.revision,initial.revision);
  assert.deepEqual(labels(),before);
  const target={list,overwrite:false,overwriteCategory:false,selection:fill.selection};
  const saved=await edit({kind:'assign',categoryId:4,target});
  assert.equal(saved.count,2);
  const after=labels();
  assert.deepEqual(after.get(maps[0].id),{mode:'climb',category:'Climb'});
  assert.deepEqual(after.get(maps[1].id),{mode:'climb',category:'Climb',rating:2});
  for(const m of maps.slice(2))assert.deepEqual(after.get(m.id),before.get(m.id));

  const empty=await plan(list,choices);
  assert.equal(empty.changed,0);
  await post('edit',{revision:empty.revision,edit:{kind:'assign',categoryId:4,target:{...target,selection:empty.selection}}},409);
  const unchanged=await page();
  assert.equal(unchanged.revision,saved.revision);
  assert.equal(unchanged.undo?.revision,saved.revision);
  const replace=await plan(list,{...choices,overwriteCategory:true});
  assert.equal(replace.changed,2);
  const overwritten=await edit({kind:'assign',categoryId:4,target:{...target,overwriteCategory:true,selection:replace.selection}});
  assert.equal(overwritten.count,2);
  assert.deepEqual(labels().get(maps[3].id),{mode:'climb',category:'Climb'});
  assert.deepEqual(labels().get(maps[4].id),{mode:'climb',category:'Climb',rating:2});
  await edit({kind:'undo',assignment:overwritten.revision});
  assert.deepEqual(labels(),after);
  await edit({kind:'undo',assignment:saved.revision});
  assert.deepEqual(labels(),before);
});

test('planned category and rating edits require their own overwrite choices and a matching preview',async t=>{
  const {maps,list,plan,post,edit,labels}=await mixedList(t);
  const before=labels();
  for(const overwriteCategory of [false,true])for(const overwrite of [false,true]){
    const choices={categoryId:4,rating:5,overwrite,overwriteCategory};
    const report=await plan(list,choices);
    assert.equal(report.ratingChanges,overwrite?5:3);
    assert.equal(report.categoryChanges,overwriteCategory?4:2);
    assert.equal(report.changed,overwrite||overwriteCategory?5:4);
    const target={list,overwrite,overwriteCategory,selection:report.selection};
    const update={kind:'assign' as const,categoryId:4,rating:5,target};
    if(!overwrite&&!overwriteCategory){
      for(const delta of [{categoryId:2},{rating:4},{target:{...target,overwrite:true}},
        {target:{...target,overwriteCategory:true}},{target:{...target,list:list.toUpperCase()}}]){
        await post('edit',{revision:report.revision,edit:{...update,...delta}},409);
      }
      maps[0].fileSize++;
      await post('edit',{revision:report.revision,edit:update},409);
      maps[0].fileSize--;
      assert.deepEqual(labels(),before);
    }
    const result=await edit(update);
    assert.equal(result.count,report.changed);
    const after=labels();
    for(const [i,m] of maps.slice(0,6).entries()){
      const keepMode=!overwriteCategory&&(i===3||i===4);
      const keepRating=!overwrite&&(i===1||i===4);
      assert.deepEqual(after.get(m.id),{mode:keepMode?'ctf':'climb',category:keepMode?'CTF':'Climb',rating:keepRating?2:5});
    }
    for(const m of maps.slice(6))assert.deepEqual(after.get(m.id),before.get(m.id));
    assert.equal((await edit({kind:'undo',assignment:result.revision})).count,report.changed);
    assert.deepEqual(labels(),before);
  }
});

test('reviewing a pasted list keeps its order across pages and rates unlabelled files without assigning categories',async t=>{
  const {maps,plan,page,edit,labels}=await fixture(t,TRAINING_PAGE_SIZE+10);
  const ordered=maps.slice(0,TRAINING_PAGE_SIZE+3).reverse();
  const [excluded,stale,invalid,ambiguous,copy,outside]=maps.slice(ordered.length);
  await edit({kind:'assign',rating:4,target:[ordered[0],ordered[3]]});
  await edit({kind:'assign',categoryId:1,target:[ordered[2],stale,outside]});
  await edit({kind:'assign',categoryId:4,target:[ordered[3],ordered[TRAINING_PAGE_SIZE]]});
  await edit({kind:'assign',categoryId:6,target:[excluded]});
  stale.crc32++;
  invalid.parseWarningCount=1;
  copy.baseName=ambiguous.baseName;
  const reviewList=[excluded.baseName,stale.baseName,invalid.baseName,ambiguous.baseName,'Missing',
    ...ordered.map(m=>m.baseName+'.pms'),ordered[1].baseName].join('\r\n');
  const before=labels(),dry=await plan(reviewList);
  const first=await page({reviewList},{pin:ordered.at(-1)!.id});
  const second=await page({reviewList},{offset:TRAINING_PAGE_SIZE});
  assert.equal(first.total,ordered.length);
  assert.deepEqual(first.listProgress,{total:ordered.length,unrated:dry.unrated});
  assert.equal(second.offset,TRAINING_PAGE_SIZE);
  assert.equal(first.selection,second.selection);
  assert.deepEqual(first.ratings,second.ratings);
  assert.deepEqual([...first.items,...second.items].map(m=>m.id),ordered.map(m=>m.id));
  assert.deepEqual(dry.matched,ordered.map(m=>m.baseName));
  assert.equal(first.items[0].rating,4);
  assert.equal(first.ratings?.available,ordered.length-2);
  assert.equal(first.ratings?.available,dry.unrated);
  const next=first.ratings!.next!;
  assert.equal(next.id,ordered[1].id);
  assert.equal(next.categoryId,0);
  assert.equal(next.rating,0);
  const climb=await page({reviewList,mode:'climb'});
  assert.deepEqual(climb.items.map(m=>m.id),[ordered[3].id,ordered[TRAINING_PAGE_SIZE].id]);
  assert.equal(climb.ratings?.next?.id,ordered[TRAINING_PAGE_SIZE].id);
  const rated=await page({reviewList,rating:4});
  assert.deepEqual(rated.items.map(m=>m.id),[ordered[0].id,ordered[3].id]);
  assert.equal(rated.ratings?.available,0);
  assert.deepEqual(rated.listProgress,first.listProgress);
  const pending=await page({reviewList,ownWord:{stars:'without'}});
  assert.equal(pending.total,dry.unrated);
  assert.equal(pending.items[0].id,next.id);
  const search=await page({reviewList,search:'slice00'});
  assert.deepEqual(search.items.map(m=>m.id),ordered.filter(m=>m.baseName.includes('Slice00')).map(m=>m.id));
  const pack=await page({reviewList,query:{statusFilter:'in_pack',packMapIds:[outside.id,ordered[5].id,ordered[2].id]}});
  assert.deepEqual(pack.items.map(m=>m.id),[ordered[2].id,ordered[5].id]);
  const ratingDeferred={modelStamp:first.modelStamp??'',keys:[next.reviewKey]};
  const skipped=await page({reviewList},{ratingDeferred});
  assert.equal(skipped.selection,first.selection);
  assert.equal(skipped.ratings?.deferred,1);
  assert.equal(skipped.ratings?.next?.id,ordered[2].id);
  assert.deepEqual(labels(),before);
  const vote=await edit({kind:'assign',rating:3,target:[next]});
  assert.deepEqual(labels().get(next.id),{rating:3});
  const updated=await page({reviewList});
  assert.equal(updated.total,first.total);
  assert.equal(updated.items[1].rating,3);
  assert.equal(updated.ratings?.next?.id,ordered[2].id);
  assert.equal(updated.ratings?.available,dry.unrated-1);
  assert.equal(updated.listProgress?.unrated,dry.unrated-1);
  await edit({kind:'undo',assignment:vote.revision});
  const restored=await page({reviewList});
  assert.deepEqual(restored.ratings,first.ratings);
  assert.deepEqual(restored.listProgress,first.listProgress);
  assert.equal((await page()).listProgress,undefined);
  assert.deepEqual(labels(),before);
});

test('list resume opens the requested page while its independent rating queue crosses pages and wraps once',async t=>{
  const size=TRAINING_PAGE_SIZE;
  const {maps,page,edit,labels}=await fixture(t,2*size+3);
  const ordered=maps.slice().reverse();
  const filter={reviewList:ordered.map(m=>m.baseName).join('\n')};
  const rated=ordered[size+1],tail=ordered.at(-2)!;
  await edit({kind:'assign',rating:4,target:[ordered[0],rated,ordered.at(-1)!]});
  const before=labels(),first=await page(filter);
  const cursors={resumeId:rated.id,queueStart:tail.id,pin:ordered[0].id};
  const resumed=await page(filter,cursors);
  assert.equal(resumed.offset,size);
  assert.deepEqual(resumed.items.map(m=>m.id),ordered.slice(size,2*size).map(m=>m.id));
  assert.equal(resumed.items[1].rating,4);
  assert.equal(resumed.selection,first.selection);
  assert.equal(resumed.ratings?.available,ordered.length-3);
  assert.equal(resumed.ratings?.next?.id,tail.id);
  assert.deepEqual((await page(filter,{resumeId:rated.id})).ratings,first.ratings);
  const fromRated=await page(filter,{queueStart:rated.id});
  assert.deepEqual(fromRated.items,first.items);
  assert.equal(fromRated.ratings?.next?.id,ordered[size+2].id);
  const boundary=await page(filter,{queueStart:ordered[size-1].id});
  const skip=(p:TrainingPage)=>({modelStamp:p.modelStamp??'',keys:[p.ratings!.next!.reviewKey]});
  const across=await page(filter,{queueStart:ordered[size-1].id,ratingDeferred:skip(boundary)});
  assert.equal(across.ratings?.next?.id,ordered[size].id);
  const wrapped=await page(filter,{...cursors,ratingDeferred:skip(resumed)});
  assert.equal(wrapped.ratings?.next?.id,ordered[1].id);
  assert.equal(wrapped.ratings?.deferred,1);
  assert.equal(wrapped.ratings?.available,ordered.length-4);
  assert.deepEqual(wrapped.items,resumed.items);
  assert.deepEqual(labels(),before);
  const vote=await edit({kind:'assign',rating:3,target:[resumed.ratings!.next!]});
  const after=await page(filter,cursors);
  assert.equal(after.ratings?.next?.id,ordered[1].id);
  assert.equal(after.ratings?.available,ordered.length-4);
  assert.equal(after.ratings?.deferred,0);
  assert.equal(after.offset,size);
  await edit({kind:'undo',assignment:vote.revision});
  const restored=await page(filter,cursors);
  assert.deepEqual(restored.ratings,resumed.ratings);
  assert.deepEqual(restored.items,resumed.items);
  assert.deepEqual(labels(),before);
});

test('missing, excluded and filtered list positions use the bounded page offset and first eligible rating',async t=>{
  const {maps,page,post,edit}=await fixture(t,TRAINING_PAGE_SIZE+6);
  const reviewList=maps.map(m=>m.baseName).join('\n');
  const excluded=maps[2],rated=maps.at(-1)!;
  await edit({kind:'assign',categoryId:6,target:[excluded]});
  await edit({kind:'assign',rating:5,target:[rated]});
  const end=await page({reviewList},{offset:TRAINING_PAGE_SIZE});
  for(const id of [excluded.id,'gone']){
    const result=await page({reviewList},{resumeId:id,queueStart:id,offset:9999});
    assert.equal(result.offset,TRAINING_PAGE_SIZE);
    assert.deepEqual(result.items,end.items);
    assert.equal(result.ratings?.next?.id,maps[0].id);
  }
  const filtered=await page({reviewList,ownWord:{stars:'without'}},{resumeId:rated.id,queueStart:rated.id,offset:3});
  assert.equal(filtered.offset,0);
  assert.equal(filtered.ratings?.next?.id,maps[0].id);
  const empty=await page({reviewList:'not-in-library'},{resumeId:rated.id,queueStart:rated.id,offset:9999});
  assert.equal(empty.offset,0);
  assert.deepEqual(empty.items,[]);
  assert.deepEqual(empty.ratings,{available:0,deferred:0});
  // Without a list the page follows a map as well, but its queue begins with the best guess and not at a place.
  assert.deepEqual(await page({},{resumeId:rated.id,queueStart:maps[3].id}),await page({},{offset:TRAINING_PAGE_SIZE}));
  for(const key of ['resumeId','queueStart']){
    for(const invalid of [null,4,true,{},[],'','  ']){
      await post('page',{filter:{reviewList},[key]:invalid},400);
    }
  }
});

test('quality queues rank all pages, skip unlabelled maps and refit only when a real rating changes',async t=>{
  const {dir,maps,post,edit,page,labels}=await fixture(t,66);
  // Distinct names and content keys give 36 independent labelled families.
  // Their metadata is identical. The only predictive signal is the PMS feature vector.
  saveQualityFeatures(dir,new Map(maps.map((m,i)=>[auditKey(m),Array(QUALITY_FEATURE_COUNT).fill([.2,.5,.8][i%3])])));
  await post('page',{filter:{qualityOrder:'invalid'}},400);
  assert.equal((await page({qualityOrder:'best'})).total,0);
  for(const [index,rating] of [1,3,5].entries()){
    const target=maps.slice(0,36).filter((_,i)=>i%3===index);
    await edit({kind:'assign',categoryId:1,rating,target});
  }
  await edit({kind:'assign',categoryId:1,target:[maps[36],maps[65]]});
  await edit({kind:'assign',categoryId:6,target:[maps[64]]});
  maps[63].limitViolationCount=1;
  maps[65].crc32++;
  const before=labels();
  const ranking=async(qualityOrder:QualityOrder)=>{
    const first=await page({qualityOrder});
    assert.equal(first.total,27);
    assert.equal(first.quality?.families,36);
    assert.equal(first.quality?.validation?.count,36);
    assert.equal(first.quality?.detailed,true);
    assert.equal(first.quality?.suggested,27);
    const second=await page({qualityOrder},{offset:TRAINING_PAGE_SIZE});
    assert.deepEqual(first.ratings,second.ratings);
    assert.equal(first.ratings?.available,27);
    assert.equal(first.ratings?.next?.id,first.items[0].id);
    const rows=[...first.items,...second.items];
    assert.deepEqual(new Set(rows.map(m=>m.id)),new Set(maps.slice(36,63).map(m=>m.id)));
    assert.ok(rows.every(m=>m.rating===0&&m.quality?.mode==='ctf'));
    const scores=rows.map(m=>qualityOrder==='uncertain'?m.quality!.uncertainty:m.quality!.stars);
    assert.deepEqual(scores,[...scores].sort((a,b)=>qualityOrder==='weak'?a-b:b-a));
    assert.notEqual(scores[0],scores.at(-1));
    return first;
  };
  const best=await ranking('best'),weak=await ranking('weak');
  await ranking('uncertain');
  assert.ok(best.items[0].quality!.stars>weak.items[0].quality!.stars);
  assert.equal((await page({qualityOrder:'best',ownWord:{category:'without'}})).total,26);
  assert.equal((await page({qualityOrder:'weak',ownWord:{stars:'without',category:'with'}})).ratings?.next?.id,maps[36].id);
  const first=best.ratings!.next!;
  assert.equal(first.categoryId,0);
  assert.equal(first.rating,0);
  const ratingDeferred={modelStamp:best.modelStamp??'',keys:[first.reviewKey]};
  const skipped=await page({qualityOrder:'best'},{ratingDeferred});
  assert.equal(skipped.selection,best.selection);
  assert.equal(skipped.revision,best.revision);
  assert.equal(skipped.ratings?.deferred,1);
  assert.equal(skipped.ratings?.available,26);
  assert.equal(skipped.ratings?.next?.id,best.items[1].id);
  assert.deepEqual(labels(),before);

  const chosen=await edit({kind:'assign',rating:1,target:[first]});
  assert.deepEqual(labels().get(first.id),{rating:1});
  const next=await page({qualityOrder:'best'});
  assert.equal(next.quality?.ratings,37);
  assert.equal(next.quality?.suggested,26);
  assert.notEqual(next.quality?.validation?.error,best.quality?.validation?.error);
  assert.ok(!next.items.some(m=>m.id===first.id));
  const saved=(await page({onlyId:first.id})).items[0];
  assert.equal(saved.rating,1);
  // It keeps its estimate, which does not know the star it just got
  assert.ok(Math.abs(saved.quality!.stars-first.quality!.stars)<.1);
  await edit({kind:'undo',assignment:chosen.revision});
  assert.deepEqual((await page({qualityOrder:'best'})).items,best.items);
  assert.deepEqual(labels(),before);
});

test('the window learns how the estimates moved since it was opened, and where his stars and the AI part most',async t=>{
  const {dir,maps,post,edit,page}=await fixture(t,66);
  const place=(i:number)=>.2+.6*((i*7)%22)/21;
  saveQualityFeatures(dir,new Map(maps.map((m,i)=>[auditKey(m),Array(QUALITY_FEATURE_COUNT).fill(place(i))])));
  for(const rating of [1,2,3,4,5])
    await edit({kind:'assign',categoryId:1,rating,target:maps.slice(0,40).filter((_,i)=>Math.min(5,1+Math.floor((place(i)-.2)/.6*5))===rating)});
  const opened=await page(),since=opened.since!;
  assert.equal(since,opened.revision);
  assert.equal(opened.moved,undefined);
  const estimates=async(ids:string[])=>(await post<MapEstimates>('estimates',{ids})).estimates;
  const all=maps.map(m=>m.id),before=await estimates(all);
  assert.equal(Object.keys(before).length,66,'rated maps too');
  // Two maps he sees quite differently
  await edit({kind:'assign',rating:1,target:[maps[43]]});
  await edit({kind:'assign',rating:1,target:[maps.find((_,i)=>place(i)>.79&&i>39)!]});
  const later=await page({},{since}),after=await estimates(all);
  const shown=(n:number)=>Math.round(n*10)/10;
  const moved=all.filter(id=>shown(before[id].stars)!==shown(after[id].stars));
  assert.ok(moved.length>3);
  assert.equal(later.since,since);
  assert.equal(later.moved?.count,moved.length);
  const [most,second]=later.moved!.most;
  assert.deepEqual([most.from,most.to],[before[most.map.id].stars,after[most.map.id].stars]);
  assert.ok(Math.abs(most.to-most.from)>=Math.abs(second.to-second.from));
  for(const m of later.items)assert.equal(m.quality!.was,moved.includes(m.id)?before[m.id].stars:undefined);
  // A window opened now starts from here; so does one whose start the server does not know any more.
  for(const start of [undefined,99]){
    const fresh=await page({},{since:start});
    assert.deepEqual([fresh.since,fresh.moved],[fresh.revision,undefined]);
    assert.ok(fresh.items.every(m=>m.quality!.was===undefined));
  }
  const apart=[...(await page({qualityOrder:'differs'})).items,...(await page({qualityOrder:'differs'},{offset:TRAINING_PAGE_SIZE})).items];
  assert.ok(apart.every(m=>m.rating>0));
  const gaps=apart.map(m=>Math.abs(m.quality!.stars-m.rating));
  assert.deepEqual(gaps,[...gaps].sort((a,b)=>b-a));
  assert.ok(gaps[0]>1);
  assert.equal((await page({qualityOrder:'differs'})).total,42);
});

test('the sheet of pictures gets the whole order of the list or of the queue, and the maps of its first two pages', async t => {
  const {edit,page,maps}=await ratingRoutes(t,Array.from({length:30},(_,i)=>listedMap(i)));
  await edit({kind:'assign',target:[maps[1]],rating:4});
  await edit({kind:'assign',target:[maps[2]],categoryId:6});
  const ids=maps.map(m=>m.id),sheet=async(order:object,filter={})=>{const {sheet,also}=await page(filter,{sheet:{size:4,...order}});return {sheet:sheet!,also:also!.map(m=>m.id)};};
  const list=await sheet({from:ids[6]});
  assert.deepEqual([list.sheet,list.also],[ids,ids.slice(4,12)],'it begins with the page that holds the map');
  assert.deepEqual((await sheet({hideRated:true})).sheet,ids.filter(id=>id!==ids[1]));
  const shuffled=(await sheet({seed:'abc'})).sheet;
  assert.deepEqual([shuffled.toSorted(),shuffled.join()===ids.join()],[ids,false]);
  assert.deepEqual((await sheet({seed:'abc'})).sheet,shuffled);
  // The queue is the one whose first map the window offers
  const queue=(await sheet({queue:true})).sheet,{ratings}=await page();
  assert.deepEqual([queue[0],queue[1],queue.length],[ratings!.next!.id,ratings!.following,28]);
  assert.equal((await page()).sheet,undefined);
});
