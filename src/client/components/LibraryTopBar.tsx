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
  const { done, total, paused, problem, hold } = state, says = galleryText(state), pause = paused ? t('go_on_with_the_gallery') : t('pause_the_gallery');
  return <span className={'flex items-center rounded-lg border bg-zinc-900 text-xs ' + (problem || hold ? 'border-amber-400/40 text-amber-200' : 'border-cyan-500/35 text-cyan-200')}>
    <button type="button" onClick={onOpen} title={t('gallery_of_drawings') + ': ' + says} aria-label={t('gallery_of_drawings') + ', ' + t('done_of_total_maps_drawn', { done, total })}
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
        <PanelButton shown={panels.sidebar} name={t('show_or_hide_the_categories_panel')} onClick={() => onTogglePanel('sidebar')}
          title={panels.sidebar ? t('hide_the_categories_panel') : t('show_the_categories_panel')}>
          <PanelLeft className="w-3.5 h-3.5" />
        </PanelButton>
        <PanelButton shown={listShown} name={t('map_list')} title={t('map_list')} onClick={onToggleList} className="md:hidden">
          <List className="w-3.5 h-3.5" />
        </PanelButton>
        <PanelButton shown={panels.inspector} name={t('show_or_hide_the_details_panel')} onClick={() => onTogglePanel('inspector')}
          title={panels.inspector ? t('hide_the_map_details_panel') : t('show_the_map_details_panel')}>
          <PanelRight className="w-3.5 h-3.5" />
        </PanelButton>

        <GalleryStatus onOpen={onGallery} />
        <button type="button" onClick={onNewMap} aria-label={t('new_map_and_map_ai')} title={t('draw_a_map_with_the_map_ai_start')}
          className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/35 text-xs font-semibold text-emerald-200 flex items-center gap-1.5 cursor-pointer">
          <FilePlus2 className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden md:inline">{t('new_map_and_map_ai')}</span>
        </button>
        <button type="button" onClick={onAddMaps} aria-label={t('add_maps')} className={BUTTON}
          title={t('add_maps_from_a_zip_rar_or_7z_you_can')}>
          <PackagePlus className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden lg:inline">{t('add_maps')}</span>
        </button>
        <button type="button" onClick={onCleanUp} aria-label={t('clean_up')} className={BUTTON}
          title={t('find_near_copies_of_maps_and_unused')}>
          <Archive className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden md:inline">{t('clean_up')}</span>
          {!!meta?.duplicateMapsCount && (
            <span className="font-mono text-[10px] px-1 rounded bg-orange-500/20 text-orange-300">{meta.duplicateMapsCount}</span>
          )}
        </button>
        <button type="button" onClick={onRefresh} disabled={scanning} aria-label={t('refresh')} className={BUTTON}
          title={t('reads_the_map_folders_again_after_files')}>
          <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin text-emerald-400' : ''}`} />
          <span className="hidden md:inline">{t('refresh')}</span>
        </button>
        <button type="button" onClick={onSettings} disabled={!meta} aria-label={wrong ? t('settings_something_is_wrong') : t('settings')} className={BUTTON}
          title={wrong ? t('something_is_wrong_settings_problems') : t('settings_language_soldat_game_folder')}>
          <span className="relative">
            <Settings className="w-3.5 h-3.5" />
            {wrong > 0 && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-400" />}
          </span>
          <span className="hidden md:inline">{t('settings')}</span>
        </button>
        <button type="button" onClick={onFindCommand} aria-label={t('command_palette')} className={BUTTON}
          title={t('type_what_you_want_to_do_or_the_name_2')}>
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
