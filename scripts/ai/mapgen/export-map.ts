/** One library map as a training record: compressed planes plus its lists of objects. */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parsePmsFull } from '../../../src/shared/pmsParser';
import { mapObjects, rasterFrame, textureScales, type MapObjects } from '../../../src/shared/mapgen/raster';
import { dropShades, opacityOf, type Opacity } from '../../../src/server/mapAiExample';
import { datasetPlanes } from '../../../src/shared/mapgen/datasetPlanes';
import { propSupport, supportFinder } from '../scenery-observe';
import { artworkStem } from '../../../src/server/sceneryLabels';
import { groundField, sideOf, type GroundField } from '../../../src/shared/mapgen/surface';
import { pictureKey, propPose, WHOLE_PICTURE, type PictureShape, type PropPose } from '../../../src/shared/mapgen/propPose';

export interface ExportJob {
  path:string; key:string; name:string; crc32:number; fileSize:number;
  mode:string; stars:number; weight:number; family:number; holdout:boolean;
  /** Families with one number are on one side of the split (climbCollections.ts: groupFamilies). */
  kin:number;
  /** Made of a drawing of the Map AI whose ground somebody changed much (correctedDrawings.ts). */
  corrected?:true;
}
/** How a prop sits against the ground, measured on the map's own raster with the opaque part of its
 * picture (propPose.ts, surface.ts). The objects network learns from these, not from the corner
 * the file stores. */
export interface PropMeasure {
  /** Base of the visible part: x, y, distance to the outline of the ground (negative inside it)
   * and the direction in which the nearest outline faces, in radians, or null when none is near. */
  b:[number,number,number,number|null];
  /** The same for the head of the visible part. */
  h:[number,number,number,number|null];
  /** Centre of the visible part: x, y, distance to the outline. */
  c:[number,number,number];
  /** Direction from base to head, radians. */
  u:number;
  /** The collider that belongs to this prop, when one lies on it: its centre measured from the
   * centre of the visible part along the picture's own axes, in shares of the visible width and
   * height, and its radius as a share of the smaller of the two. */
  k?:[number,number,number];
}
/** The opaque part of scenery pictures and how opaque they are, by `pictureKey` (propPose.ts: pictureBoxes). */
export type Boxes=Record<string,PictureShape>;
/** As far from the outline of the ground the nearest outline is still looked up, in world units. */
const MEASURED=64;
/** A collider belongs to the prop whose visible part it lies on: no further from its centre than
 * this many half diagonals. In 500 library maps 97 % of all colliders lie within one. */
const COLLIDER_REACH=1.5;

/** Without the collider, which is found among all props of the map. */
export function measureProp(pose:PropPose,field:GroundField):Omit<PropMeasure,'k'> {
  const tenth=(v:number)=>Math.round(Math.max(-9999,Math.min(9999,v))*10)/10;
  const measured=(at:[number,number]):[number,number,number,number|null]=>{
    const d=field.distance(at[0],at[1]),near=Math.abs(d)<=MEASURED?field.nearest(at[0],at[1]):undefined;
    return [tenth(at[0]),tenth(at[1]),tenth(d),near?Math.round(Math.atan2(near.ny,near.nx)*100)/100:null];
  };
  const c=measured(pose.centre);
  return {b:measured(pose.base),h:measured(pose.head),c:[c[0],c[1],c[2]],u:Math.round(pose.up*100)/100};
}
/** The class of a prop as the objects network learns it: the rule of `classify` in objects.py. */
export function classifyProp({b,h,c,u}:Omit<PropMeasure,'k'>):number {
  const length=Math.hypot(h[0]-b[0],h[1]-b[1]),out=10+Math.min(14,.1*length),inn=14+Math.min(18,.15*length);
  const holds=(end:PropMeasure['b'],grow:number)=>end[3]!==null&&-inn<=end[2]&&end[2]<=out&&
    Math.cos(grow-end[3])>=.5;
  const head=holds(h,u+Math.PI);
  if(holds(b,u)&&(!head||Math.abs(b[2])<=Math.abs(h[2])+2))return {floor:0,wall:3,ceiling:4}[sideOf(Math.sin(b[3]!))];
  const side=head?sideOf(Math.sin(h[3]!)):'floor';
  if(side!=='floor')return side==='ceiling'?1:5;
  return c[2]<0?6:c[2]<48?7:2;
}

export interface MapRecord extends Omit<ExportJob,'path'>,Omit<MapObjects,'props'|'globals'> {
  /** `uvOffsetX`, `uvOffsetY`: where the plain mapping of most of the map starts (datasetPlanes.ts). */
  globals:MapObjects['globals']&{uvOffsetX:number;uvOffsetY:number};
  /** `support`: 0 stands on a floor, 1 hangs under a ceiling, 2 touches nothing. */
  props:(MapObjects['props'][number]&{support:number}&PropMeasure)[];
  left:number; top:number; width:number; height:number;
  polygons:number;
  /** Where the compressed planes are: shard file, byte offset and length. */
  shard:number; offset:number; length:number;
}
export type ExportResult={record:Omit<MapRecord,'shard'|'offset'|'length'>;blob:Buffer}|{skipped:string};

/** `barred`: scenery pictures that stay out of generated maps, by `artworkStem`. Their
 * props are not listed, so the objects network never learns to place them. */
export function exportMap(job:ExportJob,opacity:Opacity={},barred:ReadonlySet<string>=new Set(),boxes:Boxes={}):ExportResult {
  let bytes:Buffer;
  try { bytes=fs.readFileSync(job.path); } catch { return {skipped:'unreadable file'}; }
  if(bytes.length!==job.fileSize)return {skipped:'file changed since the scan'};
  let map;
  try { map=parsePmsFull(bytes); } catch { return {skipped:'unreadable PMS'}; }
  if(map.crc32!==job.crc32||map.parseWarnings.length)return {skipped:'PMS warnings or stale index'};
  const frame=rasterFrame(map.polyBounds);
  if(!frame)return {skipped:'too large or empty'};
  const scales=textureScales(map);
  const made=datasetPlanes(map,frame,opacityOf(opacity),scales);
  if(!made)return {skipped:'too large or empty'};
  const {planes,uvOffset}=made;
  if(job.corrected)dropShades(planes,frame.width*frame.height);
  const {path:_path,...rest}=job;
  void _path;
  const objects=mapObjects(map,scales);
  const find=supportFinder(map.polygons);
  const field=groundField(planes.subarray(0,frame.width*frame.height),frame);
  const poses=new Map(objects.props.map(p=>[p.index,propPose(map.props[p.index],boxes[pictureKey(p.file)]??WHOLE_PICTURE)]));
  const props=objects.props.filter(p=>!barred.has(artworkStem(p.file))).map((p):MapRecord['props'][number]=>
    ({...p,support:propSupport(map.props[p.index],find),...measureProp(poses.get(p.index)!,field)}));
  const listed=new Map(props.map(p=>[p.index,p]));
  // A collider stops bullets where a picture shows something solid: it goes with the prop it lies on, and stays out
  // with a barred one.
  for(const [x,y,radius] of objects.colliders){
    let owner:number|undefined,nearest=COLLIDER_REACH;
    for(const [index,pose] of poses){
      const far=Math.hypot(x-pose.centre[0],y-pose.centre[1])/Math.max(8,Math.hypot(pose.length,pose.breadth)/2);
      if(far<nearest){nearest=far;owner=index;}
    }
    const best=listed.get(owner!);
    if(!best)continue;
    const pose=poses.get(best.index)!,dx=x-pose.centre[0],dy=y-pose.centre[1];
    const share=(v:number)=>Math.round(v*100)/100;
    const own:[number,number,number]=[share((dx*pose.right[0]+dy*pose.right[1])/Math.max(1,pose.breadth)),
      share((dx*pose.down[0]+dy*pose.down[1])/Math.max(1,pose.length)),share(radius/Math.max(4,Math.min(pose.breadth,pose.length)))];
    // One collider per prop: the one nearest to its middle.
    if(!best.k||Math.hypot(own[0],own[1])<Math.hypot(best.k[0],best.k[1]))best.k=own;
  }
  return {
    record:{...rest,left:frame.left,top:frame.top,width:frame.width,height:frame.height,polygons:map.polygons.length,
      ...objects,globals:{...objects.globals,uvOffsetX:Math.round(uvOffset[0]*1e4)/1e4,uvOffsetY:Math.round(uvOffset[1]*1e4)/1e4},props},
    // Level 1 is three times faster than the default and the planes are mostly flat.
    blob:zlib.deflateSync(planes,{level:1}),
  };
}
