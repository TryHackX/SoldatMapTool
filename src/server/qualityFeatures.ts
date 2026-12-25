import fs from 'node:fs';
import path from 'node:path';
import { computePropCorners, PROP_COORD_LIMIT, type PmsMapData } from '../shared/pmsParser';
import { polygonSignedArea2 } from '../shared/polygonGeometry';
import { SOLDIER_COLLIDABLE_TYPES, type RgbaColor } from '../shared/soldatConstants';
import { WIDTH, HEIGHT, spatialSample } from '../shared/spatialSamples';
import { writeFileAtomic } from './safeFileWriter';

// Bump the version if either order or semantics change. The input is the PMS
// itself. No author, filenames, user actions, or weights of a rated model.
const version = 1;
export const QUALITY_FEATURE_COUNT = 28;
const clamp = (x:number) => Number.isFinite(x) ? Math.min(1,Math.max(0,x)) : 0;
const spread = (sum:number,squared:number,n:number) => Math.sqrt(Math.max(0,squared/n-(sum/n)**2));
const luma = (c:RgbaColor) => (.2126*c.r+.7152*c.g+.0722*c.b)/255;
const distance = (a:RgbaColor,b:RgbaColor) => Math.sqrt(((a.r-b.r)**2+(a.g-b.g)**2+(a.b-b.b)**2)/3)/255;
const hazards = new Set([5,6,7,9,19,20]);

function entropy(counts:Iterable<number>,n:number,bins:number){
  let h=0;
  for(const count of counts)if(count>0)h-=count/n*Math.log(count/n);
  return h/Math.log(bins);
}

// Measure layout in normalized space so a large map does not score higher
// just for being large. The first raster channel is plain collision coverage.
function layout(raster?:string){
  const grid=raster?Buffer.from(raster,'base64'):undefined;
  if(!grid||grid.length<WIDTH*HEIGHT)return [0,0,0,0,0];
  let fill=0,mirror=0,across=0,down=0;
  const patterns=new Uint16Array(16);
  for(let y=0;y<HEIGHT;y++)for(let x=0;x<WIDTH;x++){
    const i=y*WIDTH+x,v=grid[i];
    fill+=v;
    mirror+=Math.abs(v-grid[y*WIDTH+WIDTH-1-x]);
    if(x)across+=Math.abs(v-grid[i-1]);
    if(y)down+=Math.abs(v-grid[i-WIDTH]);
    if(x&&y){
      const shape=+(v>127)+2*+(grid[i-1]>127)+4*+(grid[i-WIDTH]>127)+8*+(grid[i-WIDTH-1]>127);
      patterns[shape]++;
    }
  }
  const span=255*WIDTH*HEIGHT;
  return [fill/span,mirror/span,across/span,down/span,entropy(patterns,(WIDTH-1)*(HEIGHT-1),16)];
}

function terrain(map:PmsMapData){
  const vertices=new Map<string,number>(),edges=new Map<number,number>();
  const angles=new Float64Array(8),palette=new Uint32Array(512);
  const index=(x:number,y:number)=>{
    const key=x+','+y;
    let id=vertices.get(key);
    if(id===undefined){id=vertices.size;vertices.set(key,id);}
    return id;
  };
  let perimeter=0,axial=0,exposed=0,danger=0,thin=0,area=0,area2=0,n=0;
  let tone=0,square=0,chroma=0,gradient=0,contrast=0;
  const sky=(luma(map.bgColorTop)+luma(map.bgColorBtm))/2;
  for(const poly of map.polygons){
    if(!SOLDIER_COLLIDABLE_TYPES.has(poly.polyType))continue;
    const [a,b,c]=poly.vertices;
    const cross=Math.abs(polygonSignedArea2(a,b,c));
    if(!Number.isFinite(cross))continue;
    const logArea=Math.log1p(cross/2);
    area+=logArea;area2+=logArea*logArea;n++;
    let sides=0,prev=c,source=index(c.x,c.y);
    for(const point of poly.vertices){
      const color=point.color,light=luma(color);
      tone+=light;square+=light*light;
      chroma+=(Math.max(color.r,color.g,color.b)-Math.min(color.r,color.g,color.b))/255;
      palette[(color.r>>5)*64+(color.g>>5)*8+(color.b>>5)]++;
      gradient+=distance(prev.color,color);
      contrast+=Math.abs(sky-light);
      const dx=Math.abs(prev.x-point.x),dy=Math.abs(prev.y-point.y);
      const squared=dx*dx+dy*dy,length=Math.sqrt(squared);
      sides+=squared;perimeter+=length;
      if(hazards.has(poly.polyType))danger+=length;
      const dest=index(point.x,point.y);
      // A shared diagonal is a tessellation choice, not an exposed wall.
      // Integer pair keys are exact for all PMS vertex counts.
      const key=Math.min(source,dest)*65536+Math.max(source,dest);
      if(edges.has(key))edges.set(key,0);
      else {
        const bin=Math.min(7,Math.floor(Math.atan2(dy,dx)*16/Math.PI));
        edges.set(key,length);
        angles[bin]+=length;
        if(Math.min(dx,dy)<length*.015)axial+=length;
      }
      prev=point;source=dest;
    }
    if(!sides||2*Math.sqrt(3)*cross/sides<.08)thin++;
  }
  for(const length of edges.values())exposed+=length;
  const unique=angles.reduce((acc,x)=>acc+x,0)||1;
  n=n||1;
  return [
    exposed/(perimeter||1),axial/unique,entropy(angles,unique,angles.length),danger/(perimeter||1),
    thin/n,spread(area,area2,n)/5,
    distance(map.bgColorTop,map.bgColorBtm),tone/(3*n),2*spread(tone,square,n*3),
    chroma/(3*n),gradient/(3*n),entropy(palette,3*n,palette.length),contrast/(3*n)
  ];
}

function artwork(map:PmsMapData){
  const {left,top,width,height}=map.polyBounds;
  const styles=new Map<number,number>(),cells=new Uint16Array(96),layers=new Uint16Array(3);
  let n=0,rotation=0,tint=0,fade=0,scaling=0,size=0,size2=0,coverage=0,flip=0;
  for(const p of map.props){
    if(!p.active||p.alpha<=0||!(p.width&&p.height&&p.scaleX&&p.scaleY)||p.level<0||p.level>2||
        p.style<1||p.style>map.scenery.length||Math.abs(p.x)>PROP_COORD_LIMIT||Math.abs(p.y)>PROP_COORD_LIMIT)continue;
    const corners=computePropCorners(p.x,p.y,p.width,p.height,p.scaleX,p.scaleY,p.rotation);
    const x=(corners[0]+corners[4])/2,y=(corners[1]+corners[5])/2;
    const a=Math.abs(p.width*p.height*p.scaleX*p.scaleY);
    if(!Number.isFinite(x+y+a))continue;
    n++;
    const col=Math.min(11,Math.floor(clamp((x-left)/width)*12));
    const row=Math.min(7,Math.floor(clamp((y-top)/height)*8));
    cells[col+12*row]++;layers[p.level]++;
    styles.set(p.style,(styles.get(p.style)??0)+1);
    rotation+=Math.abs(Math.sin(p.rotation));
    tint+=1-luma(p.color);fade+=1-p.alpha/255;
    scaling+=clamp((Math.abs(Math.log2(Math.abs(p.scaleX)))+Math.abs(Math.log2(Math.abs(p.scaleY))))/4);
    if(p.scaleX*p.scaleY<0)flip++;
    const logArea=Math.log1p(a);
    size+=logArea;size2+=logArea*logArea;
    coverage+=clamp(a/Math.max(1,width*height))*p.alpha/255;
  }
  let repeated=0;
  for(const count of styles.values())repeated+=count*(count-1);
  n=n||1;
  return [
    repeated/(n*Math.max(1,n-1)),entropy(cells,n,cells.length),entropy(layers,n,layers.length),
    rotation/n,flip/n,tint/n,fade/n,scaling/n,spread(size,size2,n)/5,coverage/(1+coverage)
  ];
}

export function qualityFeatures(map:PmsMapData,raster?:string):number[]{
  const features=[...layout(raster??spatialSample(map)?.raster),...terrain(map),...artwork(map)];
  return features.map(value=>Math.round(clamp(value)*1e5)/1e5);
}

const filename=(dir:string)=>path.join(dir,'quality-features.json');
const maxBytes=32*1024*1024,maxRows=100000;
const validKey=(key:unknown)=>typeof key==='string'&&/^[a-f0-9]{1,8}\/[1-9]\d{0,15}$/.test(key);
function validRow(values:unknown):values is number[]{
  if(!Array.isArray(values)||values.length!==QUALITY_FEATURE_COUNT)return false;
  for(const value of values)if(!Number.isFinite(value)||value<0||value>1)return false;
  return true;
}

export function loadQualityFeatures(dir:string):Map<string,number[]>{
  try {
    const file=filename(dir),stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.size>maxBytes)return new Map();
    const cache=JSON.parse(fs.readFileSync(file,'utf8'));
    if(cache?.version!==version||!Array.isArray(cache.rows)||cache.rows.length>maxRows)return new Map();
    const data=new Map<string,number[]>();
    for(const row of cache.rows){
      if(!Array.isArray(row)||row.length!==2||!validKey(row[0])||data.has(row[0])||!validRow(row[1]))return new Map();
      data.set(row[0],row[1]);
    }
    return data;
  } catch {return new Map();}
}

export function saveQualityFeatures(dir:string,features:Map<string,number[]>):void{
  if(features.size>maxRows)throw Error('Too many maps in quality index');
  for(const [key,values] of features)if(!validKey(key)||!validRow(values))throw Error('Invalid map features');
  const bytes=Buffer.from(JSON.stringify({version,rows:[...features]}));
  if(bytes.length>maxBytes)throw Error('Quality index exceeds the size limit');
  fs.mkdirSync(dir,{recursive:true});
  writeFileAtomic(filename(dir),bytes);
}
