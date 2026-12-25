import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, Minus, Plus } from 'lucide-react';
import type { PmsMapData } from '@shared/pmsParser';
import type { Point } from '@shared/polygonGeometry';
import { loadSoldatObjectSprites, type ObjectSpritesBundle } from '../renderer/assetLoader';
import type { ChangeMarks } from '../renderer/changeMarks';
import { renderMapOverlays } from '../renderer/OverlayRenderer';
import { SoldatWebGLRenderer } from '../renderer/SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS, STAGE_OVERLAYS, type OverlayLayers } from '../renderer/types';
import { locale, t } from '../i18n';
import { fitToScreen } from '../utils/fitToScreen';
import { useDrawnOutlineColor } from '../utils/outlineColor';
import { playScenery, restartScenery, useInView, useSceneryMotion } from '../utils/sceneryMotion';
import {
  around, cameraOn, fitStage, STAGE_WIDTH as width, stageCamera, visibleWorld, WHOLE_STAGE, zoomStageAt, type StageBox, type StageCamera,
} from '../utils/stageCamera';
import { BareTerrain } from './BareTerrain';
import { TerrainLegend } from './TerrainLegend';

/** How long the picture of the map before may stand for the next one, in ms; then its plain shapes are shown */
const HOLD=250;
/** How close a stage may zoom */
export const MAX_STAGE_ZOOM=32;

/** Zoom out, whole map and zoom in: for one stage, or for two stages that move as one */
export function StageControls({camera,onCamera}:{
  camera:StageCamera;onCamera:(change:(camera:StageCamera)=>StageCamera)=>void;
}) {
  const zoom=camera.zoom;
  return <div className="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-zinc-950/85 px-1 text-[11px] text-white">
    <button type="button" className="p-1 disabled:opacity-40" aria-label={t('Zoom out')} disabled={zoom<=1} onClick={()=>onCamera(c=>zoomStageAt(c,.5,.5,.5,MAX_STAGE_ZOOM))}><Minus size={13}/></button>
    <button type="button" className="flex items-center gap-1 py-1" title={t('Fit map')} onClick={()=>onCamera(()=>WHOLE_STAGE)}><Crosshair size={12}/>{zoom.toLocaleString(locale,{maximumFractionDigits:zoom<10?1:0})}×</button>
    <button type="button" className="p-1 disabled:opacity-40" aria-label={t('Zoom in')} disabled={zoom>=MAX_STAGE_ZOOM} onClick={()=>onCamera(c=>zoomStageAt(c,.5,.5,2,MAX_STAGE_ZOOM))}><Plus size={13}/></button>
  </div>;
}

/** A map in a box as large as its place. The game renderer and the layers over it have the same camera. */
export function MapStage({map,frame,geometryOnly=false,overlays=STAGE_OVERLAYS,changes,places,flipped=false,
  camera,onCamera,onStage,onShown,controls=true}:{
  map:PmsMapData;
  frame?:PmsMapData['fullBounds'];
  geometryOnly?:boolean;
  /**
   * The layers of the main preview, drawn by its own code, so they look the same here at any zoom. Only the
   * wireframe is told to leave out faces that are just for show.
   */
  overlays?:OverlayLayers;
  /** What differs from the map it is compared with: marked, and the rest of the picture is dimmed */
  changes?:ChangeMarks;
  /** Places to look at, each in a ring */
  places?:readonly Point[];
  /** The caller turns the picture of this stage over left to right; the markers keep their place and still read normally */
  flipped?:boolean;
  /** Given together, the caller keeps the camera and can move two stages as one. `onCamera` receives the change to make. */
  camera?:StageCamera;onCamera?:(change:(camera:StageCamera)=>StageCamera)=>void;
  /** Tells the caller which stage the camera is for: before the first paint, after every change of its size, and nothing once it is gone */
  onStage?:(stage?:StageBox)=>void;
  /** Given, the picture of the map before stays until this one is drawn, at most for HOLD ms. Tells the caller which map is in the picture. */
  onShown?:(map:PmsMapData)=>void;
  /** False when the caller draws the zoom buttons and the legend itself, over two stages laid on each other */
  controls?:boolean;
}) {
  const renderer=useRef<SoldatWebGLRenderer|null>(null);
  const canvas=useRef<HTMLCanvasElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  // The size on the screen, known before the first paint: a stage never shows up in another shape first
  const [box,setBox]=useState({w:0,h:0});
  useLayoutEffect(()=>{
    const node=scroll.current;
    if(!node)return;
    const measure=({width:w,height:h}:DOMRectReadOnly)=>{if(w&&h)setBox(old=>old.w===w&&old.h===h?old:{w,h});};
    measure(node.getBoundingClientRect());
    const observer=new ResizeObserver(([{contentRect}])=>measure(contentRect));
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);
  // Editor-like camera: the wheel zooms at the cursor and a drag pans. u and v are the visible window's
  // top-left corner as a fraction of the whole stage; the canvas renders exactly that window.
  const pan=useRef<{id:number;x:number;y:number;u:number;v:number;moved:boolean} | undefined>(undefined);
  const [own,setOwn]=useState(WHOLE_STAGE);
  const [dragging,setDragging]=useState(false);
  const [loaded,setLoaded]=useState<'busy'|'ready'|'error'>('busy');
  const [shown,setShown]=useState(map);
  // A lost context never comes back to its canvas: the next map gets a new canvas, once
  const [card,setCard]=useState(0);
  const renewed=useRef<PmsMapData | undefined>(undefined);
  const held=!!onShown&&!geometryOnly&&shown!==map;
  useEffect(()=>{if(!held)onShown?.(map);},[held,map,onShown]);
  const bounds=map.fullBounds, view=frame??bounds;
  const height=box.w?Math.max(80,Math.round(width*box.h/box.w)):500;
  const {left,top,width:w,height:h}=fitStage(view,height);
  const stage=useMemo<StageBox|undefined>(()=>box.w?{left,top,width:w,height:h,pixels:box.w/w,maxZoom:MAX_STAGE_ZOOM,content:around(view,bounds)}:undefined,
    [left,top,w,h,box.w,view,bounds]);
  useLayoutEffect(()=>{
    if(!onStage||!stage)return;
    onStage(stage);
    return ()=>onStage(undefined);
  },[onStage,stage]);
  // The stage finds the place of its own camera again when its size changes, as with full screen. A caller that keeps
  // the camera does it itself, for all its stages at once.
  const cam=useMemo(()=>camera&&onCamera?camera:cameraOn(own,stage),[camera,onCamera,own,stage]);
  const moveOwn=useCallback((change:(camera:StageCamera)=>StageCamera)=>setOwn(old=>({...change(cameraOn(old,stage)),on:stage})),[stage]);
  const setCam=camera&&onCamera?onCamera:moveOwn;
  const zoom=cam.zoom;
  // The part of the world in the picture
  const visible=useMemo(()=>visibleWorld({left,top,width:w,height:h},cam),[cam,left,top,w,h]);
  const latest=useRef({visible,box});
  useLayoutEffect(()=>{latest.current={visible,box};},[visible,box]);
  useEffect(()=>{
    if(geometryOnly)return;
    const node=canvas.current!;
    const lost=()=>setLoaded('error');
    node.addEventListener('webglcontextlost',lost);
    try { renderer.current=new SoldatWebGLRenderer(node,{textureCacheBudgetMB:48}); }
    catch { setLoaded('error'); }
    return ()=>{
      node.removeEventListener('webglcontextlost',lost);
      renderer.current?.destroy(!node.isConnected);
      renderer.current=null;
    };
  },[geometryOnly,card]);
  useEffect(()=>{
    if(geometryOnly){setLoaded('busy');setShown(map);return;}
    const r=renderer.current;
    if(r?.isContextLost()&&shown!==map&&renewed.current!==map){renewed.current=map;setCard(n=>n+1);return;}
    if(!r||r.isContextLost()){setLoaded('error');setShown(map);return;}
    let active=true;
    setLoaded('busy');
    const wait=window.setTimeout(()=>setShown(map),HOLD);
    r.loadMap(map).then(ok=>{
      if(!active)return;
      setShown(map);
      if(r.isContextLost()){setLoaded('error');return;}
      // The canvas shows from now on, so it must hold the part in the picture, not the whole map
      if(ok){
        restartScenery();
        if(latest.current.box.w)fitToScreen(canvas.current!,latest.current.box);
        r.render(latest.current.visible,DEFAULT_RENDER_LAYERS);
      }
      setLoaded(ok?'ready':'error');
    }).catch(()=>{if(active){setShown(map);setLoaded('error');}});
    return ()=>{active=false;window.clearTimeout(wait);};
    // Not for another frame or size: the effect below draws the map again for those, without loading it
  },[map,geometryOnly,card]);
  // With a frame the map may be one that is being edited, unless the caller steps from map to map
  const resetMap=frame&&!onShown?null:map;
  // Another map or frame starts from the whole view. A camera kept by the caller is the caller's to reset.
  useEffect(()=>{
    setOwn(WHOLE_STAGE);
  },[resetMap,view.left,view.top,view.width,view.height,bounds.left,bounds.width,bounds.top,bounds.height]);
  // Keep the stage point under (fx, fy), given as fractions of the viewport, in place while zooming.
  const zoomAt=(fx:number,fy:number,factor:number)=>setCam(c=>zoomStageAt(c,fx,fy,factor,MAX_STAGE_ZOOM));
  useEffect(()=>{
    const node=scroll.current;
    if(!node)return;
    // Not a React handler: React wheel listeners are passive and cannot stop the page from scrolling.
    const wheel=(e:WheelEvent)=>{
      e.preventDefault();
      const rect=node.getBoundingClientRect();
      const unit=e.deltaMode===1?33:e.deltaMode===2?rect.height:1;
      zoomAt((e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height,Math.exp(-e.deltaY*unit*0.0015));
    };
    node.addEventListener('wheel',wheel,{passive:false});
    return ()=>node.removeEventListener('wheel',wheel);
  },[setCam]);
  const gifsMove=useSceneryMotion();
  const animated=useInView(gifsMove&&loaded==='ready'&&!geometryOnly,canvas);
  useEffect(()=>{
    const r=renderer.current;
    if(loaded!=='ready'||geometryOnly||!box.w||!r||r.isContextLost())return;
    return playScenery(r,animated,time=>{
      fitToScreen(canvas.current!,box);
      r.render(visible,DEFAULT_RENDER_LAYERS,{time});
    });
  },[loaded,geometryOnly,visible,box,animated]);
  // The layers are drawn in screen pixels over the visible window, so lines and markers keep their size at any zoom.
  const markers=useRef<HTMLCanvasElement>(null);
  const [sprites,setSprites]=useState<ObjectSpritesBundle|null>(null);
  const outlineColor=useDrawnOutlineColor();
  useEffect(()=>{
    let active=true;
    // The game's own pictures of the flags and kits. Without them the markers are plain shapes with short names.
    loadSoldatObjectSprites().then(bundle=>{if(active)setSprites(bundle);}).catch(()=>{});
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{
    const node=markers.current;
    if(!node||!box.w||held)return;
    // In the same frame as the picture under them
    const frameId=requestAnimationFrame(()=>{
      fitToScreen(node,box);
      const ctx=node.getContext('2d');
      if(!ctx)return;
      ctx.setTransform(node.width/box.w,0,0,node.height/box.h,0,0);
      renderMapOverlays(ctx,box.w,box.h,map,{
        bounds:visible,
        layers:{...DEFAULT_RENDER_LAYERS,...overlays},
        sprites,mirrorX:flipped,solidMesh:true,outlineColor,changes,
      });
      ctx.strokeStyle='#fbbf24';
      ctx.lineWidth=3;
      for(const {x,y} of places??[]){
        const across=(x-visible.left)/(visible.right-visible.left);
        ctx.beginPath();
        ctx.arc((flipped?1-across:across)*box.w,(y-visible.top)/(visible.bottom-visible.top)*box.h,22,0,2*Math.PI);
        ctx.stroke();
      }
    });
    return ()=>cancelAnimationFrame(frameId);
  },[box,map,visible,overlays,sprites,flipped,outlineColor,changes,places,held]);
  return <div className="relative h-full overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950">
    <div ref={scroll} className={'relative h-full overflow-hidden '+(zoom>1?'touch-none '+(dragging?'cursor-grabbing':'cursor-grab'):'')}
      onPointerDown={e=>{
        if(zoom===1||e.button!==0)return;
        pan.current={id:e.pointerId,x:e.clientX,y:e.clientY,u:cam.u,v:cam.v,moved:false};
      }}
      onPointerMove={e=>{
        const p=pan.current;
        if(!p||p.id!==e.pointerId)return;
        const dx=e.clientX-p.x, dy=e.clientY-p.y;
        if(!p.moved){
          if(Math.hypot(dx,dy)<4)return;
          p.moved=true;e.currentTarget.setPointerCapture(e.pointerId);setDragging(true);
        }
        const rect=e.currentTarget.getBoundingClientRect();
        setCam(c=>stageCamera(c.zoom,p.u-dx/(rect.width*c.zoom),p.v-dy/(rect.height*c.zoom)));
      }}
      onPointerUp={()=>{pan.current=undefined;setDragging(false);}}
      onLostPointerCapture={()=>{pan.current=undefined;setDragging(false);}}>
      {!geometryOnly && <canvas key={card} ref={canvas} role="img" aria-label={t('Map with textures and scenery')} data-render={loaded}
        className={'absolute inset-0 h-full w-full '+(loaded==='ready'||held?'':'invisible')}/>}
      {(loaded!=='ready'&&!held||geometryOnly) && <BareTerrain map={map} view={visible} box={box}/>}
      {/* Turned back inside a picture the caller turned over, and drawn with the places turned over instead */}
      <canvas ref={markers} data-markers="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full"
        style={flipped?{transform:'scaleX(-1)'}:undefined}/>
    </div>
    {overlays.showPolyTypes && controls && <TerrainLegend polygons={map.polygons}/>}
    {controls && <StageControls camera={cam} onCamera={setCam}/>}
    {loaded==='error' && <span className="absolute left-2 top-1 rounded bg-zinc-950/80 p-1 text-amber-300">{t('Only the shapes · the textures could not be loaded')}</span>}
  </div>;
}
