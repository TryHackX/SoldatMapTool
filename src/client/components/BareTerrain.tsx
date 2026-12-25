import { useEffect, useRef } from 'react';
import type { PmsMapData } from '@shared/pmsParser';
import { t } from '../i18n';
import { fitToScreen } from '../utils/fitToScreen';

interface View { left:number;top:number;right:number;bottom:number }

/** Draws the part of a map inside `view` over a picture of the given size: its background and every polygon in its own colour */
export function drawBareTerrain(ctx:CanvasRenderingContext2D,map:PmsMapData,view:View,width:number,height:number) {
  const sx=width/(view.right-view.left), sy=height/(view.bottom-view.top);
  const x=(n:number)=>(n-view.left)*sx, y=(n:number)=>(n-view.top)*sy;
  // The background goes from one colour to the other over the height of the sectors, as in the game
  const reach=25*Math.max(map.sectorsDivision||1,10);
  const sky=ctx.createLinearGradient(0,y(-reach),0,y(reach));
  for(const [i,c] of [map.bgColorTop,map.bgColorBtm].entries())sky.addColorStop(i,`rgb(${c.r} ${c.g} ${c.b})`);
  ctx.fillStyle=sky;
  ctx.fillRect(0,0,width,height);
  ctx.lineWidth=0.75;
  for(const {polyType,vertices:[a,b,c]} of map.polygons){
    if(Math.max(a.x,b.x,c.x)<view.left||Math.min(a.x,b.x,c.x)>view.right||Math.max(a.y,b.y,c.y)<view.top||Math.min(a.y,b.y,c.y)>view.bottom)continue;
    const mean=(channel:'r'|'g'|'b'|'a')=>(a.color[channel]+b.color[channel]+c.color[channel])/3;
    const color=`rgb(${Math.round(mean('r'))} ${Math.round(mean('g'))} ${Math.round(mean('b'))} / ${mean('a')/255})`;
    ctx.beginPath();
    ctx.moveTo(x(a.x),y(a.y));
    ctx.lineTo(x(b.x),y(b.y));
    ctx.lineTo(x(c.x),y(c.y));
    ctx.closePath();
    ctx.fillStyle=color;
    ctx.fill();
    // A thin line in the same colour closes the seam to the next polygon
    if(polyType!==3){
      ctx.strokeStyle=color;
      ctx.stroke();
    }
  }
}

/** The bare terrain of a map: while its textures load, or when they are not wanted */
export function BareTerrain({map,view,box}:{
  map:PmsMapData;
  /** The part of the world in the picture */
  view:View;
  /** The size of the picture on the screen; no width until it is known */
  box:{w:number;h:number};
}) {
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const node=ref.current;
    if(!node||!box.w)return;
    // In the same frame as the layers over it
    const frame=requestAnimationFrame(()=>{
      fitToScreen(node,box);
      const ctx=node.getContext('2d');
      if(ctx)drawBareTerrain(ctx,map,view,node.width,node.height);
    });
    return ()=>cancelAnimationFrame(frame);
  },[map,view,box]);
  return <canvas ref={ref} role="img" aria-label={t('terrain_preview')} className="absolute inset-0 h-full w-full"/>;
}
