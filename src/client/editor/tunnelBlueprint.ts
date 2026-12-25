import { computeMapBounds, prepareMapForSave, rebuildPolygonGeometry } from '@shared/pmsCompiler';
import { checkSoldatMapLimits, mapLimitCounts, SOLDAT_MAP_LIMITS, type PmsMapData } from '@shared/pmsParser';
import { createTunnelMap, type TunnelSettings, type generateClimbTunnel } from '@shared/climbTunnel';
import { simplifyPolylineRdp, type Point } from '@shared/polygonGeometry';

export type TunnelDraft = ReturnType<typeof generateClimbTunnel>;
export type TunnelMethod = 'draw' | 'auto';

export function tunnelKnots(points: readonly Point[]) {
  // Keep endpoints and bends, independently of zoom and the pointer's reporting frequency.
  return simplifyPolylineRdp(points, 5).map(p => ({x:Math.round(p.x), y:Math.round(p.y)}));
}

/** Keep a gesture separate from the committed sketch until a deliberate drag finishes. */
export class TunnelStroke {
  readonly points: Point[];
  private dragged = false;
  constructor(previous: readonly Point[], private anchor: number, start: Point, private client: Point,
    private edit?: 'insert' | 'remove') {
    this.points = anchor >= 0 ? [...previous] : [start];
  }

  /** A missed modifier click must never start a replacement stroke. */
  static begin(previous: readonly Point[], start: Point, client: Point, radius: number,
    keys: { altKey: boolean; shiftKey: boolean }): TunnelStroke | null {
    let anchor = -1, best = radius;
    for (const [i, p] of previous.entries()) {
      const d = Math.hypot(p.x - start.x, p.y - start.y);
      if (d <= best) { anchor = i; best = d; }
    }
    if (keys.altKey) {
      if (anchor <= 0 || anchor >= previous.length - 1) return null;
      return new TunnelStroke(previous, anchor, start, client, 'remove');
    }
    if (keys.shiftKey && anchor === -1) {
      if (previous.length >= 24000) return null;
      for (let i = 1; i < previous.length; i++) {
        const a = previous[i - 1], b = previous[i], dx = b.x - a.x, dy = b.y - a.y;
        const t = ((start.x - a.x) * dx + (start.y - a.y) * dy) / (dx * dx + dy * dy || 1);
        if (t <= 0 || t >= 1) continue;
        const d = Math.hypot(a.x + dx * t - start.x, a.y + dy * t - start.y);
        if (d <= best) { anchor = i; best = d; }
      }
      if (anchor === -1) return null;
      const stroke = new TunnelStroke(previous, anchor, start, client, 'insert');
      stroke.points.splice(anchor, 0, start);
      return stroke;
    }
    return new TunnelStroke(previous, anchor, start, client);
  }

  sample(world: Point, client: Point, spacing: number, final = false): boolean {
    if (!this.dragged && Math.hypot(client.x - this.client.x, client.y - this.client.y) < 4) return false;
    this.dragged = true;
    if (this.edit === 'remove') return false;
    if (this.anchor >= 0) {
      this.points[this.anchor] = world;
      return true;
    }
    const last = this.points[this.points.length - 1];
    const distance = Math.hypot(world.x - last.x, world.y - last.y);
    if (distance === 0 || (!final && (distance < spacing || this.points.length >= 10000))) return false;
    this.points.push(world);
    return true;
  }

  finish(cancelled: boolean): Point[] | null {
    if (cancelled || this.points.length < 2) return null;
    if (this.edit === 'remove') return this.dragged ? null : this.points.filter((_, i) => i !== this.anchor);
    if (!this.dragged && this.edit !== 'insert') return null;
    if (this.anchor < 0) {
      const knots = tunnelKnots(this.points);
      return knots.some(p => p.x !== knots[0].x || p.y !== knots[0].y) ? knots : null;
    }
    // A single-knot edit must preserve the other knots, including those near a straight line.
    const p = this.points[this.anchor];
    this.points[this.anchor] = { x: Math.round(p.x), y: Math.round(p.y) };
    return this.points;
  }
}

/** The example route: rolling hills. */
export function sketchExample(center:Point, width:number): Point[] {
  const points:Point[]=[];
  for(let i=0;i<=110;i++) {
    const u=i/110;
    points.push({x:center.x+(u-0.5)*width*14,
      y:center.y+width*(0.92*Math.sin(u*Math.PI*4)+0.34*Math.sin(u*Math.PI*6))});
  }
  return tunnelKnots(points);
}

/** How far a draft has to move so that its middle comes to `center`. Whole units keep the shapes exact. */
export function draftOffset(draft:TunnelDraft, center:Point):Point {
  const xs=draft.centerline.map(p=>p.x), ys=draft.centerline.map(p=>p.y);
  return {x:Math.round(center.x-(Math.min(...xs)+Math.max(...xs))/2), y:Math.round(center.y-(Math.min(...ys)+Math.max(...ys))/2)};
}

export function moveDraft(draft:TunnelDraft, by:Point):TunnelDraft {
  const move=<T extends Point>(p:T):T=>({...p,x:p.x+by.x,y:p.y+by.y});
  return {...draft,
    polygons:draft.polygons.map(p=>rebuildPolygonGeometry({...p,vertices:[move(p.vertices[0]),move(p.vertices[1]),move(p.vertices[2])]})),
    centerline:draft.centerline.map(move), footholds:draft.footholds.map(move), spawnpoints:draft.spawnpoints.map(move),
    stations:draft.stations.map(({center,left,right})=>({center:move(center),left:move(left),right:move(right)})),
  };
}

export function appendTunnel(map:PmsMapData, draft:TunnelDraft, settings:TunnelSettings, markers:boolean):PmsMapData | null {
  if (!draft.validation.ok || map.polygons.length+draft.polygons.length>SOLDAT_MAP_LIMITS.maxPolys) return null;
  if (markers && map.spawnpoints.length+draft.spawnpoints.length>SOLDAT_MAP_LIMITS.maxSpawnpoints) return null;
  const spawnpoints = markers ? [...map.spawnpoints,...draft.spawnpoints.map((s,i)=>({...s,index:map.spawnpoints.length+i}))] : map.spawnpoints;
  const empty = !map.polygons.length && !map.props.length && !map.spawnpoints.length &&
    !map.colliders.length && !map.waypoints.length && !map.scenery.length;
  const next={...map, polygons:[...map.polygons,...draft.polygons], spawnpoints,
    ...(empty ? {bgColorTop:draft.background.top,bgColorBtm:draft.background.bottom,startJet:0,startJetGame:0,randomId:settings.seed>>>0 & 0x7fffffff} : {})};
  return {...next,...computeMapBounds(next)};
}

/** Test the draft endpoints on the same terrain and with the same fuel as the inserted tunnel. */
export function createDraftTrialMap(draft: TunnelDraft, settings: TunnelSettings, context?: PmsMapData, markers?: boolean) {
  if (!context) return createTunnelMap(draft, settings, { title: 'Tunnel trial', texture: 'default.bmp' });
  const merged = appendTunnel(context, draft, settings, markers ?? !context.spawnpoints.length);
  if (!merged || checkSoldatMapLimits(mapLimitCounts(merged)).length) return null;
  return prepareMapForSave({ ...merged, spawnpoints: draft.spawnpoints }, { geometryDirty: true });
}
