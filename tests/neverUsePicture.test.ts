import { all, click, get, render, serve, settle } from './dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { NeverUsePicture } from '../src/client/components/NeverUsePicture';
import { SceneryInspector } from '../src/client/editor/components/SceneryInspector';
import { EditorDocument, emptySelection } from '../src/client/editor/EditorDocument';
import { createEmptyMap } from '../src/shared/emptyMap';
import { serializePms, type PmsMapData } from '../src/shared/pmsParser';

const URL_BASE='/api/editor/scenery-labels/picture';
/** The pictures a server leaves out; `sign.bmp` can be barred and brought back. */
function pictures(...barred:string[]) {
  const out=new Set(barred),undo=[{name:'sign.png',size:2,mtime:1,stored:null,made:'{}'}];
  const use=(file:string)=>({barred:out.has(file),count:1500+out.size});
  return {
    ['GET '+URL_BASE]:(_:unknown,url:URL)=>use(url.searchParams.get('file')!),
    ['POST '+URL_BASE]:({file,barred,undo:back}:{file:string;barred:boolean;undo?:unknown})=>{
      if(back)assert.deepEqual(back,undo);
      if(barred)out.add(file);else out.delete(file);
      return {...use(file),...(back?{}:{undo})};
    },
  } as Record<string,never>;
}
const text=()=>document.body.textContent!;
const never='Never use this picture in generated maps';

test('one click bars a picture, says how many are left out in all, and can be undone; a barred one can be allowed',async t=>{
  t.after(serve(pictures('logo.bmp')).restore);
  const page=await render(createElement(NeverUsePicture,{file:'sign.bmp'}));
  await settle();
  await click(get('button',never));
  assert.match(text(),/Generated maps do not use this picture\. 1502 pictures are left out in all\./);
  await click(get('button','Undo'));
  assert.ok(get('button',never));
  assert.doesNotMatch(text(),/left out/);

  await page.rerender(createElement(NeverUsePicture,{file:'logo.bmp'}));
  await settle();
  assert.equal(all('button',never).length,0);
  await click(get('button','Allow it again'));
  assert.match(text(),/Generated maps may use this picture\./);
  await click(get('button','Undo'));
  assert.match(text(),/1501 pictures/);
});

const prop=(index:number,style:number)=>({index,active:true,style,width:32,height:32,x:40*index,y:0,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:255,g:255,b:255,a:255},level:0});
const mapWith=(title:string,...files:string[]):PmsMapData=>({...createEmptyMap({title}),scenery:files.map((filename,i)=>({index:i+1,filename,date:0,usedCount:1})),
  props:files.map((_,i)=>prop(i,i+1))});

test('the inspector of a drawn map bars the picture of the selection and makes the map again without it, as one step to undo',async t=>{
  const start={index:0,active:true,x:5,y:6,team:1};
  const made={...mapWith('Soldat Map Studio AI','tree.bmp'),spawnpoints:[start]};
  const point=(x:number)=>({index:1,active:true,id:1,x,y:0,left:false,right:true,up:false,down:false,jetpack:false,pathNum:1,action:0,connections:[]});
  let fail=false;
  const answers=serve({...pictures(),'POST /api/editor/map-ai/drawings/request-1-0/map':()=>fail?Response.json({error:'This drawing is not kept any more.'},{status:404}):
    {pmsBase64:Buffer.from(serializePms(made)).toString('base64'),report:{},detail:'normal'},
    'POST /api/editor/map-ai/drawings/request-1-0/check':{check:{detail:'normal',problems:[],moved:[[0,50,60]],points:1},waypoints:[point(7)]}} as never);
  t.after(answers.restore);
  const doc=new EditorDocument({map:{...mapWith('My arena','sign.bmp','tree.bmp','sign.bmp'),waypoints:[point(3)]},drawing:'request-1-0'});
  const inspector=()=>createElement(SceneryInspector,{snapshot:doc.getSnapshot(),placement:{} as never,onChangePlacement(){},onPropDrawOrder(){},preferClassicBmp:false,
    onCommitMutation:(label,nextMap,nextSelection)=>doc.commit({label,nextMap,nextSelection})});
  // Two different pictures: there is not one to bar.
  doc.setSelection({...emptySelection(),props:[0,1]});
  const page=await render(inspector());
  await settle();
  assert.equal(all('button',never).length,0);
  doc.setSelection({...emptySelection(),props:[0,2]});
  await page.rerender(inspector());
  await settle();
  assert.equal(all('button','Make this map again without it').length,0);
  await click(get('button',never));

  fail=true;
  await click(get('button','Make this map again without it'));
  assert.match(text(),/not kept any more/);
  fail=false;
  await click(get('button','Make this map again without it'));
  await settle();
  const {map,undoStack}=doc.getSnapshot();
  assert.deepEqual([map.scenery.map(s=>s.filename),map.props.length,map.mapName,undoStack.length],[['tree.bmp'],1,'My arena',1]);
  assert.deepEqual([map.waypoints.map(w=>w.x),map.spawnpoints.map(s=>s.x)],[[7],[50]],'with the paths for bots and the moved start, as it was opened');
  assert.equal(doc.undo().map.props.length,3);

  // A map that is no kept drawing has nothing to be made again.
  const own=new EditorDocument({map:mapWith('Own','sign.bmp')});
  own.setSelection({...emptySelection(),props:[0]});
  await page.rerender(createElement(SceneryInspector,{...inspector().props,snapshot:own.getSnapshot()}));
  await settle();
  assert.match(text(),/Generated maps do not use this picture/);
  assert.equal(all('button','Make this map again without it').length,0);
});
