import assert from 'node:assert/strict';
import test from 'node:test';
import { planRatingList } from '../src/server/ratingList';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import type { TrainingSourceLabel } from '../src/shared/trainingLabels';

const map=(baseName:string,id=baseName,options:Partial<MapIndexEntry>={})=>
  ({baseName,id,polygonCount:1,limitViolationCount:0,parseWarningCount:0,...options}) as MapIndexEntry;
const unchanged={unrated:0,categoryChanges:0,categoryConflicts:0,ratingChanges:0,changed:0,conflicts:[]};
const run=(text:string,library:MapIndexEntry[])=>planRatingList(text,library,new Map(),new Map(),{overwrite:false});

test('Matches only exact Unicode basenames, preserving spaces, apostrophes and version suffixes',()=>{
  const library=[map('Żółć'),map("King's Hill"),map('ctf_Cave.2.1'),map('Alpha'),map('A  B')];
  const text='\uFEFF "C:\\Maps\\ŻÓŁĆ.PMS"\r\n King\'s Hill\t/Maps/ctf_cave.2.1.pms\r' +
    '  ; "ALPHA" ;\n'+'żółć'.normalize('NFD')+'; alpha.PMS ; a b ;zolc;ctf_Cave.2; \t';
  const {entries,report}=run(text,library);
  assert.deepEqual(entries,library.slice(0,4));
  assert.deepEqual(report,{total:9,duplicates:2,eligible:4,existing:0,same:0,excluded:0,stale:0,invalid:0,
    missing:['a b','zolc','ctf_Cave.2'],ambiguous:[],matched:entries.map(e=>e.baseName),...unchanged,unrated:4});
});

test('Preserves literal commas before trying comma lists and respects quotes around delimiters',()=>{
  const library=[map('A,B'),map('A'),map('B'),map('C;D'),map('E F'),map('G,H')];
  const {entries,report}=run('a,b.pms; "A", "B" ; \'C;D\'\n "E F", "G,H", "unknown,name"',library);
  assert.deepEqual(entries,library);
  assert.deepEqual(report.missing,['unknown,name']);
  assert.equal(report.total,7);
  assert.deepEqual(run('A.pms, C:\\Maps\\B.pms',library).entries,library.slice(1,3));
  assert.deepEqual(run('A,B',library.concat(map('a,b','copy'))).report.ambiguous,['A,B']);
});

test('Never resolves ambiguous names by path or by silently discarding stale, excluded or invalid candidates',()=>{
  const library=[map('Map','1'),map('MAP','2'),map('stale'),map('excluded'),map('custom'),
    map('broken','broken',{parseWarningCount:1}),map('empty','empty',{polygonCount:0}),
    map('big','big',{limitViolationCount:1}),map('ok')];
  const labels=new Map<string,TrainingSourceLabel>([['1',{mode:'exclude'}],['excluded',{categoryId:6}],
    ['custom',{categoryId:123,mode:'exclude'}]]);
  const stale=new Map([['stale',{}]]);
  const {entries,report}=planRatingList('C:\\Maps\\Map.pms;map;stale;excluded;custom;broken;empty;big;ok;missing;Missing.PMS',
    library,labels,stale,{rating:5,overwrite:true});
  assert.deepEqual(entries,[library[8]]);
  assert.deepEqual(report,{total:11,duplicates:2,eligible:1,existing:0,same:0,excluded:2,stale:1,invalid:3,
    missing:['missing'],ambiguous:['Map'],matched:['ok'],...unchanged,unrated:1,ratingChanges:1,changed:1});
});

test('Overwrite only changes different ratings and reports them without mutating labels or entries',()=>{
  const library=[map('same'),map('other'),map('unrated')];
  const labels=new Map<string,TrainingSourceLabel>([['same',{rating:5}],['other',{rating:2}],['unrated',{mode:'climb'}]]);
  const copy=structuredClone({library,labels});
  for(const overwrite of [false,true]){
    const {report,changes}=planRatingList('other;same;unrated',library,labels,new Map(),{rating:5,overwrite});
    assert.deepEqual([...changes.keys()],overwrite?['other','unrated']:['unrated']);
    assert.equal(report.existing,1);
    assert.equal(report.same,1);
    assert.equal(report.ratingChanges,overwrite?2:1);
    assert.deepEqual({library,labels},copy);
  }
  for(const rating of [0,-1,6,3.8,NaN])assert.throws(()=>planRatingList('other',library,labels,new Map(),{rating,overwrite:true}),RangeError);
});

test('A complete pasted library is deduplicated and the preview covers every eligible name in order',()=>{
  const library=Array.from({length:16000},(_,i)=>map('ctf_'+i));
  const names=library.map(e=>e.baseName).reverse();
  const {entries,report}=run(names.join('\n')+'\n'+names.join(';'),library);
  assert.equal(report.total,32000);
  assert.equal(report.duplicates,16000);
  assert.equal(entries.length,16000);
  assert.deepEqual(report.matched,names);
});

test('Individual review keeps all safe matches and creates no edits',()=>{
  const library=[map('rated'),map('plain'),map('stale'),map('excluded'),map('broken','broken',{polygonCount:0}),
    map('twin','one'),map('Twin','two')];
  const rows=new Map<string,TrainingSourceLabel>([['rated',{categoryId:4,rating:5}],['excluded',{mode:'exclude'}]]);
  const {entries,report,changes}=planRatingList('rated;plain;rated;stale;excluded;broken;twin;missing',
    library,rows,new Map([['stale',{}]]),{overwrite:true,overwriteCategory:true});
  assert.deepEqual(entries,library.slice(0,2));
  assert.equal(changes.size,0);
  assert.deepEqual(report,{total:8,duplicates:1,eligible:2,existing:0,same:0,excluded:1,stale:1,invalid:1,
    missing:['missing'],ambiguous:['twin'],matched:['rated','plain'],...unchanged,unrated:1});
});

test('Category and rating overwrites operate independently and each changed map counts only once',()=>{
  const names=['same','rated','both','category','unclassified','blank'];
  const library=names.map((name,i)=>map(name,'id'+i));
  const rows=new Map<string,TrainingSourceLabel>([
    ['id0',{rating:5,categoryId:4}],['id1',{rating:1,categoryId:4}],['id2',{rating:2,categoryId:2}],
    ['id3',{categoryId:2}],['id4',{rating:3}]
  ]);
  const before=structuredClone({library,rows});
  for(const overwrite of [false,true])for(const overwriteCategory of [undefined,true]){
    const {entries,report,changes}=planRatingList(names.join(';'),library,rows,new Map(),
      {categoryId:4,rating:5,overwrite,overwriteCategory});
    assert.deepEqual(entries,library);
    assert.deepEqual(report.matched,names);
    assert.equal(report.eligible,6);
    assert.equal(report.same,1);
    assert.equal(report.existing,3);
    assert.equal(report.unrated,2);
    assert.equal(report.categoryConflicts,2);
    assert.deepEqual(report.conflicts,['both','category']);
    assert.equal(report.ratingChanges,overwrite?5:2);
    assert.equal(report.categoryChanges,overwriteCategory?4:2);
    assert.equal(report.changed,overwrite?5:overwriteCategory?4:3);
    assert.equal(changes.size,report.changed);
    const stars=overwrite?{rating:5}:{},category=overwriteCategory?{categoryId:4}:{};
    assert.equal(changes.has('id0'),false);
    assert.deepEqual(changes.get('id1'),overwrite?stars:undefined);
    assert.deepEqual(changes.get('id2'),overwrite||overwriteCategory?{...stars,...category}:undefined);
    assert.deepEqual(changes.get('id3'),{rating:5,...category});
    assert.deepEqual(changes.get('id4'),{categoryId:4,...stars});
    assert.deepEqual(changes.get('id5'),{rating:5,categoryId:4});
    assert.deepEqual({library,rows},before);
  }
});

test('A single requested field never overwrites an unrelated value',()=>{
  const library=[map('one')],rows=new Map([['one',{rating:2,categoryId:1}]]);
  const category=planRatingList('one',library,rows,new Map(),{categoryId:4,overwrite:true,overwriteCategory:true});
  assert.deepEqual(category.changes.get('one'),{categoryId:4});
  assert.equal(category.report.existing,0);
  assert.equal(category.report.same,0);
  const rating=planRatingList('one',library,rows,new Map(),{rating:5,overwrite:true,overwriteCategory:true});
  assert.deepEqual(rating.changes.get('one'),{rating:5});
  assert.equal(rating.report.categoryConflicts,0);
  assert.throws(()=>planRatingList('one',library,rows,new Map(),{rating:0,overwrite:true}),RangeError);
});
