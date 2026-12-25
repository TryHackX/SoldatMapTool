import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { MateStudy, observeProp } from '../scripts/ai/visual-mates';
import { parsePmsFull, serializePms, type PmsProp } from '../src/shared/pmsParser';
import type { SceneryRole } from '../src/shared/courseScenery';
import { buildSyntheticPms } from './helpers';

const item=(name:string,role:SceneryRole='rock')=>({name,footX:.3,footY:.9,roles:[{role,biome:'forest' as const}]});
const prop=(style:number,x:number,y:number):PmsProp=>({
  index:0,style,active:true,x,y,width:20,height:30,scaleX:1,scaleY:1,
  rotation:0,alpha:255,level:0,color:{r:255,g:255,b:255,a:255},
});

test('a prop is measured where it stands, hangs or floats, however it is mirrored, turned or flipped',()=>{
  for(const sx of [-1,1])for(const sy of [-1,1]){
    const theta=.4,p={...prop(1,0,0),scaleX:sx,scaleY:sy,rotation:-theta};
    // The foot of the picture, .3 across and .9 down, comes to lie on 25,50.
    const dx=p.width*sx*.3,dy=p.height*sy*.9-1;
    p.x=25-dx*Math.cos(theta)+dy*Math.sin(theta);
    p.y=49-dx*Math.sin(theta)-dy*Math.cos(theta);
    const seen=observeProp(p,item('ledge.bmp'))!;
    assert.equal(seen.support,'floor');
    assert.ok(Math.abs(seen.x-25)<1e-8&&Math.abs(seen.y-50)<1e-8);
  }
  assert.equal(observeProp(prop(1,50,30),item('chain.png','vine'))?.support,'ceiling');
  assert.equal(observeProp(prop(1,50,30),item('cloud.png','cloud'))?.support,'air');
  assert.equal(observeProp(prop(1,-(2**63),0),item('fern.bmp')),undefined);
});

test('the two closest distinct companions count, not repeated or distant pictures',()=>{
  const study=new MateStudy(['a','b','c','d','empty'].map(name=>item(name)));
  const names=['a','b','c','d'];
  for(const sign of [-1,1]){
    const props=[{...prop(1,-10,1),rotation:-.2*sign},prop(2,5,3),prop(2,6,3),prop(3,14,3),
      prop(4,400,3),{...prop(4,-9,3),active:false}];
    study.add({props},names,sign===1?2.5:.35);
  }
  const res=study.result();
  assert.deepEqual(res.a,['b','c']);
  assert.equal(res.d,undefined);
  assert.equal(res.empty,undefined);
});

test('CLI works with a fresh one-map installation and optional extra catalogue without editing the model',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-mates-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const game=path.join(dir,'soldat');
  const write=(name:string,bytes:string|Uint8Array)=>{
    const file=path.join(dir,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,bytes);
    return fs.statSync(file);
  };
  write('data/config.json',JSON.stringify({soldatPath:game}));
  const items=['a.png','b.png','missing.png'].map(name=>{
    const meta=name==='missing.png'?undefined:write('soldat/scenery-gfx/'+name,'pixels');
    return {...item(name),size:6,mtime:meta?.mtimeMs??0};
  });
  const map=parsePmsFull(buildSyntheticPms({props:2,scenery:['a.png','b.png'],spawns:1}));
  map.props=[prop(1,15,3),prop(2,40,3)];
  write('soldat/maps/flat.pms',serializePms(map));
  const base=JSON.stringify({items:[items[0]]});
  write('model.json',base);
  write('extras.json',JSON.stringify(items.slice(1)));
  const cli=fileURLToPath(new URL('../scripts/ai/visual-mates.ts',import.meta.url));
  const result=spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),cli,'cache','model.json','mates.json','extras.json'],
    {cwd:dir,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.equal(result.status,0,result.stderr);
  assert.equal(fs.readFileSync(path.join(dir,'model.json'),'utf8'),base);
  const data=JSON.parse(fs.readFileSync(path.join(dir,'mates.json'),'utf8'));
  assert.deepEqual(data,{'a.png':['b.png'],'b.png':['a.png']});
});
