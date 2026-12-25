import React, { useEffect, useRef, useState } from 'react';
import { ExtraMapSource, IndexMetaResponse, MapManagement, UnavailableSource } from '@shared/apiTypes';
import { t, tp, tr } from '../i18n';
import { ArchiveInspector } from './ArchiveInspector';
import { LanguagePicker } from './LanguagePicker';
import { OwnWorkPanel } from './OwnWorkPanel';
import { TroublesPanel } from './TroublesPanel';
import { jobRequest } from '../utils/jobRequest';
import { openPathInExplorer, pickSystemFolder } from '../utils/mapCache';
import { useModalDismiss } from '../utils/useModalDismiss';
import { UnsavedQuestion } from './UnsavedQuestion';
import { WatchFolders } from './WatchFolders';
import { Cpu, FolderCog, FolderOpen, FolderPlus, FolderTree, HardDrive, Settings, Trash2, X } from 'lucide-react';

const pathKey = (folder: string) => folder.trim().replace(/[\\/]+$/, '').toLowerCase();

/** What the window opens on: the page with the problems, or a part of the settings */
export type SettingsPart = 'problems' | 'sources' | 'language' | 'management' | 'copies';

interface SettingsModalProps {
  open: boolean;
  part?: SettingsPart;
  /** How many things are wrong now */
  wrong: number;
  onShowBadMaps: () => void;
  /** Only when the program can start itself again */
  onRestart?: () => void;
  onClose: () => void;
  soldatPath: string;
  extraSources: ExtraMapSource[];
  /** Folders the last scan could not read */
  unavailableSources: UnavailableSource[];
  onSaveConfig: (soldatPath: string, extraSources: ExtraMapSource[]) => Promise<void>;
  management: MapManagement & { change: (next: Partial<MapManagement>) => Promise<void> };
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  /** A copy of the owner's work was put back: everything the window knows is read again */
  onRestored: (meta: IndexMetaResponse) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  part,
  wrong,
  onShowBadMaps,
  onRestart,
  onClose,
  soldatPath,
  extraSources,
  unavailableSources,
  onSaveConfig,
  management,
  onMetaUpdated,
  onRestored,
}) => {
  const [page, setPage] = useState<'settings' | 'problems'>('settings');
  const [localSoldatPath, setLocalSoldatPath] = useState(soldatPath);
  const [localSources, setLocalSources] = useState<ExtraMapSource[]>(extraSources);
  const [newPathInput, setNewPathInput] = useState('');
  const [newLabelInput, setNewLabelInput] = useState('');
  const [newRecursive, setNewRecursive] = useState(true);
  const [pathNote, setPathNote] = useState('');
  // What waits for an answer while folders are not saved: closing the window, or a function that changes the language
  const [asking, setAsking] = useState<'close' | (() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [managementBusy, setManagementBusy] = useState(false);
  const [managementError, setManagementError] = useState<string | null>(null);
  /** The source he wants to take off the list, with what he has said about its maps */
  const [removing, setRemoving] = useState<{ source: ExtraMapSource; count: number; returns: boolean } | null>(null);

  // Initialize only when the modal opens, so a background meta refresh never discards unsaved edits
  const initializedForOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      initializedForOpenRef.current = false;
      return;
    }
    if (initializedForOpenRef.current) return;
    initializedForOpenRef.current = true;
    setLocalSoldatPath(soldatPath);
    setLocalSources(extraSources);
    setNewPathInput('');
    setNewLabelInput('');
    setNewRecursive(true);
    setPathNote('');
    setAsking(null);
    setRemoving(null);
    setError(null);
  }, [open, soldatPath, extraSources]);
  useEffect(() => {
    if (!open) return;
    setPage(part === 'problems' ? 'problems' : 'settings');
    if (part && part !== 'problems') document.getElementById('settings-' + part)?.scrollIntoView?.({ block: 'start' });
  }, [open, part]);

  const typedPath = newPathInput.trim();
  const unsaved = !!typedPath || localSoldatPath !== soldatPath || JSON.stringify(localSources) !== JSON.stringify(extraSources);
  const requestClose = () => (unsaved ? setAsking('close') : onClose());
  const backdropProps = useModalDismiss(open, requestClose, saving || extracting);

  if (!open) return null;

  const isSource = (folder: string) => localSources.some((s) => pathKey(s.path) === pathKey(folder));
  const withSource = (folder: string): ExtraMapSource[] => [
    ...localSources,
    {
      id: '',
      path: folder,
      label:
        newLabelInput.trim() ||
        folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ||
        t('archive', { n: localSources.length + 1 }),
      recursive: newRecursive,
      enabled: true,
    },
  ];
  const addSourceFolder = (folder: string) => {
    if (isSource(folder)) {
      setPathNote(t('this_folder_is_already_in_the_list'));
      return;
    }
    setLocalSources(withSource(folder));
    setNewPathInput('');
    setNewLabelInput('');
    setPathNote('');
  };

  const changeSource = (source: ExtraMapSource, patch: Partial<ExtraMapSource>) =>
    setLocalSources((prev) => prev.map((s) => (s === source ? { ...s, ...patch } : s)));
  const removeSource = (source: ExtraMapSource) => {
    setLocalSources((prev) => prev.filter((s) => s !== source));
    setRemoving(null);
  };
  const askToRemove = async (source: ExtraMapSource) => {
    try {
      const { count, returns } = source.id
        ? await jobRequest<{ count: number; returns: boolean }>(`/api/sources/${encodeURIComponent(source.id)}/records`)
        : { count: 0, returns: true };
      if (count) setRemoving({ source, count, returns });
      else removeSource(source);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Applies at once, like the language: no rescan is needed
  const changeManagement = async (next: Partial<MapManagement>) => {
    setManagementBusy(true);
    setManagementError(null);
    try {
      await management.change(next);
    } catch (err) {
      setManagementError(err instanceof Error ? err.message : String(err));
    } finally {
      setManagementBusy(false);
    }
  };

  // The server has already stored the source of an extracted pack: Save must not drop it, nor the unsaved edits here
  const packExtracted = (meta: IndexMetaResponse) => {
    const added = meta.extraSources.filter((s) => !extraSources.some((known) => known.id === s.id));
    setLocalSources((prev) => [...prev, ...added]);
    onMetaUpdated(meta);
  };

  const handleSave = async () => {
    setSaving(true);
    setAsking(null);
    setError(null);
    try {
      // A folder typed without "Add folder" is meant as well; it stays in the field when the server refuses it
      await onSaveConfig(localSoldatPath, typedPath && !isSource(typedPath) ? withSource(typedPath) : localSources);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      {...backdropProps}
      aria-label={t('settings')}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/60 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-emerald-400" />
            <h2 className="text-base font-bold text-zinc-100">{t('settings')}</h2>
          </div>
          <div className="ml-4 mr-auto flex gap-1 text-xs">
            {([['settings', t('general')], ['problems', t('problems')]] as const).map(([id, name]) => (
              <button key={id} type="button" aria-pressed={page === id} onClick={() => setPage(id)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold cursor-pointer ${page === id ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'}`}>
                {name}
                {id === 'problems' && wrong > 0 && <span className="rounded bg-amber-500/20 px-1 font-mono text-[10px] text-amber-200">{wrong}</span>}
              </button>
            ))}
          </div>
          <button
            onClick={requestClose}
            aria-label={t('close_settings')}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {page === 'problems' && <div className="p-5 overflow-y-auto text-xs"><TroublesPanel onRestart={onRestart} onShowMaps={onShowBadMaps} /></div>}
        <div className={page === 'problems' ? 'hidden' : 'p-5 space-y-4 overflow-y-auto text-xs'}>
          <div>
            <label htmlFor="soldat-folder" className="flex items-center gap-1.5 font-semibold text-zinc-200 mb-1.5">
              <HardDrive className="w-4 h-4 text-emerald-400" />
              {t('main_soldat_opensoldat_installation')}
            </label>
            <p className="text-[11px] text-zinc-400 mb-2">
              {tr(
                'this_folder_provides_the_maps_maps',
                {
                  maps: <code>maps/</code>,
                  downloads: <code>downloads/maps/</code>,
                  textures: <code>textures/</code>,
                  edges: <code>textures/edges/</code>,
                  scenery: <code>scenery-gfx/</code>,
                  readonly: <code>readonly.txt</code>,
                }
              )}
            </p>
            <div className="flex gap-2">
              <input
                id="soldat-folder"
                type="text"
                value={localSoldatPath}
                onChange={(e) => setLocalSoldatPath(e.target.value)}
                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const chosen = await pickSystemFolder(t('choose_the_main_soldat_game_folder'));
                  if (chosen) setLocalSoldatPath(chosen);
                }}
                className="px-3 py-2 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium cursor-pointer"
              >
                {t('browse')}
              </button>
              <button
                type="button"
                onClick={() => openPathInExplorer(soldatPath)}
                disabled={!soldatPath}
                title={t('open_the_soldat_folder_in_the_file')}
                aria-label={t('open_the_soldat_folder_in_the_file')}
                className="px-3 py-2 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer disabled:opacity-40"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            </div>
          </div>

          <details id="settings-sources" open={extraSources.length > 0 || part === 'sources'} className="pt-3 border-t border-zinc-800">
            <summary className="font-semibold text-zinc-200 cursor-pointer">
              <FolderTree className="inline w-4 h-4 mr-1.5 text-sky-400" />
              {t('extra_map_archives_and_collections_pms')}
            </summary>
            <div className="mt-2 space-y-2.5">
            <p className="text-[11px] text-zinc-400">
              {tr(
                'you_can_attach_huge_collections_e_g_50',
                { textures: <code>textures/</code>, scenery: <code>scenery-gfx/</code>, maps: <code>maps</code> }
              )}
            </p>

            <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 space-y-2">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newPathInput}
                  onChange={(e) => {
                    setNewPathInput(e.target.value);
                    setPathNote('');
                  }}
                  placeholder={t('path_to_a_folder_with_pms_files')}
                  className="flex-1 bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 font-mono text-zinc-200 focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="text"
                  value={newLabelInput}
                  onChange={(e) => setNewLabelInput(e.target.value)}
                  placeholder={t('name_optional')}
                  className="w-36 bg-zinc-900 border border-zinc-800 rounded-md px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newRecursive}
                    onChange={(e) => setNewRecursive(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                  />
                  {t('also_look_into_subfolders')}
                </label>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const chosen = await pickSystemFolder(t('choose_an_extra_folder_with_pms_maps'));
                      if (chosen) addSourceFolder(chosen);
                    }}
                    className="px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1 cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" /> {t('pick_from_disk')}
                  </button>
                  <button
                    type="button"
                    onClick={() => addSourceFolder(typedPath)}
                    disabled={!typedPath}
                    className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold cursor-pointer"
                  >
                    {t('add_folder')}
                  </button>
                </div>
              </div>
              {pathNote && <p role="alert" className="text-amber-200">{pathNote}</p>}
            </div>

            {localSources.length > 0 && (
              <div className="bg-zinc-950 border border-zinc-800 rounded-lg divide-y divide-zinc-800/70">
                {localSources.map((src) => (
                  <div key={src.id || src.path} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={src.enabled}
                        aria-label={t('search_for_maps_in_path', { path: src.path })}
                        onChange={(e) => changeSource(src, { enabled: e.target.checked })}
                        className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={src.label}
                            aria-label={t('name_of_the_folder_path', { path: src.path })}
                            onChange={(e) => changeSource(src, { label: e.target.value })}
                            className="bg-zinc-900 border border-zinc-800 rounded px-2 py-0.5 text-xs font-medium text-zinc-200 w-44"
                          />
                          <label className="flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={src.recursive}
                              onChange={(e) => changeSource(src, { recursive: e.target.checked })}
                              className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                            />
                            {t('also_subfolders')}
                          </label>
                        </div>
                        <div className="font-mono text-[11px] text-zinc-500 truncate mt-0.5">
                          {src.path}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={async () => {
                        const chosen = await pickSystemFolder(t('choose_where_the_folder_name_is_now', { name: src.label }));
                        if (chosen && !isSource(chosen)) changeSource(src, { path: chosen });
                      }}
                      className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer shrink-0"
                      title={t('for_a_folder_that_was_moved_its_maps')}
                    >
                      {t('change_the_folder')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void askToRemove(src)}
                      className="text-zinc-500 hover:text-red-400 p-1 cursor-pointer shrink-0"
                      title={t('remove_the_folder_from_the_sources')}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {src.enabled && unavailableSources.some((s) => s.id === src.id && s.path === src.path) && (
                    <p className="mt-1 text-amber-200">{t('this_folder_cannot_be_read_now_so')}</p>
                  )}
                  {removing?.source === src && (
                    <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 text-amber-200">
                      <span>
                        {tp(removing.count, 'maps_of_this_folder_have_your_rating')}{' '}
                        {removing.returns
                          ? t('they_come_back_when_you_add_the_same')
                          : t('they_will_not_come_back_when_you_add')}
                      </span>
                      <button type="button" onClick={() => removeSource(src)} className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer">{t('remove_it_from_the_list')}</button>
                      <button type="button" onClick={() => setRemoving(null)} className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">{t('cancel')}</button>
                    </div>
                  )}
                  </div>
                ))}
              </div>
            )}

            <details className="bg-zinc-950/40 border border-zinc-800 rounded-lg">
              <summary className="px-3 py-2 font-semibold text-zinc-300 cursor-pointer">{t('look_into_a_map_pack_and_add_its_maps')}</summary>
              <div className="px-3 pb-3">
                <ArchiveInspector onMetaUpdated={packExtracted} onBusy={setExtracting} />
              </div>
            </details>
            </div>
          </details>

          <h3 id="settings-language" className="pt-3 border-t border-zinc-800 text-zinc-400">{t('what_you_change_below_works_at_once')}</h3>
          <LanguagePicker disabled={saving} beforeChange={(change) => (unsaved ? setAsking(() => change) : change())} />
          {typeof asking === 'function' && (
            <UnsavedQuestion discard={t('change_the_language_without_saving')} onDiscard={asking} onKeep={() => setAsking(null)} />
          )}

          <WatchFolders />

          <div id="settings-management" className="pt-3 border-t border-zinc-800">
            <div className="flex items-center gap-1.5 font-semibold text-zinc-200 mb-1.5">
              <FolderCog className="w-4 h-4 text-emerald-400" />
              {t('map_management')}
            </div>
            <label className="flex items-start gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={management.enabled}
                disabled={saving || managementBusy}
                onChange={(e) => void changeManagement({ enabled: e.target.checked })}
                className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
              />
              <span>
                <span className="font-medium text-zinc-200">{t('allow_renaming_and_deleting_map_files')}</span>
                <span className="block text-[11px] text-zinc-400">
                  {t('adds_rename_f2_and_delete_del_to_the_map')}
                </span>
              </span>
            </label>
            <label className={'mt-2 flex items-start gap-2 text-zinc-300 ' + (management.enabled ? 'cursor-pointer' : 'opacity-50')}>
              <input
                type="checkbox"
                checked={management.atOnce}
                disabled={!management.enabled || saving || managementBusy}
                onChange={(e) => void changeManagement({ atOnce: e.target.checked })}
                className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
              />
              <span>
                <span className="font-medium text-zinc-200">{t('delete_at_once_without_a_question')}</span>
                <span className="block text-[11px] text-zinc-400">
                  {t('del_moves_the_map_to_the_bin_and_shows')}
                </span>
              </span>
            </label>
            {managementError && <p className="mt-1 text-red-300" role="alert">{managementError}</p>}
          </div>

          <div id="settings-copies"><OwnWorkPanel onRestored={(meta) => {
            // The folders in this window are those of before
            initializedForOpenRef.current = false;
            onRestored(meta);
          }} /></div>

          <div className="pt-3 border-t border-zinc-800">
            <p className="flex items-center gap-1.5 font-semibold text-zinc-200 mb-1.5">
              <Cpu className="w-4 h-4 text-emerald-400" />
              {t('ai_training')}
            </p>
            <p className="text-[11px] text-zinc-400">
              {t('here_the_program_learns_from_your_maps')}
            </p>
            <a href="/admin" target="_blank" rel="noopener" className="mt-1.5 inline-block rounded-md bg-zinc-800 px-3 py-1.5 font-medium text-zinc-100 hover:bg-zinc-700">{t('open_the_ai_training')} ↗</a>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-between gap-3">
          {asking === 'close' ? (
            <UnsavedQuestion onDiscard={onClose} onKeep={() => setAsking(null)} />
          ) : (
            <span role="alert" className="text-xs text-red-300">{error}</span>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={saving || extracting}
              onClick={handleSave}
              className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-bold text-white cursor-pointer"
            >
              {saving ? t('scanning') : t('save_the_folders_and_read_them')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
