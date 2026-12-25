import assert from 'node:assert/strict';
import test from 'node:test';
import { auditKey, type LibraryFamily } from '../src/server/climbCollections';
import { fitQuality } from '../src/server/mapQuality';
import { QUALITY_FEATURE_COUNT } from '../src/server/qualityFeatures';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import type { TrainingLabel } from '../src/shared/trainingLabels';
import { modeByName } from './helpers';

// Only the detailed PMS features carry the signal. Removing them leaves identical
// index statistics, so the learner cannot distinguish the two groups of maps.
function fixture(rated = 180, pending = 40) {
  const families: LibraryFamily[] = [];
  const labels = new Map<string, TrainingLabel>();
  const features = new Map<string, number[]>();
  function add(good: boolean, rating?: number, mode: TrainingLabel['mode'] = 'climb') {
    const n = families.length, id = 'map-' + n;
    const stats: Partial<MapIndexEntry> = {
      id, baseName:id, crc32:n+1, fileSize:4096, polygonCount:64, polyTypeCounts:{0:64},
      polyWidth:1200, polyHeight:800, activePropCount:20, propLevelCounts:[12,6,2],
      activeSpawnCount:2, activeWaypointCount:0, activeColliderCount:0, startJetGame:80,
      parseWarningCount:0, limitViolationCount:0,
    };
    const entry = stats as MapIndexEntry;
    const family: LibraryFamily = {name:id, entries:[entry], authors:new Set(), keys:new Set(), holdout:false, kin:n};
    families.push(family);
    labels.set(id, rating === undefined ? {mode} : {mode,rating});
    features.set(auditKey(entry), Array(QUALITY_FEATURE_COUNT).fill(good ? .8 : .2));
    return family;
  }
  for (let i=0;i<rated;i++) add(i%2===0, i%2===0 ? 5 : 1);
  for (let i=0;i<pending;i++) add(i%2===0);
  const none = () => false;
  const preview = (stale?: Set<string>) => fitQuality(families,labels,features,modeByName,none,stale);
  return {families,labels,features,add,preview};
}

test('active review interleaves modes and never queries held-out or already rated families',()=>{
  const f=fixture();
  for(const mode of ['ctf','symmetric','trenchwars'] as const){
    f.add(true,undefined,mode);
    f.add(false,undefined,mode);
    f.add(true,undefined,mode).holdout=true;
    f.add(true,4,mode);
  }
  const preview=f.preview(),orders=preview.useful!();
  assert.equal(preview.report.byMode?.climb?.count,180);
  for(const mode of ['ctf','symmetric','trenchwars'] as const){
    const score:typeof preview.report.validation=preview.report.byMode?.[mode];
    assert.equal(score?.count,1);
    assert.ok(Number.isFinite(score?.error)&&Number.isFinite(score?.baseline));
  }
  assert.equal(orders.size,6);
  assert.deepEqual(orders,f.preview().useful!());
  for(const [id,rank] of orders){
    assert.equal(f.labels.get(id)?.mode,['ctf','symmetric','trenchwars'][rank%3]);
    assert.equal(f.labels.get(id)?.rating,undefined);
    assert.equal(f.families.find(x=>x.name===id)?.holdout,false);
  }
});

test('a validated preference suggests stars only for unrated maps and edits no labels', () => {
  const f = fixture();
  const inputs = {families:f.families, labels:f.labels, features:f.features};
  const before = structuredClone(inputs);
  const {report, hints} = f.preview();
  assert.equal(report.detailed,true);
  assert.equal(report.families,180);
  assert.equal(report.validation?.count,180);
  assert.deepEqual(report.byMode,{climb:report.validation});
  assert.ok(report.validation && report.validation.error < .92 * report.validation.baseline);
  assert.equal(report.suggested,40);
  assert.equal(hints.size,40);
  for (const [id,h] of hints) {
    assert.equal(f.labels.get(id)?.rating,undefined);
    assert.equal(h.tentative,false);
    assert.equal(h.inMode,180);
    assert.ok(h.stars>=1 && h.stars<=5);
    assert.ok(Number(id.slice(4))%2===0 ? h.stars>4 : h.stars<2);
  }
  assert.deepEqual(inputs,before);
});

test('duplicates do not multiply votes, and rated, excluded, damaged or changed files get no suggestion', () => {
  const f = fixture();
  function copy(index:number,id:string,label:TrainingLabel) {
    const family=f.families[index];
    family.entries.push({...family.entries[0],id});
    f.labels.set(id,label);
  }
  copy(0,'identical',{mode:'climb',rating:5});
  copy(0,'unrated-twin',{mode:'climb'});
  copy(1,'conflict',{mode:'climb',rating:5});
  copy(180,'excluded',{mode:'exclude'});
  f.families[182].entries[0].parseWarningCount=1;
  const fit=f.preview(new Set(['map-184']));
  assert.equal(fit.report.ratings,182);
  assert.equal(fit.report.families,179);
  for (const id of ['excluded','map-182','map-184','identical','conflict']) assert.ok(!fit.hints.has(id));
  assert.ok(fit.hints.has('unrated-twin') && fit.hints.has('map-186'));
});

test('suggestions require 20 independent families', () => {
  const small=fixture(19);
  assert.equal(small.preview().hints.size,0);
  small.add(false,1);
  assert.ok(small.preview().hints.size>0);
});

test('detailed scoring requires 95% coverage and skips missing or non-finite vectors', () => {
  const f=fixture();
  const key=(i:number)=>auditKey(f.families[i].entries[0]);
  for (let i=0;i<9;i++) f.features.delete(key(i));
  f.features.delete(key(180));
  f.features.get(key(182))![0]=NaN;
  const fit=f.preview();
  assert.equal(fit.report.detailed,true);
  assert.equal(fit.report.validation?.count,171);
  assert.ok(!fit.hints.has('map-180') && !fit.hints.has('map-182'));
  assert.ok(fit.hints.has('map-184'));
  f.features.delete(key(9));
  assert.equal(f.preview().report.detailed,false);
});

test('weak evidence stays tentative and the maps of a single author give no estimate', () => {
  const f=fixture();
  f.features.clear();
  // A stable 1-star median beats a regressor with no informative features.
  for (let i=0;i<180;i+=4) f.labels.set('map-'+i,{mode:'climb',rating:1});
  const {report,hints}=f.preview();
  assert.equal(report.detailed,false);
  assert.ok(report.validation && report.validation.error>=report.validation.baseline);
  assert.ok(hints.size>0 && [...hints.values()].every(h=>h.tentative));
  const one=fixture();
  for (const family of one.families) family.authors.add('same mapper');
  assert.equal(one.preview().hints.size,0);
});

test('the estimate of a rated map does not know the stars of its family, and is the one it had before them',()=>{
  const f=fixture();
  // Some noise, so that every map has a pull of its own
  f.families.forEach((family,i)=>{f.features.set(auditKey(family.entries[0]),Array.from({length:QUALITY_FEATURE_COUNT},(_,k)=>(i%2 ? .3 : .7)+.2*Math.sin(i*7+k*3)));});
  const add=(index:number,id:string,label:TrainingLabel)=>{
    const [entry]=f.families[index].entries,copy={...entry,id,crc32:9000+index};
    f.families[index].entries.push(copy);f.labels.set(id,label);
    f.features.set(auditKey(copy),f.features.get(auditKey(entry))!.map(n=>n+.01));
  };
  add(4,'copy',{mode:'climb',rating:4.5});
  add(7,'contradicting',{mode:'climb',rating:5});
  const {rated,hints}=f.preview();
  assert.equal(rated.size,182);
  assert.ok([...rated.keys()].every(id=>f.labels.get(id)?.rating&&!hints.has(id)));
  const judge=(ids:string[]=[],rating?:number)=>{
    const labels=new Map(f.labels);
    for(const id of ids)f.labels.set(id,{mode:'climb',rating});
    const fit=f.preview();
    for(const [id,label] of labels)f.labels.set(id,label);
    return (id:string)=>(fit.hints.get(id)??fit.rated.get(id))!.stars;
  };
  const now=judge();
  for(const ids of [['map-0'],['map-4','copy']]){
    const otherStars=judge(ids,2),noStars=judge(ids);
    for(const id of ids){
      assert.ok(Math.abs(otherStars(id)-now(id))<1e-9,id);
      assert.ok(Math.abs(noStars(id)-now(id))<.02,id);
    }
    assert.notEqual(otherStars('map-2'),now('map-2'),'the stars of other maps count');
  }
});
