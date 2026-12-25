/** A placed scenery picture as a mapper thinks of it: where its visible part begins and ends,
 * which way it points and whether it is mirrored. The map file stores a corner, a rotation about
 * that corner and two signed scales instead, and four different sets of those numbers draw the
 * same picture. The Map AI learns the plain description and `placeProp` turns it back into what
 * the file stores. */
import { computePropCorners } from '../pmsParser';

/** The part of a picture that is not transparent, as shares of its width and height: left, right,
 * top, bottom. */
export type PictureBox=readonly [number,number,number,number,...number[]];
export const WHOLE_PICTURE:PictureBox=[0,1,0,1];

export interface StoredProp { x:number; y:number; width:number; height:number; scaleX:number; scaleY:number; rotation:number }
export interface PropPose {
  /** Middle of the lower end of the visible part, of its upper end and of all of it, in world
   * units. Lower and upper as the picture was painted: a picture turned upside down has its base
   * above its head. */
  base:[number,number]; head:[number,number]; centre:[number,number];
  /** Direction from the base to the head in radians. y grows downwards: straight up is -π/2. */
  up:number;
  /** World size of the visible part from base to head and across. */
  length:number; breadth:number;
  /** Drawn as in a mirror (exactly one negative scale). */
  mirrored:boolean;
  /** Unit vectors of the picture's own axes in the world: to its right and downwards. */
  right:[number,number]; down:[number,number];
}

const sizeOf=(p:{width:number;height:number})=>({width:p.width||64,height:p.height||64});

export function propPose(p:StoredProp,box:PictureBox=WHOLE_PICTURE):PropPose {
  const {width,height}=sizeOf(p);
  const c=computePropCorners(p.x,p.y,width,height,p.scaleX,p.scaleY,p.rotation);
  const at=(u:number,v:number):[number,number]=>[c[0]+u*(c[2]-c[0])+v*(c[6]-c[0]),c[1]+u*(c[3]-c[1])+v*(c[7]-c[1])];
  const [left,right,top,bottom]=box,middle=(left+right)/2;
  const unit=(x:number,y:number,fallback:[number,number]):[number,number]=>{
    const length=Math.hypot(x,y);
    return length>1e-9?[x/length,y/length]:fallback;
  };
  const along=unit(c[2]-c[0],c[3]-c[1],[1,0]),down=unit(c[6]-c[0],c[7]-c[1],[0,1]);
  return {
    base:at(middle,bottom),head:at(middle,top),centre:at(middle,(top+bottom)/2),
    up:Math.atan2(-down[1],-down[0]),
    length:Math.abs(height*p.scaleY)*Math.max(0,bottom-top),breadth:Math.abs(width*p.scaleX)*Math.max(0,right-left),
    mirrored:p.scaleX*p.scaleY<0,right:along,down,
  };
}

/** What the file must store so that a picture points along `up` and one place of its visible part
 * (`end`) lies at `at`. `scaleX` carries the mirror as its sign. `scaleY` is taken as positive. */
export function placeProp(size:{width:number;height:number},box:PictureBox,scaleX:number,scaleY:number,up:number,
  end:'base'|'head'|'centre',at:readonly [number,number]):StoredProp {
  const {width,height}=sizeOf(size),sy=Math.abs(scaleY);
  // With a positive vertical scale the picture's own "down" is (sin r, cos r) for a stored rotation r.
  const rotation=Math.atan2(Math.sin(-Math.PI/2-up),Math.cos(-Math.PI/2-up));
  const c=computePropCorners(0,0,width,height,scaleX,sy,rotation);
  const [left,right,top,bottom]=box,u=(left+right)/2,v=end==='base'?bottom:end==='head'?top:(top+bottom)/2;
  const px=c[0]+u*(c[2]-c[0])+v*(c[6]-c[0]),py=c[1]+u*(c[3]-c[1])+v*(c[7]-c[1]);
  return {x:at[0]-px,y:at[1]-py,width,height,scaleX,scaleY:sy,rotation};
}

/** What the Map AI knows of a scenery picture besides its name: the opaque box (left, right, top,
 * bottom) and the share of the whole picture that is not transparent. */
export type PictureShape=[number,number,number,number,number];

/** The shape of every scenery picture, by `pictureKey`, from the 64 × 64 thumbnails of the picture
 * catalogue (scripts/ai/visual-assets.ts: fitted inside the square, transparent around).
 * `thumbnails` holds four bytes per pixel, one picture after another in the order of `assets`. */
export function pictureBoxes(assets:readonly {name:string;kind:string;width:number;height:number;valid:boolean;coverage?:number}[],
  thumbnails:Uint8Array,side=64):Record<string,PictureShape> {
  const boxes:Record<string,PictureShape>=Object.create(null);
  const rank=(name:string)=>/\.png$/i.test(name)?0:/\.bmp$/i.test(name)?1:2;
  const chosen:Record<string,number>=Object.create(null);
  const stride=side*side*4;
  if(thumbnails.length<assets.length*stride)return boxes;
  assets.forEach((asset,index)=>{
    if(asset.kind!=='scenery'||!asset.valid||!(asset.width>0)||!(asset.height>0))return;
    const pixels=thumbnails.subarray(index*stride,(index+1)*stride);
    let x0=side,x1=-1,y0=side,y1=-1;
    for(let y=0;y<side;y++)for(let x=0;x<side;x++)if(pixels[(y*side+x)*4+3]>=32){
      if(x<x0)x0=x;
      if(x>x1)x1=x;
      if(y<y0)y0=y;
      if(y>y1)y1=y;
    }
    if(x1<0)return;
    const scale=side/Math.max(asset.width,asset.height),usedW=asset.width*scale,usedH=asset.height*scale;
    const padX=(side-usedW)/2,padY=(side-usedH)/2,share=(v:number)=>Math.round(Math.max(0,Math.min(1,v))*1000)/1000;
    const box:PictureShape=[share((x0-padX)/usedW),share((x1+1-padX)/usedW),share((y0-padY)/usedH),share((y1+1-padY)/usedH),
      share(Math.max(.05,Number.isFinite(asset.coverage)?asset.coverage!:.6))];
    if(!(box[1]>box[0])||!(box[3]>box[2]))return;
    const key=pictureKey(asset.name),order=rank(asset.name);
    // The game prefers a PNG over a BMP of the same name.
    if(key in boxes&&chosen[key]<=order)return;
    boxes[key]=box;chosen[key]=order;
  });
  return boxes;
}

/** How a scenery file is looked up in the table of boxes. */
export const pictureKey=(file:string)=>file.toLowerCase().replace(/\.[^.\\/]+$/,'');
