import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { activeVisual, publishVisual, readVisual } from '../src/server/visualService';
import { SoldatAssetResolver } from '../src/server/assetResolver';
import { validVisualModel, visualCode, type VisualModel } from '../src/shared/visualModel';
import { sceneryQueue } from '../src/shared/sceneryQueue';
import { defaultReview } from '../src/shared/sceneryReview';

function example():VisualModel {
  const shape={width:70,height:110,size:2,mtime:200,code:Buffer.alloc(48,17).toString('base64'),
    rgb:[135,145,140],counts:[120,0,0,0,0]};
  return {version:1,report:{
    device:'cpu',hardware:'CPU',files:[1,1,1],decoded:[1,1,1],eligible:[1,1,1],
    imageParams:90,contextParams:45,imageMse:.1,imageBaseline:.3,heldImages:1,maps:20,props:80,pairs:2,
    pairWin:.8,imageWin:.6,heldPairs:1,placeMse:.15,placeBaseline:.2,heldPlacements:1,
    transferred:0,peakMiB:0,seconds:1,reusedImages:false,
  },items:[
    {...shape,name:'fir.png',origin:'stock',roles:[{biome:'forest',role:'tree'}],footX:.51,footY:.97},
    {...shape,name:'stone.bmp',edge:{...shape,name:'Stone.png'}}
  ]};
}
test('rejects broken vectors, mismatched edge files and invalid validation results',()=>{
  assert.equal(validVisualModel(example()),true);
  const changes:((m:VisualModel)=>void)[]=[
    m=>m.items[0].name='../fir.png',m=>m.items[1].code='!!',
    m=>m.items[1].edge!.name='other.bmp',m=>m.report.pairWin=.5,m=>m.report.heldPairs=0,
    m=>m.report.eligible[2]=0,m=>m.report.novelPairs=2,
    m=>m.items[0].roles![0].role='invalid' as never,m=>m.items[0].footY=NaN,
    m=>m.items[0].mates=['../outside.png'],m=>m.items[1].mates=['fir.png'],m=>m.items[0].barred=true,
  ];
  for(const change of changes){
    const model=example();
    change(model);
    assert.equal(validVisualModel(model),false,String(change));
  }
});

test('semantic files keep one local path and bounded mounting metadata',()=>{
  const m=example();
  Object.assign(m.items[0],{name:'dąb.jpg',origin:'semantic',label:'tree',mount:'landmark'});
  assert.ok(validVisualModel(m));
  for(const delta of [{name:'..\\a.gif'},{manual:'no'},{label:'<b>'},{mount:'crash'}]){
    const bad=structuredClone(m);
    Object.assign(bad.items[0],delta);
    assert.equal(validVisualModel(bad),false,JSON.stringify(delta));
  }
  // A model of an older version also says how pictures were placed. It stays usable.
  Object.assign(m.items[0],{place:'x',theme:[0],angles:[1],offsets:[1],ratios:[1],groups:[0,1],quality:.5});
  assert.ok(validVisualModel(m));
});

test('visual suggestions require two distinct bounded scores and a stable family hash',()=>{
  const m=example();
  const suggestion={id:'a'.repeat(64),first:'tree' as const,second:'grass' as const,top:.42,next:.38};
  m.items[0].suggestion=suggestion;
  assert.ok(validVisualModel(m));
  for(const delta of [{first:'grass'},{second:'nope'},{top:.7},{next:NaN},{id:'a'},{top:.1},{top:0,next:0}]){
    m.items[0].suggestion=Object.assign({},suggestion,delta);
    assert.equal(validVisualModel(m),false,JSON.stringify(delta));
  }
  delete m.items[0].suggestion;
  m.items[1].suggestion=suggestion;
  assert.equal(validVisualModel(m),false);
});

test('active artwork batches find close alternatives and suppress reviewed or skipped copies',()=>{
  const m=example(),seed=m.items[0];
  assert.deepEqual(sceneryQueue(m),[]); // Old model
  const row=(id:string,next:number,uses=1)=>({...seed,name:id+'.png',counts:[uses,0,0,0,0],
    suggestion:{id:id.repeat(64),first:'tree' as const,second:'bush' as const,top:.4,next}});
  const reviewed=row('a',.4);
  const strongest={...row('b',.4),manual:true};
  const popular=row('c',.3996,700);
  const more={...row('d',.38),suggestion:{...row('d',.38).suggestion,first:'beam' as const}};
  m.items.push({...reviewed,review:defaultReview(reviewed)},strongest,popular,more);
  m.extra=[{...reviewed,name:'copy.png'},{...strongest,name:'z.png'},
    {...row('e',.4),inspected:true},row('f',.1)];
  assert.deepEqual(sceneryQueue(m),[popular,more,strongest]);
  assert.deepEqual(sceneryQueue(m,new Set([popular.suggestion.id]),1),[strongest]);
  assert.deepEqual(sceneryQueue(m,new Set([more.suggestion.id,popular.suggestion.id])),[strongest]);
});

test('published catalogue refuses stale props and edges, preserves the last good model',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-visual-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const model=example();
  const [fir,stone]=model.items;
  const extra={...fir,name:'grove.png'};
  model.report.decoded[0]=model.report.files[0]=2;
  assert.equal(validVisualModel({...model,extra:[fir]}),false);
  assert.equal(validVisualModel({...model,extra:[{...extra,name:'../grove.png'}]}),false);
  assert.equal(validVisualModel({...model,extra:[stone]}),false);
  model.extra=[extra];
  for(const [sub,item] of [['scenery-gfx',fir],['textures',stone],['textures/edges',stone.edge!],['scenery-gfx',extra]] as const) {
    fs.mkdirSync(path.join(dir,sub),{recursive:true});
    const p=path.join(dir,sub,item.name);
    fs.writeFileSync(p,'ok');
    item.mtime=fs.statSync(p).mtimeMs;
  }
  const resolver=new SoldatAssetResolver(dir);
  publishVisual(dir,model);
  assert.equal((await activeVisual(dir,resolver))?.items.length,2);
  assert.equal((await activeVisual(dir,resolver))?.extra?.length,1);
  fs.writeFileSync(path.join(dir,'scenery-gfx',extra.name),'changed on disk');
  assert.equal((await activeVisual(dir,resolver))?.extra?.length,0);
  model.report.pairWin=.4;
  assert.throws(()=>publishVisual(dir,model));
  assert.equal(readVisual(dir)?.report.pairWin,.8);
  // How well it places pictures is only reported: nothing uses that part of the model.
  Object.assign(model.report,{pairWin:.9,placeMse:.82});
  publishVisual(dir,model);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'visual-previous.json'),'utf8')).report.pairWin,.8);
  const edge=path.join(dir,'textures/edges',stone.edge!.name);
  fs.writeFileSync(edge,'changed');
  assert.equal(await activeVisual(dir,resolver),undefined);
  fs.writeFileSync(edge,'ok');
  stone.edge!.mtime=fs.statSync(edge).mtimeMs;
  publishVisual(dir,model);
  assert.ok(await activeVisual(dir,resolver));
  fs.unlinkSync(path.join(dir,'scenery-gfx',fir.name));
  assert.equal(await activeVisual(dir,resolver),undefined);
});

test('a texture is compared together with its edge',()=>{
  const [fir,stone]=example().items;
  assert.equal(visualCode(fir).length,48);
  stone.edge!.code=Buffer.alloc(48,127).toString('base64');
  assert.ok(Math.abs(visualCode(stone)[5]-(.74*17/127+.26))<1e-6);
});
