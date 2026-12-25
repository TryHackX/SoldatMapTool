import { useEffect, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { MapAiMode, MapAiSourceFacts } from '@shared/mapgen/api';
import { t } from '../../i18n';
import { queryMapsPage, reasonOf } from '../../utils/mapCache';
import { useMapThumbnail } from '../../utils/useMapThumbnail';
import { fetchSourceFacts, type MapAiChosen } from '../mapAiClient';
import { chosenMap } from '../mapAiSession';

const SHOWN=24;

function MapPicture({id,crc32,hasThumbnail}:{id:string;crc32:number;hasThumbnail:boolean}) {
  const {url}=useMapThumbnail(id,crc32,hasThumbnail);
  return url?<img src={url} alt="" className="h-full w-full object-cover"/>:null;
}

/** Whether the chosen library map may be followed and which mode it counts for. Undefined until the server has said it. */
export function useSourceFacts(mapId:string|undefined,near:boolean):MapAiSourceFacts|undefined {
  const [facts,setFacts]=useState<MapAiSourceFacts>();
  useEffect(()=>{
    if(!mapId)return;
    const request=new AbortController();
    // Without an answer the server says it when the map is to be drawn.
    fetchSourceFacts([mapId],near,request.signal).then(([found])=>{if(!request.signal.aborted)setFacts(found);}).catch(()=>undefined);
    return ()=>request.abort();
  },[mapId,near]);
  return facts?.mapId===mapId?facts:undefined;
}

/** The map that new maps are to follow, with a search over the library. The search starts with the best rated maps of the mode. */
export function MapAiSourcePicker({mode,near,source,problem,picture,onChoose}:{mode:MapAiMode;source?:MapAiChosen;
  /** New maps are to stay close to it, not only to follow its plan. */
  near:boolean;
  /** Why the chosen map cannot be followed. */
  problem?:string;
  /** Of a drawing. A library map shows its own. */
  picture?:string;
  onChoose:(source:MapAiChosen)=>void}) {
  const [searching,setSearching]=useState(!source);
  const [text,setText]=useState('');
  const [found,setFound]=useState<{map:MapCompactEntry;facts?:MapAiSourceFacts}[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!searching)return;
    const request=new AbortController(),words=text.trim();
    const timer=setTimeout(async()=>{
      try {
        const {items}=await queryMapsPage({limit:SHOWN,...(words?{searchQuery:words}:{aiCategories:[mode],sortField:'rating',sortDir:'desc'})},request.signal);
        const facts=items.length?await fetchSourceFacts(items.map(map=>map.id),near,request.signal):[];
        if(request.signal.aborted)return;
        setFound(items.map(map=>({map,facts:facts.find(f=>f.mapId===map.id)})));
        setError('');
      } catch(failure) { if(!request.signal.aborted)setError(t('The maps could not be searched: {reason}',{reason:reasonOf(failure)})); }
    },words?250:0);
    return ()=>{clearTimeout(timer);request.abort();};
  },[searching,text,mode,near]);

  return <div className="space-y-2 rounded-lg border border-zinc-700 bg-zinc-950/40 p-2">
    {source&&<div className="flex items-center gap-2">
      <div className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-700 bg-zinc-950 text-zinc-600">
        {source.mapId&&source.crc32!==undefined?<MapPicture id={source.mapId} crc32={source.crc32} hasThumbnail={!!source.hasThumbnail}/>:
          picture?<img src={picture} alt="" className="h-full w-full object-cover"/>:<Sparkles size={16}/>}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-zinc-100" title={source.name}>{source.name}</p>
        <button type="button" aria-expanded={searching} onClick={()=>setSearching(!searching)} className="text-cyan-300 underline underline-offset-2 hover:text-cyan-200">
          {searching?t('Keep this map'):t('Choose another map')}</button>
      </div>
    </div>}
    {problem&&<p role="alert" className="text-[11px] leading-snug text-amber-200">{problem} {t('Choose another map.')}</p>}
    {searching&&<>
      <label className="relative block">
        <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-500"/>
        <input type="search" value={text} onChange={e=>setText(e.target.value)} aria-label={t('Search for the map to follow')} placeholder={t('Name of a map…')}
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 py-1.5 pl-7 pr-2 text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"/>
      </label>
      {error&&<p role="alert" className="text-[11px] text-red-300">{error}</p>}
      {!error&&found?.length===0&&<p role="status" className="text-[11px] text-zinc-500">{t('No map found.')}</p>}
      {!!found?.length&&<div role="group" aria-label={t('Maps found')} className="grid max-h-64 grid-cols-2 gap-1.5 overflow-y-auto pr-1">
        {found.map(({map,facts})=><button key={map.id} type="button" disabled={!!facts?.problem} title={map.baseName}
          onClick={()=>{onChoose({...chosenMap(map),mode:facts?.mode});setSearching(false);}}
          className="min-w-0 overflow-hidden rounded-md border border-zinc-700 bg-zinc-950 text-left enabled:hover:border-cyan-400 disabled:cursor-default">
          <span className={'block aspect-[16/9] bg-zinc-900'+(facts?.problem?' opacity-35':'')}><MapPicture id={map.id} crc32={map.crc32} hasThumbnail={map.hasThumbnail}/></span>
          <span className="block truncate px-1.5 py-0.5 font-mono text-[10px] text-zinc-200">{map.baseName}</span>
          {facts?.problem&&<span className="block px-1.5 pb-1 text-[10px] leading-snug text-amber-200">{facts.problem}</span>}
        </button>)}
      </div>}
    </>}
  </div>;
}
