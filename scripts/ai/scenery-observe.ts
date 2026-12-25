/** Whether a placed picture stands on the ground, hangs under a ceiling or touches nothing. */
import { computePropCorners, PROP_COORD_LIMIT, type PmsPolygon, type PmsProp } from '../../src/shared/pmsParser';
import { SOLDIER_COLLIDABLE_TYPES } from '../../src/shared/soldatConstants';

type Span = { top:number; bottom:number; upper:number; lower:number };
/** Vertical slices through the collidable triangles. Returns the nearest floor (top face of a
 * slab) or ceiling (bottom face) within `reach` of a point, with its slope and distance. */
export function supportFinder(polygons:PmsPolygon[]) {
  const cells = new Map<number,PmsPolygon[]>();
  const bin = (x:number) => Math.floor(x/72);
  const wide:PmsPolygon[] = [];
  for (const p of polygons) {
    if (!SOLDIER_COLLIDABLE_TYPES.has(p.polyType)) continue;
    const [a,b,c] = p.vertices;
    const lo = bin(Math.min(a.x,b.x,c.x)), hi = bin(Math.max(a.x,b.x,c.x));
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi-lo > 48) { wide.push(p); continue; }
    for (let k=lo; k<=hi; k++) {
      let cell = cells.get(k);
      if (!cell) { cell = []; cells.set(k,cell); }
      cell.push(p);
    }
  }
  const spans:Span[] = [];
  function intersect(p:PmsPolygon, x:number) {
    let top = Infinity, bottom = -Infinity, upper = 0, lower = 0;
    for (let k=0; k<3; k++) {
      const a = p.vertices[k], b = p.vertices[(k+1)%3];
      if ((a.x<=x)===(b.x<=x)) continue;
      const slope = (b.y-a.y)/(b.x-a.x);
      const y = a.y + slope*(x-a.x);
      if (y < top) { top = y; upper = slope; }
      if (y > bottom) { bottom = y; lower = slope; }
    }
    if (bottom>top) spans.push({top,bottom,upper,lower});
  }
  return (x:number, y:number, ceiling:boolean, reach:number) => {
    spans.length = 0;
    const cell = cells.get(bin(x));
    if (cell) for (const p of cell) intersect(p,x);
    for (const p of wide) intersect(p,x);
    if (!spans.length) return;
    spans.sort((a,b)=>a.top-b.top);
    let slab = {...spans[0]}, found:{slope:number;gap:number}|undefined;
    for (let k=1; k<=spans.length; k++) {
      const next = spans[k];
      if (next && next.top <= slab.bottom+.001) {
        if (next.bottom>slab.bottom) { slab.bottom=next.bottom; slab.lower=next.lower; }
        continue;
      }
      const gap = Math.abs(y-(ceiling ? slab.bottom : slab.top));
      const steep = ceiling ? slab.lower : slab.upper;
      if (gap<=reach && (ceiling ? y>=slab.top : y<=slab.bottom) && Math.abs(steep)<=1.2) {
        reach = gap;
        found = {slope:Math.atan(steep),gap};
      }
      if (next) slab = {...next};
    }
    return found;
  };
}

/** 0 stands on a floor, 1 hangs under a ceiling, 2 touches nothing. */
export function propSupport(p:PmsProp, find:ReturnType<typeof supportFinder>):0|1|2 {
  const w = p.width||64, h = p.height||64, sx = w*p.scaleX, sy = h*p.scaleY, height = Math.abs(sy);
  if (!Number.isFinite(sx+sy+p.rotation+p.x+p.y) || Math.min(Math.abs(sx),height)<1 || Math.max(Math.abs(sx),height)>4000 || p.alpha<12) return 2;
  const c = computePropCorners(p.x,p.y,w,h,p.scaleX,p.scaleY,p.rotation);
  const at = (v:number) => ({x:c[0]+.5*(c[2]-c[0])+v*(c[6]-c[0]), y:c[1]+.5*(c[3]-c[1])+v*(c[7]-c[1])});
  const centre = at(.5), ends = [at(0),at(1)].sort((a,b)=>a.y-b.y);
  if (!(Math.abs(centre.x)<PROP_COORD_LIMIT && Math.abs(centre.y)<PROP_COORD_LIMIT)) return 2;
  const [high,low] = ends, reach = Math.min(32,8+height*.18);
  const floor = find(low.x,low.y,false,reach), roof = find(high.x,high.y,true,reach);
  return floor && (!roof || floor.gap<=roof.gap+2) ? 0 : roof ? 1 : 2;
}
