import { benchMap, p95 } from './bench-map';
import { EditorSpatialIndex } from '../src/client/editor/spatialIndex';
import { computeSelectionSummary,emptySelection } from '../src/client/editor/EditorDocument';
import { renderEditorOverlay, type EditorOverlayRenderState } from '../src/client/editor/EditorOverlayPainter';
import { SoldatWebGLRenderer } from '../src/client/renderer/SoldatWebGLRenderer';
import { outlineFollower } from '../src/client/renderer/terrainOutline';
import { renderMapOverlays } from '../src/client/renderer/OverlayRenderer';
import { DEFAULT_RENDER_LAYERS as layers } from '../src/client/renderer/types';
import type { PmsMapData } from '../src/shared/pmsParser';

const output=document.querySelector<HTMLPreElement>('#results')!;
const button=document.querySelector<HTMLButtonElement>('#run')!;
const canvas=document.querySelector<HTMLCanvasElement>('#world')!;
const ctx=document.querySelector<HTMLCanvasElement>('#overlay')!.getContext('2d')!;
/** What a frame does: the view moves, one polygon is dragged (also with its outline shown), the brush
 * shows every corner, or everything is selected */
const WORK:Record<string,{drag?:boolean;outline?:boolean;brush?:boolean;everything?:boolean}>={
  view:{}, drag:{drag:true}, 'drag with outline':{drag:true,outline:true}, brush:{brush:true}, 'everything selected':{everything:true},
};
function moved(map:PmsMapData,index:number):PmsMapData {
  const polygons=map.polygons.slice(),{raw:_raw,...poly}=polygons[index];
  polygons[index]={...poly,vertices:poly.vertices.map(v=>({...v,x:v.x+0.1})) as typeof poly.vertices};
  return {...map,polygons};
}
async function measure() {
  const renderer=new SoldatWebGLRenderer(canvas);
  try {
    for(const size of [500,2500,5000]) for(const [name,work] of Object.entries(WORK)) {
      let map=benchMap(size);
      const middle=Math.floor(size/2),follow=outlineFollower();
      if(!await renderer.loadMap(map)) throw new Error('WebGL context lost');
      const selection={...emptySelection(),polygons:work.everything?map.polygons.map((_,i)=>i):[middle]};
      const state:EditorOverlayRenderState={activeTool:work.brush?'color_brush':'select',selection,selectionSummary:computeSelectionSummary(map,selection),
        gridSize:16,showEditorGrid:true,cursorWorld:null,snapIndicator:null,smartGuides:[],marqueeBox:null,lassoPoints:null,
        laserPoints:null,laserPreview:[],draftPoints:[],brushRadius:work.brush?48:null,axis:null,bothHalves:false,validationFocus:null,ghostBounds:null,blueprint:null,playtest:null};
      let index=new EditorSpatialIndex(map);
      const paint:number[]=[],compute:number[]=[],intervals:number[]=[];
      let prior=0;
      for(let i=0;i<72;i++) {
        const stamp=await new Promise<number>(resolve=>requestAnimationFrame(resolve));
        const x=400+150*Math.sin(i/9),y=200+50*Math.cos(i/9),start=performance.now();
        if(work.drag) {
          map=moved(map,middle);
          index=new EditorSpatialIndex(map);
          if(!renderer.updateMapFast(map)) throw new Error('The map was not updated in place');
        }
        index.queryPolygonCandidates(x-4,y-4,x+4,y+4);
        const bounds={left:x-480,right:x+480,top:y-270,bottom:y+270};
        state.cursorWorld={x,y};
        const computed=performance.now();
        renderer.render(bounds,layers);
        ctx.clearRect(0,0,960,540);
        renderMapOverlays(ctx,960,540,map,{bounds,layers:{...layers,showOutline:!!work.outline},sprites:null,outlinePolygons:follow(map.polygons).polygons});
        renderEditorOverlay(ctx,960,540,map,bounds,state);
        if(i>=12) {compute.push(computed-start);paint.push(performance.now()-computed);intervals.push(stamp-prior);}
        prior=stamp;
      }
      output.textContent+=JSON.stringify({polygons:size,work:name,frames:intervals.length,frameP95ms:+p95(intervals).toFixed(2),
        updateP95ms:+p95(compute).toFixed(2),drawSubmissionP95ms:+p95(paint).toFixed(2)})+'\n';
    }
  } finally {renderer.destroy();}
}
button.onclick=async()=>{
  button.disabled=true;output.textContent='';
  try {await measure();output.textContent+='Complete';} catch(e) {output.textContent+=String(e);}
  finally {button.disabled=false;}
};
