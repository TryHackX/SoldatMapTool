import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { type AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SoldatAssetResolver } from '../src/server/assetResolver';
import { sceneryLabelsRouter } from '../src/server/sceneryLabelsRouter';
import { barredArtwork, editSceneryLabel, readSceneryLabels, sceneryTrainingKeys, reviewOverlay } from '../src/server/sceneryLabels';
import { activeVisual, publishVisual, readVisual } from '../src/server/visualService';
import { defaultReview, parseReview, mountForLabel } from '../src/shared/sceneryReview';
import { validVisualModel, type VisualModel } from '../src/shared/visualModel';

function library():VisualModel {
  const shape={width:70,height:110,size:2,mtime:200,code:Buffer.alloc(48,17).toString('base64'),
    rgb:[135,145,140],counts:[120,0,0,0,0]};
  return {version:1,report:{
    device:'cpu',hardware:'CPU',files:[2,1,0],decoded:[2,1,0],eligible:[2,1,0],
    imageParams:90,contextParams:45,imageMse:.1,imageBaseline:.3,heldImages:1,maps:20,props:80,pairs:2,
    pairWin:.8,imageWin:.6,heldPairs:1,placeMse:.15,placeBaseline:.2,heldPlacements:1,
    transferred:0,peakMiB:0,seconds:1,reusedImages:false,
  },items:[
    ...['fir.png','pine.png'].map(name=>({...shape,name,roles:[{biome:'forest' as const,role:'tree' as const}],
      footX:.51,footY:.97})),
    {...shape,name:'fir.png'},
  ]};
}

test('a review holds the description, the role and whether the picture is used, and passes over what older versions stored',()=>{
  const review=defaultReview(library().items[0]);
  assert.deepEqual(review,{label:'tree',mount:'tree',usage:'auto'});
  assert.equal(mountForLabel('wall'),'panel');
  assert.equal(mountForLabel('landscape'),'panorama');
  assert.deepEqual(parseReview({...review,biomes:['winter'],footX:.2,footY:1,rotation:'auto',angle:12,scale:1,flip:'never'}),review);
  for(const delta of [{mount:'abc'},{usage:'abc'},{label:'???'}])assert.equal(parseReview({...review,...delta}),undefined);
  assert.equal(parseReview(null),undefined);
});

test('confirming a description never bars a picture, and what is barred stays barred',()=>{
  const item={...library().items[0],manual:true};
  assert.equal(defaultReview(item).usage,'auto');
  assert.equal(defaultReview({...item,learnedReview:{label:'bush',mount:'bush',usage:'manual'}}).usage,'auto');
  assert.equal(defaultReview({...item,barred:true}).usage,'manual');
  assert.equal(defaultReview({...item,review:{label:'bush',mount:'bush',usage:'exclude'}}).usage,'exclude');
});

/** Descriptions as scripts/ai/scenery-sheets.ts writes them: name, group of identical pictures, unsuitable. */
function describe(dir:string,rows:[name:string,group:string,unsuitable:boolean][]){
  mkdirSync(join(dir,'scenery-descriptions'),{recursive:true});
  writeFileSync(join(dir,'scenery-descriptions','descriptions.jsonl'),rows.map(([name,group,unsuitable])=>
    JSON.stringify({key:'scenery/'+name,group,unsuitable,caption:unsuitable?'unsuitable: signature':'A tree',taxonomy:1})).join('\n')+'\n');
}

test('signatures and copies of a barred picture stay out of generated maps, and the owner has the last word',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sms-barred-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const barred=()=>[...barredArtwork(dir)].sort();
  assert.deepEqual(barred(),[]);
  describe(dir,[['Mapby.PNG','a',true],['mapby_2.bmp','a',true],['logo.png','b',true],['Fir.png','c',false],['fir_old.bmp','c',false],['oak.png','d',false]]);
  assert.deepEqual(barred(),['logo','mapby','mapby_2']);
  let revision=0;
  const say=(name:string,usage:'auto'|'manual'|'exclude'|null)=>{
    revision=editSceneryLabel(dir,revision,{...library().items[0],name},usage&&{label:'tree',mount:'tree',usage})!.revision;
  };
  // Barring a picture takes its copy along, naming another one takes nothing.
  say('Fir.png','manual');say('oak.png','auto');
  assert.deepEqual(barred(),['fir','fir_old','logo','mapby','mapby_2']);
  // His last word holds for the copies he reviewed before as well, and leaves their descriptions alone.
  say('fir_old.bmp','auto');
  assert.deepEqual(barred(),['logo','mapby','mapby_2']);
  say('Fir.png','manual');
  assert.deepEqual(barred(),['fir','fir_old','logo','mapby','mapby_2']);
  assert.deepEqual(readSceneryLabels(dir).rows.get('fir_old.bmp')?.review,{label:'tree',mount:'tree',usage:'manual'});
  assert.equal(readSceneryLabels(dir).rows.get('oak.png')?.review.usage,'auto');
  // The game draws fir.jpg once it lies beside fir.png: the older review must not hold it back.
  say('fir.jpg','auto');
  assert.deepEqual(barred(),['fir_old','logo','mapby','mapby_2']);
  say('fir.jpg',null);say('fir_old.bmp','auto');
  // A signature he allows comes back with its copy, whatever the description says.
  say('Mapby.PNG','auto');
  assert.deepEqual(barred(),['logo']);
  say('Mapby.PNG',null);say('Fir.png',null);say('fir_old.bmp',null);
  assert.deepEqual(barred(),['logo','mapby','mapby_2']);
  // Descriptions that cannot be read must not let the signatures back in.
  writeFileSync(join(dir,'scenery-descriptions','descriptions.jsonl'),'{"key":"scenery/ma');
  assert.throws(()=>barredArtwork(dir),(error:Error&{status?:number})=>error.status===503);
});

test('a review file of an older version is read as it is and stays what the last training learned from',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sms-old-reviews-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const old={label:'lettering',mount:'supply',usage:'exclude',biomes:['winter'],footX:.5,footY:.8,rotation:'slope',angle:12,scale:.7,flip:'never'};
  const db=new DatabaseSync(join(dir,'scenery-labels.sqlite'));
  db.exec(`CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL) STRICT; INSERT INTO state VALUES(1,5);
    CREATE TABLE reviews(name TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, review TEXT NOT NULL) STRICT;`);
  db.prepare('INSERT INTO reviews VALUES(?,?,?,?)').run('sign.png',10,1,JSON.stringify(old));
  db.close();
  const key=createHash('sha256').update(JSON.stringify(['sign.png',10,1,old])).digest('hex');
  assert.deepEqual(readSceneryLabels(dir).rows.get('sign.png')?.review,{label:'lettering',mount:'supply',usage:'exclude'});
  assert.deepEqual(sceneryTrainingKeys(dir),{'sign.png':key});
  const fir=library().items[0];
  editSceneryLabel(dir,5,fir,defaultReview(fir));
  assert.equal(sceneryTrainingKeys(dir)['sign.png'],key);
  // Saving it again without a change is no change.
  assert.equal(editSceneryLabel(dir,6,{...fir,name:'sign.png',size:10,mtime:1},{label:'lettering',mount:'supply',usage:'exclude'})?.revision,6);
  assert.deepEqual([...barredArtwork(dir)],['sign']);
});

test('corrections persist, require the current revision and reject substituted files',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'studio-scene-'));
  const model=library();
  for(const [i,item] of model.items.entries())if(item.roles)item.suggestion={
    id:String(i).repeat(64),first:'tree',second:'bush',top:.35,next:.34,
  };
  for(const item of model.items){
    const folder=join(dir,item.roles?'scenery-gfx':'textures');
    mkdirSync(folder,{recursive:true});
    const p=join(folder,item.name);
    writeFileSync(p,'ok');
    item.mtime=statSync(p).mtimeMs;
  }
  describe(dir,[['fir.png','a',false],['pine.png','a',false]]);
  publishVisual(dir,model);
  const resolver=new SoldatAssetResolver(dir);
  const server=express().use('/reviews',sceneryLabelsRouter(dir,()=>resolver)).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    rmSync(dir,{recursive:true,force:true});
  });
  await once(server,'listening');
  const item=model.items[0];
  const {name,mtime,size}=item;
  const review={...defaultReview(item),label:'bridge',mount:'girder'};
  const send=(changes:object={})=>fetch('http://127.0.0.1:'+(server.address() as AddressInfo).port+'/reviews',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mtime,size,review,revision:0,...changes})});
  const batch=(ids:string[]=[],created=readVisual(dir)!.report.created)=>fetch(
    'http://127.0.0.1:'+(server.address() as AddressInfo).port+'/reviews/queue',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids,created})});
  assert.equal((await batch(['bad'])).status,400);
  assert.equal((await (await batch()).json()).visual.items.length,2);
  assert.equal((await (await batch([item.suggestion!.id])).json()).visual.items.length,1);
  assert.equal((await (await batch([item.suggestion!.id],'older')).json()).visual.items.length,2);
  assert.equal((await send({name:'../fir.png'})).status,400);
  assert.equal((await send({review:{...review,usage:'never'}})).status,400);
  assert.equal((await send({mtime:5})).status,409);
  assert.equal((await send({name:'absent.png'})).status,409);
  const answer=await (await send()).json();
  const remaining=(await (await batch()).json()).visual;
  assert.deepEqual(remaining.items.map((a:{name:string})=>a.name),['pine.png']);
  assert.equal(remaining.reviewRevision,1);
  assert.equal(answer.revision,1);
  assert.deepEqual(answer.item.review,review);
  assert.equal((await send({review:null})).status,409);
  assert.deepEqual((await (await send({revision:1})).json()).revision,1);
  assert.ok(sceneryTrainingKeys(dir)[name]);
  const active=await activeVisual(dir,resolver);
  assert.equal(active?.items[0].mount,'girder');
  assert.equal(active?.items[0].barred,undefined);
  assert.equal(active?.items[2].review,undefined);
  assert.equal(readVisual(dir)?.items[0].review,undefined);
  const manual=await (await send({revision:1,review:{...review,usage:'exclude'}})).json();
  assert.equal(manual.item.barred,true);
  // The answer brings the identical copy, so that an open catalogue shows it as left out at once.
  assert.deepEqual(manual.affected.map((a:{name:string;barred?:boolean})=>[a.name,a.barred]),[['fir.png',true],['pine.png',true]]);
  assert.deepEqual((await (await batch()).json()).visual.items.map((a:{name:string;barred?:boolean})=>[a.name,a.barred]),[['pine.png',true]]);
  const updated=await activeVisual(dir,resolver);
  assert.deepEqual(updated?.items.map(a=>a.barred),[true,true,undefined]);
  const result=await (await send({revision:2,review:null})).json();
  assert.equal(result.revision,3);
  assert.equal(result.item.review,undefined);
  assert.equal(result.item.barred,undefined);
  assert.deepEqual(result.affected.map((a:{name:string})=>a.name),['fir.png','pine.png']);
  assert.deepEqual(sceneryTrainingKeys(dir),{});
  writeFileSync(join(dir,'scenery-gfx',name),'substitute');
  assert.equal((await send({revision:3})).status,409);
});

test('a picture is barred where it is seen on a map, and the undo puts back every review as it was',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'sms-seen-')),folder=join(dir,'scenery-gfx');
  mkdirSync(folder);
  for(const name of ['fir.png','pine.png','sign.png','logo.png'])writeFileSync(join(folder,name),'ok');
  const model=library();
  for(const item of model.items)item.mtime=item.roles?statSync(join(folder,item.name)).mtimeMs:1;
  publishVisual(dir,model);
  // fir and pine are the same picture; logo.png is described as a logo.
  describe(dir,[['fir.png','a',false],['pine.png','a',false],['sign.png','b',false],['logo.png','c',true]]);
  const old=JSON.stringify({label:'bush',mount:'bush',usage:'auto',biomes:['winter'],angle:12});
  editSceneryLabel(dir,0,{...model.items[1]},{label:'bush',mount:'bush',usage:'auto'});
  const db=new DatabaseSync(join(dir,'scenery-labels.sqlite'));
  db.prepare('UPDATE reviews SET review=?').run(old);
  const rows=()=>db.prepare('SELECT name,review FROM reviews ORDER BY name').all().map(r=>[r.name,r.review]);
  const resolver=new SoldatAssetResolver(dir);
  const server=express().use('/reviews',sceneryLabelsRouter(dir,()=>resolver)).listen(0,'127.0.0.1');
  t.after(async()=>{
    db.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    rmSync(dir,{recursive:true,force:true});
  });
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/reviews/picture';
  const say=async(body:object)=>{const answer=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:answer.status,...(answer.status===400?{}:await answer.json())};};
  const look=async(file:string)=>(await fetch(url+'?file='+file)).json();
  assert.deepEqual(await look('fir.bmp'),{barred:false,count:1});
  assert.deepEqual(await look('logo.bmp'),{barred:true,count:1});

  // The map names fir.bmp, the computer has fir.png. The identical copy goes with it, his word about that one stays.
  const barred=await say({file:'fir.bmp',barred:true});
  assert.deepEqual([barred.status,barred.barred,barred.count],[200,true,3]);
  assert.deepEqual([...barredArtwork(dir)].sort(),['fir','logo','pine']);
  assert.equal(readSceneryLabels(dir).rows.get('pine.png')?.review.label,'bush');
  // Nobody said what the picture shows: the catalogue still asks, and no training takes the guess for his word.
  assert.deepEqual(Object.keys(sceneryTrainingKeys(dir)),['pine.png']);
  const overlay=reviewOverlay(readVisual(dir)!,readSceneryLabels(dir));
  assert.equal(overlay(readVisual(dir)!.items[0]).review,undefined);

  const back=await say({file:'fir.bmp',barred:false,undo:barred.undo});
  assert.deepEqual([back.barred,back.count],[false,1]);
  assert.deepEqual(rows(),[['pine.png',old]]);

  // A picture the catalogue does not know, one that a description bars, and one that is not there.
  const sign=await say({file:'sign.png',barred:true});
  assert.deepEqual([sign.barred,sign.count],[true,2]);
  const logo=await say({file:'logo.png',barred:false});
  assert.deepEqual([logo.barred,logo.count],[false,1]);
  assert.deepEqual(await say({file:'logo.png',barred:true,undo:logo.undo}),{status:200,barred:true,count:2});
  assert.equal((await say({file:'gone.png',barred:true})).status,404);
  // Changed again since: the undo leaves it alone.
  await say({file:'sign.png',barred:false});
  assert.equal((await say({file:'sign.png',barred:false,undo:sign.undo})).status,409);
  // So does it when the picture is still left out, but he has described it meanwhile.
  const fir=await say({file:'fir.png',barred:true}),his={label:'rock' as const,mount:'rock' as const,usage:'manual' as const};
  editSceneryLabel(dir,readSceneryLabels(dir).revision,model.items[0],his);
  assert.equal((await say({file:'fir.png',barred:false,undo:fir.undo})).status,409);
  assert.deepEqual(readSceneryLabels(dir).rows.get('fir.png')?.review,his);
  // Another window has left it out already: there is nothing to undo.
  assert.deepEqual(await say({file:'fir.png',barred:true}),{status:200,barred:true,count:3});
  for(const wrong of [{file:'fir.png'},{barred:true},{file:'fir.png',barred:false,undo:[]},{file:'fir.png',barred:false,undo:[{name:'../x.png',size:1,mtime:1,stored:null,made:'{}'}]},
    {file:'fir.png',barred:false,undo:[{name:'fir.png',size:1,mtime:1,stored:'{}',made:'{}'}]}])assert.equal((await say(wrong)).status,400);
});

test('damaged descriptions of the pictures close the catalogue with a sentence that names the file, and nothing is saved',async t=>{
  t.mock.method(console,'error',()=>{});
  const dir=mkdtempSync(join(tmpdir(),'studio-scene-'));
  const model=library();
  for(const item of model.items){
    const folder=join(dir,item.roles?'scenery-gfx':'textures'),p=join(folder,item.name);
    mkdirSync(folder,{recursive:true});
    writeFileSync(p,'ok');
    item.mtime=statSync(p).mtimeMs;
    if(item.roles)item.suggestion={id:'a'.repeat(64),first:'tree',second:'bush',top:.35,next:.34};
  }
  describe(dir,[['fir.png','a',false]]);
  publishVisual(dir,model);
  const file=join(dir,'scenery-descriptions','descriptions.jsonl'),resolver=new SoldatAssetResolver(dir);
  writeFileSync(file,'{"key":"scenery/fir.p');
  const server=express().use('/reviews',sceneryLabelsRouter(dir,()=>resolver)).listen(0,'127.0.0.1');
  t.after(async()=>{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    rmSync(dir,{recursive:true,force:true});
  });
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/reviews';
  const post=(url:string,body:unknown)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const item=model.items.find(a=>a.roles)!;
  for(const answer of [await post(base+'/queue',{ids:[]}),
    await post(base,{name:item.name,size:item.size,mtime:item.mtime,revision:0,review:defaultReview(item)})]){
    assert.equal(answer.status,503);
    const {error}=await answer.json();
    assert.ok(error.includes(file)&&error.endsWith('.'),error);
  }
  assert.equal(readSceneryLabels(dir).rows.size,0);
  await assert.rejects(activeVisual(dir,resolver),{status:503});
});

test('learned neighbours never override manual decisions and expire on reset, replacement or relabelling',t=>{
  const dir=mkdtempSync(join(tmpdir(),'studio-neighbours-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const model=library();
  const [fir,pine]=model.items;
  const review={label:'rock' as const,mount:'rock' as const,usage:'manual' as const};
  const state=editSceneryLabel(dir,0,fir,review)!;
  model.lessons=[{from:fir.name,target:pine.name,fingerprint:sceneryTrainingKeys(dir)[fir.name],confidence:.99}];
  assert.ok(validVisualModel(model));
  const item=reviewOverlay(model,state)(pine);
  assert.equal(item.learnedFrom,fir.name);
  assert.equal(item.review,undefined);
  // A similar picture learns the description. Only the picture itself and its copies stay out of generated maps.
  assert.deepEqual(item.learnedReview,{label:'rock',mount:'rock',usage:'auto'});
  assert.equal(item.mount,'rock');
  const own=editSceneryLabel(dir,1,pine,defaultReview(pine))!;
  assert.equal(reviewOverlay(model,own)(pine).learnedFrom,undefined);
  editSceneryLabel(dir,2,pine,null);
  fir.mtime++;
  assert.equal(reviewOverlay(model,state)(pine).learnedFrom,undefined);
  fir.mtime--;
  const changed=editSceneryLabel(dir,3,fir,{...review,label:'grass',mount:'grass'})!;
  assert.equal(reviewOverlay(model,changed)(pine).learnedFrom,undefined);
  editSceneryLabel(dir,4,fir,null);
  assert.equal(reviewOverlay(model,readSceneryLabels(dir))(pine).learnedFrom,undefined);
  model.lessons[0].target='../bad.png';
  assert.equal(validVisualModel(model),false);
});
