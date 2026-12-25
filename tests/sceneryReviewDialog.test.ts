import { all, click, get, render, serve, settle, type } from './dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import SceneryInbox, { ArtworkCatalogue } from '../src/client/components/SceneryInbox';
import { SceneryReviewDialog } from '../src/client/components/SceneryReviewDialog';
import type { SceneryReview } from '../src/shared/sceneryReview';
import type { VisualItem, VisualModel } from '../src/shared/visualModel';

const text=()=>document.body.textContent!;
const never='Never use this picture in generated maps';
const picture=(name:string,more:Partial<VisualItem>={}):VisualItem=>({name,width:64,height:100,label:'tree',
  roles:[{role:'tree',biome:'forest'}],rgb:[80,160,20],size:123,mtime:100,code:'',counts:[1,0,0,0,0],...more});

/** Opens the pictures one after the other, as the list of uncertain ones does, and gives what is saved. */
async function open(t:test.TestContext,items:VisualItem[],uncertain=true){
  const answers=serve({'POST /api/editor/scenery-labels':(body:unknown)=>
    ({revision:1,item:{...items.find(a=>a.name===(body as {name:string}).name)!,review:(body as {review:SceneryReview}).review}})});
  t.after(answers.restore);
  const model={items,reviewRevision:0} as VisualModel;
  await render(createElement(SceneryReviewDialog,{model,queue:{names:items.map(a=>a.name),start:0,uncertain},
    design:{applySceneryReview(){},async reloadScenery(){},closeScenery(){}}}));
  return ()=>answers.calls.map(call=>(call.body as {review:SceneryReview}).review);
}
const box=()=>get('checkbox',new RegExp('^'+never)) as HTMLInputElement;
const show=async()=>{
  const image=document.querySelector('img')!;
  const {act}=await import('react');
  await act(async()=>{image.dispatchEvent(new Event('load'));});
};

test('the windows of the pictures say what the server says about a damaged file, and their own words for its codes',async t=>{
  const damaged='The file is damaged: descriptions.jsonl. Make it again.';
  let error=damaged;
  const refused=()=>new Response(JSON.stringify({error}),{status:503});
  const answers=serve({'/api/editor/course-scenery':refused,'POST /api/editor/scenery-labels':refused,'/api/admin/generator/activity':{pending:0,goal:20,running:false}});
  t.after(answers.restore);
  await render(createElement(SceneryInbox,{onClose(){},all:true}));
  await settle();
  assert.ok(text().includes(damaged),text());
  await render(createElement(SceneryReviewDialog,{model:{items:[picture('fir.png')],reviewRevision:0} as VisualModel,
    queue:{names:['fir.png'],start:0,uncertain:false},design:{applySceneryReview(){},async reloadScenery(){},closeScenery(){}}}));
  const save=async()=>{await click(get('button','Confirm settings'));await settle();};
  await save();
  assert.equal(text().split(damaged).length,3,'in both windows');
  error='storage';
  await save();
  assert.match(text(),/Could not save this correction\. Try again\./);
});

test('confirming what a picture shows does not keep it out of generated maps',async t=>{
  // The recogniser marked both for the generators that are gone; one of them learned its label from a neighbour.
  const saved=await open(t,[picture('fir.png',{manual:true}),
    picture('pine.png',{manual:true,learnedFrom:'oak.png',learnedReview:{label:'bush',mount:'bush',usage:'manual'}}),picture('end.png')]);
  assert.equal(box().checked,false);
  assert.ok((get('button',/Confirm and continue/) as HTMLButtonElement).disabled,'the picture has not been seen yet');
  await show();
  await click(get('button',/Confirm and continue/));
  assert.equal(box().checked,false);
  await show();
  await click(get('button',/Confirm and continue/));
  assert.deepEqual(saved(),[{label:'tree',mount:'tree',usage:'auto'},{label:'bush',mount:'bush',usage:'auto'}]);
});

test('a signature arrives with the box ticked, and his own decision is what is saved',async t=>{
  const signature=picture('by-me.png',{label:'lettering',mount:'supply',barred:true});
  const saved=await open(t,[signature,{...signature,name:'by-him.png'},picture('end.png')]);
  assert.equal(box().checked,true);
  await show();
  await click(get('button',/Confirm and continue/));
  await show();
  await click(box());
  assert.equal(box().checked,false);
  await click(get('button',/Save and continue/));
  assert.deepEqual(saved().map(review=>review.usage),['manual','auto']);
});

test('the window holds the picture, its description and the box, and the role follows the description',async t=>{
  const saved=await open(t,[picture('wall.png',{review:{label:'scene',mount:'panorama',usage:'exclude'},barred:true})],false);
  assert.equal(all('field').length,1);
  assert.equal(all('slider').length,0);
  assert.equal(all('checkbox').length,1);
  assert.equal(box().checked,true);
  const label=get('field','What does the picture show?');
  await type(label,'wall');
  await click(get('button','Save correction'));
  await type(label,'scene');
  await click(box());
  await click(box());
  // Back to what was stored: nothing to save.
  assert.ok((get('button',/Confirm settings|Save correction/) as HTMLButtonElement).disabled);
  assert.deepEqual(saved(),[{label:'wall',mount:'panel',usage:'exclude'}]);
});

test('the catalogue names the pictures the Map AI leaves out, not the marks of the old generators',async()=>{
  const model={items:[picture('fir.png',{manual:true}),picture('by-me.png',{barred:true})]} as VisualModel;
  await render(createElement(ArtworkCatalogue,{model,open(){}}));
  const rows=()=>all('button',/\.png/);
  assert.equal(rows().length,2);
  assert.doesNotMatch(rows()[0].textContent!,/Never used/);
  assert.match(rows()[1].textContent!,/Never used in generated maps/);
  await type(get('field','Filter pictures'),'barred');
  assert.deepEqual(rows().map(row=>row.querySelector('.font-semibold')?.textContent),['by-me.png']);
});
