import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyMap } from '../src/shared/emptyMap';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { computePropAabb, parsePmsFull, serializePms, type PmsMapData, type PmsWaypoint } from '../src/shared/pmsParser';
import { uprightAxis } from '../src/shared/mirrorAxis';
import { clipPolygon, keepHalf, symmetrizeMap } from '../src/shared/symmetrizeMap';

/** True when the solid terrain is its own mirror image about x = 0 (background polygons do not count) */
function mirroredTerrain(map:PmsMapData){
  const solid=map.polygons.filter(p=>p.polyType!==3);
  if(!solid.length)return false;
  const r=(v:number)=>Math.sign(v)*Math.round(Math.abs(v)*4);
  const points=new Set<string>();
  for(const p of solid)for(const v of p.vertices)points.add(r(v.x)+','+r(v.y));
  let missing=0;
  for(const p of solid)for(const v of p.vertices)if(!points.has(r(-v.x)+','+r(v.y)))missing++;
  return missing<=solid.length*3*.01;
}

function lopsided():PmsMapData {
  const map=createEmptyMap({title:'t',texture:'default.bmp'});
  const colour={r:200,g:100,b:50,a:255};
  const quad=(l:number,t:number,r:number,b:number)=>makeQuadPolys(l,t,r,b,{polyType:0,bounciness:1,topColor:colour,bottomColor:colour});
  // A floor across the axis, a tower on the left only and a small step on the right only.
  map.polygons=[...quad(-400,100,300,140),...quad(-350,-60,-300,100),...quad(200,60,260,100)];
  map.scenery=[{index:1,filename:'tree.bmp',usedCount:2,date:0}];
  const prop=(x:number)=>({index:0,active:true,style:1,width:40,height:60,x,y:40,rotation:.2,scaleX:1,scaleY:1,alpha:255,
    color:{r:255,g:255,b:255,a:255},level:0});
  map.props=[prop(-250),prop(120)];
  map.spawnpoints=[{index:0,active:true,x:-320,y:-80,team:1},{index:1,active:true,x:-200,y:80,team:5},{index:2,active:true,x:230,y:40,team:2}];
  return prepareMapForSave(map,{geometryDirty:true});
}
const area=(m:PmsMapData)=>m.polygons.reduce((sum,{vertices:[a,b,c]})=>sum+Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x))/2,0);

test('clipping keeps the area on the kept side and interpolates along the cut',()=>{
  const map=lopsided(),axis=uprightAxis(-50);
  const left=keepHalf(map,axis,'left'),right=keepHalf(map,axis,'right');
  assert.ok(Math.abs(area(left)+area(right)-area(map))<1e-3);
  assert.ok(left.polygons.every(p=>p.vertices.every(v=>v.x<=axis.x+1e-6)));
  assert.equal(left.props.length,1);
  assert.deepEqual(left.spawnpoints.map(s=>s.team),[1,5]);
  // A triangle that only touches the other side comes back unchanged, one fully beyond it not at all.
  assert.equal(clipPolygon(map.polygons[2],axis,'left')[0],map.polygons[2]);
  assert.deepEqual(clipPolygon(map.polygons[2],axis,'right'),[]);
});

test('a symmetrized map mirrors terrain, scenery and markers and still saves',()=>{
  const result=symmetrizeMap(lopsided(),{side:'left'})!;
  assert.equal(result.side,'left');
  const map=result.map,axis=-50;
  // mirroredTerrain tests symmetry about x = 0: shift the map there first.
  const centred={...map,polygons:map.polygons.map(p=>({...p,vertices:p.vertices.map(v=>({...v,x:v.x-axis})) as typeof p.vertices}))};
  assert.equal(mirroredTerrain(centred),true);
  assert.equal(map.props.length,2);
  assert.ok(Math.abs(map.props[0].rotation+map.props[1].rotation)<1e-9&&map.props[0].scaleX===-map.props[1].scaleX);
  assert.deepEqual(map.spawnpoints.map(s=>s.team).sort(),[1,2,5,6]);
  const again=parsePmsFull(serializePms(map));
  assert.equal(again.parseWarnings.length,0);
  assert.equal(again.polygons.length,map.polygons.length);
});

test('automatic side: the scorer decides, without one the half with more starts wins',()=>{
  const map=lopsided();
  assert.equal(symmetrizeMap(map)!.side,'left');
  const empty=createEmptyMap({title:'t',texture:'default.bmp'});
  assert.equal(symmetrizeMap({...empty,polygons:[]}),undefined);
});

test('what lies on the axis stays once, whichever half is kept, and a team without a marker there gets its own',()=>{
  const base=lopsided(),axis=-50;
  const prop=base.props[0],box=computePropAabb(prop),centre=(box.left+box.right)/2;
  const marker=(x:number,team:number,y=40)=>({index:0,active:true,x,y,team});
  const on=(spawnpoints:PmsMapData['spawnpoints'],x=axis)=>({...base,spawnpoints,props:[{...prop,x:prop.x+x-centre}],
    colliders:[{index:0,active:true,x,y:0,radius:20}]});
  const teams=(map:PmsMapData,side:'left'|'right',swapTeams=true)=>symmetrizeMap(map,{side,swapTeams})!.map.spawnpoints.map(s=>s.team).sort();
  for(const side of ['left','right'] as const){
    for(const x of [axis,axis-.5,axis+.5]){
      const {map}=symmetrizeMap(on([marker(axis,14),marker(axis,8)],x),{side})!;
      assert.deepEqual([map.spawnpoints.length,map.props.length,map.colliders.length],[2,1,1],`${side} ${x}`);
      assert.deepEqual(map.spawnpoints.map(s=>s.index),[0,1]);
    }
    assert.deepEqual(teams(on([marker(axis,5)]),side),[5,6]);
    assert.deepEqual(teams(on([marker(axis,5)]),side,false),[5]);
    assert.deepEqual(teams(on([marker(axis,5),marker(axis,6,-300)]),side),[5,6],'both flags stand on the axis already');
  }
});

/** Links as "x>x", the way a bot walks them */
const walks=(map:PmsMapData)=>map.waypoints.flatMap(w=>w.connections.map(c=>`${w.x}>${map.waypoints[c-1].x}`)).sort();
const point=(x:number,connections:number[],more:Partial<PmsWaypoint>={}):PmsWaypoint=>({index:0,id:0,active:true,x,y:0,left:false,right:false,
  up:false,down:false,jetpack:false,pathNum:0,action:0,connections,...more});
const paths=(waypoints:PmsWaypoint[],side:'left'|'right',swapTeams=true)=>{
  const {map}=symmetrizeMap({...lopsided(),waypoints:waypoints.map((w,i)=>({...w,index:i+1,id:i+1}))},{axis:uprightAxis(0),side,swapTeams})!;
  assert.ok(map.waypoints.every((w,i)=>w.id===i+1&&!w.connections.includes(i+1)&&new Set(w.connections).size===w.connections.length));
  return parsePmsFull(serializePms(map));
};

test('bot paths cross the axis after a map was made symmetric',()=>{
  // Four points in a row, linked both ways
  const chain=[point(-200,[2]),point(-100,[1,3]),point(100,[2,4]),point(200,[3])];
  for(const side of ['left','right'] as const)
    assert.deepEqual(walks(paths(chain,side)),['-100>-200','-100>100','-200>-100','100>-100','100>200','200>100']);
  // A point on the axis stays once and leads to both halves
  const middle=[point(-100,[2]),point(0,[1,3]),point(130,[2])];
  assert.deepEqual(walks(paths(middle,'left')),['-100>0','0>-100','0>100','100>0']);
  assert.deepEqual(walks(paths(middle,'right')),['-130>0','0>-130','0>130','130>0']);
  // Nothing led across: nothing is made up
  assert.deepEqual(walks(paths([point(-200,[2]),point(-100,[1]),point(100,[])],'left')),['-100>-200','-200>-100','100>200','200>100']);
});

test('one-way bot paths go on in their own direction on the other half',()=>{
  // As in most maps: path 1 runs to the right, path 2 back to the left, and every point says where the bot presses
  const right={right:true,pathNum:1},left={left:true,pathNum:2};
  const map=[point(-200,[2],right),point(-100,[3],right),point(100,[4],right),point(200,[],right),
    point(210,[6],left),point(110,[7],left),point(-90,[8],left),point(-190,[],left)];
  const kept=paths(map,'left');
  const step=(from:PmsWaypoint)=>from.connections.map(c=>kept.waypoints[c-1]);
  for(const [start,end,steer] of [[-200,190,right],[200,-190,left]] as const){
    let at=kept.waypoints.find(w=>w.x===start&&w.pathNum===steer.pathNum)!,count=1;
    for(let next=step(at);next.length;next=step(at),count++){
      assert.equal(next.length,1);
      at=next[0];
      assert.deepEqual([at.left,at.right,at.pathNum],[!!(steer as {left?:boolean}).left,!!(steer as {right?:boolean}).right,steer.pathNum]);
    }
    assert.deepEqual([at.x,count],[end,4]);
  }
  // One point on the axis that sends bots to the right: the other team needs the same point to the left
  const single=paths([point(-100,[2],right),point(0,[3],right),point(100,[],right)],'left');
  assert.deepEqual(single.waypoints.filter(w=>w.x===0).map(w=>[w.left,w.right,w.pathNum]),[[false,true,1],[true,false,2]]);
});
