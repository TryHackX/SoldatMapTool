import test from 'node:test';
import assert from 'node:assert/strict';
import { createPolygonFromPoints as triangle, hasInwardNormals } from '../src/shared/pmsCompiler';
import type { PmsMapData, PmsPolygon } from '../src/shared/pmsParser';
import { DECOR_FRONT, PLANE, PLANE_COUNT, rasteriseMap, rasterScales, type MapRaster } from '../src/shared/mapgen/raster';
import { trace } from '../src/shared/mapgen/contours';
import { outlineOf } from '../scripts/ai/mapgen/outline';
import { assembleMap } from '../src/shared/mapgen/assemble';
import { vectorisePlanes, type VectoriseOptions } from '../src/shared/mapgen/vectorise';
import { ContactGround, Walker } from '../src/shared/soldierContact';

function rect(x:number,y:number,right:number,bottom:number,polyType=0){
  const a={x,y},b={x:right,y},c={x:right,y:bottom},d={x,y:bottom};
  return [triangle([a,b,c],{polyType}),triangle([a,c,d],{polyType})];
}
function roundTrip(polys:PmsPolygon[],options?:VectoriseOptions){
  const map={polygons:polys} as PmsMapData;
  const a=rasteriseMap(map,{left:-32,top:-32,width:96,height:80},128)!;
  const {polygons,report}=vectorisePlanes(a,options);
  const b=rasteriseMap({...map,polygons},a,rasterScales(a),a.uvOffset)!;
  assert.equal(report.polygons,polygons.length);
  for(const p of polygons){
    assert.ok(hasInwardNormals(p));
    assert.ok(p.vertices.every(v=>v.rhw===1&&v.z===1));
  }
  return {a,b,polygons,report};
}

function pixel(a:MapRaster,x:number,y:number,plane=PLANE.kind){
  return a.planes[(plane*a.height+Math.floor((y-a.top)/4))*a.width+Math.floor((x-a.left)/4)];
}

test('rectangle sides and sloping surface are within one world unit',()=>{
  const {a,b,polygons}=roundTrip(rect(1,1,201,121));
  const vertices=polygons.flatMap(p=>p.vertices);
  for(const [key,min,max] of [['x',1,201],['y',1,121]] as const){
    const coords=vertices.map(v=>v[key]);
    assert.ok(Math.abs(Math.min(...coords)-min)<=1);
    assert.ok(Math.abs(Math.max(...coords)-max)<=1);
  }
  // Integrate cover in each column to measure height independently of triangulation.
  const slope=roundTrip([triangle([{x:0,y:0},{x:240,y:124},{x:0,y:124}])]);
  for(const [before,after,width] of [[a,b,200],[slope.a,slope.b,240]] as const){
    for(let x=6;x<width-6;x+=4){
      let delta=0;
      for(let y=-2;y<132;y+=4)delta+=pixel(before,x,y,PLANE.cover)-pixel(after,x,y,PLANE.cover);
      assert.ok(Math.abs(4*delta/255)<=1,`height error at ${x} is ${4*delta/255}`);
    }
  }
});

test('a thin neck where the outline crosses itself leaves the rest of the island smooth',()=>{
  const disc=(x:number,y:number)=>Array.from({length:24},(_,i)=>{
    const rim=(k:number)=>({x:x+100*Math.cos(k*Math.PI/12),y:y+100*Math.sin(k*Math.PI/12)});
    return triangle([{x,y},rim(i),rim(i+1)]);
  }).flat();
  const raster=rasteriseMap({polygons:[...disc(130,130),...disc(340,140)]} as PmsMapData,{left:0,top:0,width:120,height:72},128)!;
  const n=raster.width*raster.height;
  for(let x=52,i=33*raster.width+x;x<64;x++,i++)if(!raster.planes[i]){
    raster.planes[i]=1;raster.planes[PLANE.cover*n+i]=80;raster.planes[PLANE.alpha*n+i]=255;
  }
  const outlines=trace(raster).simplify(1.5),{regions}=outlines;
  assert.equal(regions.length,1);
  const ring=regions[0].outer;
  const sides=ring.map((p,i)=>{const q=ring[(i+1)%ring.length];return Math.hypot(p.x-q.x,p.y-q.y);});
  const steps=sides.filter(side=>side===4).length*4;
  const around=sides.reduce((sum,side)=>sum+side,0);
  assert.ok(steps<.05*around,`${steps} units of pixel steps`);
  // The report counts them: there are some at the neck and none on an outline that crosses nothing.
  assert.ok(outlines.steps>0&&outlines.steps<.05,String(outlines.steps));
  const alone=rasteriseMap({polygons:disc(130,130)} as PmsMapData,{left:0,top:0,width:72,height:72},128)!;
  assert.equal(vectorisePlanes(alone).report.steps,0);
});

/** Ground between two lines of points with the same x, from left to right. */
function strip(top:{x:number;y:number}[],bottom:{x:number;y:number}[]){
  return top.slice(1).flatMap((p,i)=>[triangle([top[i],p,bottom[i+1]]),triangle([top[i],bottom[i+1],bottom[i]])]);
}
const surface=(polygons:PmsPolygon[],x:number)=>Math.min(...polygons.flatMap(({vertices:v})=>v.flatMap((a,i)=>{
  const b=v[(i+1)%3];
  return a.x!==b.x&&Math.min(a.x,b.x)<=x&&Math.max(a.x,b.x)>=x?[a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x)]:[];
})));

test('a trembling floor becomes long straight sides, and a bend that is meant keeps its one corner',()=>{
  // Level for 480 units, then falling by a quarter, with a tremble of two units and a half on top.
  const floor=(x:number)=>100+Math.max(0,x-480)/4;
  const top=Array.from({length:161},(_,i)=>({x:6*i,y:floor(6*i)+(i%160?2.5*Math.sin(i*1.1)*Math.cos(i*.37):0)}));
  const ground=strip(top,top.map(({x})=>({x,y:360})));
  const raster=rasteriseMap({polygons:ground} as PmsMapData,{left:-32,top:32,width:256,height:96},128)!;
  const {polygons}=vectorisePlanes(raster),{corners}=outlineOf(polygons);
  assert.ok(corners*(2*960+480)/100<=10,`${corners} corners per 100 units`);
  for(let x=10;x<950;x+=10)assert.ok(Math.abs(surface(polygons,x)-floor(x))<=4,`${surface(polygons,x)} at ${x}`);
});

test('small islands and thin platforms keep their size',()=>{
  const sizes=[[18,16],[26,12],[12,30],[200,7]];
  const pieces=sizes.map(([w,h],i)=>{
    // Off the pixel grid and a little aslant.
    const x=5.5+i*50,y=21.5+i*20;
    return strip([{x,y},{x:x+w,y:y+w/12}],[{x,y:y+h},{x:x+w,y:y+h+w/12}]);
  });
  const raster=rasteriseMap({polygons:pieces.flat()} as PmsMapData,{left:-32,top:-32,width:112,height:56},128)!;
  const {regions}=trace(raster).simplify(3);
  assert.equal(regions.length,sizes.length);
  regions.sort((a,b)=>a.outer[0].x-b.outer[0].x);
  for(const [i,{outer}] of regions.entries()){
    const area=outer.reduce((sum,p,k)=>{const q=outer[(k+1)%outer.length];return sum+(p.x*q.y-q.x*p.y)/2;},0);
    const [w,h]=sizes[i];
    assert.ok(Math.abs(area/(w*h)-1)<.16,`${w} x ${h} has ${area} units`);
  }
});

test('random drawings give polygons that never cover each other and stay inside the budget',()=>{
  let seed=12345;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
  for(let run=0;run<120;run++){
    const width=16+8*Math.floor(random()*7),height=16+8*Math.floor(random()*7),n=width*height;
    const planes=new Uint8Array(PLANE_COUNT*n),cells=[1,3,6,10][run%4],kinds=1+Math.floor(random()*4),density=.2+.6*random();
    const columns=Math.ceil(width/cells)+2,grid=Array.from({length:columns*(Math.ceil(height/cells)+2)},random);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const c=Math.floor(x/cells),r=Math.floor(y/cells),u=x/cells-c,v=y/cells-r,at=(dx:number,dy:number)=>grid[(r+dy)*columns+c+dx];
      const value=(at(0,0)*(1-u)+at(1,0)*u)*(1-v)+(at(0,1)*(1-u)+at(1,1)*u)*v,i=y*width+x;
      if(value<density)planes[i]=1+2*Math.floor(value/density*kinds);
      else if(random()<.05)planes[n+i]=DECOR_FRONT;
      planes[PLANE.cover*n+i]=random()<.1?Math.floor(random()*256):Math.min(255,Math.max(0,Math.round(128+(density-value)*900)));
      if(planes[i]||planes[n+i])for(const plane of [PLANE.red,PLANE.green,PLANE.blue,PLANE.alpha])planes[plane*n+i]=255;
    }
    const raster:MapRaster={left:-64,top:-64,width,height,planes,uvScale:128},{polygons,report}=vectorisePlanes(raster,{maxPolygons:4400,byHand:run%8>3});
    assert.ok(polygons.length<=4400&&polygons.every(hasInwardNormals),`drawing ${run}`);
    if(report.dropped)continue;
    const ground=polygons.filter(p=>p.polyType!==3);
    const sum=ground.reduce((total,{vertices:[a,b,c]})=>total+Math.abs((b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y))/2,0);
    const back=rasteriseMap({polygons:ground} as PmsMapData,raster,128);
    let covered=0;
    if(back)for(let i=0;i<n;i++)covered+=back.planes[PLANE.cover*n+i]*16/255;
    assert.ok(sum<=500||Math.abs(sum-covered)<=.03*covered,`drawing ${run}: ${sum} units of polygons cover ${covered}`);
  }
});

test('a map for work by hand has far fewer polygons, the same pieces of ground, and points only where the shading changes',()=>{
  // Rolling ground 1,200 units long: a tremble of five units, a faint pattern all over and one bright spot.
  const top=Array.from({length:201},(_,i)=>({x:6*i,y:100+40*Math.sin(i/32)+(i%200?5*Math.sin(i*1.3)*Math.cos(i*.41):0)}));
  const ground=strip(top,top.map(({x})=>({x,y:360}))),island=rect(300,-40,360,-20);
  const raster=rasteriseMap({polygons:[...ground,...island]} as PmsMapData,{left:-32,top:-64,width:320,height:112},128)!;
  const n=raster.width*raster.height;
  for(let i=0;i<n;i++)if(raster.planes[i]){
    const x=i%raster.width,y=Math.floor(i/raster.width),spot=Math.max(0,120-6*Math.hypot(x-160,y-70));
    for(const plane of [PLANE.red,PLANE.green,PLANE.blue])raster.planes[plane*n+i]=100+Math.round(12*Math.sin(x/5)*Math.sin(y/5)+spot);
  }
  const fine=vectorisePlanes(raster,{maxPolygons:2800}),hand=vectorisePlanes(raster,{maxPolygons:2800,byHand:true});
  assert.ok(hand.polygons.length*3<fine.polygons.length,`${hand.polygons.length} against ${fine.polygons.length}`);
  assert.equal(hand.report.regions,2);
  assert.ok(hand.report.steiner>0,'the bright spot is still painted');
  for(let x=20;x<1180;x+=20)assert.ok(Math.abs(surface(hand.polygons.filter(p=>p.vertices.some(v=>v.y>50)),x)-surface(fine.polygons.filter(p=>p.vertices.some(v=>v.y>50)),x))<=12,`at ${x}`);
});

test('a soldier lands on the drawn ground and runs on, however finely it is shaded just under the floor',()=>{
  const floor=(x:number)=>140+30*Math.sin(x/90),top=Array.from({length:201},(_,i)=>({x:6*i,y:floor(6*i)}));
  const raster=rasteriseMap({polygons:strip(top,top.map(({x})=>({x,y:380})))} as PmsMapData,{left:-32,top:32,width:320,height:96},128)!;
  const n=raster.width*raster.height;
  for(let i=0;i<n;i++)if(raster.planes[i]){
    // Bright spots along the floor and a dark band under them.
    const x=-30+4*(i%raster.width),y=34+4*Math.floor(i/raster.width)-floor(x);
    for(const plane of [PLANE.red,PLANE.green,PLANE.blue])raster.planes[plane*n+i]=y<14?150+Math.round(90*Math.sin(x/25)):y<40?40:120;
  }
  /** The share of landings from a jump, all along the floor, that take nearly all his speed. */
  const stopped=(polygons:PmsPolygon[])=>{
    const on=new ContactGround(polygons);
    let stops=0,lands=0;
    for(let x=60;x<1140;x+=7)for(const move of [1,-1] as const){
      const soldier=new Walker(on,x,floor(x)-20);
      soldier.vx=2.9*move;soldier.vy=4;
      let slowest=9;
      for(let t=0;t<22;t++){soldier.tick({move});slowest=Math.min(slowest,soldier.vx*move);}
      lands++;if(slowest<.8)stops++;
    }
    return stops/lands;
  };
  const {polygons,report}=vectorisePlanes(raster),ground=polygons.slice(0,-report.shades),shades=polygons.slice(-report.shades);
  assert.ok(report.shades>20&&shades.every(p=>p.polyType===3)&&ground.every(p=>p.polyType===0));
  assert.ok(stopped(polygons)<.15,`${stopped(polygons)} of the landings`);
  assert.ok(stopped(shades.map(p=>({...p,polyType:0})))>.3,'the shading alone would hold him');
  // What one sees is the drawing.
  const back=rasteriseMap({polygons} as PmsMapData,raster,128)!;
  let off=0,count=0;
  for(let i=0;i<n;i++)if(raster.planes[i]&&back.planes[i]){count++;off+=Math.abs(raster.planes[PLANE.red*n+i]-back.planes[PLANE.red*n+i]);}
  assert.ok(off/count<9,`${off/count} levels off`);
  assert.equal(vectorisePlanes(raster,{byHand:true}).report.shades,0);
});

test('ground one can see through is clear under its shades, so that it does not show twice',()=>{
  const slope=rect(0,0,480,200);
  for(const p of slope)for(const v of p.vertices)v.color={r:200,g:120,b:60,a:255};
  const raster=rasteriseMap({polygons:slope} as PmsMapData,{left:-32,top:-32,width:140,height:72},128)!,n=raster.width*raster.height;
  for(let i=0;i<n;i++)if(raster.planes[i])raster.planes[PLANE.alpha*n+i]=Math.round(128+80*Math.sin((i%raster.width)/4)*Math.sin(Math.floor(i/raster.width)/4));
  const {polygons,report}=vectorisePlanes(raster),back=rasteriseMap({polygons} as PmsMapData,raster,128)!;
  assert.ok(report.shades>0);
  let off=0,count=0;
  for(let i=0;i<n;i++)if(raster.planes[i]&&back.planes[i]){count++;off+=Math.abs(raster.planes[PLANE.alpha*n+i]-back.planes[PLANE.alpha*n+i]);}
  assert.ok(off/count<12,`${off/count} levels off`);
});

test('faint haze gets no polygons for colours nobody can see',()=>{
  const haze=rect(0,0,1200,200,3);
  for(const p of haze)for(const v of p.vertices)v.color={r:200,g:60,b:40,a:v.y?15:0};
  const raster=rasteriseMap({polygons:haze} as PmsMapData,{left:-64,top:-64,width:336,height:88},128)!;
  assert.ok(vectorisePlanes(raster).polygons.length<=10);
});

/** A drawing of two floors and a strip of haze above the first one, `gap` pixels of air between. */
function drawing(gap:number){
  const width=64,height=48,n=width*height,planes=new Uint8Array(PLANE_COUNT*n);
  const paint=(x0:number,y0:number,x1:number,y1:number,kind:number,rgba:number[])=>{
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
      const i=y*width+x;
      planes[i]=kind;planes[PLANE.decor*n+i]=kind?0:DECOR_FRONT;planes[PLANE.cover*n+i]=kind?255:0;
      rgba.forEach((value,c)=>{planes[(PLANE.red+c)*n+i]=value;});
    }
  };
  paint(4,20,40,40,1,[120,60,30,240]);
  paint(4,8,40,20-gap,0,[20,40,60,100]);
  paint(46,20,60,40,1,[64,64,64,128]);
  const {map}=assembleMap({left:0,top:0,width,height,planes,spawns:[],props:[],colliders:[],globals:null},{pictureSize:()=>undefined});
  return rasteriseMap(map,{left:0,top:0,width,height},128)!;
}

test('haze a pixel or two above the ground of a drawing reaches it, a wider gap stays open',()=>{
  for(const gap of [1,2]){
    const made=drawing(gap);
    for(let y=20-gap;y<20;y++){
      assert.equal(pixel(made,80,4*y+2,PLANE.decor),DECOR_FRONT,`gap ${gap}, row ${y}`);
      assert.deepEqual([PLANE.red,PLANE.green,PLANE.blue,PLANE.alpha].map(plane=>pixel(made,80,4*y+2,plane)),[20,40,60,100]);
    }
    assert.equal(pixel(made,80,82),1);
  }
  const open=drawing(4);
  for(let y=17;y<19;y++)assert.equal(pixel(open,80,4*y+2,PLANE.decor)+pixel(open,80,4*y+2),0);
});

test('nearly opaque ground of a drawing becomes opaque with its colour kept, glass stays glass',()=>{
  const made=drawing(1),at=(x:number)=>[PLANE.red,PLANE.green,PLANE.blue,PLANE.alpha].map(plane=>pixel(made,x,120,plane));
  // 120 of an opacity of 240 is half, and stays half.
  assert.deepEqual(at(80),[128,64,32,255]);
  assert.deepEqual(at(210),[64,64,64,128]);
});

test('different kinds meet exactly once along a common edge and keep distinct colours',()=>{
  const left=rect(0,0,100,120),right=rect(100,0,200,120,18);
  for(const p of left)for(const v of p.vertices)v.color.r=0;
  const {b,polygons}=roundTrip([...left,...right]);
  const sides=[0,18].map(type=>polygons.filter(p=>p.polyType===type));
  const seams=sides.map(side=>[...new Set(side.flatMap(p=>p.vertices.filter(v=>v.x===100).map(v=>v.y)))].sort());
  assert.ok(seams[0].length>=2);
  assert.deepEqual(seams[0],seams[1]);
  assert.ok(sides[1].every(p=>p.bounciness===3));
  assert.ok(polygons.every(p=>p.vertices.every(v=>v.color.r===(p.polyType?255:0))));
  const [l,r]=sides.map(polygons=>rasteriseMap({polygons} as PmsMapData,b,b.uvScale)!);
  for(let y=2;y<120;y+=4)for(let x=2;x<200;x+=4){
    assert.equal(pixel(b,x,y),x<100?1:19);
    assert.equal(pixel(l,x,y,PLANE.cover)+pixel(r,x,y,PLANE.cover),255);
  }
});

test('a hole remains empty and an isolated visual island remains type 3',()=>{
  const frame=[...rect(0,0,240,40),...rect(0,40,40,120),...rect(200,40,240,120),...rect(0,120,240,160)];
  const {b,polygons}=roundTrip([...frame,...rect(80,60,160,100,3)]);
  assert.ok(polygons.some(p=>p.polyType===3));
  for(let y=46;y<116;y+=4)for(let x=46;x<196;x+=4){
    assert.equal(pixel(b,x,y),0);
    assert.equal(pixel(b,x,y,PLANE.decor),Number(x>=80&&x<160&&y>=60&&y<100));
  }
});

test('linear colour and circular texture ramps survive across the entire rectangle',()=>{
  const source=rect(0,0,256,160);
  for(const p of source)for(const v of p.vertices){
    v.color={r:Math.round(v.x*.8),g:200-v.y,b:80,a:255};
    v.u=v.x/128+.82+.4*v.x/256;v.v=v.y/128+.17-.33*v.y/160;
  }
  const {a,b}=roundTrip(source);
  const n=a.width*a.height;
  for(let i=0;i<n;i++)if(a.planes[i]){
    assert.equal(b.planes[i],1);
    for(let k=3;k<=8;k++){
      const d=Math.abs(a.planes[i+k*n]-b.planes[i+k*n]);
      if(k<7)assert.ok(d<=6);else assert.ok(Math.min(d,256-d)/256<=.05);
    }
  }
});

test('refinement is deterministic, conforming and bounded even with a tight budget',()=>{
  const source=[...rect(0,0,256,160),...rect(60,40,196,120)];
  for(const p of source.slice(2))for(const v of p.vertices)v.color.g=0;
  const {a,polygons,report}=roundTrip(source,{maxPolygons:50});
  assert.ok(report.steiner>0&&polygons.length<=50);
  assert.deepEqual(vectorisePlanes(a,{maxPolygons:50}),{polygons,report});
  const vertices=polygons.flatMap(p=>p.vertices);
  for(const p of polygons)for(let i=0;i<3;i++){
    const a=p.vertices[i],b=p.vertices[(i+1)%3];
    for(const c of vertices)if((c.x-a.x)*(b.y-a.y)===(b.x-a.x)*(c.y-a.y))
      assert.ok((c.x-a.x)*(c.x-b.x)+(c.y-a.y)*(c.y-b.y)>=0,'T-junction');
  }
  assert.equal(vectorisePlanes(a,{maxPolygons:0}).polygons.length,0);
  const islands=Array.from({length:10},(_,i)=>rect(i*28,0,i*28+16,24)).flat();
  const tight=roundTrip(islands,{maxPolygons:6});
  assert.ok(tight.report.tolerance>3&&tight.report.unfit!>0&&tight.report.dropped>=tight.report.unfit!&&tight.polygons.length<=6);
});

test('specks are removed and touching corners do not join separate components',()=>{
  const source=[...rect(0,0,80,80),...rect(80,80,160,160),...rect(20,20,24,24,5),...rect(200,40,208,44)];
  const {b,report}=roundTrip(source);
  assert.equal(report.regions,2);
  assert.equal(pixel(b,22,22),1);
  assert.equal(pixel(b,202,42),0);
  assert.equal(pixel(b,82,78),0);
  assert.equal(pixel(b,78,82),0);
});

test('a short budget gives up patches inside the ground before the shape of the outlines',()=>{
  const patches=Array.from({length:30},(_,i)=>{
    const x=20+i%10*28,y=24+Math.floor(i/10)*56;
    return rect(x,y,x+8,y+8,4);
  }).flat();
  const islands=[...rect(320,20,332,32),...rect(320,60,332,72)];
  const source=[...rect(0,0,300,200),...patches,...islands];
  const roomy=roundTrip(source);
  assert.equal(roomy.report.specks,3);
  assert.equal(roomy.report.regions,33);
  assert.equal(pixel(roomy.b,24,28),5);
  const tight=roundTrip(source,{maxPolygons:40});
  // The patches joined the ground, and the outlines are no looser than with a full budget.
  assert.equal(tight.report.tolerance,roomy.report.tolerance);
  assert.equal(tight.report.specks,8);
  assert.equal(tight.report.regions,3);
  assert.equal(tight.report.dropped,0);
  assert.equal(pixel(tight.b,24,28),1);
  // Small islands are part of a map. They do not vanish into the air.
  assert.equal(pixel(tight.b,326,26),1);
  assert.equal(pixel(tight.b,326,66),1);
  assert.equal(pixel(tight.b,150,100),1);
});

test('interactive kinds take priority over visual layers, then front, back and fade',()=>{
  const {b,polygons}=roundTrip([...rect(0,0,240,80,25),...rect(0,0,180,80,24),
    ...rect(0,0,120,80,3),...rect(0,0,60,80,2)]);
  assert.deepEqual([...new Set(polygons.map(p=>p.polyType))].sort((a,b)=>a-b),[2,3,24,25]);
  assert.equal(pixel(b,30,30),3);
  assert.deepEqual([30,90,150,210].map(x=>pixel(b,x,30,PLANE.decor)),[0,1,2,4]);
});

test('the game safety cap wins over an oversized budget',()=>{
  const polygons=Array.from({length:2300},(_,i)=>{
    const x=i%50*32,y=Math.floor(i/50)*32;
    return rect(x,y,x+24,y+24,3);
  }).flat();
  const map={polygons} as PmsMapData;
  const a=rasteriseMap(map,{left:-32,top:-32,width:416,height:384})!;
  const result=vectorisePlanes(a,{maxPolygons:5000});
  assert.equal(result.polygons.length,4400);
  assert.ok(result.polygons.every(hasInwardNormals));
  const b=rasteriseMap({...map,polygons:result.polygons},a,rasterScales(a),a.uvOffset)!;
  assert.equal(pixel(b,10,10,PLANE.decor),1);
});

test('invisible collision geometry stays transparent along a shared outline',()=>{
  const hidden=rect(80,0,320,16);
  for(const p of hidden)for(const v of p.vertices)v.color.a=0;
  const {b}=roundTrip([...rect(0,0,80,16),...hidden]);
  for(let x=102;x<314;x+=4){
    assert.equal(pixel(b,x,6),1);
    assert.equal(pixel(b,x,6,PLANE.alpha),0);
  }
});

test('the outline of polygons is measured without the sides inside the ground',()=>{
  const close=(polygons:PmsPolygon[],corners:number,steps:number)=>{
    const made=outlineOf(polygons);
    assert.ok(Math.abs(made.corners-corners)<1e-9&&Math.abs(made.steps-steps)<1e-9,JSON.stringify(made));
  };
  close(rect(0,0,300,100),100*4/800,0);
  // Two blocks side by side and one laid over both, split at other places: one outline of 800 units.
  close([...rect(0,0,120,100),...rect(120,0,300,100),...rect(40,20,260,80)],100*4/800,0);
  // Haze is no ground.
  close([...rect(0,0,300,100),...rect(300,0,400,100,3)],100*4/800,0);
  // A stair of ten steps of four units, 80 of its 1 000 units.
  const stair=Array.from({length:10},(_,i)=>rect(4*i,4*(9-i),4*(i+1),100)).flat();
  const made=outlineOf([...stair,...rect(40,0,300,100)]);
  assert.ok(made.steps>.07&&made.steps<.12,String(made.steps));
  assert.equal(outlineOf([]).steps,0);
});
