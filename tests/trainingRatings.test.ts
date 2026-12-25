import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { auditKey } from '../src/server/climbCollections';
import type { MapKeys } from '../src/server/leftOutMaps';
import { recordFile } from '../src/server/trainingCheckpoint';
import { asideId, labelledLibrary, mapTrainingKeys } from '../src/server/trainingStore';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { countOwnWord, type OwnWordFilter } from '../src/shared/ownWord';
import { TRAINING_PAGE_SIZE, validDeferredMaps, type TrainingSuggestion } from '../src/shared/trainingLabels';
import { listedMap, ratingRoutes } from './ratingRoutes';

async function fixture(t:TestContext) {
  const predictions=new Map<string,TrainingSuggestion>();
  let failed=false;
  const routes=await ratingRoutes(t,Array.from({length:TRAINING_PAGE_SIZE+4},(_,i)=>listedMap(i)),
    ()=>{ if(failed)throw Error('offline');return predictions; });
  return {...routes,predictions,fail:()=>{failed=true;},labels:()=>labelledLibrary(routes.dir,routes.maps).labels};
}

test('ratings rank all filtered pages, keep category on star edits and leave the recognition queue intact',async t=>{
  const {maps,edit,page,predictions,labels}=await fixture(t);
  const last=maps[TRAINING_PAGE_SIZE], uncertain=maps[1], unlabelled=maps.at(-1)!;
  const close:TrainingSuggestion={mode:'climb',confidence:.41,examples:0,alternative:{mode:'ctf',confidence:.4}};
  predictions.set(uncertain.id,close);
  predictions.set(unlabelled.id,close);
  predictions.set(last.id,{mode:'ctf',confidence:.94,examples:0});
  await edit({kind:'assign',categoryId:4,target:maps.slice(0,TRAINING_PAGE_SIZE)});
  await edit({kind:'assign',categoryId:4,target:[last]});
  const filter={mode:'climb',ownWord:{stars:'without'}} as const;
  const first=await page(filter);
  assert.equal(first.review?.next?.id,unlabelled.id);
  assert.equal(first.ratings?.available,TRAINING_PAGE_SIZE+1);
  assert.equal(first.ratings?.next?.id,last.id);
  assert.ok(!first.items.some(m=>m.id===last.id));
  const second=await page(filter,{offset:TRAINING_PAGE_SIZE,pin:maps[4].id});
  assert.equal(first.selection,second.selection);
  assert.deepEqual(first.ratings,second.ratings);
  assert.equal((await page(filter,{resumeId:last.id})).offset,TRAINING_PAGE_SIZE,'the page that holds the map on the screen');
  const pack=await page({...filter,query:{statusFilter:'in_pack',packMapIds:[uncertain.id,maps[0].id]}});
  assert.equal(pack.ratings?.available,2);
  assert.equal(pack.ratings?.next?.id,uncertain.id);
  assert.equal((await page({...filter,search:'ARENA0'})).ratings?.next?.id,maps[0].id);
  await edit({kind:'assign',target:[first.ratings!.next!],rating:5});
  const after=await page(filter);
  assert.equal(after.ratings?.next?.id,uncertain.id);
  assert.equal(after.ratings?.available,TRAINING_PAGE_SIZE);
  assert.equal(after.review?.next?.id,unlabelled.id);
  assert.deepEqual(labels().get(last.id),{category:'Climb',mode:'climb',rating:5});
  assert.equal((await page({mode:'climb',ownWord:{stars:'with'}})).total,1);
  await edit({kind:'assign',target:[last],rating:0});
  assert.equal((await page(filter)).ratings?.next?.id,last.id);
});

test('the queue offers every map without stars, those with your own category first',async t=>{
  const {maps,edit,page,predictions}=await fixture(t);
  const [own,certain,unsure,excluded,twin,damaged,changed,rated]=maps;
  await edit({kind:'assign',categoryId:4,target:[own]});
  await edit({kind:'assign',categoryId:6,target:[excluded]});
  await edit({kind:'assign',categoryId:4,target:[changed]});
  await edit({kind:'assign',rating:3,target:[rated]});
  Object.assign(twin,{crc32:excluded.crc32,fileSize:excluded.fileSize});
  damaged.parseWarningCount=1;
  changed.crc32++;
  for(const map of maps)predictions.set(map.id,{mode:'ctf',confidence:.9,examples:0});
  predictions.set(certain.id,{mode:'ctf',confidence:.99,examples:0});
  predictions.set(unsure.id,{mode:'ctf',confidence:.55,examples:0});
  const asked:string[]=[],keys:string[]=[];
  for(let step=0;step<3;step++){
    const {ratings}=await page({ownWord:{stars:'without'}},{ratingDeferred:{modelStamp:'',keys}});
    assert.equal(ratings!.available+ratings!.deferred,maps.length-5);
    asked.push(ratings!.next!.id);keys.push(ratings!.next!.reviewKey);
  }
  assert.deepEqual(asked.slice(0,2),[own.id,unsure.id]);
  assert.notEqual(asked[2],certain.id);
  // A narrower filter that holds no map with an own category has a queue as well
  assert.equal((await page({search:unsure.baseName,uncertain:true})).ratings?.next?.id,unsure.id);
  await edit({kind:'assign',rating:4,target:[unsure]});
  assert.equal((await page({ownWord:{stars:'without'}})).ratings?.available,maps.length-6);
});

test('corrections include a rule disagreement when AI matches and leave out maps where both agree',async t=>{
  const {maps,edit,page,predictions}=await fixture(t);
  const [disagree,agree]=maps;
  agree.modeGroupId='climb';
  for(const entry of [disagree,agree])predictions.set(entry.id,{mode:'climb',confidence:.99,examples:0});
  await edit({kind:'assign',target:[disagree,agree],categoryId:4});
  const all=await page({mode:'climb',ownWord:{stars:'without'}});
  assert.deepEqual(all.items.map(m=>[m.suggestion,m.ai?.mode]),[['ctf','climb'],['climb','climb']]);
  const corrected=await page({corrected:true,mode:'climb',ownWord:{stars:'without'}});
  assert.deepEqual(corrected.items.map(m=>m.id),[disagree.id]);
  assert.equal(corrected.ratings?.next?.id,disagree.id);
});

test('manual corrections respect original AI predictions, rules, stale files, exclusions and independent ratings',async t=>{
  const {maps,edit,page,post,predictions}=await fixture(t);
  maps[0].modeGroupId='climb';
  maps[1].modeGroupId='climb';
  maps[4].parseWarningCount=1;
  maps[5].limitViolationCount=1;
  maps[6].polygonCount=0;
  await edit({kind:'assign',target:maps.slice(0,8),categoryId:4});
  await edit({kind:'assign',target:[maps[8]],categoryId:6});
  await edit({kind:'assign',target:[maps[9]],rating:4});
  await edit({kind:'assign',target:[maps[2]],rating:2});
  predictions.set(maps[0].id,{mode:'climb',originalMode:'ctf',confidence:.84,examples:3});
  predictions.set(maps[1].id,{mode:'climb',confidence:.99,examples:0});
  maps[7].crc32++;
  const manual=await page({ownWord:{category:'with'}});
  assert.equal(manual.total,7);
  assert.equal(manual.ratings?.available,3);
  assert.equal(manual.stale,1);
  assert.deepEqual((await page({ownWord:{stars:'without',category:'with'}})).items.map(m=>m.id),[0,1,3,4,5,6].map(i=>maps[i].id));
  assert.equal((await page({ownWord:{stars:'with'}})).total,2);
  assert.equal((await page({mode:'exclude'})).ratings?.available,0);
  assert.equal((await page({stale:true})).ratings?.available,0);
  const corrections=await page({corrected:true,ownWord:{stars:'without'},mode:'climb'});
  assert.deepEqual(corrections.items.map(m=>m.id),[maps[0].id,maps[3].id]);
  assert.equal(corrections.ratings?.available,2);
  await post('page',{filter:{ownWord:'anything'}},400);
  await post('page',{filter:{},ratingDeferred:{modelStamp:'',keys:['bad']}},400);
});

test('a correction right after another edit is remembered without a page read between them',async t=>{
  const {maps,edit,page,predictions}=await fixture(t);
  const [rated,corrected]=maps;
  corrected.modeGroupId='climb';
  predictions.set(corrected.id,{mode:'ctf',confidence:.95,examples:0});
  await page();
  await edit({kind:'assign',target:[rated],rating:4});
  await edit({kind:'assign',target:[corrected],categoryId:4});
  predictions.set(corrected.id,{mode:'climb',confidence:.99,examples:0});
  assert.deepEqual((await page({corrected:true})).items.map(m=>m.id),[corrected.id]);
});

test('a saved correction survives retraining and can be reverted separately from stars and exclusions',async t=>{
  const {maps,edit,page,predictions}=await fixture(t);
  const item=maps[1];
  item.modeGroupId='climb';
  predictions.set(item.id,{mode:'ctf',confidence:.95,examples:0});
  await page();
  const target=[item];
  const correction=await edit({kind:'assign',categoryId:4,target});
  predictions.set(item.id,{mode:'climb',confidence:.99,examples:0});
  const filter={corrected:true,mode:'climb'} as const;
  assert.equal((await page(filter)).total,1);
  const stars=await edit({kind:'assign',target,rating:4});
  assert.equal((await page({...filter,ownWord:{stars:'without'}})).total,0);
  assert.equal((await page({...filter,rating:4})).total,1);
  const remove=await edit({kind:'assign',target,categoryId:6});
  assert.equal((await page(filter)).total,0);
  const excluded=await page({ownWord:'excluded'});
  assert.equal(excluded.items[0].id,item.id);
  assert.equal(excluded.ratings?.available,0);
  await edit({kind:'undo',assignment:remove.revision});
  await edit({kind:'undo',assignment:stars.revision});
  assert.equal((await page({...filter,ownWord:{stars:'without'}})).total,1);
  await edit({kind:'undo',assignment:correction.revision});
  await edit({kind:'assign',categoryId:4,target});
  assert.equal((await page(filter)).total,0);
  await edit({kind:'assign',categoryId:1,target});
  await edit({kind:'assign',categoryId:4,target});
  assert.equal((await page(filter)).total,1);
});

test('rating skips are local to the model, file and category and survive a missing classifier',async t=>{
  const {maps,edit,page,fail}=await fixture(t);
  const [a,b]=maps;
  b.crc32=a.crc32;
  b.fileSize=a.fileSize;
  await edit({kind:'assign',target:[a,b],categoryId:4});
  fail();
  const first=await page();
  assert.equal(first.aiState,'error');
  const key=first.ratings!.next!.reviewKey;
  const skip={modelStamp:'',keys:[key]};
  assert.ok(validDeferredMaps(skip));
  assert.equal(first.ratings?.available,maps.length);
  assert.equal((await page({categoryId:4},{deferred:skip})).ratings?.available,2);
  const second=await page({categoryId:4},{ratingDeferred:skip});
  assert.equal(second.ratings?.deferred,1);
  assert.equal(second.ratings?.available,1);
  assert.equal(second.ratings?.next?.id,b.id);
  assert.equal(second.revision,first.revision);
  const keys=[key,second.ratings!.next!.reviewKey];
  assert.deepEqual((await page({categoryId:4},{ratingDeferred:{modelStamp:'',keys}})).ratings,{available:0,deferred:2});
  assert.equal((await page({categoryId:4},{ratingDeferred:{modelStamp:'old',keys}})).ratings?.available,2);
  const {categoryId}=await edit({kind:'category',name:'Sprint',mode:'climb'});
  await edit({kind:'assign',target:[a],categoryId});
  assert.equal((await page({categoryId},{ratingDeferred:skip})).ratings?.next?.id,a.id);
});

test('a category with no ratings wins ties and a filtered bulk rating only affects eligible files',async t=>{
  const {maps,edit,page,labels}=await fixture(t);
  await edit({kind:'assign',categoryId:4,target:maps.slice(0,3)});
  await edit({kind:'assign',rating:4,target:[maps[0]]});
  await edit({kind:'assign',categoryId:1,target:[maps[4]]});
  await edit({kind:'assign',categoryId:6,target:[maps[5]]});
  const filter={ownWord:{stars:'without',category:'with'}} as const;
  const pending=await page(filter);
  assert.equal(pending.ratings?.next?.id,maps[4].id);
  const result=await edit({kind:'assign',target:{filter,selection:pending.selection},rating:3});
  assert.equal(result.count,3);
  assert.equal((await page(filter)).ratings?.available,0);
  assert.equal(labels().get(maps[0].id)?.rating,4);
  assert.equal(labels().get(maps[4].id)?.category,'CTF');
  assert.equal(labels().get(maps[5].id)?.rating,undefined);
});

test('a map put aside for this visit comes last in its queue, and the map after the next one is named',async t=>{
  const {maps,page,edit,predictions}=await fixture(t);
  maps.forEach((map,i)=>predictions.set(map.id,{mode:'ctf',confidence:.4+i/100,examples:0,alternative:{mode:'climb',confidence:.3}}));
  await edit({kind:'assign',categoryId:1,target:maps.slice(0,3)});
  for(const [kind,filter] of [['ratings',{categoryId:1}],['ratings',{reviewList:maps.slice(0,3).map(m=>m.baseName).join('\n')}],['review',{}]] as const){
    const later:string[]=[],seen:string[]=[];
    const first=(await page(filter))[kind]!;
    for(let i=0,queue=first;i<3;i++){
      seen.push(queue.next!.id);
      later.push(queue.next!.reviewKey);
      const after=(await page(filter,{later}))[kind]!;
      assert.equal(after.next!.id,queue.following,'the announced map');
      assert.equal(after.available,first.available,'nothing leaves the queue');
      assert.equal(after.deferred,0);
      queue=after;
    }
    if(kind==='review')continue;
    assert.equal(new Set(seen).size,3);
    const again=(await page(filter,{later}))[kind]!;
    assert.equal(again.next!.id,seen[0],'the one put aside first');
    assert.equal(again.following,seen[1]);
  }
  assert.equal((await page({onlyId:maps[0].id})).ratings!.following,undefined);
});

test('a page answers for maps that stand elsewhere, and says when a barred map has no excluded copy any more',async t=>{
  const {maps,edit,page,post}=await fixture(t);
  await edit({kind:'assign',rating:4,target:[maps[5]]});
  const also=[maps[5].id,'gone',maps[7].id];
  assert.deepEqual((await page({onlyId:maps[0].id},{also})).also?.map(m=>[m.id,m.rating]),[[maps[5].id,4],[maps[7].id,0]]);
  await post('page',{filter:{},also:'x'},400);
  const twin=Object.assign(maps[1],{crc32:maps[0].crc32,fileSize:maps[0].fileSize});
  await edit({kind:'assign',categoryId:6,target:[maps[0]]});
  const barred=async()=>(await page({onlyId:twin.id})).items[0];
  assert.deepEqual([(await barred()).barred,(await barred()).excludedBefore],[true,undefined]);
  maps.splice(0,1);
  assert.deepEqual([(await barred()).barred,(await barred()).excludedBefore],[true,true]);
});

test('rating a map that has the name of a deleted one leaves the word on the deleted one alone', async t => {
  const deleted = listedMap(1), other = listedMap(1, { crc32: 999, fileSize: 4444 }), gone: MapKeys[] = [], maps = [deleted];
  const { dir, edit, page } = await ratingRoutes(t, maps, undefined, () => gone);
  const target = (map: MapIndexEntry) => [{ id: map.id, crc32: map.crc32, fileSize: map.fileSize }];
  const kept = () => Object.entries(mapTrainingKeys(dir)).map(([id, key]) => [id, recordFile(key).key]).sort();
  await edit({ kind: 'assign', target: target(deleted), rating: 5 });
  maps[0] = other;
  // Not deleted in the program but edited outside of it: the new stars take the place of the old ones
  await edit({ kind: 'assign', target: target(other), rating: 2 });
  assert.deepEqual(kept(), [[other.id, auditKey(other)]]);
  await edit({ kind: 'undo', assignment: (await page()).undo!.revision });
  gone.push({ file: auditKey(deleted) });
  await edit({ kind: 'assign', target: target(other), rating: 1 });
  assert.deepEqual(kept(), [[asideId(deleted.id, auditKey(deleted)), auditKey(deleted)], [other.id, auditKey(other)]].sort());
  await edit({ kind: 'undo', assignment: (await page()).undo!.revision });
  assert.deepEqual(kept(), [[asideId(deleted.id, auditKey(deleted)), auditKey(deleted)]]);
});

test('maps with or without stars and with or without a category are found in all nine ways, excluded ones only by themselves',async t=>{
  const {maps,edit,page,post,predictions}=await fixture(t);
  maps.length=9;
  const [both,stars,category,neither,junk,ratedJunk,other,changed,guessed]=maps;
  await edit({kind:'assign',target:[both],categoryId:4,rating:4});
  await edit({kind:'assign',target:[stars],rating:2});
  await edit({kind:'assign',target:[category,other],categoryId:1});
  await edit({kind:'assign',target:[junk],categoryId:6});
  await edit({kind:'assign',target:[ratedJunk],categoryId:6,rating:1});
  await edit({kind:'assign',target:[changed],categoryId:4,rating:5});
  changed.crc32++;
  predictions.set(guessed.id,{mode:'climb',confidence:.99,examples:0});
  const without=[neither,changed,guessed],all=[both,stars,category,neither,junk,ratedJunk,other,changed,guessed];
  const cases:[OwnWordFilter|undefined,MapIndexEntry[]][]=[
    [undefined,all],[{stars:'with'},[both,stars]],[{stars:'without'},[category,other,...without]],
    [{category:'with'},[both,category,other]],[{category:'with',stars:'with'},[both]],[{category:'with',stars:'without'},[category,other]],
    [{category:'without'},[stars,...without]],[{category:'without',stars:'with'},[stars]],[{category:'without',stars:'without'},without],
    ['excluded',[junk,ratedJunk]],
  ];
  const ids=(list:{id:string}[])=>list.map(m=>m.id).sort(),counts={excluded:2,both:1,stars:1,category:2,neither:3};
  for(const [ownWord,wanted] of cases){
    const found=await page({ownWord});
    assert.deepEqual([ids(found.items),found.total],[ids(wanted),wanted.length],JSON.stringify(ownWord));
    assert.deepEqual(found.ownWords,counts,'the numbers do not follow the choice itself');
    if(ownWord)assert.equal(countOwnWord(counts,ownWord),wanted.length);
  }
  assert.deepEqual(await post('own-words',{}),counts,'the numbers of the library');
  assert.deepEqual((await page({mode:'climb'})).ownWords,{excluded:0,both:1,stars:0,category:0,neither:0},'but they follow the other filters');
  for(const ownWord of [{},{stars:'x'},7])await post('page',{filter:{ownWord}},400);
});
