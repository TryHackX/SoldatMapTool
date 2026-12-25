import type { PmsPolygon } from '../pmsParser';
import type { MapRaster } from './raster';
import { trace, type Region } from './contours';
import { mesh, triangulate } from './mesh';
import type { TextureShift } from './textureLayout';

export interface VectoriseOptions {
  /** Polygon budget, capped at 4400. Defaults to 3600. */
  maxPolygons?:number;
  /** Texture displacement of a drawing. Without it the byte planes of the raster say it. */
  shift?:TextureShift;
  /** Few polygons, for a map that is worked on by hand. */
  byHand?:boolean;
  /** What is made of the outlines before they are filled, for a drawing that has to fit into something (redraw.ts). */
  outlines?:(regions:Region[])=>Region[];
}
export interface VectoriseReport {
  polygons:number; regions:number; tolerance:number; steiner:number;
  /** The last ones of the polygons: they lie over solid ground for its colours, and nothing collides with them. */
  shades:number;
  /** Polygons left out: slivers nobody sees and, when even the coarsest outlines are too many, whole regions. */
  dropped:number;
  /** Those of whole regions among them. Absent when everything fits. */
  unfit?:number;
  /** Regions of fewer pixels than this were joined to what surrounds them. */
  specks:number;
  /** Share of the outline length that shows the steps of the pixels, because the smooth outline
   * crossed another one there. */
  steps:number;
}

/** What the polygons are held to. `tolerance`: how far an outline may leave the drawn one at first, in
 * world units, and `coarsest` when the budget is short. `specks`: regions of fewer pixels always join
 * what surrounds them. `visible`: from which error of colour, texture or opacity (of 255) an inner point
 * is worth its polygons. */
interface Fineness { tolerance:number; coarsest:number; specks:number; visible:number }
/** A pixel is four units wide, so an outline three units from the drawn one cannot be told from it. */
const LOOSE=3;
const DRAWN:Fineness={tolerance:LOOSE,coarsest:12,specks:3,visible:10};
/** For work by hand: two pixels, so that a corner stands only where the outline really turns, and inner
 * points only where the shading would look wrong. Why these numbers: scripts/ai/README.md, "By hand". */
const BY_HAND:Fineness={tolerance:8,coarsest:20,specks:64,visible:32};
/** The largest specks given up at an outline tolerance, when the budget is short. Specks go before
 * the outlines lose more shape: a region of a few pixels costs as many polygons as a corner of
 * something large, and in a drawing it is noise. */
const specksAt=(tolerance:number)=>tolerance<LOOSE?DRAWN.specks:tolerance<4.5?16:tolerance<6.75?32:64;

export function vectorisePlanes(raster:MapRaster,options:VectoriseOptions={}):{polygons:PmsPolygon[];report:VectoriseReport}{
  const budget=Math.max(0,Math.min(4400,Math.floor(options.maxPolygons??3600)))||0;
  const fineness=options.byHand?BY_HAND:DRAWN;
  let {tolerance,specks}=fineness;
  let graph=trace(raster,specks);
  for(;;){
    const outlines=graph.simplify(tolerance,!!options.outlines),patches=(options.outlines?.(outlines.regions)??outlines.regions).map(triangulate);
    const count=patches.reduce((sum,p)=>sum+p.faces.length,0);
    if(count>.8*budget){
      if(specks<specksAt(tolerance)){
        specks=Math.min(specksAt(tolerance),specks<8?8:2*specks);
        graph=trace(raster,specks);continue;
      }
      if(tolerance<fineness.coarsest){
        tolerance=Math.min(fineness.coarsest,tolerance*1.5);continue;
      }
    }
    // When even the coarsest outlines cannot fit, preserve whole islands where possible.
    if(count>budget)patches.sort((a,b)=>b.area-a.area);
    let remaining=budget,unfit=0;
    const kept=patches.filter(p=>{
      if(p.faces.length>remaining){unfit+=p.faces.length;return false;}
      remaining-=p.faces.length;return true;
    });
    const result=mesh(kept,raster,graph.ids,budget,options.shift,fineness.visible,!options.byHand);
    return {polygons:result.polygons,report:{polygons:result.polygons.length,regions:kept.length,
      tolerance,steiner:result.steiner,shades:result.shades,dropped:outlines.dropped+unfit+result.dropped,...(unfit?{unfit}:{}),specks,steps:Math.round(outlines.steps*1000)/1000}};
  }
}
