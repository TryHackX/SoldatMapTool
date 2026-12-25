import test from 'node:test';
import assert from 'node:assert/strict';
import { groundField, sideOf, solidPixels } from '../src/shared/mapgen/surface';
import { pictureBoxes, pictureKey, propPose, placeProp } from '../src/shared/mapgen/propPose';
import { assembleMap, PAINTED, sceneryMean, type DrawnProp } from '../src/shared/mapgen/assemble';
import { sceneryPlanes } from '../src/shared/mapgen/sceneryPlanes';

const frame={width:96,height:96,left:-192,top:-192},area=96*96;
const mask=(inside:(x:number,y:number)=>boolean)=>Uint8Array.from({length:area},(_,i)=>
  Number(inside(i%96*4-190,Math.floor(i/96)*4-190)));
const close=(a:number,b:number,tolerance=1e-6)=>assert.ok(Math.abs(a-b)<=tolerance,[a,b].join(' vs '));
const angle=(a:number,b:number,tolerance=1e-6)=>close(Math.atan2(Math.sin(a-b),Math.cos(a-b)),0,tolerance);
const slope=(x:number,y:number)=>y>x/Math.sqrt(3);
const block=(x:number,y:number)=>Math.abs(x)<100&&Math.abs(y)<64;

test('the signed field faces out of floors, walls, ceilings and both sides of thin ground',()=>{
  const field=groundField(mask(block),frame);
  for(const [x,y,nx,ny] of [[0,-80,0,-1],[0,80,0,1],[116,0,1,0],[-116,0,-1,0]]){
    const o=field.nearest(x,y)!;
    close(field.distance(x,y),16);close(field.distance(x-28*nx,y-28*ny),-12);
    close(o.x,x-16*nx);close(o.y,y-16*ny);close(o.nx,nx);close(o.ny,ny);
    assert.equal(sideOf(o.ny),ny<0?'floor':ny>0?'ceiling':'wall');
  }
  const thin=groundField(mask((_,y)=>y>0&&y<4),frame);
  for(const y of [-12,16]){
    const o=thin.nearest(0,y)!;
    close(thin.distance(0,y),12);close(o.y,y<0?0:4);close(o.ny,Math.sign(y));
  }
  assert.equal(groundField(mask(()=>false),frame).nearest(0,0),undefined);
});

test('the normal of a raster staircase follows the thirty degree slope',()=>{
  const field=groundField(mask(slope),frame);
  for(const d of [-16,16]){
    const x=d/2,y=-d*Math.sqrt(3)/2,o=field.nearest(x,y)!;
    close(field.distance(x,y),d,2);
    close(o.y,o.x/Math.sqrt(3),2);
    angle(Math.atan2(o.ny,o.nx),-Math.PI/3,.18);
  }
});

const box:[number,number,number,number]=[.1,.85,.2,.9];
test('placing any visible end recovers the visible quad for all four pairs of scale signs',()=>{
  for(const scaleX of [1.5,-1.5])for(const scaleY of [.7,-.7])for(const rotation of [0,.5,-2,Math.PI/2,Math.PI]){
    const p={width:50,height:80,x:42,y:-80,scaleX,scaleY,rotation},pose=propPose(p,box);
    for(const end of ['centre','base','head'] as const){
      const placed=placeProp(p,box,pose.mirrored?-1.5:1.5,.7,pose.up,end,pose[end]);
      const after=propPose(placed,box);
      for(const q of [pose,after])assert.equal(q.mirrored,scaleX*scaleY<0);
      for(const a of [-1,1])for(const b of [-1,1])for(const i of [0,1]){
        const corner=(v:typeof pose)=>v.centre[i]+a*v.breadth*v.right[i]/2+b*v.length*v.down[i]/2;
        close(corner(after),corner(pose));
      }
    }
  }
});

test('the opaque box of a picture is found inside its padded thumbnail, a PNG before a BMP',()=>{
  const side=64;
  const thumbnail=(x0:number,y0:number,x1:number,y1:number)=>{
    const pixels=new Uint8Array(side*side*4);
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)pixels[(y*side+x)*4+3]=255;
    return pixels;
  };
  const asset=(name:string,width:number,height:number,more:object={})=>({name,kind:'scenery',width,height,valid:true,coverage:.5,...more});
  const assets=[asset('Wide.png',128,64),asset('empty.png',64,64),asset('crate.bmp',64,64),asset('crate.PNG',64,64,{coverage:NaN}),
    asset('rock.png',64,64,{kind:'textures'})];
  // The wide picture fills the rows 16 to 48 of the square. Its left half, less the top quarter, is painted.
  const pictures=[thumbnail(0,24,32,48),thumbnail(0,0,0,0),thumbnail(0,0,64,64),thumbnail(16,0,48,32),thumbnail(0,0,64,64)];
  const thumbnails=new Uint8Array(pictures.flatMap(p=>[...p]));
  const boxes=pictureBoxes(assets,thumbnails);
  assert.deepEqual({...boxes},{wide:[0,.5,.25,1,.5],crate:[.25,.75,0,.5,.6]});
  // The same whichever file comes first.
  const swapped=pictureBoxes([assets[3],assets[2]],new Uint8Array([...pictures[3],...pictures[2]]));
  assert.deepEqual(swapped.crate,boxes.crate);
  assert.deepEqual({...pictureBoxes(assets,thumbnails.subarray(4))},{});
  assert.equal(pictureKey('Wide.PNG'),'wide');
  assert.equal(pictureKey('tree.old.bmp'),'tree.old');
});

type VisibleProp=Extract<DrawnProp,{at:[number,number]}>;
const prop=(support:number,at:[number,number],reference:'world'|'surface'='surface'):VisibleProp=>({
  file:'crate.png',support,at,frame:reference,box,opacity:.8,turn:0,scaleX:-1,scaleY:1,
  width:40,height:60,colour:[255,255,255],level:0,alpha:255,collider:[.2,-.4,.5],
});
function draw(props:DrawnProp[],inside=block,layer?:number){
  const planes=new Uint8Array(area*(layer===undefined?9:12)),ground=mask(inside);
  planes.set(ground);
  for(const plane of [2,3,4,5,6])planes.set(ground.map(v=>255*v),plane*area);
  if(layer!==undefined)planes.fill(255,(9+layer)*area,(10+layer)*area);
  return assembleMap({...frame,planes,props,colliders:[],spawns:[],globals:null},{pictureSize:()=>({width:200,height:200})});
}

test('the visible end sinks into the finished floor, ceiling or wall and the collider follows',()=>{
  const {map,report}=draw([prop(0,[0,-70]),prop(4,[0,68]),prop(1,[0,68]),prop(3,[110,0]),prop(5,[-110,0]),prop(0,[0,-160])]);
  assert.equal(report.unsupportedProps,1);
  assert.equal(map.colliders.length,5);
  assert.equal(map.props.length,5);
  const field=groundField(solidPixels(map.polygons,frame),frame);
  map.props.forEach((p,i)=>{
    const pose=propPose(p,box),end=i===2||i===4?pose.head:pose.base,c=map.colliders[i];
    close(field.distance(...end),-3);
    angle(pose.up,[-Math.PI/2,Math.PI/2,-Math.PI/2,0,0][i]);
    for(const axis of [0,1])close(axis?c.y:c.x,pose.centre[axis]+.2*pose.breadth*pose.right[axis]-.4*pose.length*pose.down[axis]);
    close(c.radius,15);
  });
});

test('the same floor place can follow a slope or stay upright',()=>{
  const {map}=draw([prop(0,[0,-6]),prop(0,[0,-6],'world')],slope);
  const field=groundField(solidPixels(map.polygons,frame),frame),o=field.nearest(0,-6)!;
  const [following,straight]=map.props.map(p=>propPose(p,box));
  angle(following.up,Math.atan2(o.ny,o.nx));angle(following.up,-Math.PI/3,.2);
  angle(straight.up,-Math.PI/2);
  for(const pose of [following,straight]){
    close(pose.base[0],o.x-3*o.nx);close(pose.base[1],o.y-3*o.ny);
  }
});

test('free props keep their visible centres and need coverage on their own layer when drawn',()=>{
  const p=prop(2,[120,-100],'world');
  for(const layer of [undefined,0]){
    const {map}=draw([p],block,layer);
    const pose=propPose(map.props[0],box);
    close(pose.centre[0],120);close(pose.centre[1],-100);
  }
  const {map,report}=draw([p],block,1);
  assert.equal(report.undrawnProps,1);assert.equal(map.props.length,0);assert.equal(map.colliders.length,0);
  assert.equal(draw([prop(6,[400,0],'world')],block,1).report.undrawnProps,0);
  const front=draw([{...prop(6,[0,0],'world'),level:2,scaleX:10,scaleY:5}],block,2);
  assert.equal(front.report.coveringProps,1);assert.equal(front.map.colliders.length,0);
});

test('a rotated strip reads only its visible quad, including when mirrored and clipped',()=>{
  const planes=new Uint8Array(12*area);
  const drawn={...frame,planes,props:[],colliders:[],spawns:[],globals:null};
  for(const x of [0,185])for(const scaleX of [-1,1]){
    const placed=placeProp({width:200,height:12},[0,1,0,1],scaleX,1,-.82,'centre',[x,0]);
    // Draw the visible strip alone, then measure it inside a picture with transparent margins.
    const picture=placeProp({width:400,height:60},[.1,.6,.4,.6],scaleX,1,-.82,'centre',[x,0]);
    const pose=propPose(picture,[.1,.6,.4,.6]);
    const layer=sceneryPlanes({props:[{...placed,index:0,active:true,style:1,alpha:180,level:1,color:{r:0,g:0,b:0,a:255}}],
      scenery:[{index:1,filename:'strip.png',date:0,usedCount:1}]},frame,()=>1);
    planes.set(layer,9*area);
    assert.equal(sceneryMean(drawn,1,pose),180);
    assert.equal(sceneryMean(drawn,0,pose),0);
  }
});

test('a quarter of the visible area suffices, and only the in-frame pixels contribute',()=>{
  const panel=(x:number):VisibleProp=>({...prop(7,[x,0],'world'),width:80,height:80,box:[0,1,0,1]});
  // Right edge at 192. At x=212 exactly 20 units of the 80 are in frame.
  const {map,report}=draw([panel(212),panel(212.1)],block,1);
  assert.equal(report.undrawnProps,1);
  assert.equal(map.colliders.length,1);
  close(propPose(map.props[0]).centre[0],212.1);
  assert.equal(draw([panel(212)],block,0).map.props.length,1);
});

test('panels need a tenth of their strength; subpixel strips and attached props are kept',()=>{
  const panel:VisibleProp={...prop(6,[0,0],'world'),width:240,height:160,alpha:200,opacity:.8};
  const planes=new Uint8Array(12*area);
  for(const mean of [15,16]){
    planes.fill(mean,9*area,10*area);
    const {map,report}=assembleMap({...frame,planes,props:[panel],spawns:[],colliders:[],globals:null},
      {pictureSize:()=>({width:32,height:32})});
    assert.equal(report.undrawnProps,mean===15?1:0);
    assert.equal(map.colliders.length,mean===15?0:1);
  }
  const strip:DrawnProp={...panel,at:[2,2],box:[0,1,0,1],height:3};
  const {map,report}=draw([strip,{...strip,height:4},prop(0,[0,-70])],block,1);
  assert.equal(report.undrawnProps,1);
  assert.deepEqual(map.props.map(p=>p.height),[3,60]);
});

test('a small free prop needs any scenery of its layer within two pixels, not a share of its strength',()=>{
  // 40 x 40 units at the middle of pixel (48, 48): too small for the autoencoder to keep its shape.
  const small:VisibleProp={...prop(7,[2,2],'world'),width:40,height:40,box:[0,1,0,1]};
  const planes=new Uint8Array(12*area),pixel=(dx:number,dy:number)=>9*area+(48+dy)*96+48+dx;
  const kept=()=>assembleMap({...frame,planes,props:[small],spawns:[],colliders:[],globals:null},
    {pictureSize:()=>({width:32,height:32})}).map.props.length;
  const faint=Math.ceil(PAINTED*255);
  assert.equal(kept(),0);
  planes[pixel(2,-2)]=faint;assert.equal(kept(),1);
  planes[pixel(2,-2)]=faint-1;assert.equal(kept(),0);
  planes[pixel(2,-2)]=0;planes[pixel(3,0)]=255;assert.equal(kept(),0);
  // The scenery of another layer does not count, and a prop of 64 units and more is held to its quad.
  planes[pixel(3,0)]=0;planes.fill(255,10*area,11*area);assert.equal(kept(),0);
  planes[pixel(0,0)]=faint;assert.equal(kept(),1);
  small.width=80;small.height=80;assert.equal(kept(),0);
});

test('an attached prop snaps to the side its class names, also where another side is nearer',()=>{
  // A platform two pixels thick: its floor at y=0, its underside at y=8.
  const platform=(x:number,y:number)=>Math.abs(x)<128&&y>0&&y<8;
  const tree=(support:number,at:[number,number]):VisibleProp=>({...prop(support,at),file:'tree.png',width:24,height:40,
    box:[0,1,0,1],scaleX:1,scaleY:1,collider:[0,0,.5]});
  // Written inside the platform, nearer its underside: a standing tree still stands on top.
  const {map,report}=draw([tree(0,[2,6]),tree(1,[2,2]),tree(4,[2,2])],platform);
  assert.equal(report.unsupportedProps,0);
  const [standing,hanging,flipped]=map.props.map(p=>propPose(p,[0,1,0,1]));
  close(standing.base[0],2,.01);close(standing.base[1],3,.01);
  close(standing.head[0],2,.01);close(standing.head[1],-37,.01);
  angle(standing.up,-Math.PI/2);
  close(map.colliders[0].x,2,.01);close(map.colliders[0].y,-17,.01);
  // Written nearer the top, a vine still hangs by its head and flipped grass by its base under the platform.
  close(hanging.head[1],5,.01);angle(hanging.up,-Math.PI/2);
  close(flipped.base[1],5,.01);angle(flipped.up,Math.PI/2);
  // No outline of that side within reach: left out, though another side is near.
  const floorOnly=(_:number,y:number)=>y>40;
  const lonely=draw([tree(1,[0,30]),tree(4,[0,30]),tree(3,[0,30]),tree(0,[0,30])],floorOnly);
  assert.equal(lonely.report.unsupportedProps,3);
  assert.equal(lonely.map.props.length,1);
  close(propPose(lonely.map.props[0],[0,1,0,1]).base[1],43,.01);
});

test('nearestOn finds the nearest outline of one side and leaves nearest alone',()=>{
  const thin=groundField(mask((_,y)=>y>0&&y<8),frame);
  // From inside, nearer the underside: nearest is the ceiling, nearestOn the floor.
  const any=thin.nearest(0,6)!;
  close(any.y,8);assert.equal(sideOf(any.ny),'ceiling');
  const top=thin.nearestOn(0,6,'floor',64)!;
  close(top.y,0);assert.equal(sideOf(top.ny),'floor');
  assert.deepEqual(thin.nearestOn(0,6,'ceiling',64),any);
  assert.equal(thin.nearestOn(0,6,'wall',64),undefined);
  assert.equal(thin.nearestOn(0,-80,'floor',64),undefined);
  close(thin.nearestOn(0,-60,'floor',64)!.y,0);
});
