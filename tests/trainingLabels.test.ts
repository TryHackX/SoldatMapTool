import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CategoryButtons, TrainingChoice } from '../src/client/components/TrainingMapReview';
import { labelledLibrary, modeTagsToCategories, openStore } from '../src/server/trainingStore';
import { UserDataStore } from '../src/server/userDataStore';
import { auditKey, inferredMode } from '../src/server/climbCollections';
import { sourceSuggestion } from '../src/server/trainingModes';
import { getTrainingSuggestions } from '../src/server/trainingSuggestions';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { EXTRA_MODES, generatorMode, TRAINING_PAGE_SIZE, type TrainingEditResult, type TrainingFilter, type TrainingPage, type TrainingSuggestion } from '../src/shared/trainingLabels';
import { ratingRoutes } from './ratingRoutes';

async function fixture(t: TestContext, predict?: Parameters<typeof ratingRoutes>[2], removed?: Parameters<typeof ratingRoutes>[3]) {
  const { dir, maps, post, page, stopScan } = await ratingRoutes(t,Array.from({length:42},(_,i) => ({
    id: 'source:' + i, crc32: 3500000000 + i, fileSize: 1024 + i,
    baseName: ['ctf_','cs_','de_'][i%3] + ('000'+i).slice(-3), title: i%2 ? 'First' : 'Second',
    sourceLabel: 'Custom', modeGroupName: 'CTF', hasThumbnail: false,
  } as MapIndexEntry)),predict ?? getTrainingSuggestions,removed);
  assert.equal(labelledLibrary(dir).labels.size, 0);
  return { dir, maps, post, stopScan, page: (filter: TrainingFilter = {}, offset = 0, pin?: string) => page(filter,{offset,pin}),
    edit: (revision: number, edit: unknown, status = 200) => post<TrainingEditResult>('edit',{revision,edit},status) };
}

test('lava makes a climb hard like deadly ground does, for every guess of the mode',() => {
  const climb = (polyTypeCounts: Record<number,number>, more = {}) => ({baseName:'Ascent',prefix:'__none__',modeGroupId:'other',polygonCount:100,
    spawnTeamCounts:{1:1,6:1},startJetGame:0,polyTypeCounts,limitViolationCount:0,parseWarningCount:0,...more} as unknown as MapIndexEntry);
  for (const type of [5,6,7,9,18]) {
    assert.equal(sourceSuggestion(climb({0:75,[type]:25})),'climb',String(type));
    assert.equal(inferredMode(climb({0:75,[type]:25},{modeGroupId:'ctf'})),'climb',String(type));
  }
  assert.equal(sourceSuggestion(climb({0:75,4:25})),undefined);
  assert.equal(inferredMode(climb({0:75,4:25},{modeGroupId:'ctf'})),'ctf');
});

test('why the AI is silent or a rating was not saved stands in the log',async t => {
  const log = t.mock.method(console,'error',() => {});
  const logged = (text: string) => log.mock.calls.filter(call => call.arguments.map(String).join(' ').includes(text)).length;
  const { dir,maps,page,edit } = await fixture(t,() => { throw Error('Unreadable model 7'); });
  const first = await page();
  await page();
  assert.equal(logged('Unreadable model 7'),1,'once, not with every page');
  const db = new DatabaseSync(join(dir,'training-labels.sqlite'));
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON training_source BEGIN SELECT RAISE(ABORT,'the disk is broken'); END");
  db.close();
  await edit(first.revision,{kind:'assign',rating:3,target:[maps[0]]},500);
  assert.equal(logged('the disk is broken'),1);
});

test('custom source categories override unrelated prefixes, survive renaming and preserve independent ratings',async t => {
  const { dir,maps,page,edit } = await fixture(t);
  const initial = await page();
  const created = await edit(initial.revision,{kind:'category',name:'  RSCS  ',mode:'other'});
  const id = created.categoryId!;
  await edit(created.revision,{kind:'category',name:'rscs',mode:'climb'},409);
  const tagged = await edit(created.revision,{kind:'assign',categoryId:id,rating:5,target:maps.slice(0,3)});
  const labels = labelledLibrary(dir,maps).labels;
  assert.equal(labels.size,3);
  for (const map of maps.slice(0,3)) assert.deepEqual(labels.get(map.id),{category:'RSCS',rating:5,mode:'other'});
  assert.equal((await page({mode:'other',categoryId:id,rating:5})).total,3);
  await edit(tagged.revision,{kind:'remove',id},409);
  const renamed = await edit(tagged.revision,{kind:'category',id,name:'RSCS  Team',mode:'symmetric'});
  assert.equal(renamed.count,3);
  assert.deepEqual(labelledLibrary(dir).labels.get(maps[2].id),{category:'RSCS Team',rating:5,mode:'symmetric'});
  const first = await edit(renamed.revision,{kind:'assign',rating:0,target:[maps[0]]});
  assert.deepEqual(labelledLibrary(dir).labels.get(maps[0].id),{category:'RSCS Team',mode:'symmetric'});
  const second = await edit(first.revision,{kind:'assign',categoryId:0,target:maps.slice(0,3)});
  assert.equal(labelledLibrary(dir).labels.has(maps[0].id),false);
  assert.deepEqual(labelledLibrary(dir).labels.get(maps[2].id),{rating:5});
  await edit(second.revision,{kind:'remove',id});
  assert.ok(!(await page()).categories.some(c => c.id === id));
});

test('bulk training edits cover all result pages but never a changed selection',async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const filter = {search:'first'};
  const one = await page(filter,0,maps[41].id);
  assert.equal(one.total,21);
  assert.equal(one.items[0].id,maps[41].id);
  assert.equal(one.items.length,TRAINING_PAGE_SIZE);
  const two = await page(filter,TRAINING_PAGE_SIZE,maps[41].id);
  assert.equal(two.items.length,21-TRAINING_PAGE_SIZE);
  assert.equal(one.selection,two.selection);
  const target = {filter,selection:one.selection};
  const categoryId = one.categories.find(c => c.mode === 'exclude')!.id;
  await edit(one.revision,{kind:'assign',categoryId,target:{...target,filter:{search:'second'}}},409);
  assert.equal(labelledLibrary(dir).labels.size,0);
  const result = await edit(one.revision,{kind:'assign',categoryId,target});
  assert.equal(result.count,21);
  assert.equal((await page({ownWord:{stars:'without',category:'without'}})).total,21);
  assert.ok([...labelledLibrary(dir).labels.values()].every(l => l.mode === 'exclude'));
  const pack = await page({query:{statusFilter:'in_pack',packMapIds:[maps[0].id,maps[1].id]}});
  assert.equal(pack.total,2);
  assert.equal((await page({onlyId:maps[0].id})).total,1);
});

test('stale clients and changed files cannot overwrite newer source decisions',async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const current = await page();
  const edited = await edit(current.revision,{kind:'assign',rating:4,target:current.items.slice(0,2)});
  await edit(current.revision,{kind:'assign',rating:2,target:[current.items[0]]},409);
  maps[1].crc32++;
  await edit(edited.revision,{kind:'assign',rating:1,target:current.items.slice(0,2)},409);
  await edit(edited.revision,{kind:'assign',rating:1,target:{filter:{},selection:current.selection}},409);
  assert.deepEqual(labelledLibrary(dir,maps).labels.get(maps[0].id),{rating:4});
  assert.equal(labelledLibrary(dir,maps).labels.has(maps[1].id),false);
  assert.equal((await page()).items[1].rating,0);
  assert.equal((await page()).revision,edited.revision);
});

test('prefix-free DM and Climb suggestions remain independent of manual categories and review status',async t => {
  const {maps,page,edit} = await fixture(t);
  const basic = {
    prefix:'__none__', modeGroupId:'other', polygonCount:100, polyTypeCounts:{0:100}, startJetGame:80,
    spawnTeamCounts:{0:5}, baseName:'Arena',
  };
  Object.assign(maps[0],basic);
  Object.assign(maps[1],basic,{baseName:'Ascent',spawnTeamCounts:{1:1,6:1},polyTypeCounts:{5:20},startJetGame:0});
  Object.assign(maps[2],basic,{baseName:'Unknown',spawnTeamCounts:{}});
  Object.assign(maps[3],basic,{baseName:'ctf_Side',prefix:'ctf_',modeGroupId:'ctf',spawnTeamCounts:{1:2,2:2,5:1,6:1}});
  const unprefixed = await page({noPrefix:true});
  assert.equal(unprefixed.total,3);
  assert.deepEqual(unprefixed.items.map(m => m.suggestion),['symmetric','climb',undefined]);
  assert.equal((await page({noPrefix:true,suggested:'symmetric'})).items[0].id,maps[0].id);
  assert.equal((await page({suggested:'ctf'})).items[0].id,maps[3].id);
  assert.equal((await page({noPrefix:true,needsReview:true})).total,1);
  const rated = await edit(unprefixed.revision,{kind:'assign',rating:5,target:[maps[2]]});
  assert.equal((await page({noPrefix:true,needsReview:true})).total,1);
  const categoryId = unprefixed.categories.find(c => c.mode==='trenchwars')!.id;
  await edit(rated.revision,{kind:'assign',categoryId,target:[maps[1],maps[2]]});
  assert.equal((await page({noPrefix:true,needsReview:true})).total,0);
  assert.equal((await page({mode:'trenchwars',suggested:'climb'})).total,1);
  assert.equal((await page({mode:'trenchwars',suggested:'other'})).total,1);
});

test('invalid assignments, reserved categories and an incomplete index fail safely',async t => {
  const {dir,maps,page,edit,stopScan,post} = await fixture(t);
  const {categories,revision} = await page();
  const id = categories[0].id;
  for (const rating of [-1,6,2.1,'5',null]) {
    await edit(revision,{kind:'assign',rating,target:[maps[0]]},400);
  }
  await edit(revision,{kind:'assign',categoryId:9999,target:[maps[0]]},400);
  await edit(revision,{kind:'assign',rating:5,target:[maps[0],maps[0]]},400);
  await edit(revision,{kind:'category',name:'',mode:'climb'},400);
  await edit(revision,{kind:'category',name:'Example',mode:'unknown'},400);
  await edit(revision,{kind:'category',name:'Override',mode:'ctf',id},400);
  await edit(revision,{kind:'remove',id},400);
  stopScan();
  await edit(revision,{kind:'assign',rating:5,target:[maps[0]]},503);
  await post('page',{filter:{}},503);
  assert.equal(labelledLibrary(dir).labels.size,0);
});

test('a mode tag becomes the category of a map that has none, and only then goes',async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const users=new UserDataStore(join(dir,'user-data.json')), convert=()=>modeTagsToCategories(dir,users,id=>maps.find(m=>m.id===id)??null);
  const tagsOf=(id:string)=>new UserDataStore(join(dir,'user-data.json')).get(id)?.tags;
  users.update(maps[0].id,{tags:['Mode:Climb','night'],favorite:true});
  convert();
  assert.deepEqual(tagsOf(maps[0].id),['Mode:Climb','night'],'nothing is lost while there is no store');
  const rated=await edit(0,{kind:'assign',target:[maps[1]],rating:4.5});
  const own=await edit(rated.revision,{kind:'assign',target:[maps[2]],categoryId:1});
  const barred=await edit(own.revision,{kind:'assign',target:[maps[3]],categoryId:6});
  Object.assign(maps[4],{crc32:maps[3].crc32,fileSize:maps[3].fileSize});
  for(const [id,tag] of [[maps[1].id,'mode:tw'],[maps[2].id,'mode:climb'],[maps[4].id,'mode:climb'],['source:gone','mode:climb']])users.update(id,{tags:[tag]});
  users.update(maps[5].id,{tags:['mode:climb','mode:ctf']});
  convert();
  assert.deepEqual([...labelledLibrary(dir,maps).labels].sort(),[
    [maps[0].id,{mode:'climb',category:'Climb'}],[maps[1].id,{mode:'trenchwars',category:'Trenchwars',rating:4.5}],
    [maps[2].id,{mode:'ctf',category:'CTF'}],[maps[3].id,{mode:'exclude',category:'Exclude'}]]);
  assert.deepEqual(users.get(maps[0].id),{favorite:true,tags:['night']});
  assert.deepEqual([1,2,4].map(i=>tagsOf(maps[i].id)),[undefined,undefined,undefined]);
  assert.deepEqual([tagsOf('source:gone'),tagsOf(maps[5].id)],[['mode:climb'],['mode:climb','mode:ctf']]);
  assert.equal((await page()).revision,barred.revision+1);
  convert();
  assert.equal((await page()).revision,barred.revision+1);
});

test('AI confidence filters, category confirmation and correction share one revision while retaining ratings',async t => {
  const {dir,maps,page,edit} = await fixture(t, (_dir,entries,labels,categories) => {
    const first = labels.get(entries[0].id);
    const learned = first?.mode === 'climb' && first.rating === 4;
    const proposed = [...categories.values()].find(c => c.name === 'RSCS');
    return new Map<string, TrainingSuggestion>([
      [entries[0].id,{mode:'other',confidence:0.64,examples:0,categoryId:proposed?.id}],
      [entries[1].id,{mode:learned?'climb':'ctf',confidence:learned?0.98:0.65,examples:learned?1:0,...(learned?{originalMode:'ctf' as const}:{})}],
    ]);
  });
  const category = await edit(0,{kind:'category',name:'RSCS',mode:'other'});
  Object.assign(maps[0],{prefix:'__none__',polygonCount:200,polyTypeCounts:{},startJetGame:80,spawnTeamCounts:{0:7}});
  assert.equal((await page({disagreement:true})).total,1);
  assert.equal((await page({disagreement:true,noPrefix:true,aiMode:'other'})).items[0].id,maps[0].id);
  const initial = await page({aiMode:'other',uncertain:true});
  assert.equal(initial.aiState,'ready');
  assert.equal(initial.total,1);
  assert.equal((await page({aiMode:'ctf',uncertain:true})).total,0);
  const entry = initial.items[0];
  assert.equal(entry.ai?.categoryId,category.categoryId);
  const render = (p: TrainingPage) => renderToStaticMarkup(createElement(TrainingChoice, {
    map:p.items[0],categories:p.categories,assign:() => {},
  }));
  assert.match(render(initial),/RSCS.*64%.*Confirm suggestion.*Correct suggestion/);
  const accepted = await edit(initial.revision,{kind:'assign',target:[entry],categoryId:entry.ai!.categoryId,rating:4});
  assert.equal((await page({disagreement:true})).total,0);
  assert.equal((await page({aiMode:'other',uncertain:true})).total,0);
  const confirmed = await page({onlyId:entry.id});
  assert.match(render(confirmed),/Change category/);
  assert.doesNotMatch(render(confirmed),/Confirm suggestion/);
  const climb = confirmed.categories.find(c => c.mode==='climb')!;
  await edit(accepted.revision,{kind:'assign',target:[entry],categoryId:climb.id});
  const corrected = await page({onlyId:maps[1].id});
  assert.deepEqual(corrected.items[0].ai,{mode:'climb',confidence:0.98,examples:1,originalMode:'ctf'});
  assert.equal(corrected.stale,0);
  assert.equal(labelledLibrary(dir).labels.get(entry.id)?.rating,4);
});

test('failure of the AI model does not block manual labelling',async t => {
  const {dir,maps,page,edit} = await fixture(t, () => { throw Error('unreadable'); });
  const first = await page();
  assert.equal(first.aiState,'error');
  assert.equal(first.review,undefined);
  assert.equal(first.items[0].ai,undefined);
  await edit(first.revision,{kind:'assign',target:[maps[0]],categoryId:first.categories[0].id});
  assert.equal(labelledLibrary(dir).labels.size,1);
});

test('active review ranks close calls globally, keeps skip and rating separate from labels and respects copies',async t=>{
  const pair=(confidence:number,second:number):TrainingSuggestion=>({
    mode:'symmetric',confidence,examples:0,alternative:{mode:'climb',confidence:second},
  });
  const {dir,maps,post,page,edit}=await fixture(t,(_,entries)=>new Map([
    [entries[0].id,pair(.39,.17)], [entries[1].id,pair(.48,.47)],
    [entries[2].id,pair(.48,.47)], [entries[3].id,pair(.31,.30)],
    [entries[4].id,pair(.65,.3)],
    [entries[6].id,pair(.22,.21)], [entries[7].id,pair(.2,.2)],
    [entries[8].id,pair(.2,.2)],
  ]));
  maps[2].crc32=maps[1].crc32;
  maps[2].fileSize=maps[1].fileSize;
  maps[6].parseWarningCount=1;
  maps[7].limitViolationCount=1;
  const rated=await edit(0,{kind:'assign',target:[maps[3]],rating:4});
  await edit(rated.revision,{kind:'assign',target:[maps[8]],categoryId:4});
  maps[8].crc32++; // stale decision
  const visible={onlyId:maps[21].id};
  const initial=await page(visible);
  assert.equal(initial.total,1);
  assert.equal(initial.review?.available,3);
  const first=initial.review!.next!;
  assert.equal(first.id,maps[3].id);
  assert.equal(first.rating,4);
  const form=renderToStaticMarkup(createElement(CategoryButtons,{map:first,categories:initial.categories,assign:()=>{}}));
  assert.match(form,/DM.*31%.*Climb.*30%.*Different category/);
  const skip=(modelStamp:string,keys:string[])=>post<TrainingPage>('page',{filter:visible,deferred:{modelStamp,keys}},200);
  const next=await skip(initial.modelStamp!,[first.reviewKey]);
  assert.equal(next.selection,initial.selection);
  assert.equal(next.revision,initial.revision);
  assert.equal(next.review!.next!.id,maps[1].id);
  assert.equal(next.review!.deferred,1);
  assert.equal(next.review!.available,2);
  assert.equal((await skip('old-model',[first.reviewKey])).review!.next!.id,first.id);
  await post('page',{filter:{},deferred:{modelStamp:'',keys:['bad key']}},400);
  const accepted=await edit(next.revision,{kind:'assign',target:[maps[2]],categoryId:1});
  assert.equal((await page()).review!.available,2);
  const excluded=await edit(accepted.revision,{kind:'assign',target:[first],categoryId:6});
  assert.deepEqual(labelledLibrary(dir,maps).labels.get(first.id),{category:'Exclude',mode:'exclude',rating:4});
  const last=(await page()).review!.next!;
  assert.equal(last.id,maps[0].id);
  assert.deepEqual((await skip('',[last.reviewKey])).review,{available:0,deferred:1});
  await edit(excluded.revision,{kind:'assign',target:[last],categoryId:4});
  assert.deepEqual((await page()).review,{available:0,deferred:0});
});

test('RSCS is a built-in category of its own, which stays',async t=>{
  const {dir,maps,page,edit}=await fixture(t);
  const p=await page();
  const rscs=p.categories.find(c=>c.mode==='rscs')!;
  assert.ok(rscs.id>6&&rscs.builtIn);
  await edit(p.revision,{kind:'remove',id:rscs.id},400);
  const updated=await edit(p.revision,{kind:'assign',target:[maps[1]],categoryId:rscs.id});
  assert.equal(labelledLibrary(dir,maps).labels.get(maps[1].id)?.mode,'rscs');
  assert.equal((await page({mode:'rscs'})).total,1);
  assert.equal((await page()).revision,updated.revision);
});

test('RSCS inspection combines prefix leads and visual predictions but never silently labels any map',async t=>{
  const {maps,dir,page,edit,post}=await fixture(t,()=>new Map<string,TrainingSuggestion>([
    ['source:1',{mode:'rscs',confidence:.85,examples:4}],
    ['source:2',{mode:'ctf',confidence:.47,alternative:{mode:'rscs',confidence:.4},examples:2}],
    ['source:3',{mode:'ctf',confidence:.95,alternative:{mode:'rscs',confidence:.01},examples:2}],
  ]));
  Object.assign(maps[0],{modeGroupId:'rscs',prefix:'de_'});
  Object.assign(maps[1],{modeGroupId:'dm',prefix:'__none__'});
  const filter={rscsCandidates:true};
  const first=await page(filter);
  assert.deepEqual(first.rscs,{assigned:0,candidates:3});
  assert.ok(first.items.every(m=>m.rscsCandidate));
  assert.equal((await page({onlyId:maps[3].id})).items[0].rscsCandidate,undefined);
  assert.deepEqual(first.items.map(m=>m.id),[maps[1].id,maps[2].id,maps[0].id]);
  const choice=(index:number)=>renderToStaticMarkup(createElement(TrainingChoice,{
    map:first.items[index],categories:first.categories,assign:()=>{},
  }));
  assert.match(choice(0),/AI · RSCS.*Confirm suggestion/);
  assert.match(choice(1),/Confirm suggestion.*Correct suggestion.*RSCS · 40%/);
  assert.match(choice(2),/>RSCS<\/button>/);
  assert.equal(labelledLibrary(dir).labels.size,0);
  const rscs=first.categories.find(c=>c.mode==='rscs'&&c.builtIn)!;
  const training=await edit(first.revision,{kind:'assign',target:[maps[1]],rating:4,categoryId:rscs.id});
  const rejected=await edit(training.revision,{kind:'assign',target:[maps[0]],categoryId:4});
  assert.deepEqual((await page(filter)).rscs,{assigned:1,candidates:1});
  assert.equal((await page(filter)).items[0].id,maps[2].id);
  assert.equal((await page({mode:'rscs'})).items[0].id,maps[1].id);
  assert.equal((await page({onlyId:maps[4].id})).rscs?.assigned,1);
  await edit(rejected.revision,{kind:'assign',target:[maps[1]],categoryId:0});
  assert.equal(labelledLibrary(dir).labels.get(maps[1].id)?.rating,4);
  assert.equal((await page(filter)).total,2);
  maps[1].crc32++;
  assert.equal((await page(filter)).total,1);
  await post('page',{filter:{rscsCandidates:'true'}},400);
});

test('RSCS training rules combine teams, jet fuel, hazards and decorations with library group',async t=>{
  const {maps,page}=await fixture(t);
  const tactical={modeGroupId:'rscs',polygonCount:350,polyTypeCounts:{0:349},startJetGame:53,
    spawnTeamCounts:{1:2,2:2,5:1,6:1},activePropCount:280};
  Object.assign(maps[0],tactical);
  Object.assign(maps[1],tactical,{spawnTeamCounts:{0:7}});
  Object.assign(maps[2],tactical,{startJetGame:220});
  Object.assign(maps[3],tactical,{polyTypeCounts:{5:70}});
  const p=await page({suggested:'rscs'});
  assert.deepEqual(p.items.map(m=>m.id),[maps[0].id]);
});

test('a mode that is new in the program gets its category, preserves existing labels and does not repurpose user category IDs',async t=>{
  const {dir,maps,page,edit}=await fixture(t);
  // The store of a version without most of these modes, where the owner has a category with the name of one
  const db=openStore(dir);
  db.exec(`UPDATE training_state SET revision=35; DELETE FROM training_category WHERE id>7;
    INSERT INTO training_category(id,name,folded,mode) VALUES(8,'DB · Dodgeball','db · dodgeball','symmetric');
    INSERT INTO training_source VALUES ('source:0',3500000000,1024,7,5),('source:1',3500000001,1025,8,2);`);
  db.close();
  const original=labelledLibrary(dir,maps).labels;
  const initial=await page();
  assert.equal(initial.revision,35);
  assert.deepEqual(labelledLibrary(dir,maps).labels,original);
  assert.equal(initial.categories.find(c=>c.id===8)?.builtIn,false);
  for(const mode of EXTRA_MODES){
    const categories=initial.categories.filter(c=>c.mode===mode&&c.builtIn);
    assert.equal(categories.length,1);
    assert.ok(categories[0].id>8);
    assert.equal(generatorMode(mode),'other');
  }
  const builtIn=initial.categories.find(c=>c.mode==='db')!;
  await edit(initial.revision,{kind:'remove',id:builtIn.id},400);
  const sub=await edit(initial.revision,{kind:'category',name:'DB Retro',mode:'db'});
  const assigned=await edit(sub.revision,{kind:'assign',categoryId:sub.categoryId,rating:4,target:[maps[2]]});
  assert.deepEqual(labelledLibrary(dir,maps).labels.get(maps[2].id),{mode:'db',category:'DB Retro',rating:4});
  assert.equal((await page()).additional?.db.assigned,1);
  const changed=await edit(assigned.revision,{kind:'category',name:'RSCS Retro',id:sub.categoryId,mode:'rscs'});
  assert.equal((await page({mode:'rscs'})).total,2);
  assert.deepEqual(labelledLibrary(dir,maps).labels.get(maps[2].id),{mode:'rscs',category:'RSCS Retro',rating:4});
  await edit(changed.revision,{kind:'category',name:'DB Retro',id:sub.categoryId,mode:'db'});
  assert.equal((await page({mode:'db'})).total,1);
  assert.equal((await page()).categories.filter(c=>c.mode==='db'&&c.builtIn).length,1);
});

test('Dodgeball has its own queue with prefix and model leads, independent of sports and manual votes',async t=>{
  const {dir,maps,page,edit,post}=await fixture(t,()=>new Map<string,TrainingSuggestion>([
    ['source:1',{mode:'ctf',confidence:.85,examples:4}],
    ['source:5',{mode:'db',confidence:.94,examples:0}],
    ['source:6',{mode:'symmetric',confidence:.52,alternative:{mode:'db',confidence:.31},examples:3}],
    ['source:7',{mode:'symmetric',confidence:.86,alternative:{mode:'db',confidence:.01},examples:0}],
  ]));
  const court={modeGroupId:'sports_fun',polygonCount:80,polyTypeCounts:{0:74,2:6},startJetGame:226,
    spawnTeamCounts:{1:2,2:2}};
  Object.assign(maps[0],court,{baseName:'db_first'});
  Object.assign(maps[1],court,{baseName:'ctf_DB_second',modeGroupId:'ctf',spawnTeamCounts:{1:1,2:1,5:1,6:1}});
  Object.assign(maps[2],court,{baseName:'dodgeball_compact',spawnTeamCounts:{0:1}});
  Object.assign(maps[3],court,{baseName:'DB_odd',polyTypeCounts:{0:80}});
  Object.assign(maps[4],court,{baseName:'fb_court'});
  const filter={candidatesFor:'db' as const};
  const p=await page(filter);
  assert.equal(p.total,6);
  assert.equal(p.additional?.db.candidates,6);
  assert.equal(p.additional?.sports_fun.candidates,1);
  assert.equal(p.items[0].id,maps[5].id);
  assert.ok(p.items.every(item=>item.candidate==='db'));
  assert.deepEqual((await page({suggested:'db'})).items.map(item=>item.id),[maps[0].id,maps[1].id]);
  const markup=renderToStaticMarkup(createElement(TrainingChoice,{
    map:p.items.find(m=>m.id===maps[1].id)!,categories:p.categories,assign:()=>{},
  }));
  assert.match(markup,/Assign DB · Dodgeball to ctf_DB_second.*>DB<\/button>/);
  assert.equal(labelledLibrary(dir).labels.size,0);
  const categoryId=p.categories.find(c=>c.mode==='db')!.id;
  const accepted=await edit(p.revision,{kind:'assign',categoryId,target:[maps[0]],rating:5});
  await edit(accepted.revision,{kind:'assign',categoryId:4,target:[maps[2]]});
  assert.deepEqual((await page(filter)).additional?.db,{assigned:1,candidates:4});
  assert.equal(labelledLibrary(dir).labels.get(maps[0].id)?.mode,'db');
  maps[0].crc32++;
  assert.deepEqual((await page(filter)).additional?.db,{assigned:0,candidates:4});
  await post('page',{filter:{candidatesFor:'unclear'}},400);
  await post('page',{filter:{...filter,rscsCandidates:true}},400);
});

test('HTF and INF need objectives in the file, with ambiguous library leads left for review',async t=>{
  const {maps,page}=await fixture(t);
  const base={polygonCount:200,polyTypeCounts:{0:200},spawnTeamCounts:{1:1,2:1}};
  Object.assign(maps[0],base,{modeGroupId:'htf',spawnTeamCounts:{1:1,2:1,14:1}});
  Object.assign(maps[1],base,{modeGroupId:'htf'});
  Object.assign(maps[2],base,{modeGroupId:'inf',spawnTeamCounts:{1:1,2:1,5:1,6:1}});
  Object.assign(maps[3],base,{modeGroupId:'inf'});
  Object.assign(maps[4],base,{modeGroupId:'hns_zombie',baseName:'hns_shelter'});
  Object.assign(maps[5],base,{modeGroupId:'hns_zombie',baseName:'zm_town'});
  assert.equal((await page({suggested:'htf'})).total,1);
  assert.equal((await page({suggested:'inf'})).total,1);
  for(const candidatesFor of ['htf','inf'] as const)assert.equal((await page({candidatesFor})).total,2);
  assert.equal((await page({candidatesFor:'hns'})).items[0].id,maps[4].id);
  assert.equal((await page({candidatesFor:'zombie'})).items[0].id,maps[5].id);
});

test('a replaced source keeps its prior label separate until explicitly reconfirmed',async t=>{
  const {maps,page,edit,dir}=await fixture(t);
  const initial=await page();
  const c=initial.categories.find(c=>c.mode==='climb')!;
  await edit(initial.revision,{kind:'assign',target:[maps[3]],categoryId:c.id,rating:3});
  maps[3].crc32+=500;
  const changed=await page({stale:true});
  assert.equal(changed.total,1);
  const m=changed.items[0];
  assert.equal(m.categoryId,0);
  assert.equal(m.rating,0);
  assert.deepEqual(m.previous,{categoryId:c.id,rating:3});
  assert.equal(labelledLibrary(dir,maps).labels.size,0);
  await edit(changed.revision,{kind:'assign',target:[m],...m.previous});
  assert.equal((await page({stale:true})).total,0);
  assert.equal(labelledLibrary(dir,maps).labels.get(m.id)?.rating,3);
});

test('a new name of a category leaves the last step to undo, another mode does not',async t => {
  const { maps,page,edit } = await fixture(t);
  const made = await edit(0,{kind:'category',name:'Mine',mode:'climb'});
  const assigned = await edit(made.revision,{kind:'assign',target:[maps[0]],categoryId:made.categoryId});
  const renamed = await edit(assigned.revision,{kind:'category',id:made.categoryId,name:'Caves',mode:'climb'});
  assert.equal((await page()).undo?.revision,assigned.revision);
  await edit(renamed.revision,{kind:'category',id:made.categoryId,name:'Caves',mode:'ctf'});
  assert.equal((await page()).undo,undefined);
});

test('assignment history undoes only the latest valid training edit across API requests and filters', async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const initial = await page();
  assert.equal(initial.undo, undefined);
  const climb = initial.categories.find(c => c.mode==='climb')!.id;
  const exclude = initial.categories.find(c => c.mode==='exclude')!.id;
  const first = maps[0];
  const original = await edit(initial.revision,{kind:'assign',categoryId:climb,rating:3,target:[first]});
  const stars = await edit(original.revision,{kind:'assign',rating:5,target:[first]});
  const selection = await page();
  assert.deepEqual(selection.undo,{revision:stars.revision,count:1,id:first.id,rating:5});
  const bulk = await edit(stars.revision,{kind:'assign',categoryId:exclude,
    target:{filter:{},selection:selection.selection}});
  const excluded = await page({mode:'exclude'},TRAINING_PAGE_SIZE);
  assert.equal(excluded.total,maps.length);
  assert.equal(excluded.undo?.categoryId,exclude);
  assert.equal(excluded.undo?.count,maps.length);
  assert.equal(excluded.undo?.revision,bulk.revision);
  const revert = {kind:'undo',assignment:excluded.undo!.revision};
  await edit(stars.revision,revert,409);
  await edit(bulk.revision,{kind:'undo',assignment:stars.revision},409);
  maps.at(-1)!.crc32++;
  assert.deepEqual((await page()).undo,excluded.undo);
  const restored = await edit(bulk.revision,revert);
  assert.deepEqual([restored.count,restored.left],[maps.length,0],'a replaced file does not hold up the undo');
  assert.equal(labelledLibrary(dir).labels.size,1);
  assert.equal((await page({mode:'climb',rating:5})).total,1);
  const single = await page();
  assert.equal(single.revision,restored.revision);
  assert.deepEqual(single.undo,selection.undo);
  const unrate = await edit(single.revision,{kind:'undo',assignment:single.undo!.revision});
  assert.equal(unrate.count,1);
  assert.equal((await page({mode:'climb',rating:3})).total,1);
  const correction = await edit(unrate.revision,{kind:'assign',categoryId:exclude,target:[first]});
  assert.equal((await page({mode:'exclude',rating:3})).total,1);
  const undoCorrection = await edit(correction.revision,{kind:'undo',assignment:correction.revision});
  assert.equal((await page({mode:'climb',rating:3})).total,1);
  await edit(undoCorrection.revision,{kind:'undo',assignment:original.revision});
  assert.equal(labelledLibrary(dir).labels.size,0);
  assert.equal((await page()).undo,undefined);
});

test('a category for many maps leaves excluded ones alone, unless only excluded ones are chosen', async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const initial = await page();
  const [ctf,climb,exclude] = ['ctf','climb','exclude'].map(mode => initial.categories.find(c => c.mode===mode && c.builtIn)!.id);
  const mode = (i:number) => labelledLibrary(dir,maps).labels.get(maps[i].id)?.mode;
  let now = await edit(initial.revision,{kind:'assign',categoryId:exclude,target:maps.slice(0,3)});
  now = await edit(now.revision,{kind:'assign',categoryId:climb,target:maps.slice(3,5)});
  const all = await page();
  assert.deepEqual(all.labelled,{[climb]:2,[exclude]:3});
  assert.deepEqual((await page({mode:'climb'})).labelled,{[climb]:2});
  // Every result of a filter, then the ticked maps of one page; automatic classification takes an exclusion off too.
  now = await edit(now.revision,{kind:'assign',categoryId:ctf,rating:4,target:{filter:{},selection:all.selection}});
  assert.deepEqual([now.count,now.left],[maps.length-3,3]);
  assert.deepEqual([mode(0),mode(3),labelledLibrary(dir,maps).labels.get(maps[0].id)?.rating],['exclude','ctf',undefined]);
  now = await edit(now.revision,{kind:'assign',categoryId:0,target:maps.slice(0,5)});
  assert.deepEqual([now.count,now.left,mode(0),mode(3)],[2,3,'exclude',undefined]);
  // Stars alone take nothing away.
  now = await edit(now.revision,{kind:'assign',rating:2,target:maps.slice(0,5)});
  assert.deepEqual([now.count,now.left,mode(0)],[5,undefined,'exclude']);
  const excluded = await page({ownWord:'excluded'});
  now = await edit(now.revision,{kind:'assign',categoryId:climb,target:{filter:{ownWord:'excluded'},selection:excluded.selection}});
  assert.deepEqual([now.count,now.left,mode(0)],[3,undefined,'climb']);
});

test('the bytes of an excluded map stay excluded when another file of its name gets a label', async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const initial = await page();
  const [climb,exclude] = ['climb','exclude'].map(mode => initial.categories.find(c => c.mode===mode && c.builtIn)!.id);
  const junk = {...maps[0]}, barred = (map = junk) => labelledLibrary(dir,maps).excluded(map);
  let now = await edit(initial.revision,{kind:'assign',categoryId:exclude,target:[maps[0]]});
  // Another pack brings a map of that name: his label is for the new one only.
  maps[0].crc32 = 77;
  for (const label of [{rating:4},{categoryId:climb},{categoryId:0,rating:0}]) {
    const labelled = await edit(now.revision,{kind:'assign',target:[maps[0]],...label});
    assert.deepEqual([barred(),barred(maps[0])],[true,false]);
    now = await edit(labelled.revision,{kind:'undo',assignment:labelled.revision});
    assert.deepEqual([barred(),labelledLibrary(dir).labels.size],[true,1],'the undo leaves the one record there was');
  }
  now = await edit(now.revision,{kind:'assign',categoryId:climb,target:[maps[0]]});
  // The excluded file comes back under its name and is excluded there: nothing invisible stays behind when he takes that off.
  Object.assign(maps[0],junk);
  now = await edit(now.revision,{kind:'assign',categoryId:exclude,target:[maps[0]]});
  await edit(now.revision,{kind:'assign',categoryId:climb,target:[maps[0]]});
  assert.equal(barred(),false);
});

test('a map barred by an identical excluded one says so, and only a word of its own lifts that', async t => {
  const {dir,maps,page,edit} = await fixture(t);
  const initial = await page();
  const [climb,exclude] = ['climb','exclude'].map(mode => initial.categories.find(c => c.mode===mode && c.builtIn)!.id);
  const item = async (id:string) => (await page({onlyId:id})).items[0];
  const copy = maps[1], barred = () => labelledLibrary(dir,maps).excluded(copy);
  let now = await edit(initial.revision,{kind:'assign',categoryId:exclude,rating:3,target:[maps[0]]});
  Object.assign(copy,{crc32:maps[0].crc32,fileSize:maps[0].fileSize});
  assert.deepEqual([(await item(copy.id)).barred,(await item(maps[0].id)).barred,(await item(maps[2].id)).barred],[true,undefined,undefined]);
  now = await edit(now.revision,{kind:'assign',categoryId:climb,rating:5,target:[copy]});
  assert.deepEqual([(await item(copy.id)).barred,barred()],[true,true],'a label alone lifts nothing');
  // The excluded map has left the library meanwhile, so its own record cannot be reached any more.
  maps.shift();
  await edit(now.revision,{kind:'assign',lift:false,target:[copy]},400);
  now = await edit(now.revision,{kind:'assign',lift:true,target:[copy]});
  assert.deepEqual([now.count,barred(),(await item(copy.id)).barred],[1,false,undefined]);
  assert.deepEqual(labelledLibrary(dir,maps).labels.get(copy.id),{mode:'climb',category:'Climb',rating:5});
  assert.deepEqual(labelledLibrary(dir).labels.get('source:0'),{rating:3},'the stars of the other map are kept');
  const {undo} = await page();
  assert.deepEqual([undo?.count,undo?.id],[1,copy.id]);
  await edit(now.revision,{kind:'undo',assignment:undo!.revision});
  assert.deepEqual([barred(),labelledLibrary(dir).labels.get('source:0')?.mode],[true,'exclude']);
});

test('a map with the ground of an excluded one waits for a decision until he has judged it', async t => {
  const removed:{file:string;ground?:string}[] = [];
  const {maps,page,edit} = await fixture(t,undefined,()=>removed);
  const initial = await page();
  const [climb,exclude] = ['climb','exclude'].map(mode => initial.categories.find(c => c.mode===mode && c.builtIn)!.id);
  for (const i of [0,1,2,3,4]) maps[i].ground='64/a';
  // One he rated (its file is there under a second name), one he put into a category, one he has not looked at.
  Object.assign(maps[4],{crc32:maps[1].crc32,fileSize:maps[1].fileSize});
  let now = await edit(initial.revision,{kind:'assign',rating:5,target:[maps[1]]});
  now = await edit(now.revision,{kind:'assign',categoryId:climb,target:[maps[2]]});
  now = await edit(now.revision,{kind:'assign',categoryId:exclude,target:[maps[0]]});
  assert.deepEqual(now.copies?.map(c=>c.id),[maps[3].id]);
  const waiting = await page({excludedCopies:true});
  assert.deepEqual(waiting.items.map(m=>[m.id,m.excludedCopy]),[[maps[3].id,{name:maps[0].baseName,pairs:[[auditKey(maps[0]),auditKey(maps[3])]]}]]);
  now = await edit(now.revision,{kind:'assign',categoryId:exclude,target:now.copies!});
  assert.deepEqual([now.copies,(await page({excludedCopies:true})).total],[undefined,0]);
  // Most excluded maps were deleted afterwards: the list of deleted maps knows their ground.
  const gone = {...maps[0]};
  maps.splice(0,1);
  Object.assign(maps.at(-1)!,{ground:'64/b'});
  Object.assign(gone,{ground:'64/b'});
  removed.push({file:auditKey(gone),ground:'64/b'},{file:'123/9',ground:maps[0].ground});
  assert.deepEqual((await page({excludedCopies:true})).items.map(m=>m.id),[maps.at(-1)!.id]);
});
