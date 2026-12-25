import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteSelection, duplicateSelection, EditorDocument, emptySelection, reorderSelectedProps, translateSelection } from '../src/client/editor/EditorDocument';
import { replacePropsScenery } from '../src/client/editor/sceneryOps';
import { collectChoices, countChoices, lessonStart, nextSceneryReview } from '../src/client/editor/choiceHistory';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import { fixtureMap } from './fixtures/maps';
import { rankScenery } from '../src/server/editorSuggestions';
import { trainEditorChoices } from '../src/shared/editorChoices';
import type { VisualItem, VisualModel } from '../src/shared/visualModel';

const ground=fixtureMap('ctf',{texture:'stone.bmp'});
const map={...ground,scenery:['a.png','b.png','c.png'].map((filename,index)=>({filename,index,date:0,usedCount:1})),
  props:[0,1,2].map(index=>({index,active:true,style:index+1,width:120,height:60,x:index*180-180,y:0,
    rotation:.1,scaleX:1,scaleY:1,level:0,alpha:255,color:{r:255,g:255,b:255,a:255}}))};
const selection=(...props:number[])=>({...emptySelection(),props});
const read=(doc:EditorDocument,start=0)=>collectChoices(doc.getSnapshot().undoStack,start,'ctf').examples;
test('review candidates skip locked layers and rotate through overlapping instances without editing them',()=>{
  const sample={...map,spawnpoints:[],props:map.props.map((p,i)=>i===1?{...p,x:-176}:p)};
  const seen=new Set<string>();
  const item=nextSceneryReview(sample,i=>i!==0,seen)!;
  assert.equal(item.index,1);assert.equal(item.reason,'inspect');
  const first=nextSceneryReview(sample,()=>true,seen)!;
  assert.equal(first.reason,'overlap');
  seen.add(first.key);
  assert.notEqual(nextSceneryReview(sample,()=>true,seen)?.index,first.index);
  assert.equal(nextSceneryReview(sample,()=>false,seen),undefined);
});
test('a live lesson describes final choices and follows undo, redo, branch and changeless operations',()=>{
  const doc=new EditorDocument({map});
  const first=doc.commit({label:'change_scenery_image',nextMap:replacePropsScenery(map,[0],'b.png')});
  const again=doc.commit({label:'change_scenery_image',nextMap:replacePropsScenery(first.map,[0],'c.png')});
  const moved=doc.commit({label:'move_selection',nextMap:translateSelection(again.map,selection(0),25,-1)});
  const rows=read(doc);
  assert.equal(rows.length,1);assert.equal(rows[0].before?.file,'a.png');assert.equal(rows[0].after?.file,'c.png');
  assert.ok(Math.abs((rows[0].after!.x-rows[0].before!.x)*map.polyBounds.width-25)<1e-5);
  doc.setSelection(selection(0));
  doc.commit({label:'delete_selection',nextMap:deleteSelection(moved.map,selection(0)),nextSelection:emptySelection()});
  assert.deepEqual(read(doc),[{...rows[0],after:undefined}]);
  doc.undo();assert.deepEqual(read(doc),rows);
  doc.redo();assert.equal(countChoices(read(doc)).removed,1);
  doc.jumpToHistoryDepth(0);assert.equal(read(doc).length,0);
  const boundary=lessonStart(doc.getSnapshot());
  doc.redo();assert.equal(read(doc,boundary).length,0);
  doc.commit({label:'move_selection',nextMap:translateSelection(first.map,selection(2),-25,5)});
  assert.equal(countChoices(read(doc,boundary)).moved,1);
  assert.equal(countChoices(read(doc,boundary)).replaced,0);
});
test('reordering and renumbering preserve identities and an added then removed object leaves no example',()=>{
  const doc=new EditorDocument({map});
  doc.setSelection(selection(1));
  const order=reorderSelectedProps(map,[1],'front');
  doc.commit({label:'scenery_order_front',nextMap:order.nextMap,nextSelection:selection(...order.nextSelectedProps)});
  assert.equal(read(doc).length,0);
  const clone=duplicateSelection(order.nextMap,selection(2))!;
  doc.commit({label:'duplicate',...clone});
  assert.equal(read(doc)[0].after?.file,'b.png');
  assert.equal(read(doc)[0].before,undefined);
  const changed=doc.commit({label:'change_scenery_image',nextMap:replacePropsScenery(clone.nextMap,[3],'a.png')});
  assert.equal(countChoices(read(doc)).added,1);
  assert.equal(read(doc)[0].after?.file,'a.png');
  const removed=doc.commit({label:'delete_selection',nextMap:deleteSelection(changed.map,selection(3)),nextSelection:selection(0,2)});
  assert.equal(read(doc).length,0);
  doc.commit({label:'delete_selection',nextMap:deleteSelection(removed.map,selection(0,2))});
  assert.deepEqual(read(doc).map(e=>e.before?.file),['a.png','b.png']);
});
test('saving in the middle of a lesson leaves a moved scenery a moved one, also when the file drops an undrawn one',()=>{
  const broken={...map,props:[{...map.props[0],active:false},map.props[1],map.props[2]]};
  const doc=new EditorDocument({map:broken});
  doc.setSelection(selection(1));
  const moved=doc.commit({label:'move_selection',nextMap:translateSelection(broken,selection(1),25,-1)}).map;
  const before=countChoices(read(doc));
  assert.deepEqual(before,{added:0,removed:0,replaced:0,moved:1});
  const saved=prepareMapForSave(moved,{geometryDirty:false,sceneryDirty:true});
  assert.equal(saved.props.length,2,'the undrawn one is not written');
  doc.markSaved(saved,'lesson');
  assert.deepEqual(countChoices(read(doc)),before);
  doc.commit({label:'move_selection',nextMap:translateSelection(saved,selection(1),5,5)});
  assert.deepEqual(countChoices(read(doc)),{...before,moved:2});
  doc.undo();doc.undo();doc.redo();
  assert.deepEqual(countChoices(read(doc)),before);
});
test('scenery painting records final tint and standalone opacity without changing the map location',()=>{
  const doc=new EditorDocument({map});
  const props=map.props.slice();
  props[1]={...props[1],alpha:64,color:{r:9,g:39,b:200,a:255}};
  doc.commit({label:'tint_scenery',nextMap:{...map,props}});
  const rows=read(doc);
  assert.equal(rows.length,1);
  assert.deepEqual(rows[0].after?.rgba,[9,39,200,64]);
  assert.equal(rows[0].before?.x,rows[0].after?.x);
  doc.undo();assert.equal(read(doc).length,0);
});
test('the editor ranks chosen alternatives above visual ties without reviving excluded artwork',()=>{
  const doc=new EditorDocument({map});
  doc.commit({label:'change_scenery_image',nextMap:replacePropsScenery(map,[0],'c.png')});
  const rows=read(doc);
  const items=map.scenery.map(({filename:name})=>({name,roles:[{role:'rock',biome:'forest'}],width:80,height:20,
    code:'A'.repeat(64),counts:[1,1,1,0,1]} as VisualItem));
  const visual={items} as VisualModel;
  const query={...rows[0],point:rows[0].before!,replace:true,near:['b.png']};
  const trained=trainEditorChoices(rows);
  const best=rankScenery(visual,a=>a,trained,query);
  assert.equal(best[0].item.name,'c.png');
  assert.equal(best[0].reason,'choice');
  assert.deepEqual(rankScenery(visual,a=>a.name==='c.png'?{...a,review:{usage:'exclude'}} as VisualItem:a,
    trained,query).map(a=>a.item.name),['b.png']);
});
test('an earlier save in the place of the map is no lesson, what is decorated after it is one',()=>{
  const doc=new EditorDocument({map});
  doc.commit({label:'change_scenery_image',nextMap:replacePropsScenery(map,[0],'b.png')});
  const earlier={...map,props:[map.props[1]]};
  doc.commit({label:'open_an_earlier_save',nextMap:earlier});
  assert.deepEqual(read(doc),[]);
  doc.commit({label:'change_scenery_image',nextMap:replacePropsScenery(earlier,[0],'c.png')});
  assert.deepEqual(countChoices(read(doc)),{added:0,removed:0,replaced:1,moved:0});
});
