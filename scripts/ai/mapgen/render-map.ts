/** Software renderer for contact sheets: the map as the game draws it, with its texture,
 * vertex colours and scenery, in the draw order of the WebGL renderer.
 *
 *   node --import tsx scripts/ai/mapgen/render-map.ts OUT.png A.pms [B.pms ...]
 *       [--cols 2] [--width 1600] [--crop x0,y0,x1,y1] [--no-markers] [--label] [--outline]
 *
 * `--outline` frames the props of the middle layer in cyan and those in front in magenta.
 * It only reads the game folder. Missing art is drawn as a faint grey box. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions } from 'sharp';
import { SoldatAssetResolver } from '../../../src/server/assetResolver';
import { normalizeConfig } from '../../../src/server/appConfig';
import { decodeBmpToRgba } from '../../../src/server/bmpDecoder';
import { computePropCorners, parsePmsFull, type PmsMapData } from '../../../src/shared/pmsParser';
import { assembleMap, type DrawnMap } from '../../../src/shared/mapgen/assemble';
import { mapAiFineness, type MapAiDetail } from '../../../src/shared/mapgen/api';
import type { MapLight } from '../../../src/shared/mapgen/light';
import { imageSize } from '../../../src/server/mapAi';
import { artworkStem } from '../../../src/server/sceneryLabels';

interface Picture { width:number; height:number; levels:{width:number;height:number;rgba:Uint8Array}[] }

/** Images of the game folder, decoded once. Textures get a small mip chain so that a zoomed-out
 * sheet shows the average tone of a texture instead of noise. */
export class ArtLibrary {
  private readonly cache=new Map<string,Picture|null>();
  readonly resolver:SoldatAssetResolver;
  constructor(resolver?:SoldatAssetResolver) {
    if(resolver){this.resolver=resolver;return;}
    const config=normalizeConfig(fs.existsSync('data/config.json')?
      JSON.parse(fs.readFileSync('data/config.json','utf8').replace(/^\uFEFF/,'')):{});
    this.resolver=new SoldatAssetResolver(config.soldatPath,config.extraSources);
  }
  async get(category:'textures'|'scenery-gfx',name:string):Promise<Picture|null> {
    const key=category+'/'+name.toLowerCase();
    const known=this.cache.get(key);
    if(known!==undefined)return known;
    let picture:Picture|null=null;
    try {
      const file=this.resolver.findBestRenderFile(category,name);
      if(file){
        const bytes=fs.readFileSync(file.fullPath);
        let rgba:Uint8Array,width:number,height:number;
        if(bytes.toString('ascii',0,2)==='BM'){
          ({rgba,width,height}=decodeBmpToRgba(bytes));
        }else{
          const {data,info}=await sharp(bytes,{pages:1,limitInputPixels:33554432}).toColourspace('srgb').ensureAlpha().raw()
            .toBuffer({resolveWithObject:true});
          rgba=data;width=info.width;height=info.height;
        }
        rgba=new Uint8Array(rgba);
        // OpenSoldat removes only opaque pure green from scenery.
        if(category==='scenery-gfx')for(let i=0;i<rgba.length;i+=4){
          if(rgba[i]===0&&rgba[i+1]===255&&rgba[i+2]===0&&rgba[i+3]===255)rgba[i+3]=0;
        }
        const levels=[{width,height,rgba}];
        while(levels.at(-1)!.width>1||levels.at(-1)!.height>1){
          const p=levels.at(-1)!,w=Math.max(1,p.width>>1),h=Math.max(1,p.height>>1),next=new Uint8Array(w*h*4);
          for(let y=0;y<h;y++)for(let x=0;x<w;x++){
            let r=0,g=0,b=0,a=0;
            for(const [dx,dy] of [[0,0],[1,0],[0,1],[1,1]]){
              const i=(Math.min(p.height-1,2*y+dy)*p.width+Math.min(p.width-1,2*x+dx))*4,al=p.rgba[i+3];
              r+=p.rgba[i]*al;g+=p.rgba[i+1]*al;b+=p.rgba[i+2]*al;a+=al;
            }
            const o=(y*w+x)*4;
            if(a){next[o]=r/a;next[o+1]=g/a;next[o+2]=b/a;}
            next[o+3]=a/4;
          }
          levels.push({width:w,height:h,rgba:next});
        }
        picture={width,height,levels};
      }
    } catch { picture=null; }
    this.cache.set(key,picture);
    return picture;
  }
}

/** The map of what a worker drew, with the pictures of this computer that are not barred, as the application makes it. */
export function assembleDrawing(drawn:Omit<DrawnMap,'planes'>&{planes:string},art:ArtLibrary,barred:ReadonlySet<string>,detail?:MapAiDetail,
  light?:MapLight) {
  const bytes=fs.readFileSync(drawn.planes);
  return assembleMap({...drawn,planes:new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.length)},{
    ...mapAiFineness(detail),light,
    pictureSize:file=>{const hit=art.resolver.findBestRenderFile('scenery-gfx',file);return hit?imageSize(hit.fullPath):undefined;},
    barred:file=>barred.has(artworkStem(file)),
    hasTexture:name=>{const hit=art.resolver.findBestRenderFile('textures',name);
      return !!hit&&path.parse(hit.diskName).name.toLowerCase()===path.parse(name).name.toLowerCase();}});
}

export interface RenderOptions {
  /** Output width in pixels. The height follows the shown area. */
  width:number;
  /** World rectangle to show. Defaults to the polygon bounds with a margin. */
  crop?:[number,number,number,number];
  markers?:boolean;
  /** Draw the colliders, which the game does not show, as yellow rings. */
  colliders?:boolean;
  /** Frame the props of the middle layer in cyan and those in front in magenta. */
  outline?:boolean;
}

export async function renderMapImage(map:PmsMapData,art:ArtLibrary,options:RenderOptions) {
  const b=map.polyBounds,margin=Math.max(40,.03*Math.max(b.width,b.height));
  const [left,top,right,bottom]=options.crop??[b.left-margin,b.top-margin,b.right+margin,b.bottom+margin];
  const width=options.width,scale=width/(right-left),height=Math.max(8,Math.round((bottom-top)*scale));
  const canvas=new Float32Array(width*height*3);
  for(let y=0;y<height;y++){
    const t=y/Math.max(1,height-1);
    const c=[map.bgColorTop.r*(1-t)+map.bgColorBtm.r*t,map.bgColorTop.g*(1-t)+map.bgColorBtm.g*t,map.bgColorTop.b*(1-t)+map.bgColorBtm.b*t];
    for(let x=0;x<width;x++){const i=(y*width+x)*3;canvas[i]=c[0];canvas[i+1]=c[1];canvas[i+2]=c[2];}
  }
  const blend=(i:number,r:number,g:number,bl:number,a:number)=>{
    canvas[i]+=(r-canvas[i])*a;canvas[i+1]+=(g-canvas[i+1])*a;canvas[i+2]+=(bl-canvas[i+2])*a;
  };
  const sx=(x:number)=>(x-left)*scale,sy=(y:number)=>(y-top)*scale;
  const texture=await art.get('textures',map.texture);
  const pictures=await Promise.all(map.scenery.map(def=>art.get('scenery-gfx',def.filename)));

  function props(level:number) {
    for(const p of map.props){
      if(!p.active||p.level!==level)continue;
      const picture=pictures[p.style-1];
      const w=p.width||picture?.width||32,h=p.height||picture?.height||32;
      const c=computePropCorners(p.x,p.y,w,h,p.scaleX,p.scaleY,p.rotation).map((v,i)=>i%2?sy(v):sx(v));
      const ux=c[2]-c[0],uy=c[3]-c[1],vx=c[6]-c[0],vy=c[7]-c[1],det=ux*vy-uy*vx;
      if(!Number.isFinite(det)||Math.abs(det)<1e-6)continue;
      const xs=[c[0],c[2],c[4],c[6]],ys=[c[1],c[3],c[5],c[7]];
      const x0=Math.max(0,Math.floor(Math.min(...xs))),x1=Math.min(width-1,Math.ceil(Math.max(...xs)));
      const y0=Math.max(0,Math.floor(Math.min(...ys))),y1=Math.min(height-1,Math.ceil(Math.max(...ys)));
      if(x1<x0||y1<y0)continue;
      const alpha=p.alpha/255;
      const frame=options.outline&&level?level===1?[0,230,255]:[255,40,220]:undefined;
      const thin=1.2/Math.max(1,Math.min(Math.hypot(ux,uy),Math.hypot(vx,vy)));
      // Pick the mip level whose texels are about one output pixel.
      let level0=picture?.levels[0];
      if(picture){
        const texels=Math.max(picture.width/Math.max(1e-6,Math.hypot(ux,uy)),picture.height/Math.max(1e-6,Math.hypot(vx,vy)));
        level0=picture.levels[Math.max(0,Math.min(picture.levels.length-1,Math.round(Math.log2(Math.max(1,texels)))))];
      }
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
        const dx=x+.5-c[0],dy=y+.5-c[1];
        const u=(dx*vy-dy*vx)/det,v=(dy*ux-dx*uy)/det;
        if(u<0||u>=1||v<0||v>=1)continue;
        const i=(y*width+x)*3;
        if(frame&&(u<thin||u>1-thin||v<thin||v>1-thin)){blend(i,frame[0],frame[1],frame[2],.8);continue;}
        if(!level0){blend(i,128,128,128,.18*alpha);continue;}
        const k=(Math.min(level0.height-1,Math.floor(v*level0.height))*level0.width+Math.min(level0.width-1,Math.floor(u*level0.width)))*4;
        const a=level0.rgba[k+3]/255*alpha;
        if(a>0)blend(i,level0.rgba[k]*p.color.r/255,level0.rgba[k+1]*p.color.g/255,level0.rgba[k+2]*p.color.b/255,a);
      }
    }
  }
  function polygons(background:boolean) {
    for(const poly of map.polygons){
      if((poly.polyType===24||poly.polyType===25)!==background)continue;
      const [a,bv,cv]=poly.vertices;
      const ax=sx(a.x),ay=sy(a.y),bx=sx(bv.x),by=sy(bv.y),cx=sx(cv.x),cy=sy(cv.y);
      const area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      if(Math.abs(area)<1e-9)continue;
      const x0=Math.max(0,Math.floor(Math.min(ax,bx,cx))),x1=Math.min(width-1,Math.ceil(Math.max(ax,bx,cx)));
      const y0=Math.max(0,Math.floor(Math.min(ay,by,cy))),y1=Math.min(height-1,Math.ceil(Math.max(ay,by,cy)));
      let level=texture?.levels[0];
      if(texture){
        // Texels per output pixel along the faster axis of this polygon's mapping.
        const du=Math.max(Math.abs(bv.u-a.u)/Math.max(1e-6,Math.hypot(bx-ax,by-ay)),Math.abs(cv.u-a.u)/Math.max(1e-6,Math.hypot(cx-ax,cy-ay)));
        const dv=Math.max(Math.abs(bv.v-a.v)/Math.max(1e-6,Math.hypot(bx-ax,by-ay)),Math.abs(cv.v-a.v)/Math.max(1e-6,Math.hypot(cx-ax,cy-ay)));
        const texels=Math.max(du*texture.width,dv*texture.height);
        level=texture.levels[Math.max(0,Math.min(texture.levels.length-1,Math.round(Math.log2(Math.max(1,texels)))))];
      }
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
        const px=x+.5,py=y+.5;
        const w0=((bx-px)*(cy-py)-(by-py)*(cx-px))/area,w1=((cx-px)*(ay-py)-(cy-py)*(ax-px))/area,w2=1-w0-w1;
        if(w0<-1e-4||w1<-1e-4||w2<-1e-4)continue;
        let r=a.color.r*w0+bv.color.r*w1+cv.color.r*w2,g=a.color.g*w0+bv.color.g*w1+cv.color.g*w2,bl=a.color.b*w0+bv.color.b*w1+cv.color.b*w2;
        const alpha=(a.color.a*w0+bv.color.a*w1+cv.color.a*w2)/255;
        if(level){
          const u=a.u*w0+bv.u*w1+cv.u*w2,v=a.v*w0+bv.v*w1+cv.v*w2;
          const tx=Math.floor((u-Math.floor(u))*level.width)%level.width,ty=Math.floor((v-Math.floor(v))*level.height)%level.height;
          const k=(ty*level.width+tx)*4;
          r*=level.rgba[k]/255;g*=level.rgba[k+1]/255;bl*=level.rgba[k+2]/255;
        }
        blend((y*width+x)*3,r,g,bl,Math.max(0,Math.min(1,alpha)));
      }
    }
  }
  polygons(true);props(0);props(1);polygons(false);props(2);
  if(options.markers!==false)for(const s of map.spawnpoints){
    if(!s.active)continue;
    const x=Math.round(sx(s.x)),y=Math.round(sy(s.y)),flag=s.team===5||s.team===6||s.team===14;
    const colour=s.team===1||s.team===5?[255,70,60]:s.team===2||s.team===6?[70,120,255]:s.team===14?[255,220,40]:s.team>=7?[60,230,120]:[255,255,255];
    const size=flag?5:3;
    for(let dy=-size;dy<=size;dy++)for(let dx=-size;dx<=size;dx++){
      if(!(flag?Math.abs(dx)+Math.abs(dy)<=size:dx*dx+dy*dy<=size*size)||x+dx<0||x+dx>=width||y+dy<0||y+dy>=height)continue;
      const rim=flag?Math.abs(dx)+Math.abs(dy)===size:dx*dx+dy*dy>(size-1)*(size-1);
      blend(((y+dy)*width+x+dx)*3,rim?0:colour[0],rim?0:colour[1],rim?0:colour[2],1);
    }
  }
  if(options.colliders)for(const c of map.colliders){
    if(!c.active)continue;
    // The stored radius is the diameter of the circle that stops soldiers and bullets.
    const cx=sx(c.x),cy=sy(c.y),r=Math.max(2,c.radius/2*scale);
    const x0=Math.max(0,Math.floor(cx-r-1)),x1=Math.min(width-1,Math.ceil(cx+r+1));
    const y0=Math.max(0,Math.floor(cy-r-1)),y1=Math.min(height-1,Math.ceil(cy+r+1));
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const d=Math.hypot(x+.5-cx,y+.5-cy);
      if(d<=r+1)blend((y*width+x)*3,255,225,0,d>=r-1?1:.22);
    }
  }
  const pixels=new Uint8Array(width*height*4);
  for(let i=0,o=0;i<canvas.length;i+=3,o+=4){
    pixels[o]=Math.max(0,Math.min(255,canvas[i]));pixels[o+1]=Math.max(0,Math.min(255,canvas[i+1]));
    pixels[o+2]=Math.max(0,Math.min(255,canvas[i+2]));pixels[o+3]=255;
  }
  return {pixels,width,height};
}

/** Lay rendered maps out in rows and write one PNG. */
export async function writeSheet(out:string,tiles:{pixels:Uint8Array;width:number;height:number;label?:string}[],cols:number) {
  const gap=8,labelHeight=tiles.some(t=>t.label)?22:0;
  const colWidth=Math.max(...tiles.map(t=>t.width));
  const rows=Math.ceil(tiles.length/cols);
  const heights=Array.from({length:rows},(_,r)=>Math.max(...tiles.slice(r*cols,r*cols+cols).map(t=>t.height))+labelHeight);
  const layers:OverlayOptions[]=[];
  let y=gap;
  for(let r=0;r<rows;r++){
    for(let c=0;c<cols;c++){
      const tile=tiles[r*cols+c];
      if(!tile)continue;
      const x=gap+c*(colWidth+gap);
      if(tile.label){
        const text=tile.label.replace(/[<&>]/g,'');
        layers.push({input:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+colWidth+'" height="'+labelHeight+
          '"><text x="2" y="16" font-family="Segoe UI,Arial" font-size="14" fill="#e4e4e7">'+text+'</text></svg>'),left:x,top:y});
      }
      layers.push({input:Buffer.from(tile.pixels.buffer,tile.pixels.byteOffset,tile.pixels.length),
        raw:{width:tile.width,height:tile.height,channels:4},left:x,top:y+labelHeight});
    }
    y+=heights[r]+gap;
  }
  fs.mkdirSync(path.dirname(path.resolve(out)),{recursive:true});
  await sharp({create:{width:gap+cols*(colWidth+gap),height:y,channels:4,background:'#101014'}}).composite(layers).png().toFile(out);
  return {width:gap+cols*(colWidth+gap),height:y};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  const flag=(name:string,fallback:string)=>{const i=args.indexOf(name);return i>=0?args.splice(i,2)[1]:fallback;};
  const toggle=(name:string)=>{const i=args.indexOf(name);if(i<0)return false;args.splice(i,1);return true;};
  const cols=Number(flag('--cols','2')),width=Number(flag('--width','1600'));
  const cropText=flag('--crop','');
  const markers=!toggle('--no-markers'),label=toggle('--label'),outline=toggle('--outline');
  const [out,...files]=args;
  if(!out||!files.length)throw Error('Usage: render-map.ts OUT.png A.pms [B.pms ...] [--cols 2] [--width 1600] [--crop x0,y0,x1,y1] [--no-markers] [--label] [--outline]');
  const art=new ArtLibrary();
  const tiles=[];
  for(const file of files){
    const map=parsePmsFull(fs.readFileSync(file));
    const tile=await renderMapImage(map,art,{width,markers,outline,crop:cropText?cropText.split(',').map(Number) as [number,number,number,number]:undefined});
    tiles.push({...tile,label:label?path.basename(file)+' · '+map.polygons.length+' polygons · '+map.props.filter(p=>p.active).length+' props':undefined});
  }
  const size=await writeSheet(out,tiles,cols);
  console.log('Wrote',out,size.width+'x'+size.height);
}
