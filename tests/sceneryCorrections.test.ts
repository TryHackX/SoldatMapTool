import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms } from '../src/shared/pmsParser';
import { correctionPairs, recordCorrection, registerGeneratedMap } from '../src/server/sceneryCorrections';

function draft(shift:number,propX=0){
  const map=createEmptyMap({title:'t',texture:'default.bmp'});
  const c={r:90,g:90,b:90,a:255};
  map.polygons=Array.from({length:6},(_,i)=>makeQuadPolys(i*50+shift,100,i*50+40+shift,140,{polyType:0,bounciness:1,topColor:c,bottomColor:c})).flat();
  map.scenery=[{index:1,filename:'tree.bmp',usedCount:1,date:0}];
  map.props=[{index:0,active:true,style:1,width:40,height:60,x:propX,y:40,rotation:0,scaleX:1,scaleY:1,alpha:255,color:{r:255,g:255,b:255,a:255},level:0}];
  return Buffer.from(serializePms(prepareMapForSave(map,{geometryDirty:true})));
}

test('pairs are stored by terrain, idle drafts leave first and the store stays under its byte limit',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-corrections-'));
  try{
    const a=draft(0),size=a.length,limit=Math.round(size*3.5);
    assert.equal(registerGeneratedMap(dir,a,limit),true);
    // The same scenery is no correction. Other scenery on the same terrain is one.
    assert.equal(recordCorrection(dir,parsePmsFull(a),a,'ctf_a',limit),undefined);
    const fixed=draft(0,25);
    assert.equal(recordCorrection(dir,parsePmsFull(fixed),fixed,'ctf_a',limit),'kept');
    const [note]=fs.readdirSync(path.join(dir,'corrections')).filter(n=>n.endsWith('.json'));
    const {crc32,fileSize}=JSON.parse(fs.readFileSync(path.join(dir,'corrections',note),'utf8'));
    assert.deepEqual([crc32,fileSize],[parsePmsFull(fixed).crc32,fixed.length]);
    assert.deepEqual(correctionPairs(dir).map(p=>p.name),['ctf_a']);
    // Another terrain is unknown to the store.
    const other=draft(7,25);
    assert.equal(recordCorrection(dir,parsePmsFull(other),other,'x',limit),undefined);
    // Two more drafts: the first idle one has to go, the pair stays.
    assert.equal(registerGeneratedMap(dir,draft(1),limit),true);
    assert.equal(registerGeneratedMap(dir,draft(2),limit),true);
    const files=fs.readdirSync(path.join(dir,'corrections'));
    assert.equal(files.filter(n=>n.endsWith('.generated.pms')).length,2);
    assert.equal(correctionPairs(dir).length,1);
    assert.ok(files.reduce((sum,n)=>sum+fs.statSync(path.join(dir,'corrections',n)).size,0)<=limit);
    // A correction without room is refused and says so, one that is there can still be changed.
    const warn=console.warn,said:string[]=[];
    console.warn=text=>{said.push(text);};
    try{
      const second=draft(2,25),again=draft(0,50);
      assert.equal(recordCorrection(dir,parsePmsFull(second),second,'ctf_b',size*2),'full');
      assert.equal(recordCorrection(dir,parsePmsFull(again),again,'ctf_a',size*2),'kept');
    }finally{console.warn=warn;}
    assert.equal(said.length,1);
    assert.match(said[0],/full .*"ctf_b" was not kept/);
    // A store that pairs alone fill refuses a new draft instead of dropping a lesson.
    assert.equal(registerGeneratedMap(dir,draft(3),Math.round(size*1.5)),false);
    assert.equal(correctionPairs(dir).length,1);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
