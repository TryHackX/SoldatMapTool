import type { Dispatch, SetStateAction } from 'react';
import { Dice5, Mountain, RotateCcw } from 'lucide-react';
import type { TunnelSettings, TunnelResult, TunnelPoint } from '@shared/climbTunnel';
import type { PmsMapData } from '@shared/pmsParser';
import type { TunnelMethod } from '../tunnelBlueprint';
import type { useTunnelWorkspace } from '../useTunnelWorkspace';
import { FoldSection } from './EditorPanelCard';
import { TunnelChoices, TunnelControls, TunnelDetails, randomSeed } from './TunnelControls';
import { TunnelPreview } from './TunnelPreview';
import { ClimbMoveLibrary } from './ClimbMoveLibrary';
import { TunnelSketchCoordinates } from './TunnelSketchCoordinates';
import { t } from '../../i18n';

interface DockProps {
  settings:TunnelSettings;
  setSettings:Dispatch<SetStateAction<TunnelSettings>>;
  method:TunnelMethod;
  setMethod:(v:TunnelMethod)=>void;
  path:TunnelPoint[];
  setPath:(v:TunnelPoint[])=>void;
  draft:TunnelResult|null;
  onExample:()=>void;
  contextMap:PmsMapData;
  onApply:(markers:boolean)=>void;
  locked:boolean;
  workspace:Pick<ReturnType<typeof useTunnelWorkspace>,'draftReady'|'draftRun'|'markers'|'setMarkers'>;
}

export function TunnelDock({settings,setSettings,method,setMethod,path,setPath,draft,onExample,contextMap,onApply,locked,workspace}:DockProps) {
  const {draftReady,draftRun,markers,setMarkers}=workspace;
  const drawn=method==='draw';
  return <section aria-label={t('climb_tunnel_builder')} className="space-y-3 text-xs text-zinc-200">
    <h2 className="flex items-center gap-2 text-sm font-bold text-cyan-200"><Mountain size={17}/>{t('build_climb_tunnel')}</h2>
    <TunnelChoices label={t('tunnel_path')} value={method} onChange={setMethod}
      choices={[['draw','draw_my_route'],['auto','automatic_route']]}/>
    {!drawn ? <p className="leading-relaxed text-zinc-300">{t('the_tunnel_appears_in_the_middle')}</p> : <>
      <p className="leading-relaxed text-zinc-300">{t('drag_on_the_map_from_start_to_flag_drag')}</p>
      {path.length >= 2 && <p className="text-[11px] leading-relaxed text-zinc-400">
        {t('shift_click_the_line_to_add_a_bend_alt')}
      </p>}
      {!!path.length && <button type="button" className="text-zinc-400" onClick={()=>setPath([])}><RotateCcw size={12} className="mr-1 inline"/>{t('clear_sketch')}</button>}
    </>}
    {draft && <TunnelPreview draft={draft} run={draftRun} contextMap={drawn ? contextMap : undefined} markers={markers}
      onChooseSeed={seed=>setSettings(s=>({...s,seed}))}/>}
    <TunnelControls settings={settings} setSettings={setSettings}/>
    <button type="button" onClick={()=>setSettings(s=>({...s,seed:randomSeed()}))}
      className="flex w-full items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 py-1.5 text-zinc-200 hover:bg-zinc-800">
      <Dice5 size={15}/>{t('another_version')}</button>
    <label className="flex items-center gap-2 text-zinc-300"><input type="checkbox" checked={markers} onChange={e=>setMarkers(e.target.checked)} className="accent-cyan-400"/>{t('add_spawn_and_flags')}</label>
    <FoldSection title={t('more')}>
      <div className="space-y-4">
        {drawn && <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-zinc-300">{t('example')}</span>
            <button type="button" className="text-cyan-300" onClick={onExample}><Mountain className="mr-1 inline" size={13}/>{t('rolling_hills')}</button>
          </div>
          <TunnelSketchCoordinates points={path} onChange={setPath}/>
        </>}
        <TunnelDetails settings={settings} setSettings={setSettings} drawn={drawn}/>
        <ClimbMoveLibrary/>
      </div>
    </FoldSection>
    {locked && <p className="text-amber-200">{t('unlock_polygons_to_draw_terrain')}</p>}
    <button type="button" disabled={!draft?.validation.ok || !draftReady || locked} onClick={()=>onApply(markers)}
      className="sticky bottom-0 w-full rounded-md bg-cyan-400 py-2 font-bold text-zinc-950 shadow-lg hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500">
      {t('insert_tunnel')}
    </button>
  </section>;
}
