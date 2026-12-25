import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TrainingPreview, type PreviewOrder } from '../src/client/components/TrainingPreview';
import { browseStep, newBrowseSeed, shuffleKey, validBrowse, validBrowseSeed, type TrainingBrowse } from '../src/shared/trainingBrowse';
import type { TrainingMap, TrainingPage } from '../src/shared/trainingLabels';
import { listedMap, ratingRoutes } from './ratingRoutes';

type Item={id:string;rating:number};
const items:Item[]=Array.from({length:40},(_,i)=>({id:'map'+String(i).padStart(2,'0'),rating:i%3===0?4:0}));
const rated=(item:Item)=>item.rating>0;
const ids=(list:readonly Item[])=>list.map(item=>item.id);
/** Every map visited by pressing → from the start of the walk */
function walk(list:readonly Item[],browse:Omit<TrainingBrowse,'current'>,start=list[0].id) {
  let current=browseStep(list,{...browse,current:start},rated);
  while(current.previous)current=browseStep(list,{...browse,current:current.previous.id},rated);
  const seen:string[]=[];
  while(current.current){
    assert.equal(current.position,seen.length);
    seen.push(current.current.id);
    if(!current.next)break;
    current=browseStep(list,{...browse,current:current.next.id},rated);
  }
  return seen;
}

test('a seed gives a stable shuffle that does not move when maps are added, removed or rated',()=>{
  const seed='k3x9';
  assert.equal(shuffleKey(seed,'a'),shuffleKey(seed,'a'));
  const seen=walk(items,{seed});
  assert.deepEqual([...seen].sort(),ids(items));
  assert.notDeepEqual(seen,ids(items));
  assert.deepEqual(walk(items,{seed}),seen,'the same seed gives the same order after a reload');
  assert.notDeepEqual(walk(items,{seed:'other'}),seen,'a new seed gives a new order');
  const fewer=items.filter((_,i)=>i%5!==2);
  assert.deepEqual(walk(fewer,{seed}),seen.filter(id=>fewer.some(item=>item.id===id)));
  assert.deepEqual(walk([...items,{id:'zzz-new',rating:0}],{seed}).filter(id=>id!=='zzz-new'),seen);
  // Only seed and IDs matter, not the list order.
  assert.deepEqual(walk([...items].reverse(),{seed}),seen);
});

test('without a seed the walk follows the list order, and hiding rated maps keeps the one on screen',()=>{
  assert.deepEqual(walk(items,{}),ids(items));
  const unrated=ids(items.filter(item=>!rated(item)));
  assert.deepEqual(walk(items,{hideRated:true},unrated[0]),unrated);
  // The first map is rated: it stays while on screen and counts in the total, then it is skipped.
  const onRated=browseStep(items,{current:items[0].id,hideRated:true},rated);
  assert.deepEqual([onRated.position,onRated.total,onRated.current?.id,onRated.next?.id],[0,unrated.length+1,items[0].id,unrated[0]]);
  const moved=browseStep(items,{current:unrated[0],hideRated:true},rated);
  assert.deepEqual([moved.position,moved.total,moved.previous],[0,unrated.length,undefined]);
  // Shuffle and hide rated together: unrated maps in seeded order.
  assert.deepEqual(walk(items,{seed:'s1',hideRated:true},unrated[0]),walk(items,{seed:'s1'}).filter(id=>unrated.includes(id)));
});

test('a map that leaves the filter continues with the map after it, and an empty walk says so',()=>{
  const seed='q7';
  const order=walk(items,{seed});
  const gone=order[10];
  const rest=items.filter(item=>item.id!==gone);
  assert.equal(browseStep(rest,{current:gone,seed,after:order[11]},rated).current?.id,order[11]);
  // Without a hint the shuffled place still points at the following map.
  const guessed=browseStep(rest,{current:gone,seed},rated);
  assert.deepEqual([guessed.position,guessed.current?.id,guessed.previous?.id],[10,order[11],order[9]]);
  const tail=items.filter(item=>item.id!==order.at(-1));
  assert.equal(browseStep(tail,{current:order.at(-1)!,seed},rated).current?.id,order.at(-2),'the last map falls back to the one before');
  assert.equal(browseStep(rest,{current:gone,after:items[5].id},rated).current?.id,items[5].id);
  const done=browseStep([{id:'a',rating:5},{id:'b',rating:0}],{current:'b',hideRated:true},rated);
  assert.deepEqual([done.position,done.total,done.previous],[0,1,undefined]);
  assert.deepEqual(browseStep([{id:'a',rating:5}],{current:'b',hideRated:true},rated),{position:-1,total:0});
  assert.deepEqual(browseStep([],{current:'b',seed},rated),{position:-1,total:0});
});

test('seeds and walk requests are validated',()=>{
  const seed=newBrowseSeed();
  assert.ok(validBrowseSeed(seed),seed);
  assert.notEqual(newBrowseSeed(seed),seed);
  assert.ok(validBrowse({current:'x',seed,hideRated:true,after:'y'}));
  for(const bad of [null,{},{current:''},{current:'x',seed:'Bad Seed'},{current:'x',hideRated:'yes'},{current:'x',after:3},{current:'x',seed:'a'.repeat(33)}])
    assert.equal(validBrowse(bad),false,JSON.stringify(bad));
});

const server=(t:TestContext)=>ratingRoutes(t,Array.from({length:30},(_,i)=>listedMap(i)));

test('the page walks shuffled unrated maps for the preview and leaves the list page in its order',async t=>{
  const {maps,edit,page,post}=await server(t);
  // One edit takes at most a page of maps.
  for(const part of [maps.slice(0,15),maps.slice(15)])await edit({kind:'assign',target:part,categoryId:4});
  await edit({kind:'assign',target:maps.filter((_,i)=>i%4===0),rating:3});
  const filter={mode:'climb'} as const;
  const plain=await page(filter);
  assert.equal(plain.browse,undefined);
  const seed='abc123';
  const browse=(current:string,after?:string)=>page(filter,{browse:{current,seed,hideRated:true,after}}).then(p=>p.browse!);
  const first=await page(filter,{browse:{current:maps[1].id,seed,hideRated:true}});
  assert.deepEqual(first.items.map(m=>m.id),plain.items.map(m=>m.id),'the list behind keeps its order');
  assert.equal(first.selection,plain.selection);
  const unrated=maps.filter((_,i)=>i%4!==0).map(m=>m.id);
  assert.equal(first.browse?.total,unrated.length);
  let step=first.browse!;
  while(step.previous)step=await browse(step.previous.id);
  const seen:string[]=[];
  for(;;){
    seen.push(step.current!.id);
    if(!step.next)break;
    step=await browse(step.next.id);
  }
  assert.deepEqual(seen,[...unrated].sort((a,b)=>shuffleKey(seed,a)-shuffleKey(seed,b)||(a<b?-1:1)));
  // Rating the map on screen keeps it there (with its stars) until the next step.
  const shown=seen[3];
  await edit({kind:'assign',target:[maps.find(m=>m.id===shown)!],rating:5});
  const kept=await browse(shown);
  assert.deepEqual([kept.current?.id,kept.current?.rating,kept.position,kept.total],[shown,5,3,unrated.length]);
  const moved=await browse(kept.next!.id);
  assert.deepEqual([moved.position,moved.total,moved.previous?.id],[3,unrated.length-1,seen[2]]);
  // Excluding the map on screen removes it from this filter: the walk continues with the next one.
  const excluded=moved.current!;
  await edit({kind:'assign',target:[excluded],categoryId:6});
  const after=await browse(excluded.id,moved.next!.id);
  assert.deepEqual([after.current?.id,after.position,after.total],[moved.next!.id,3,unrated.length-2]);
  await post('page',{filter,browse:{current:maps[0].id,seed:'NOT valid'}},400);
});

test('the preview shows the walk position and the shuffle, normal order and hide-rated controls',()=>{
  const map=(id:string,rating=0):TrainingMap=>({id,crc32:1,fileSize:1,baseName:id,sourceLabel:'Local',title:id,modeGroupName:'CTF',
    hasThumbnail:false,noPrefix:false,categoryId:0,rating});
  const noop=()=>{};
  const order:PreviewOrder={seed:'abc',hideRated:true,shuffle:noop,plain:noop,hide:noop};
  const render=(current:TrainingMap,browse:TrainingPage['browse'],options=order)=>renderToStaticMarkup(createElement(TrainingPreview,{
    map:current,save:noop,locked:false,saving:false,frozen:false,close:noop,navigate:noop,open:noop,notice:'',jumpTo:noop,junk(){},keepCopy(){},onUndo:noop,order:options,
    page:{revision:1,items:[map('first')],selection:'s',categories:[],offset:0,total:2216,aiState:'ready',browse},
  }));
  const html=render(map('b'),{position:6,total:40,current:map('b'),previous:map('a'),next:map('c')});
  assert.match(html,/>7 \/ 40</);
  for(const text of ['Shuffle list','Normal order','Hide already rated'])assert.ok(html.includes(text),text);
  assert.ok(!html.includes('No unrated maps left'));
  assert.ok(!render(map('b'),undefined,{...order,seed:undefined}).includes('Normal order'));
  const last=render(map('b',4),{position:0,total:1,current:map('b',4)});
  assert.ok(last.includes('No unrated maps left in this list.'));
  assert.ok(last.match(/<button[^>]+aria-label="Next map in list"[^>]*>/)?.[0].includes('disabled=""'));
});
