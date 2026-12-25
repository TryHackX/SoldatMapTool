import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { exclusionRule } from '../src/server/trainingStore';
import { artworkStem, barredArtwork } from '../src/server/sceneryLabels';
import type { SceneryReview } from '../src/shared/sceneryReview';
import { exportMap, type ExportJob } from '../scripts/ai/mapgen/export-map';
import { assembleMap } from '../src/shared/mapgen/assemble';
import { PLANE, PLANE_COUNT } from '../src/shared/mapgen/raster';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { createEmptyMap } from '../src/shared/emptyMap';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { openScanner, tempDir } from './scratch';

/** A small loadable map with one prop per given scenery file. */
function mapWith(files:string[]) {
  const map=createEmptyMap();
  const rock={polyType:0,color:{r:120,g:110,b:100,a:255}};
  map.polygons=[createPolygonFromPoints([{x:0,y:0},{x:256,y:0},{x:256,y:128}],rock),
    createPolygonFromPoints([{x:0,y:0},{x:256,y:128},{x:0,y:128}],rock)];
  map.scenery=files.map((filename,i)=>({index:i+1,filename,date:0,usedCount:1}));
  map.props=files.map((_,i)=>({index:i,active:true,style:i+1,width:32,height:32,x:40+40*i,y:-32,rotation:0,scaleX:1,scaleY:1,alpha:255,
    color:{r:255,g:255,b:255,a:255},level:0}));
  return parsePmsFull(Buffer.from(serializePms(map)));
}

test('an excluded map is excluded with every identical copy, and only those',()=>{
  const bad={crc32:0x1a,fileSize:100},fine={crc32:0x2b,fileSize:200};
  const excluded=exclusionRule([{...bad,mode:'exclude'},{...fine,mode:'ctf'}]);
  // A copy is known by its bytes, whatever its name. A checksum may be written as a signed number.
  assert.ok(excluded({...bad}));
  assert.equal(excluded(fine),false);
  assert.equal(excluded({...bad,fileSize:101}),false);
  assert.ok(exclusionRule([{crc32:-1,fileSize:5,mode:'exclude'}])({crc32:0xffffffff,fileSize:5}));
  assert.equal(exclusionRule([])(bad),false);
});

test('folders of deleted maps are never scanned, wherever a source reaches them',async()=>{
  const base=tempDir('sms-deleted-maps-');
  const root=path.join(base,'Soldat'),extra=path.join(base,'everything');
  const kept=path.join(extra,'packs','good'),gone=path.join(extra,'data','backups','deleted-maps-2026-12-20-01-10-27','maps');
  for(const dir of [path.join(root,'maps'),kept,gone])fs.mkdirSync(dir,{recursive:true});
  const bytes=Buffer.from(serializePms(mapWith([])));
  fs.writeFileSync(path.join(kept,'ctf_kept.pms'),bytes);
  fs.writeFileSync(path.join(gone,'ctf_gone.pms'),bytes);
  const cache=path.join(base,'cache');
  fs.mkdirSync(path.join(cache,'thumbnails'),{recursive:true});
  const scanner=openScanner(root,[{id:'extra',path:extra,label:'Extra',recursive:true,enabled:true}],[],cache,path.join(cache,'thumbnails'));
  await scanner.scanAsync(true);
  assert.deepEqual(scanner.getAllEntries().map(entry=>entry.baseName),['ctf_kept']);
  // Also when a source is the backup folder itself, or a folder inside it.
  for(const [n,inside] of [path.dirname(gone),gone].entries()){
    const own=path.join(base,'cache-'+n);
    fs.mkdirSync(path.join(own,'thumbnails'),{recursive:true});
    const direct=openScanner(root,[{id:'gone',path:inside,label:'Gone',recursive:true,enabled:true}],[],own,path.join(own,'thumbnails'));
    await direct.scanAsync(true);
    assert.deepEqual(direct.getAllEntries().map(entry=>entry.baseName),[]);
  }
});

test('scenery the owner keeps out of generated maps is neither learned nor placed',()=>{
  const dir=tempDir('sms-barred-art-');
  // What the review dialog stores: the file on disk, its size and time, and the review.
  const db=new DatabaseSync(path.join(dir,'scenery-labels.sqlite'));
  db.exec(`CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL) STRICT; INSERT INTO state VALUES(1,3);
    CREATE TABLE reviews(name TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, review TEXT NOT NULL) STRICT;`);
  const review=(usage:SceneryReview['usage'])=>JSON.stringify({label:'tree',mount:'tree',usage} satisfies SceneryReview);
  const add=db.prepare('INSERT INTO reviews VALUES(?,?,?,?)');
  add.run('logo.png',10,1,review('exclude'));
  add.run('statue.png',10,1,review('manual'));
  add.run('tree.png',10,1,review('auto'));
  db.close();
  const barred=barredArtwork(dir);
  assert.deepEqual([...barred].sort(),['logo','statue']);
  assert.equal(artworkStem('LOGO.bmp'),'logo');
  assert.equal(barredArtwork(path.join(dir,'nothing-here')).size,0);

  // The exporter does not list their props.
  const file=path.join(dir,'ctf_art.pms');
  const map=mapWith(['logo.bmp','tree.bmp','statue.bmp']);
  fs.writeFileSync(file,Buffer.from(serializePms(map)));
  const stat=fs.statSync(file);
  const job:ExportJob={path:file,key:'k',name:'ctf_art',crc32:parsePmsFull(fs.readFileSync(file)).crc32,fileSize:stat.size,mode:'ctf',stars:0,weight:1,family:0,kin:0,holdout:false};
  const all=exportMap(job),some=exportMap(job,{},barred);
  assert.ok('record' in all&&'record' in some);
  assert.deepEqual(all.record.props.map(p=>p.file),['logo.bmp','tree.bmp','statue.bmp']);
  assert.deepEqual(some.record.props.map(p=>p.file),['tree.bmp']);

  // A collider on a barred picture is not given to the picture beside it.
  const solid={...map,colliders:[...map.props.map((p,i)=>({index:i,active:true,x:p.x+16,y:p.y+16,radius:20})),]};
  fs.writeFileSync(file,Buffer.from(serializePms(solid)));
  const bytes=fs.readFileSync(file),withColliders={...job,crc32:parsePmsFull(bytes).crc32,fileSize:bytes.length};
  const places=(result:ReturnType<typeof exportMap>)=>'record' in result&&result.record.props.map(p=>[p.file,p.k?.slice(0,2)]);
  assert.deepEqual(places(exportMap(withColliders)),[['logo.bmp',[0,0]],['tree.bmp',[0,0]],['statue.bmp',[0,0]]]);
  solid.colliders.splice(1,1);
  fs.writeFileSync(file,Buffer.from(serializePms(solid)));
  const fewer=fs.readFileSync(file);
  assert.deepEqual(places(exportMap({...job,crc32:parsePmsFull(fewer).crc32,fileSize:fewer.length},{},barred)),[['tree.bmp',undefined]]);

  // And a network that learned them before does not get them into a map.
  const size=16,planes=new Uint8Array(PLANE_COUNT*size*size);
  for(let i=8*size;i<size*size;i++){planes[PLANE.kind*size*size+i]=1;planes[PLANE.cover*size*size+i]=255;planes[PLANE.alpha*size*size+i]=255;}
  const prop=(name:string)=>({file:name,x:8,y:0,rotation:0,scaleX:1,scaleY:1,alpha:255,colour:[255,255,255] as [number,number,number],level:0,support:2});
  const {map:drawn,report}=assembleMap({left:0,top:0,width:size,height:size,planes,spawns:[],props:[prop('logo.bmp'),prop('tree.bmp'),prop('Statue.BMP')],
    colliders:[],globals:null},{pictureSize:()=>({width:8,height:8}),barred:name=>barred.has(artworkStem(name))});
  assert.deepEqual(drawn.scenery.map(s=>s.filename),['tree.bmp']);
  assert.equal(report.barredProps,2);
  assert.equal(report.props,1);
});
