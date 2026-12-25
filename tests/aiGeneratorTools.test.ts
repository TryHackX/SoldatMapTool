import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { openStore } from '../src/server/trainingStore';
import { auditKey } from '../src/server/climbCollections';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { structures, signature } from '../scripts/ai/mine-prefabs';
import { readBuildings } from '../src/shared/buildingPrefabs';

test('building components cross narrow seams, ignore background and canonicalize reflections',()=>{
  const polys=[...makeQuadPolys(0,0,50,100),...makeQuadPolys(54,0,140,20),...makeQuadPolys(300,0,350,40),
    ...makeQuadPolys(0,0,450,100,{polyType:3})];
  assert.deepEqual(structures(polys).map(g=>g.length),[4,2]);
  const bundle={polygons:polys,props:[],colliders:[],waypoints:[],spawns:[]};
  const mirror=polys.map(p=>({...p,vertices:p.vertices.map(v=>({...v,x:-v.x})).reverse()})).reverse();
  assert.equal(signature(bundle),signature({...bundle,polygons:mirror}));
  assert.notEqual(signature(bundle),signature({...bundle,polygons:polys.slice(1)}));
  assert.deepEqual(readBuildings({version:2,items:[{}]}),[]);
});

test('the building library takes nothing from a map the owner excluded',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-buildings-'));
  try {
    const put=(name:string,data:string|Uint8Array)=>{
      const file=path.join(dir,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,data);
    };
    // A house: roof, floor and two walls, with a door and a crate in it. The width tells the maps apart.
    const house=(width:number)=>{
      const map=createEmptyMap();
      map.polygons=[...makeQuadPolys(0,0,width,20),...makeQuadPolys(0,180,width,200),...makeQuadPolys(0,20,20,180),...makeQuadPolys(width-20,20,width,180)];
      map.scenery=['door.png','crate.png'].map((filename,i)=>({index:i+1,filename,date:0,usedCount:1}));
      map.props=map.scenery.map((_,i)=>({index:i,active:true,style:i+1,width:40,height:60,x:60+80*i,y:120,rotation:0,scaleX:1,scaleY:1,alpha:255,
        color:{r:255,g:255,b:255,a:255},level:1}));
      const bytes=Buffer.from(serializePms(map));
      return {bytes,crc32:parsePmsFull(bytes).crc32,fileSize:bytes.length};
    };
    const bad=house(400),fine=house(460);
    put('soldat/maps/ctf_bad.pms',bad.bytes);
    put('soldat/maps/ctf_fine.pms',fine.bytes);
    put('soldat/readonly.txt','');
    put('data/config.json',JSON.stringify({soldatPath:path.join(dir,'soldat')}));
    put('data/generator/visual-cache/assets.json','[]');
    put('data/generator/visual-cache/images.bin','');
    put('data/generator/visual-cache/semantic-labels.json',JSON.stringify([['door.png',0,'door'],['crate.png',0,'supply']]));
    put('work/training-run/samples.jsonl',[bad,fine].map((m,family)=>JSON.stringify({key:auditKey(m),family,holdout:false})).join('\n'));
    const mine=()=>{
      const run=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),fileURLToPath(new URL('../scripts/ai/mine-prefabs.ts',import.meta.url)),'work'],
        {cwd:dir,encoding:'utf8',windowsHide:true,timeout:60000});
      assert.equal(run.status,0,run.stderr);
      return readBuildings(JSON.parse(fs.readFileSync(path.join(dir,'work','prefabs.json'),'utf8'))).map(b=>b.source).sort();
    };
    assert.deepEqual(mine(),['ctf_bad','ctf_fine']);
    const db=openStore(path.join(dir,'data','generator'));
    db.prepare('INSERT INTO training_source(id,crc32,fileSize,categoryId) VALUES(?,?,?,6)').run('maps/ctf_bad',bad.crc32,bad.fileSize);
    db.close();
    assert.deepEqual(mine(),['ctf_fine']);
  } finally { fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
});
