import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { listBookmark, TrainingEdits } from '../src/client/components/TrainingLibraryModal';
import { rateMap } from '../src/client/components/TrainingMapReview';
import { TrainingPreview } from '../src/client/components/TrainingPreview';
import { leaveListEditor } from '../src/client/components/TrainingRatingList';
import SceneryInbox, { ArtworkCatalogue, artworkMatches } from '../src/client/components/SceneryInbox';
import { GeneratorSettings } from '../src/client/components/GeneratorSettings';
import { SceneryReviewDialog } from '../src/client/components/SceneryReviewDialog';
import { updateSceneryReview } from '../src/client/utils/updateSceneryReview';
import { defaultReview } from '../src/shared/sceneryReview';
import type { VisualItem, VisualModel } from '../src/shared/visualModel';
import type { TrainingCategory, TrainingEdit, TrainingMap, TrainingPage } from '../src/shared/trainingLabels';

const map:TrainingMap={id:'a',crc32:1,fileSize:123,baseName:'A',sourceLabel:'Local',title:'A',modeGroupName:'CTF',
  hasThumbnail:false,noPrefix:false,categoryId:0,rating:0};
const category:TrainingCategory={id:3,mode:'ctf',name:'CTF',builtIn:true,count:1};
const page:TrainingPage={revision:1,items:[map],selection:'a',categories:[category],offset:0,total:1,aiState:'ready'};
const noop=()=>{};

test('closing a review or opening a map waits through both writes and the revision refresh between them',()=>{
  const edits=new TrainingEdits();
  const exits:string[]=[];
  function tryExits(){
    for(const action of ['preview','categories','open in library'])edits.exit(()=>exits.push(action));
    const html=renderToStaticMarkup(createElement(TrainingPreview,{
      map,page,save:noop,locked:edits.pending,saving:edits.pending,frozen:false,close:noop,navigate:noop,open:noop,jumpTo:noop,junk() {}, keepCopy() {},onUndo:noop,notice:'',
    }));
    const button=html.match(/<button[^>]+aria-label="Close preview"[^>]*>/)?.[0];
    assert.ok(button);
    assert.equal(button.includes('disabled=""'),edits.pending);
  }
  assert.ok(edits.start({kind:'assign',target:[map],categoryId:category.id}));
  const stars:TrainingEdit={kind:'assign',target:[map],rating:4.5};
  assert.equal(edits.start(stars),false);
  tryExits();
  assert.equal(edits.next(),undefined);
  edits.finish();
  // The category has saved but the page hasn't supplied the new revision yet.
  tryExits();
  assert.deepEqual(exits,[]);
  assert.equal(edits.next(),stars);
  tryExits();
  assert.deepEqual(exits,[]);
  edits.finish();
  tryExits();
  assert.deepEqual(exits,['preview','categories','open in library']);
});

test('edits made one after another stay in order and block closing until the last is saved',()=>{
  const edits=new TrainingEdits();
  const first:TrainingEdit={kind:'assign',target:[map],rating:3};
  const second:TrainingEdit={...first,rating:4};
  assert.ok(edits.start(first));
  assert.equal(edits.start(second),false);
  edits.finish();
  edits.exit(()=>assert.fail('an edit is queued'));
  assert.equal(edits.next(),second);
  edits.finish();
  assert.equal(edits.pending,false);
});

test('after a failed write the edits behind it are given up and the window can close',()=>{
  const edits=new TrainingEdits();
  const first:TrainingEdit={kind:'assign',target:[map],rating:3};
  assert.ok(edits.start(first));
  assert.equal(edits.start({...first,rating:4}),false);
  // The first write failed: what waited behind it is dropped with it.
  edits.clear();
  edits.finish();
  assert.equal(edits.pending,false);
  assert.equal(edits.next(),undefined);
  let closed=0;
  edits.exit(()=>{closed++;});
  assert.equal(closed,1);
});

test('a queued edit is checked against the revision on screen or its own last write, never a later page read',()=>{
  const edits=new TrainingEdits();
  const first:TrainingEdit={kind:'assign',target:[map],rating:4};
  const second:TrainingEdit={...first,rating:5};
  // Rated while a refresh was loading: the page on screen had revision 7.
  assert.ok(edits.start(first));
  assert.equal(edits.revision(7),7);
  assert.equal(edits.start(second),false);
  edits.finish(8);
  // The page read between the writes already shows another window's change (revision 9): the queue keeps 8,
  // so the server reports the conflict instead of overwriting that change.
  assert.equal(edits.revision(9),8);
  assert.equal(edits.next(),second);
  edits.finish();
  assert.equal(edits.revision(9),9,'a failed write forgets the chain');
  edits.finish(10);
  edits.settle();
  assert.equal(edits.revision(11),11,'a page adopted after the queue drains is current again');
  edits.finish(12);
  edits.clear();
  assert.equal(edits.revision(13),13);
});

test('after a failed page load unsent edits can be given up, but never a write in progress',()=>{
  const queued=new TrainingEdits();
  assert.ok(queued.start({kind:'assign',target:[map],rating:3}));
  assert.equal(queued.start({kind:'assign',target:[map],rating:4}),false);
  queued.finish(2);
  assert.equal(queued.unsent,true);
  queued.clear();
  assert.equal(queued.pending,false);
  let closed=0;
  queued.exit(()=>{closed++;});
  assert.equal(closed,1);
  const writing=new TrainingEdits();
  assert.ok(writing.start({kind:'assign',target:[map],rating:3}));
  assert.equal(writing.start({kind:'assign',target:[map],rating:4}),false);
  assert.equal(writing.unsent,false);
  const render=(discard?:()=>void)=>renderToStaticMarkup(createElement(TrainingPreview,{
    map,page,save:noop,locked:true,saving:true,frozen:true,close:noop,navigate:noop,open:noop,jumpTo:noop,junk() {}, keepCopy() {},onUndo:noop,notice:'',reload:noop,discard,
  }));
  assert.match(render(noop),/Discard unsent changes/);
  assert.doesNotMatch(render(),/Discard unsent changes/);
});

test('a saved list resumes at the map the preview walked to, even past the rows of the page',()=>{
  const rows=Array.from({length:18},(_,i)=>({...map,id:String(i+1)}));
  const shown={items:rows};
  // Walked from number 18 to 19 (next page, shuffle or hide rated): the rows still show 1–18.
  assert.deepEqual(listBookmark(shown,{view:'preview',resumeId:'19'}),{view:'preview',resumeId:'19'});
  // Closing the preview keeps that map as the anchor; reopening finds its row.
  assert.deepEqual(listBookmark(shown,{view:'rows',resumeId:'19'}),{view:'rows',resumeId:'19'});
  assert.deepEqual(listBookmark(shown,{view:'preview',resumeId:'5'}),{view:'preview',resumeId:'5'});
  assert.deepEqual(listBookmark(shown),{view:'rows',resumeId:'1'});
  const queue={items:rows,ratings:{next:{...map,id:'40',reviewKey:'40'},available:3,deferred:0}};
  assert.deepEqual(listBookmark(queue,{view:'queue',resumeId:'39'}),{view:'queue',resumeId:'40'});
  assert.deepEqual(listBookmark(shown,{view:'queue',resumeId:'39'}),{view:'rows',resumeId:'39'});
});

test('every way out of the list editor asks before dropping a changed draft and waits during a save',()=>{
  assert.equal(leaveListEditor(true,true),'block');
  assert.equal(leaveListEditor(true,false),'block');
  assert.equal(leaveListEditor(false,true),'ask');
  assert.equal(leaveListEditor(false,false),'leave');
});

test('clearing never confirms a suggestion, including an already unrated map',()=>{
  const sent:TrainingEdit[]=[];
  const save=(edit:TrainingEdit)=>sent.push(edit);
  const rated={...map,rating:4};
  rateMap(map,0,save,category);
  assert.deepEqual(sent,[]);
  rateMap(rated,0,save,category);
  assert.deepEqual(sent.pop(),{kind:'assign',target:[rated],rating:0});
  for(const rating of [.5,4,4.5,5]){
    rateMap(rated,rating,save,category);
    assert.deepEqual(sent.pop(),{kind:'assign',target:[rated],rating,categoryId:category.id});
  }
  rateMap(map,4,save);
  assert.deepEqual(sent.pop(),{kind:'assign',target:[map],rating:4});
});

test('the full catalogue includes reviewed and extra artwork, excludes textures and reflects resets',()=>{
  const tree:VisualItem={name:'Fir.png',width:64,height:100,label:'tree',roles:[{role:'tree',biome:'forest'}],
    rgb:[80,160,20],size:123,mtime:100,code:'',counts:[1,0,0,0,0]};
  const reviewed={...tree,review:defaultReview(tree)};
  const extra={...tree,name:'Logo.bmp',barred:true,review:{...defaultReview(tree),usage:'manual' as const}};
  const model={items:[reviewed,{...tree,name:'texture.png',roles:undefined},{...tree,name:'Oak.bmp',inspected:true}],
    extra:[extra],reviewRevision:4} as VisualModel;
  assert.deepEqual(artworkMatches(model,'','').map(a=>a.name),['Fir.png','Oak.bmp','Logo.bmp']);
  assert.deepEqual(artworkMatches(model,'  FIR ','reviewed'),[reviewed]);
  assert.deepEqual(artworkMatches(model,'oak','inspected'),[model.items[2]]);
  assert.deepEqual(artworkMatches(model,'','barred'),[extra]);
  const rows=renderToStaticMarkup(createElement(ArtworkCatalogue,{model,open:noop}));
  assert.match(rows,/My correction/);
  assert.match(rows,/Logo.bmp/);
  const design={closeScenery:noop,applySceneryReview:noop,reloadScenery:async()=>{}};
  const queue={names:[reviewed.name,extra.name],start:1,uncertain:false};
  const dialog=renderToStaticMarkup(createElement(SceneryReviewDialog,{design,model,queue}));
  assert.match(dialog,/Restore AI settings/);
  assert.match(dialog,/Logo.bmp/);
  assert.doesNotMatch(dialog,/Skip the picture/);
  const updated=updateSceneryReview(model,5,{...tree,name:extra.name});
  assert.deepEqual(artworkMatches(updated,'','reviewed'),[reviewed]);
  assert.equal(updated.reviewRevision,5);
  for(const html of [
    renderToStaticMarkup(createElement(SceneryInbox,{onClose:noop})),
    renderToStaticMarkup(createElement(SceneryReviewDialog,{design:{...design,browseArtwork:noop},model,queue:{...queue,uncertain:true}})),
    renderToStaticMarkup(createElement(GeneratorSettings,{request:async()=>{throw Error();}})),
  ])assert.match(html,/Look through all pictures/);
});

test('the large preview has the layer buttons of the main preview, after its own switch to bare terrain',()=>{
  const html=renderToStaticMarkup(createElement(TrainingPreview,{
    map,page,save:noop,locked:false,saving:false,frozen:false,close:noop,navigate:noop,open:noop,jumpTo:noop,junk() {}, keepCopy() {},onUndo:noop,notice:'',
  }));
  const chips=[...html.matchAll(/<button type="button"(?: aria-pressed="(true|false)")?(?: title="[^"]*")? data-layer-chip=""[^>]*>(?:<svg.*?<\/svg>)?(?:<span>)?([^<]+)/g)];
  assert.deepEqual(chips.map(m=>m[2]),['Terrain only','Flags','Spawn points','Bonuses','Colliders','Polygon types','Wireframe','Outline','Bots','Sectors','GIFs','All objects']);
  // Flags and spawn points show at first, as this preview always showed them
  assert.deepEqual(chips.filter(m=>m[1]==='true').map(m=>m[2]),['Flags','Spawn points','GIFs']);
});
