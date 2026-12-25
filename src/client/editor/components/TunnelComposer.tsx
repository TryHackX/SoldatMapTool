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
  return <section aria-label={t('Climb tunnel builder')} className="space-y-3 text-xs text-zinc-200">
    <h2 className="flex items-center gap-2 text-sm font-bold text-cyan-200"><Mountain size={17}/>{t('Build climb tunnel')}</h2>
    <TunnelChoices label={t('Tunnel path')} value={method} onChange={setMethod}
      choices={[['draw','Draw my route'],['auto','Automatic route']]}/>
    {!drawn ? <p className="leading-relaxed text-zinc-300">{t('The tunnel appears in the middle of the view. Move the map to choose its place.')}</p> : <>
      <p className="leading-relaxed text-zinc-300">{t('Drag on the map from start to flag. Drag a knot to move the bend.')}</p>
      {path.length >= 2 && <p className="text-[11px] leading-relaxed text-zinc-400">
        {t('Shift + click the line to add a bend. Alt + click an interior point to remove it.')}
      </p>}
      {!!path.length && <button type="button" className="text-zinc-400" onClick={()=>setPath([])}><RotateCcw size={12} className="mr-1 inline"/>{t('Clear sketch')}</button>}
    </>}
    {draft && <TunnelPreview draft={draft} run={draftRun} contextMap={drawn ? contextMap : undefined} markers={markers}
      onChooseSeed={seed=>setSettings(s=>({...s,seed}))}/>}
    <TunnelControls settings={settings} setSettings={setSettings}/>
    <button type="button" onClick={()=>setSettings(s=>({...s,seed:randomSeed()}))}
      className="flex w-full items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 py-1.5 text-zinc-200 hover:bg-zinc-800">
      <Dice5 size={15}/>{t('Another version')}</button>
    <label className="flex items-center gap-2 text-zinc-300"><input type="checkbox" checked={markers} onChange={e=>setMarkers(e.target.checked)} className="accent-cyan-400"/>{t('Add spawn and flags')}</label>
    <FoldSection title={t('More')}>
      <div className="space-y-4">
        {drawn && <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-zinc-300">{t('Example')}</span>
            <button type="button" className="text-cyan-300" onClick={onExample}><Mountain className="mr-1 inline" size={13}/>{t('Rolling hills')}</button>
          </div>
          <TunnelSketchCoordinates points={path} onChange={setPath}/>
        </>}
        <TunnelDetails settings={settings} setSettings={setSettings} drawn={drawn}/>
        <ClimbMoveLibrary/>
      </div>
    </FoldSection>
    {locked && <p className="text-amber-200">{t('Unlock polygons to draw terrain.')}</p>}
    <button type="button" disabled={!draft?.validation.ok || !draftReady || locked} onClick={()=>onApply(markers)}
      className="sticky bottom-0 w-full rounded-md bg-cyan-400 py-2 font-bold text-zinc-950 shadow-lg hover:bg-cyan-300 disabled:bg-zinc-800 disabled:text-zinc-500">
      {t('Insert tunnel')}
    </button>
  </section>;
}
