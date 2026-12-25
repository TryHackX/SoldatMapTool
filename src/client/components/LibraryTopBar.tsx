import type { ReactNode } from 'react';
import { Archive, FilePlus2, Images, Loader2, Pause, Play, List, PackagePlus, PanelLeft, PanelRight, RefreshCw, Search, Settings, ShieldCheck } from 'lucide-react';
import type { IndexMetaResponse } from '@shared/apiTypes';
import { APP_VERSION } from '@shared/version';
import { t } from '../i18n';
import { galleryText, pauseGallery, useGallery } from '../utils/gallery';

const BUTTON = 'px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-40';

function PanelButton({ shown, name, title, onClick, className = '', children }: {
  shown: boolean; name: string; title: string; onClick: () => void; className?: string; children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} title={title} aria-label={name} aria-pressed={shown}
      className={`p-1.5 rounded-lg border text-xs cursor-pointer ${className} ${
        shown ? 'bg-zinc-800 border-zinc-700 text-zinc-200' : 'bg-zinc-900 border-zinc-800 text-zinc-500 hover:text-zinc-200'
      }`}>
      {children}
    </button>
  );
}

/** What the gallery of drawings does while maps wait to be drawn, with a button to pause it */
function GalleryStatus({ onOpen }: { onOpen: () => void }) {
  const state = useGallery();
  if (!state?.total) return null;
  const { done, total, paused, problem, hold } = state, says = galleryText(state), pause = paused ? t('Go on with the gallery') : t('Pause the gallery');
  return <span className={'flex items-center rounded-lg border bg-zinc-900 text-xs ' + (problem || hold ? 'border-amber-400/40 text-amber-200' : 'border-cyan-500/35 text-cyan-200')}>
    <button type="button" onClick={onOpen} title={t('Gallery of drawings') + ': ' + says} aria-label={t('Gallery of drawings') + ', ' + t('{done} of {total} maps drawn', { done, total })}
      className="flex items-center gap-1.5 rounded-l-lg px-2.5 py-1.5 hover:bg-zinc-800">
      {state.now ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Images className="h-3.5 w-3.5" />}<span className="tabular-nums">{done}/{total}</span></button>
    <button type="button" onClick={() => void pauseGallery(!paused).catch(() => { /* The next look shows what it does */ })} title={pause} aria-label={pause} className="rounded-r-lg px-1.5 py-1.5 hover:bg-zinc-800">
      {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}</button>
  </span>;
}

/** The bar on top of the library: the program itself. What concerns a map stands beside the map or above the list. */
export function LibraryTopBar({ meta, scanning, panels, listShown, onTogglePanel, onToggleList, onNewMap, onGallery, onAddMaps, onCleanUp, onRefresh, wrong, onSettings, onFindCommand }: {
  meta: IndexMetaResponse | null;
  scanning: boolean;
  panels: { sidebar: boolean; inspector: boolean };
  /** In a very narrow window the list is a drawer as well */
  listShown: boolean;
  onTogglePanel: (panel: 'sidebar' | 'inspector') => void;
  onToggleList: () => void;
  onNewMap: () => void;
  onGallery: () => void;
  onAddMaps: () => void;
  onCleanUp: () => void;
  onRefresh: () => void;
  /** How many things are wrong now; the settings say what */
  wrong: number;
  onSettings: () => void;
  onFindCommand: () => void;
}) {
  return (
    <header className="min-h-12 shrink-0 bg-zinc-950 border-b border-zinc-800/90 px-2 sm:px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 select-none">
      <div className="hidden sm:flex items-center gap-3 min-w-0">
        <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center shadow-md shadow-emerald-950 shrink-0">
          <ShieldCheck className="w-4 h-4 text-white" />
        </div>
        <span className="font-bold text-sm tracking-tight text-zinc-100 truncate">SOLDAT MAP STUDIO</span>
        <span className="hidden md:inline text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
          v{APP_VERSION}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1 md:gap-2">
        <PanelButton shown={panels.sidebar} name={t('Show or hide the categories panel')} onClick={() => onTogglePanel('sidebar')}
          title={panels.sidebar ? t('Hide the categories panel') : t('Show the categories panel')}>
          <PanelLeft className="w-3.5 h-3.5" />
        </PanelButton>
        <PanelButton shown={listShown} name={t('Map list')} title={t('Map list')} onClick={onToggleList} className="md:hidden">
          <List className="w-3.5 h-3.5" />
        </PanelButton>
        <PanelButton shown={panels.inspector} name={t('Show or hide the details panel')} onClick={() => onTogglePanel('inspector')}
          title={panels.inspector ? t('Hide the map details panel') : t('Show the map details panel')}>
          <PanelRight className="w-3.5 h-3.5" />
        </PanelButton>

        <GalleryStatus onOpen={onGallery} />
        <button type="button" onClick={onNewMap} aria-label={t('New map and Map AI')} title={t('Draw a map with the Map AI, start an empty one or open a project')}
          className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/35 text-xs font-semibold text-emerald-200 flex items-center gap-1.5 cursor-pointer">
          <FilePlus2 className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden md:inline">{t('New map and Map AI')}</span>
        </button>
        <button type="button" onClick={onAddMaps} aria-label={t('Add maps')} className={BUTTON}
          title={t('Add maps from a ZIP, RAR or 7z. You can also drop the file anywhere on this window')}>
          <PackagePlus className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden lg:inline">{t('Add maps')}</span>
        </button>
        <button type="button" onClick={onCleanUp} aria-label={t('Clean-up')} className={BUTTON}
          title={t('Find near copies of maps and unused sceneries. Under More: letter case for Linux and the clean archive')}>
          <Archive className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden md:inline">{t('Clean-up')}</span>
          {!!meta?.duplicateMapsCount && (
            <span className="font-mono text-[10px] px-1 rounded bg-orange-500/20 text-orange-300">{meta.duplicateMapsCount}</span>
          )}
        </button>
        <button type="button" onClick={onRefresh} disabled={scanning} aria-label={t('Refresh')} className={BUTTON}
          title={t('Reads the map folders again, after files were changed outside the program')}>
          <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin text-emerald-400' : ''}`} />
          <span className="hidden md:inline">{t('Refresh')}</span>
        </button>
        <button type="button" onClick={onSettings} disabled={!meta} aria-label={wrong ? t('Settings, something is wrong') : t('Settings')} className={BUTTON}
          title={wrong ? t('Something is wrong. Settings → Problems says what and what helps') : t('Settings: language, Soldat game folder and extra map sources')}>
          <span className="relative">
            <Settings className="w-3.5 h-3.5" />
            {wrong > 0 && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-400" />}
          </span>
          <span className="hidden md:inline">{t('Settings')}</span>
        </button>
        <button type="button" onClick={onFindCommand} aria-label={t('Command palette')} className={BUTTON}
          title={t('Type what you want to do, or the name of a map (Ctrl+K)')}>
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
