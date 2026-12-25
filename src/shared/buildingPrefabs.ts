import type { EditorPrefabItem } from './apiTypes';
import type { RgbaColor } from './soldatConstants';

const color=(c:RgbaColor)=>!!c&&[c.r,c.g,c.b,c.a].every(n=>Number.isInteger(n)&&n>=0&&n<=255);

export interface BuildingPrefab extends EditorPrefabItem {
  source:string;
  popularity:number;
  required:string[];
  labels:string[];
}
export interface BuildingLibrary {version:1;items:BuildingPrefab[]}
export function readBuildings(value:unknown):BuildingPrefab[]{
  const library=value as BuildingLibrary;
  if(library?.version!==1||!Array.isArray(library.items)||library.items.length>1000)return [];
  return library.items.filter(item=>item&&typeof item.id==='string'&&item.id.startsWith('building-')&&
    typeof item.source==='string'&&typeof item.name==='string'&&item.bounds&&
    [item.bounds.width,item.bounds.height,item.bounds.left,item.bounds.top,item.bounds.right,item.bounds.bottom].every(Number.isFinite)&&
    item.bounds.width>0&&item.bounds.height>0&&Array.isArray(item.required)&&item.required.every(s=>typeof s==='string')&&
    Array.isArray(item.bundle?.props)&&Array.isArray(item.bundle?.polygons)&&Array.isArray(item.labels)&&
    [item.bundle.spawns,item.bundle.colliders,item.bundle.waypoints].every(a=>Array.isArray(a)&&!a.length)&&
    item.labels.every(s=>typeof s==='string')&&item.bundle.polygons.length>0&&item.bundle.props.length>0&&
    item.labels.length===item.bundle.props.length&&item.bundle.polygons.length<=160&&item.bundle.props.length<=60&&
    item.bundle.props.every(p=>p&&typeof p.sceneryName==='string'&&!/[\\/:]/.test(p.sceneryName)&&
      [p.x,p.y,p.rotation,p.width,p.height,p.scaleX,p.scaleY,p.alpha,p.level].every(Number.isFinite)&&
      p.width>0&&p.height>0&&[0,1,2].includes(p.level)&&p.alpha>=0&&p.alpha<=255&&color(p.color))&&
    item.bundle.polygons.every(p=>p&&Array.isArray(p.vertices)&&p.vertices.length===3&&
      Number.isInteger(p.polyType)&&Number.isFinite(p.bounciness)&&
      p.vertices.every(v=>v&&[v.x,v.y,v.u,v.v].every(Number.isFinite)&&color(v.color))));
}
