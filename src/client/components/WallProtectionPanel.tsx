import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { PmsMapData } from '@shared/pmsParser';
import { defaultWallSettings, wallScope, type WallScope, type WallStroke } from '@shared/wallProtection';
import { t, tp, tText } from '../i18n';
import { fetchAndParseMap, openPathInExplorer } from '../utils/mapCache';
import { WallMaskPreview } from './WallMaskPreview';
import {wallExporter} from '../utils/wallExport';

type Entry = Pick<MapCompactEntry,'id'|'baseName'|'crc32'>;
type Row = {name:string; added?:number; error?:string; filename?:string};
const keyOf=(entry:Entry)=>entry.id+'@'+entry.crc32;
const control='rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 disabled:opacity-40';
const empty:WallStroke[]=[];

/** The painted strips, the map list with its settings and the results, owned by the Workshop so they outlive this tab. */
export function useWallDraft() {
  const [masks,setMasks]=useState<Record<string,WallStroke[]>>({});
  const [scopes,setScopes]=useState<Record<string,WallScope>>({});
  const [batch,setBatch]=useState<{maps:Entry[]; list:()=>Promise<MapCompactEntry[]>}|null>(null);
  const [index,setIndex]=useState(0), [search,setSearch]=useState('');
  const [untouched,setUntouched]=useState<'all'|'skip'|null>(null);
  const [width,setWidth]=useState(defaultWallSettings.width), [clearance,setClearance]=useState(defaultWallSettings.clearance);
  const [repairInteriorCells,setRepairInteriorCells]=useState(true);
  const [rows,setRows]=useState<Row[]>([]), [folder,setFolder]=useState('');
  return {masks,setMasks,scopes,setScopes,batch,setBatch,index,setIndex,search,setSearch,untouched,setUntouched,
    width,setWidth,clearance,setClearance,repairInteriorCells,setRepairInteriorCells,rows,setRows,folder,setFolder};
}
export type WallDraft=ReturnType<typeof useWallDraft>;

export function WallProtectionPanel({current,batchCount,batchLabel,resolve,busy,setBusy,maxLength,draft,more}:{
  current:Entry|null; batchCount:number; batchLabel:string; resolve:()=>Promise<MapCompactEntry[]>;
  busy:boolean; setBusy:(value:boolean)=>void; maxLength:number; draft:WallDraft; more?:ReactNode;
}) {
  const {masks,setMasks,scopes,setScopes,batch,setBatch,index,setIndex,search,setSearch,untouched,setUntouched,
    width,setWidth,clearance,setClearance,repairInteriorCells,setRepairInteriorCells,rows,setRows,folder,setFolder}=draft;
  const [clearanceText,setClearanceText]=useState(String(clearance));
  const requestedClearance=clearanceText.trim()==='' ? NaN : Number(clearanceText);
  const validClearance=Number.isFinite(requestedClearance) && requestedClearance>=0;
  useEffect(()=>{
    if(!validClearance || requestedClearance===clearance) return;
    const timer=window.setTimeout(()=>setClearance(requestedClearance),180);
    return ()=>window.clearTimeout(timer);
  },[clearance,requestedClearance,validClearance]);
  const [loaded,setLoaded]=useState<{key:string;map:PmsMapData}|null>(null);
  const [problem,setProblem]=useState(''), [progress,setProgress]=useState('');
  const stop=useRef(false);
  const selection=useMemo(()=>batch?.maps ?? (current?[current]:[]),[batch,current]);
  // A map of the list that nobody painted or decided about follows one choice for all of them
  const undecided=(e:Entry)=>!scopes[keyOf(e)] && !masks[keyOf(e)]?.length;
  const scopeOf=(e:Entry)=>wallScope({scope:scopes[keyOf(e)],strokes:masks[keyOf(e)]??empty});
  const decided=selection.filter(e=>!undecided(e)), painted=decided.filter(e=>scopeOf(e)==='painted').length;
  const open=selection.length-decided.length;
  const others=batch ? untouched ?? (painted ? 'skip' : 'all') : 'all';
  const chosen=others==='skip' ? decided : selection;
  const entry=selection[index], key=entry?keyOf(entry):'';
  const strokes=masks[key]??empty;
  const scope=scopes[key];
  const settings=useMemo(()=>({width,clearance,repairInteriorCells,strokes,scope}),[width,clearance,repairInteriorCells,strokes,scope]);
  const [exportable,setExportable]=useState<typeof defaultWallSettings|null>(null);
  const options=useMemo(()=>selection.map((e,i)=>({e,i})).filter(({e})=>
    e.baseName.toLowerCase().includes(search.toLowerCase())).slice(0,160),[selection,search]);
  useEffect(()=>{
    let live=true;
    setProblem('');setLoaded(null);
    if (entry) fetchAndParseMap(entry.id).then(map=>{
      if (live && map.crc32!==entry.crc32) throw Error(t('map_changed_refresh_the_library'));
      if (live) setLoaded({key,map});
    }).catch(e=>{if(live)setProblem(String(e));});
    return ()=>{live=false;};
  },[entry?.id,key]);
  async function selectBatch() {
    setBusy(true);
    try {setBatch({maps:await resolve(),list:resolve});setIndex(0);setSearch('');}
    catch(e){setProblem(String(e));}
    finally{setBusy(false);}
  }
  async function convert() {
    if (!chosen.length || busy || !validClearance || requestedClearance!==clearance) return;
    const run=crypto.randomUUID(), results:Row[]=[];
    stop.current=false;setBusy(true);setRows([]);setProblem('');setFolder('');
    try {
      const exportMap=await wallExporter(run,maxLength);
      for (const [i,e] of chosen.entries()) {
        if (stop.current) break;
        setProgress(t('processing_i_name',{i:i+1,n:chosen.length,name:e.baseName}));
        try {
          const data=await exportMap(e,{width,clearance,repairInteriorCells,strokes:masks[keyOf(e)]??empty,scope:scopes[keyOf(e)]});
          if (data.folder) setFolder(data.folder);
          results.push({name:e.baseName,added:data.added,filename:data.filename});
        } catch(e2){results.push({name:e.baseName,error:tText(e2 instanceof Error ? e2.message : String(e2))});}
      }
    } catch(e){setProblem(tText(e instanceof Error?e.message:String(e)));} finally {
      setRows(results);setBusy(false);setProgress('');
    }
  }
  return <div className="min-h-0 space-y-3 overflow-y-auto p-5 text-xs text-zinc-200">
    <p>{t('puts_transparent_deadly_strips_inside')}</p>
    <fieldset disabled={busy} className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={control} aria-pressed={!batch} onClick={()=>{setBatch(null);setIndex(0);setSearch('');}}>{t('current_map')}</button>
        <button type="button" className={control} aria-pressed={!!batch} onClick={selectBatch}>{t('map_list_2',{n:batchCount})} · {batchLabel}</button>
      </div>
      {batch && batch.list!==resolve && <p className="text-amber-300">{t('this_is_an_earlier_map_list_press_button',{button:t('map_list_2',{n:batchCount})})}</p>}
      {batch && <div className="flex flex-wrap items-center gap-2">
        <input type="search" className={control} placeholder={t('find_map_in_list')} value={search} onChange={e=>setSearch(e.target.value)}/>
        <select className={control} aria-label={t('map_to_paint')} value={index} onChange={e=>setIndex(Number(e.target.value))}>
          {entry && !options.some(v=>v.i===index) && <option value={index}>{entry.baseName}</option>}
          {options.map(({e,i})=><option key={e.id} value={i}>{e.baseName}</option>)}
        </select>
        <button type="button" className={control} disabled={index===0} onClick={()=>setIndex(index-1)}>←</button>
        <button type="button" className={control} disabled={index+1>=batch.maps.length} onClick={()=>setIndex(index+1)}>→</button>
      </div>}
      <div className="flex flex-wrap items-center gap-4">
        <strong>{entry?.baseName??t('no_map_selected')}</strong>
        <label>{t('surface_clearance')} <input type="number" min="0" step="any" className={control+' w-20'}
          value={clearanceText} onChange={e=>setClearanceText(e.currentTarget.value)} aria-invalid={!validClearance}/> u</label>
        <label>{t('strip_width')} <select className={control} value={width} onChange={e=>setWidth(+e.target.value)}>
          {[1,2,4,6,8,12,16,24,32,48].map(v=><option key={v} value={v}>{v} u</option>)}</select></label>
      </div>
      {!validClearance && <p role="alert" className="text-rose-300">{t('enter_a_clearance_of_zero_or_more')}</p>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={repairInteriorCells}
        onChange={e=>setRepairInteriorCells(e.target.checked)}/>{t('add_missing_collision_sectors_inside')}</label>
      <div inert={busy}>{loaded?.key===key && loaded && <WallMaskPreview key={key} map={loaded.map} settings={settings} onExportable={setExportable}
        onScope={value=>setScopes(prev=>({...prev,[key]:value}))} onStrokes={next=>setMasks(prev=>({...prev,[key]:next}))}/>}</div>
      {more}
      {batch && <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <strong>{t('whole_map_all_only_painted_areas_painted',
          {all:chosen.length-painted,painted,skipped:selection.length-chosen.length})}</strong>
        {open>0 && <label>{tp(open,'maps_nobody_painted')} <select className={control} value={others}
          onChange={e=>setUntouched(e.target.value as 'all'|'skip')}>
          <option value="all">{t('protect_the_whole_map')}</option><option value="skip">{t('leave_out')}</option></select></label>}
      </div>}
      <button type="button" className="rounded bg-amber-500 px-4 py-2 font-semibold text-zinc-950 disabled:opacity-40"
        disabled={!chosen.length || !validClearance || requestedClearance!==clearance ||
          (selection.length===1 && (loaded?.key!==key || exportable!==settings))} onClick={convert}>{t('export_protected_copies',{n:chosen.length})}</button>
    </fieldset>
    {busy && progress && <div role="status">{progress} <button type="button" className={control} onClick={()=>{stop.current=true;}}>{t('stop_after_this_map')}</button></div>}
    {problem && <p role="alert" className="text-rose-300">{problem}</p>}
    {rows.length>0 && <details open><summary>{t('saved_ok_no_new_strips_skip_errors_fail',{
      ok:rows.filter(r=>r.filename).length,skip:rows.filter(r=>r.added===0).length,fail:rows.filter(r=>r.error).length})}</summary>
      <div className="max-h-36 overflow-y-auto whitespace-pre-wrap">{rows.map(r=>r.name+' → '+(r.error??r.filename??t('no_new_strips'))).join('\n')}</div>
    </details>}
    {folder && <button type="button" className={control} onClick={()=>openPathInExplorer(folder)}>{t('open_the_folder_with_the_results')} · {folder}</button>}
  </div>;
}
