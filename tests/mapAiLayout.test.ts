import test from 'node:test';
import assert from 'node:assert/strict';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import type { TrainingLabel } from '../src/shared/trainingLabels';
import { checkDonorFile, chooseLayouts, LAYOUT_DONORS_MIN, layoutDonors, pickLayoutDonor, requestDonors } from '../src/server/mapAiLayout';
import { parsePmsFull, serializePms, soldatCrc32 } from '../src/shared/pmsParser';
import { fixtureMap } from './fixtures/maps';
import { judged, modeByName } from './helpers';

const entry=(id:string,patch:Partial<MapIndexEntry>={}):MapIndexEntry=>({id,baseName:id,crc32:id.length*7919+id.charCodeAt(id.length-1),
  fileSize:1000+id.length,polyWidth:3000,polyHeight:1200,polygonCount:400,limitViolationCount:0,parseWarningCount:0,...patch} as MapIndexEntry);

test('layout maps are the rated maps of the mode, and never an excluded one or its copy',()=>{
  const entries=[...Array.from({length:6},(_,i)=>entry('ctf_good'+i)),entry('ctf_fair'),entry('tw_good'),entry('ctf_broken',{parseWarningCount:1}),
    entry('ctf_huge',{polyWidth:16000,polyHeight:3900}),entry('ctf_unrated'),entry('ctf_junk'),
    // The same file as the excluded map under another name: same checksum and size.
    {...entry('ctf_junk'),id:'ctf_junk_copy',baseName:'ctf_junk_copy'} as MapIndexEntry];
  const labels=new Map<string,TrainingLabel>([...Array.from({length:6},(_,i):[string,TrainingLabel]=>['ctf_good'+i,{mode:'ctf',category:'CTF',rating:4+(i%2)/2}]),
    ['ctf_fair',{mode:'ctf',category:'CTF',rating:3}],['tw_good',{mode:'trenchwars',category:'TW',rating:5}],
    ['ctf_broken',{mode:'ctf',category:'CTF',rating:5}],['ctf_huge',{mode:'ctf',category:'CTF',rating:5}],
    ['ctf_unrated',{mode:'ctf',category:'CTF'}],['ctf_junk',{mode:'exclude',category:'Excluded'}],['ctf_junk_copy',{mode:'ctf',category:'CTF',rating:5}]]);
  const liked=layoutDonors(entries,judged(entries,labels),modeByName,'ctf').map(e=>e.id);
  assert.deepEqual(liked,Array.from({length:6},(_,i)=>'ctf_good'+i));
  // An excluded map the owner deleted since is known by its record: a rated copy of it in another
  // folder gives no layout either.
  const goodCopy=entries.find(e=>e.id==='ctf_good3')!;
  assert.deepEqual(layoutDonors(entries,judged(entries,labels,[goodCopy]),modeByName,'ctf').map(e=>e.id),liked.filter(id=>id!=='ctf_good3'));
  // Too few with four stars: three stars join; too few of those too: no layout map at all.
  const few=entries.filter(e=>!/good[2-5]/.test(e.id));
  assert.equal(layoutDonors(few,judged(few,labels),modeByName,'ctf').length,0);
  const more=[...few,...Array.from({length:LAYOUT_DONORS_MIN},(_,i)=>entry('ctf_ok'+i))];
  for(let i=0;i<LAYOUT_DONORS_MIN;i++)labels.set('ctf_ok'+i,{mode:'ctf',category:'CTF',rating:3.5});
  assert.equal(layoutDonors(more,judged(more,labels),modeByName,'ctf').length,2+1+LAYOUT_DONORS_MIN);
  assert.deepEqual(layoutDonors(entries,judged(entries,labels),modeByName,'trenchwars'),[]);
});

test('copies with the same ground are one layout, and the best rated of them gives it',()=>{
  const entries=[entry('ctf_a',{ground:'hill'}),entry('ctf_b',{ground:'hill'}),entry('ctf_c',{ground:'hill'}),
    ...Array.from({length:4},(_,i)=>entry('ctf_other'+i,{ground:'g'+i})),entry('ctf_x',{ground:undefined}),entry('ctf_y',{ground:undefined})];
  const labels=new Map<string,TrainingLabel>(entries.map((e):[string,TrainingLabel]=>[e.id,{mode:'ctf',category:'CTF',rating:4}]));
  labels.set('ctf_b',{mode:'ctf',category:'CTF',rating:5});
  const donors=()=>layoutDonors(entries,judged(entries,labels),modeByName,'ctf').map(e=>e.id);
  assert.deepEqual(donors(),['ctf_b','ctf_other0','ctf_other1','ctf_other2','ctf_other3','ctf_x','ctf_y']);
  // The best copy was excluded: the next one stands for that ground.
  labels.set('ctf_b',{mode:'exclude',category:'Excluded'});
  assert.equal(donors()[0],'ctf_a');
  // Copies do not make up the number of layouts that is asked for.
  entries.splice(3);
  assert.deepEqual(donors(),[]);
});

test('a seed always picks the same layout map, and a size picks within its third',()=>{
  const donors=Array.from({length:30},(_,i)=>({id:'m'+i,polyWidth:1000+100*i,polyHeight:1000}));
  assert.equal(pickLayoutDonor([],'auto',1),undefined);
  const first=pickLayoutDonor(donors,'auto',77);
  assert.equal(pickLayoutDonor(donors,'auto',77),first);
  assert.notEqual(pickLayoutDonor(donors,'auto',77,1),undefined);
  assert.ok(new Set(Array.from({length:200},(_,seed)=>pickLayoutDonor(donors,'auto',seed)!.id)).size>=25);
  for(let seed=0;seed<60;seed++){
    assert.ok(pickLayoutDonor(donors,'small',seed)!.polyWidth<2000);
    const middle=pickLayoutDonor(donors,'medium',seed)!.polyWidth;
    assert.ok(middle>=2000&&middle<3000);
    assert.ok(pickLayoutDonor(donors,'large',seed)!.polyWidth>=3000);
  }
});

test('one more rated map changes the layout map of few seeds, and a donor that fails gives way to another one',()=>{
  const donors=Array.from({length:150},(_,i)=>({id:'maps/ctf_'+i,polyWidth:3000,polyHeight:1000}));
  const more=[{id:'maps/ctf_Ash',polyWidth:3000,polyHeight:1000},...donors];
  let changed=0;
  for(let seed=0;seed<2000;seed++){
    const before=pickLayoutDonor(donors,'auto',seed)!.id,after=pickLayoutDonor(more,'auto',seed)!.id;
    // A seed either keeps its map or goes to the new one.
    if(before!==after){changed++;assert.equal(after,'maps/ctf_Ash');}
    // The order of the list says nothing.
    assert.equal(pickLayoutDonor([...donors].reverse(),'auto',seed)!.id,before);
  }
  assert.ok(changed>0&&changed<50,String(changed));
  assert.equal(new Set([0,1,2,3].map(attempt=>pickLayoutDonor(donors,'auto',42,attempt)!.id)).size,4);
});

const scannerOf=(entries:MapIndexEntry[])=>({getAllEntries:()=>entries});
const playable=(id:string,patch:Partial<MapIndexEntry>={})=>entry(id,{modeGroupId:'ctf',prefix:'ctf_',fullPath:'/maps/'+id+'.pms',
  spawnTeamCounts:{1:2,2:2,5:1,6:1},polyTypeCounts:{0:400},startJetGame:100,...patch} as Partial<MapIndexEntry>);

test('a layout map comes from the rated maps of the mode whatever the style option says',()=>{
  // 24 maps of the mode, five rated four stars and the rest unrated: the five, for every request.
  const entries=Array.from({length:24},(_,i)=>playable('ctf_'+String(i).padStart(2,'0')));
  const labels=new Map<string,TrainingLabel>(entries.map((e,i):[string,TrainingLabel]=>[e.id,i<5?{mode:'ctf',category:'CTF',rating:4}:{mode:'ctf',category:'CTF'}]));
  const donors=requestDonors(scannerOf(entries),maps=>judged(maps,labels),modeByName,'ctf').map(e=>e.id);
  assert.deepEqual(donors,entries.slice(0,5).map(e=>e.id));
  for(let seed=0;seed<50;seed++)assert.ok(donors.includes(pickLayoutDonor(requestDonors(scannerOf(entries),maps=>judged(maps,labels),modeByName,'ctf'),'auto',seed)!.id));
  // Fewer than five rated: no layout map, the variant is drawn from nothing.
  labels.set('ctf_00',{mode:'ctf',category:'CTF'});
  assert.deepEqual(requestDonors(scannerOf(entries),maps=>judged(maps,labels),modeByName,'ctf'),[]);
});

test('a donor file that changed since the scan is refused and another donor is tried',()=>{
  const ctf=serializePms(fixtureMap('ctf')),arena=serializePms(fixtureMap('arena'));
  const indexed={crc32:soldatCrc32(ctf),fileSize:ctf.length};
  assert.doesNotThrow(()=>checkDonorFile(indexed,ctf,parsePmsFull(ctf)));
  // The file was replaced by another map, or reads with warnings now.
  assert.throws(()=>checkDonorFile(indexed,arena,parsePmsFull(arena)),/changed since the library was scanned/);
  assert.throws(()=>checkDonorFile(indexed,ctf,{...parsePmsFull(ctf),parseWarnings:['bad']}),/changed/);
  assert.throws(()=>checkDonorFile({...indexed,fileSize:ctf.length+1},ctf,parsePmsFull(ctf)),/changed/);
  // The donor a seed picks first has been swapped for an excluded map: the variant follows another one.
  const donors=Array.from({length:6},(_,i)=>playable('ctf_d'+i));
  const first=pickLayoutDonor(donors,'auto',42)!;
  const files=new Map(donors.map(d=>[d.id,d.id===first.id?arena:ctf]));
  const tried:string[]=[];
  const [chosen]=chooseLayouts(donors,'auto',42,1,donor=>{
    tried.push(donor.id);
    const bytes=files.get(donor.id)!;
    checkDonorFile(indexed,bytes,parsePmsFull(bytes));
    return donor.id;
  });
  assert.equal(tried[0],first.id);
  assert.ok(chosen&&chosen!==first.id);
  // Nothing readable at all: drawn from nothing.
  assert.deepEqual(chooseLayouts(donors,'auto',42,2,()=>{throw Error('gone');}),[null,null]);
  assert.deepEqual(chooseLayouts([],'auto',42,1,()=>'x'),[null]);
});
