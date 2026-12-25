import { useEffect, useMemo, useRef, useState } from 'react';
import type { PmsBounds, PmsMapData } from '@shared/pmsParser';
import type { Point } from '@shared/polygonGeometry';
import { SoldatWebGLRenderer } from '../../renderer/SoldatWebGLRenderer';
import { DEFAULT_RENDER_LAYERS } from '../../renderer/types';
import { t } from '../../i18n';
import { playScenery, restartScenery, useInView, useSceneryMotion } from '../../utils/sceneryMotion';

type View={left:number;top:number;width:number;height:number};

/** The world rectangle that shows the whole map in a box of this shape, centred with a small margin. */
export function fitMapView(bounds:Pick<PmsBounds,'left'|'top'|'width'|'height'>,width:number,height:number):View {
  const bw=Math.max(64,bounds.width)*1.06,bh=Math.max(64,bounds.height)*1.06;
  const scale=Math.min(width/bw,height/bh)||1;
  const w=width/scale,h=height/scale;
  return {left:bounds.left+bounds.width/2-w/2,top:bounds.top+bounds.height/2-h/2,width:w,height:h};
}

const rgb=(c:{r:number;g:number;b:number})=>`rgb(${c.r} ${c.g} ${c.b})`;
/** Without the game renderer: sky gradient and polygons in their vertex colours, nothing else. */
function drawFlat(canvas:HTMLCanvasElement,map:PmsMapData,view:View) {
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  const k=canvas.width/view.width;
  ctx.setTransform(1,0,0,1,0,0);
  const sky=ctx.createLinearGradient(0,0,0,canvas.height);
  sky.addColorStop(0,rgb(map.bgColorTop));
  sky.addColorStop(1,rgb(map.bgColorBtm));
  ctx.fillStyle=sky;
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.setTransform(k,0,0,k,-view.left*k,-view.top*k);
  ctx.lineJoin='round';
  for(const poly of map.polygons){
    const [a,b,c]=poly.vertices;
    if(!a||!b||!c)continue;
    const colour=`rgb(${Math.round((a.color.r+b.color.r+c.color.r)/3)} ${Math.round((a.color.g+b.color.g+c.color.g)/3)} ${
      Math.round((a.color.b+b.color.b+c.color.b)/3)} / ${(a.color.a+b.color.a+c.color.a)/765})`;
    ctx.fillStyle=colour;
    ctx.beginPath();
    ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.lineTo(c.x,c.y);
    ctx.closePath();
    ctx.fill();
    // A hairline in the same colour closes the seams that antialiasing leaves between triangles.
    ctx.strokeStyle=colour;
    ctx.lineWidth=.6/k;
    ctx.stroke();
  }
}

/** A small copy of what a canvas shows. Taken right after drawing, because the page empties a WebGL canvas later. */
function smallCopy(canvas:HTMLCanvasElement):string|undefined {
  const small=document.createElement('canvas');
  small.width=192;
  small.height=Math.max(1,Math.round(192*canvas.height/canvas.width));
  const ctx=small.getContext('2d');
  if(!ctx)return;
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(canvas,0,0,small.width,small.height);
  return small.toDataURL('image/jpeg',.85);
}

/** One generated map as the game draws it, fitted into its box. `onPicture` gets a small still picture of it;
 * while the textures load it is not the `finished` one. */
export function MapAiPreview({map,label,spawnpoints=map.spawnpoints,places,onPicture}:{map:PmsMapData;label:string;
  /** Where the starts and flags stand, when that is not as in the map. */
  spawnpoints?:PmsMapData['spawnpoints'];
  /** Places to look at, each in a ring. */
  places?:readonly Point[];
  onPicture?:(url:string,finished:boolean)=>void}) {
  const box=useRef<HTMLDivElement>(null);
  const gl=useRef<HTMLCanvasElement>(null);
  const flat=useRef<HTMLCanvasElement>(null);
  const renderer=useRef<SoldatWebGLRenderer|null>(null);
  const [size,setSize]=useState<{width:number;height:number;ratio:number}>();
  const [state,setState]=useState<'busy'|'ready'|'error'>('busy');
  const hand=useRef(onPicture);
  hand.current=onPicture;
  const keep=(canvas:HTMLCanvasElement)=>{
    const url=hand.current&&smallCopy(canvas);
    if(url)hand.current?.(url,state!=='busy');
  };
  useEffect(()=>{
    const node=box.current!;
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect;
      if(width<2||height<2)return;
      const ratio=Math.min(2,window.devicePixelRatio||1);
      setSize(old=>old&&Math.round(old.width)===Math.round(width)&&Math.round(old.height)===Math.round(height)&&old.ratio===ratio?old:
        {width:Math.round(width),height:Math.round(height),ratio});
    });
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const node=gl.current!;
    const lost=()=>setState('error');
    node.addEventListener('webglcontextlost',lost);
    try { renderer.current=new SoldatWebGLRenderer(node,{textureCacheBudgetMB:32}); }
    catch { setState('error'); }
    return ()=>{
      node.removeEventListener('webglcontextlost',lost);
      // Losing the context frees the GPU memory at once; a remount of the same canvas must keep it.
      renderer.current?.destroy(!node.isConnected);
      renderer.current=null;
    };
  },[]);
  useEffect(()=>{
    const r=renderer.current;
    if(!r||r.isContextLost()){setState('error');return;}
    let live=true;
    setState('busy');
    r.loadMap(map).then(ok=>{
      if(!live)return;
      if(ok)restartScenery();
      setState(ok&&!r.isContextLost()?'ready':'error');
    })
      .catch(()=>{if(live)setState('error');});
    return ()=>{live=false;};
  },[map]);
  const view=useMemo(()=>size&&fitMapView(map.fullBounds,size.width,size.height),[map,size]);
  // Canvas pixels follow the box, so the picture stays sharp when the dialog is resized.
  const pixels=size&&{width:Math.min(4096,Math.round(size.width*size.ratio)),height:Math.min(4096,Math.round(size.height*size.ratio))};
  const gifsMove=useSceneryMotion();
  const animated=useInView(gifsMove&&state==='ready',gl);
  useEffect(()=>{
    const r=renderer.current;
    if(state!=='ready'||!view||!r||r.isContextLost())return;
    const bounds={left:view.left,top:view.top,right:view.left+view.width,bottom:view.top+view.height};
    return playScenery(r,animated,time=>r.render(bounds,DEFAULT_RENDER_LAYERS,{time}));
  },[state,view,pixels?.width,pixels?.height,animated]);
  useEffect(()=>{
    const r=renderer.current;
    if(state!=='ready'||!view||!r||r.isContextLost())return;
    r.render({left:view.left,top:view.top,right:view.left+view.width,bottom:view.top+view.height},DEFAULT_RENDER_LAYERS);
    keep(gl.current!);
  },[state,view]);
  useEffect(()=>{
    if(state==='ready'||!view||!flat.current)return;
    drawFlat(flat.current,map,view);
    keep(flat.current);
  },[state,map,view,pixels?.width,pixels?.height]);
  const unit=view&&size?view.width/size.width:1;
  return <div ref={box} className="relative h-full w-full overflow-hidden bg-zinc-950">
    <canvas ref={gl} width={pixels?.width??300} height={pixels?.height??150} data-render={state}
      className={'absolute inset-0 h-full w-full '+(state==='ready'?'':'invisible')}/>
    {state!=='ready'&&<canvas ref={flat} width={pixels?.width??300} height={pixels?.height??150} className="absolute inset-0 h-full w-full"/>}
    {view&&<svg role="img" aria-label={label} viewBox={`${view.left} ${view.top} ${view.width} ${view.height}`} preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full">
      {spawnpoints.map((s,i)=>s.active&&(s.team<=6||s.team===14)&&<g key={i} transform={`translate(${s.x} ${s.y}) scale(${unit})`}
        fill={s.team===14?'#facc15':s.team===0?'#fafafa':s.team===2||s.team===6?'#60a5fa':'#fb7185'} stroke="#09090b" strokeWidth="1">
        {s.team===5||s.team===6||s.team===14?<path d="M0,0 V-16 H11 V-8 H2 V0Z"/>:<circle r="3"/>}
      </g>)}
      {places?.map(({x,y},i)=><circle key={i} data-place="" cx={x} cy={y} r={16*unit} fill="none" stroke="#fbbf24" strokeWidth={3*unit}/>)}
    </svg>}
    {state==='busy'&&<span className="absolute right-1.5 top-1.5 rounded bg-zinc-950/80 px-1.5 py-0.5 text-[10px] text-zinc-300">{t('Loading textures…')}</span>}
    {state==='error'&&<span className="absolute right-1.5 top-1.5 rounded bg-zinc-950/80 px-1.5 py-0.5 text-[10px] text-amber-300">{t('Only the shapes · the textures could not be loaded')}</span>}
  </div>;
}
