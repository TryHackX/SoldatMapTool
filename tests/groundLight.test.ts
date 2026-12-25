import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { brightnessModels, GroundLight } from '../src/server/groundLight';
import { openStore } from '../src/server/trainingStore';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import { createEmptyMap } from '../src/shared/emptyMap';
import { groundColour, lightFactor, relight } from '../src/shared/mapgen/light';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { parsePmsSummary, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { tempDir } from './scratch';

/** A square of ground from two triangles in one grey. */
const square=(grey:number,x=0,polyType=0,alpha=255)=>[[0,0,400,0,400,400],[0,0,400,400,0,400]].map(p=>
  createPolygonFromPoints([{x:x+p[0],y:p[1]},{x:x+p[2],y:p[3]},{x:x+p[4],y:p[5]}],{polyType,color:{r:grey,g:grey,b:grey,a:alpha}}));
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<.01,`${a} is not ${b}`);

test('the colour of a map is measured where its ground is seen',()=>{
  assert.equal(groundColour({polygons:[]}),undefined);
  near(groundColour({polygons:square(51)})!.mean[0],.2);
  // Half of the ground is darker, what lies on top counts, and haze beside the ground does not.
  near(groundColour({polygons:[...square(51),...square(102,400)]})!.mean[0],.3);
  near(groundColour({polygons:[...square(51),...square(102)]})!.mean[0],.4);
  near(groundColour({polygons:[...square(51),...square(255,400,3)]})!.mean[0],.2);
  // The background is drawn first, wherever it stands in the file.
  near(groundColour({polygons:[...square(51),...square(255,0,24)]})!.mean[0],.2);
});

test('colours darker than usual become lighter, three times at most and never past white, and bright ones stay',()=>{
  const texture=[.5,.5,.5] as [number,number,number],factor=(grey:number,bright=grey)=>lightFactor({mean:[grey,grey,grey],bright},texture,.1);
  assert.equal(factor(.4),1);
  near(factor(.15),.2/.15);
  assert.equal(factor(.05),3);
  assert.equal(factor(1,1),1);
  assert.equal(factor(.15,1),1,'ground that is white in places leaves no room');
  const polygons=[...square(100),...square(200,400)];
  polygons[0].vertices[0].color={r:240,g:120,b:60,a:90};
  relight({polygons},1.5);
  assert.deepEqual(polygons[0].vertices[0].color,{r:255,g:128,b:64,a:90});
  // Dark and bright keep their distance.
  assert.deepEqual([polygons[1].vertices[0].color.r,polygons[2].vertices[0].color.r],[150,255]);
});

test('a mode with few rated maps is measured against those of three stars, or against all modes',()=>{
  const maps=(mode:string,stars:number,n:number)=>Array.from({length:n},()=>({mode,stars}));
  const rated=[...maps('ctf',4,25),...maps('ctf',3,9),...maps('db',4,5),...maps('db',3,20),...maps('kb',5,2)];
  assert.deepEqual(['ctf','db','kb'].map(mode=>brightnessModels(rated,mode).length),[25,25,32]);
  assert.deepEqual(brightnessModels(maps('ctf',5,19),'ctf'),[]);
});

test('the brightness of the rated maps is read once and follows new stars, without excluded maps',async t=>{
  const dir=tempDir('sms-light-'),files=path.join(dir,'maps');
  fs.mkdirSync(files);
  await sharp({create:{width:8,height:8,channels:3,background:{r:128,g:128,b:128}}}).png().toFile(path.join(dir,'grey.png'));
  const entries=Array.from({length:22},(_,i):MapIndexEntry=>{
    const map:PmsMapData={...createEmptyMap(),texture:'grey.png',polygons:square(20+10*i)},bytes=serializePms(map),fullPath=path.join(files,`ctf_${i}.pms`);
    fs.writeFileSync(fullPath,bytes);
    return {id:'ctf_'+i,baseName:'ctf_'+i,fullPath,crc32:parsePmsSummary(bytes).crc32,fileSize:bytes.length,texture:map.texture,modeGroupId:'ctf',polygonCount:2,
      limitViolationCount:0,parseWarningCount:0,spawnTeamCounts:{},polyTypeCounts:{}} as unknown as MapIndexEntry;
  });
  /** 6 is "Exclude", 1 is Capture the Flag */
  const judge=(rows:readonly MapIndexEntry[],category:number,stars:number|null)=>{
    const db=openStore(dir);
    try { for(const {id,crc32,fileSize} of rows)db.prepare('INSERT OR REPLACE INTO training_source VALUES(?,?,?,?,?)').run(id,crc32,fileSize,category,stars); }
    finally { db.close(); }
  };
  judge(entries.slice(0,10),1,4);
  let stamp='1',read=0;
  const readFile=fs.readFileSync;
  t.mock.method(fs,'readFileSync',((file:string,...rest:[])=>{ if(String(file).endsWith('.pms'))read++;return readFile(file,...rest); }) as typeof fs.readFileSync);
  const scanner={getAllEntries:()=>entries,getIndexStamp:()=>stamp,getResolver:()=>({findBestRenderFile:(_:string,name:string)=>name.toLowerCase()==='grey.png'?{fullPath:path.join(dir,'grey.png')}:null})};
  const open=()=>new GroundLight(dir,scanner as unknown as ConstructorParameters<typeof GroundLight>[1],path.join(dir,'cache'));
  let light=open();
  try {
    assert.equal(await light.of('ctf','grey.png'),undefined,'ten rated maps say too little');
    judge(entries.slice(10),1,4);
    stamp='2';
    const found=(await light.of('ctf','GREY.png'))!,at=(i:number)=>(20+10*i)/255*128/255;
    // Of 22 maps two may be darker.
    near(found.least,at(2));
    near(found.texture('grey.png')![0],128/255);
    assert.equal(found.texture('gone.png'),undefined);
    assert.equal(read,22);
    light.close();
    light=open();
    judge(entries.slice(0,2),6,null);
    near((await light.of('ctf','grey.png'))!.least,at(3));
    assert.equal(read,22,'every map is measured once');
  } finally { light.close(); }
});
