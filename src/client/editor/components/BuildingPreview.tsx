import { memo, useEffect, useRef, useState } from 'react';
import type { BuildingPrefab } from '@shared/buildingPrefabs';

/** Fetch art only for visible rows. This collection can contain thousands
 * of prop instances and is collapsed until the user opens the group. */
export const BuildingPreview=memo(function BuildingPreview({item}:{item:BuildingPrefab}){
  const element=useRef<SVGSVGElement>(null);
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    if(!element.current||typeof IntersectionObserver==='undefined')return;
    const observer=new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting));
    observer.observe(element.current);
    return ()=>observer.disconnect();
  },[]);
  const {left,top,width,height}=item.bounds;
  const {polygons,props}=item.bundle;
  const art=(level:number)=>visible&&props.map((p,i)=>p.level===level&&
    <image key={i} href={'/api/assets?category=scenery-gfx&name='+encodeURIComponent(p.sceneryName)+'&convert=png&colorkey=1'}
      width={p.width} height={p.height} preserveAspectRatio="none" opacity={p.alpha/255}
      transform={`translate(${p.x} ${p.y}) rotate(${-p.rotation*180/Math.PI}) scale(${p.scaleX} ${p.scaleY})`}/>);
  return <svg ref={element} viewBox={`${left-8} ${top-8} ${width+16} ${height+16}`} aria-hidden="true"
    className="h-12 w-16 shrink-0 rounded bg-zinc-950">
    {art(0)}
    {polygons.map(({vertices},i)=>{
      const {r,g,b,a}=vertices[0].color;
      return <polygon key={i} points={vertices.map(v=>v.x+','+v.y).join(' ')}
        fill={`rgb(${r},${g},${b})`} fillOpacity={a/255} stroke="#87999f" strokeWidth=".6"/>;
    })}
    {art(1)}{art(2)}
  </svg>;
});
