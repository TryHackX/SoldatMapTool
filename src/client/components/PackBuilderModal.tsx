import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PackBuildOptions,
  PackPreset,
  PackPreviewResponse,
} from '@shared/apiTypes';
import { locale, t, tp, tr } from '../i18n';
import { jobRequest, postJob } from '../utils/jobRequest';
import {
  formatBytes,
  openPathInExplorer,
  pickSystemFolder,
  reasonOf,
} from '../utils/mapCache';
import { useModalDismiss } from '../utils/useModalDismiss';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FolderOpen,
  Layers,
  Package,
  Save,
  Search,
  Trash2,
  PackagePlus,
  X,
} from 'lucide-react';

interface PackBuilderModalProps {
  open: boolean;
  onClose: () => void;
  packMapIds: string[];
  /** The name of a pack made from the filters of the list */
  suggestedName?: string;
  getMapLabelById: (id: string) => string;
  onRemoveMapFromPack: (id: string) => void;
  onClearPack: () => void;
  /** Maps the list of the main window shows with its filters */
  shownCount: number;
  onAddAllShown: () => Promise<void>;
}

const MAX_RENDERED_CART_ITEMS = 250;
const USUAL_NAME = 'Soldat_MapPack';
/** From this many maps on the size is said before the pack is built */
const LARGE_PACK = 500;

export const PackBuilderModal: React.FC<PackBuilderModalProps> = ({
  open,
  onClose,
  packMapIds,
  suggestedName,
  getMapLabelById,
  onRemoveMapFromPack,
  onClearPack,
  shownCount,
  onAddAllShown,
}) => {
  const [packName, setPackName] = useState(USUAL_NAME);
  // Follows the name when its field loses focus: the preview needs it only for the names of the generated lists
  const [previewName, setPreviewName] = useState(packName);
  // A name of a filter goes with its maps, a name he typed stays
  const suggested = useRef<string>(undefined);
  useEffect(() => {
    if (!open || suggestedName === suggested.current) return;
    if (suggestedName || packName === suggested.current) {
      setPackName(suggestedName ?? USUAL_NAME);
      setPreviewName(suggestedName ?? USUAL_NAME);
    }
    suggested.current = suggestedName;
  }, [open, suggestedName]);
  /** The size of a large pack is on the screen, and it waits for his yes */
  const [asking, setAsking] = useState(false);
  const [outputFormat, setOutputFormat] = useState<'zip' | 'smap' | 'folder'>('zip');
  const [splitBy, setSplitBy] = useState<'none' | 'mode' | 'prefix'>('none');
  const [excludeVanillaAssets, setExcludeVanillaAssets] = useState(true);
  const [excludeUnusedScenery, setExcludeUnusedScenery] = useState(true);
  const [includePngOverrides, setIncludePngOverrides] = useState(true);
  const [includeEdgeTextures, setIncludeEdgeTextures] = useState(true);
  const [fixLinuxCase, setFixLinuxCase] = useState(true);
  const [generateMapsListTxt, setGenerateMapsListTxt] = useState(true);
  const [generateReadmeManifest, setGenerateReadmeManifest] = useState(true);
  const [generateCrcManifest, setGenerateCrcManifest] = useState(true);

  // Saved option sets (data/pack-presets.json)
  const [presets, setPresets] = useState<PackPreset[]>([]);
  const [selectedPresetName, setSelectedPresetName] = useState('');
  const [newPresetName, setNewPresetName] = useState('');
  const [presetError, setPresetError] = useState<string | null>(null);
  const [customOutputFolder, setCustomOutputFolder] = useState('');

  const [preview, setPreview] = useState<PackPreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [fileTreeFilter, setFileTreeFilter] = useState('');
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState<{ text: string; retry?: { replaceFile?: string } } | null>(null);
  // The .smap in the output folder that the next build would replace, until the owner agrees or changes an option
  const [existingFile, setExistingFile] = useState<string | null>(null);
  // Kept apart from build errors: a later successful preview clears it, and a failed one never leaves the old
  // preview on screen for the new options
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [buildResult, setBuildResult] = useState<{
    outputPath: string;
    fileName: string;
    sizeBytes: number;
    fileCount: number;
    splitArchiveCount?: number;
    downloadUrl: string | null;
    warnings?: string[];
  } | null>(null);

  const contents = useMemo(
    () => ({
      mapIds: packMapIds,
      outputFormat,
      splitBy: outputFormat === 'zip' ? splitBy : 'none',
      excludeVanillaAssets,
      excludeUnusedScenery,
      includePngOverrides,
      includeEdgeTextures,
      fixLinuxCase,
      generateMapsListTxt,
      generateReadmeManifest,
      generateCrcManifest,
    }),
    [
      packMapIds,
      outputFormat,
      splitBy,
      excludeVanillaAssets,
      excludeUnusedScenery,
      includePngOverrides,
      includeEdgeTextures,
      fixLinuxCase,
      generateMapsListTxt,
      generateReadmeManifest,
      generateCrcManifest,
    ]
  );
  const options: PackBuildOptions = { ...contents, packName, customOutputFolder: customOutputFolder || undefined };

  useEffect(() => {
    setExistingFile(null);
    setBuildError(null);
    setAsking(false);
  }, [contents, packName, customOutputFolder]);

  useEffect(() => {
    if (!open) return;
    fetch('/api/pack-presets')
      .then((r) => (r.ok ? r.json() : { presets: [] }))
      .then((d) => setPresets(Array.isArray(d.presets) ? d.presets : []))
      .catch(() => setPresets([]));
  }, [open]);

  const applyPreset = (name: string) => {
    setSelectedPresetName(name);
    const preset = presets.find((p) => p.name === name);
    if (!preset) return;
    const o = preset.options;
    setPackName(o.packName);
    setPreviewName(o.packName);
    setOutputFormat(o.outputFormat);
    setSplitBy(o.splitBy === 'prefix' || o.splitBy === 'mode' ? o.splitBy : 'none');
    setExcludeVanillaAssets(o.excludeVanillaAssets);
    setExcludeUnusedScenery(o.excludeUnusedScenery);
    setIncludePngOverrides(o.includePngOverrides);
    setIncludeEdgeTextures(o.includeEdgeTextures);
    setFixLinuxCase(o.fixLinuxCase);
    setGenerateMapsListTxt(o.generateMapsListTxt);
    setGenerateReadmeManifest(o.generateReadmeManifest);
    setGenerateCrcManifest(o.generateCrcManifest !== false);
    setCustomOutputFolder(o.customOutputFolder ?? '');
    setPresetError(null);
  };

  const presetRequest = async (method: 'POST' | 'DELETE', name: string) => {
    setPresetError(null);
    try {
      const { mapIds: _mapIds, ...presetOptions } = options;
      const data = await (method === 'POST'
        ? postJob<{ presets: PackPreset[] }>('/api/pack-presets', { name, options: presetOptions })
        : jobRequest<{ presets: PackPreset[] }>(`/api/pack-presets/${encodeURIComponent(name)}`, { method }));
      setPresets(data.presets);
      setSelectedPresetName(method === 'POST' ? name.trim() : '');
      if (method === 'POST') setNewPresetName('');
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : String(err));
    }
  };

  // Waits for a pause between changes: the preview of the whole library takes the server seconds
  useEffect(() => {
    if (!open) return;
    if (packMapIds.length === 0) {
      setPreview(null);
      setPreviewError(null);
      setLoadingPreview(false);
      return;
    }

    const controller = new AbortController();
    setLoadingPreview(true);
    const timer = setTimeout(() => {
      postJob<PackPreviewResponse>('/api/packs/preview', { ...contents, packName: previewName }, controller.signal)
        .then((data) => {
          setPreviewError(null);
          setPreview(data);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          setPreviewError(err.status ? err.message : t('could_not_load_the_pack_preview'));
          setPreview(null);
        })
        .finally(() => {
          // An aborted (superseded) request must not hide the spinner of the request that replaced it
          if (!controller.signal.aborted) setLoadingPreview(false);
        });
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, contents, previewName, packMapIds.length]);

  const backdropProps = useModalDismiss(open, onClose, building);
  if (!open) return null;

  const filteredPreviewFiles = (preview?.files || []).filter((f) =>
    f.archivePath.toLowerCase().includes(fileTreeFilter.trim().toLowerCase())
  );

  const large = packMapIds.length > LARGE_PACK;
  const visibleCartIds = packMapIds.slice(0, MAX_RENDERED_CART_ITEMS);
  const hiddenCartCount = Math.max(0, packMapIds.length - visibleCartIds.length);

  const handleBuildPack = async (replaceFile?: string) => {
    setBuilding(true);
    setBuildError(null);
    setBuildResult(null);
    setExistingFile(null);
    setAsking(false);
    try {
      const res = await fetch('/api/packs/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...options, replaceFile }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.existingFile) {
        setExistingFile(data.existingFile);
        return;
      }
      if (!res.ok || !data.outputPath) {
        // 423: another program holds the file, which passes once that program lets go
        setBuildError({ text: data.error || t('could_not_build_the_pack'), retry: res.status === 423 ? { replaceFile } : undefined });
        return;
      }
      setBuildResult(data);
    } catch (err) {
      setBuildError({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBuilding(false);
    }
  };

  return (
    <div
      {...backdropProps}
      aria-label={t('map_pack_builder')}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full max-w-5xl h-[86vh] flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/60">
          <div className="flex items-center gap-2">
            <Package className="w-5 h-5 text-violet-400" />
            <h2 className="text-base font-bold text-zinc-100">{t('map_pack_builder')}</h2>
          </div>

          <button
            onClick={onClose}
            aria-label={t('close_the_map_pack_builder')}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-12 divide-x divide-zinc-800">
          {/* Left Settings & Selected Maps */}
          <div className="col-span-5 flex flex-col min-h-0 p-4 space-y-3.5 overflow-y-auto">
            {/* Selected Maps List, capped: thousands of rows would slow every key press down */}
            <div className="flex-1 min-h-48 flex flex-col">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-zinc-300">
                  {t('selected_maps_2', { count: packMapIds.length.toLocaleString(locale) })}
                </span>
                {packMapIds.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearPack}
                    className="text-[11px] text-red-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" /> {t('clear_list')}
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto bg-zinc-950/70 border border-zinc-800 rounded-lg divide-y divide-zinc-800/60">
                {packMapIds.length === 0 ? (
                  <div className="p-4 text-center text-xs text-zinc-500">{t('no_maps_yet')}</div>
                ) : (
                  <>
                    {visibleCartIds.map((id) => (
                      <div
                        key={id}
                        className="px-2.5 py-1.5 flex items-center justify-between text-xs"
                      >
                        <span className="font-mono text-zinc-200 truncate">
                          {getMapLabelById(id)}
                        </span>
                        <button
                          onClick={() => onRemoveMapFromPack(id)}
                          className="text-zinc-500 hover:text-red-400 px-1 cursor-pointer"
                          title={t('remove_from_pack')}
                          aria-label={t('remove_from_pack') + ': ' + getMapLabelById(id)}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                    {hiddenCartCount > 0 && (
                      <div className="px-2.5 py-2 text-center text-[11px] text-zinc-400 bg-zinc-900/50">
                        {tp(hiddenCartCount, 'and_more_maps_in_the_cart', {
                          n: hiddenCartCount.toLocaleString(locale),
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="space-y-3 shrink-0">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  {t('pack_name')}
                </label>
                <input
                  type="text"
                  value={packName}
                  onChange={(e) => setPackName(e.target.value)}
                  onBlur={() => setPreviewName(packName)}
                  aria-label={t('pack_name')}
                  placeholder={t('e_g_ctf_tournament_pack_2026')}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-3 py-1.5 text-xs text-zinc-100 font-mono focus:outline-none focus:border-violet-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">
                  {t('file_format')}
                </label>
                <div className="grid grid-cols-3 gap-1.5 text-xs">
                  {[
                    { id: 'zip', label: t('zip_classic') },
                    { id: 'smap', label: '.SMAP (1.8)' },
                    { id: 'folder', label: t('folder') },
                  ].map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      onClick={() => setOutputFormat(fmt.id as 'zip' | 'smap' | 'folder')}
                      className={`py-1.5 px-2 rounded-md border font-medium transition-colors cursor-pointer ${
                        outputFormat === fmt.id
                          ? 'bg-violet-500/20 border-violet-500 text-violet-200'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <details className="shrink-0 bg-zinc-950/40 border border-zinc-800 rounded-lg">
              <summary className="px-3 py-2 text-xs font-semibold text-zinc-300 cursor-pointer">{t('more')}</summary>
              <div className="px-3 pb-3 space-y-3">
                <div className="bg-zinc-950/60 border border-zinc-800 rounded-lg p-2.5 space-y-1.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-zinc-400 shrink-0">{t('saved_options')}</span>
                    <select
                      value={selectedPresetName}
                      onChange={(e) => applyPreset(e.target.value)}
                      aria-label={t('choose_saved_options_for_the_pack')}
                      className="flex-1 min-w-0 bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-violet-500"
                    >
                      <option value="">{presets.length ? t('choose_saved_options') : t('no_saved_options')}</option>
                      {presets.map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!selectedPresetName}
                      onClick={() => presetRequest('DELETE', selectedPresetName)}
                      title={t('delete_the_chosen_options')}
                      aria-label={t('delete_the_chosen_options')}
                      className="p-1.5 rounded bg-zinc-800 hover:bg-red-500/25 text-zinc-400 hover:text-red-300 disabled:opacity-30 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newPresetName}
                      onChange={(e) => setNewPresetName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newPresetName.trim()) presetRequest('POST', newPresetName);
                      }}
                      placeholder={t('name_of_the_options_e_g_ctf_server')}
                      aria-label={t('name_of_the_new_options')}
                      className="flex-1 min-w-0 bg-zinc-900 border border-zinc-800 rounded px-2 py-1 text-zinc-200 focus:outline-none focus:border-violet-500"
                    />
                    <button
                      type="button"
                      disabled={!newPresetName.trim()}
                      onClick={() => presetRequest('POST', newPresetName)}
                      title={t('save_the_current_options_without_the_map')}
                      className="px-2 py-1 rounded bg-violet-600/80 hover:bg-violet-500 text-white flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" /> {t('save')}
                    </button>
                  </div>
                  {presetError && <div className="text-[11px] text-red-300">{presetError}</div>}
                </div>

                {outputFormat === 'zip' && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-300 mb-1 flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-violet-400" />
                      {t('split_into_separate_zip_archives')}
                    </label>
                    <select
                      value={splitBy}
                      onChange={(e) => setSplitBy(e.target.value as 'none' | 'mode' | 'prefix')}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-violet-500"
                    >
                      <option value="none">{t('one_combined_zip_pack')}</option>
                      <option value="mode">
                        {t('separate_zip_packs_by_game_mode_rscs')}
                      </option>
                      <option value="prefix">
                        {t('separate_zip_packs_for_each_prefix_ctf')}
                      </option>
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    {tr('folder_to_save_in_normally_path', {
                      path: <code className="text-zinc-400">exports/packs</code>,
                    })}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={customOutputFolder}
                      onChange={(e) => setCustomOutputFolder(e.target.value)}
                      placeholder={t('default_project_folder_exports_packs')}
                      className="flex-1 bg-zinc-950 border border-zinc-800 rounded-md px-2.5 py-1.5 text-xs text-zinc-200 font-mono focus:outline-none focus:border-violet-500"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const chosen = await pickSystemFolder(t('choose_the_folder_to_save_the_map_pack'));
                        if (chosen) setCustomOutputFolder(chosen);
                      }}
                      className="px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 shrink-0 cursor-pointer"
                    >
                      {t('choose')}
                    </button>
                  </div>
                </div>

                <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-lg p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    {t('what_goes_into_the_pack')}
                  </div>

                  <PackOptionCheckbox
                    checked={excludeVanillaAssets}
                    onChange={setExcludeVanillaAssets}
                    label={t('skip_default_soldat_textures')}
                    hint={t('recommended_does_not_duplicate_files')}
                  />
                  <PackOptionCheckbox
                    checked={excludeUnusedScenery}
                    onChange={setExcludeUnusedScenery}
                    label={t('remove_unused_scenery_entries_2')}
                    hint={t('the_maps_in_the_pack_get_a_shorter')}
                  />
                  <PackOptionCheckbox
                    checked={fixLinuxCase}
                    onChange={setFixLinuxCase}
                    label={t('fix_letter_case_for_linux_servers')}
                    hint={t(
                      'file_names_in_the_zip_exactly'
                    )}
                  />
                  <PackOptionCheckbox
                    checked={includePngOverrides}
                    onChange={setIncludePngOverrides}
                    label={t('include_hd_versions_png')}
                  />
                  <PackOptionCheckbox
                    checked={includeEdgeTextures}
                    onChange={setIncludeEdgeTextures}
                    label={t('include_custom_edges_textures_edges')}
                  />
                  {/* A .smap carries one map and its files only, so the build leaves these three out */}
                  <PackOptionCheckbox
                    checked={generateMapsListTxt}
                    onChange={setGenerateMapsListTxt}
                    disabled={outputFormat === 'smap'}
                    label={t('generate_a_map_list_for_the_server')}
                  />
                  <PackOptionCheckbox
                    checked={generateReadmeManifest}
                    onChange={setGenerateReadmeManifest}
                    disabled={outputFormat === 'smap'}
                    label={t('include_readme_pack_txt_with_a_list')}
                  />
                  <PackOptionCheckbox
                    checked={generateCrcManifest}
                    onChange={setGenerateCrcManifest}
                    disabled={outputFormat === 'smap'}
                    label={t('include_a_list_of_the_checksums')}
                    hint={outputFormat === 'smap' ? t('a_smap_file_holds_only_the_map') : undefined}
                  />
                </div>
              </div>
            </details>
          </div>

          {/* Right Column: Live File Tree Preview, Audit & Build Trigger */}
          <div className="col-span-7 flex flex-col min-h-0 p-4 space-y-3">
            {packMapIds.length === 0 && (
              <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 text-center text-sm text-zinc-300 bg-zinc-950 border border-zinc-800 rounded-lg p-6">
                <p>{t('tick_maps_in_the_list_or_add_all_maps')}</p>
                {shownCount > 0 && (
                  <button
                    type="button"
                    onClick={() => onAddAllShown().catch((err) => setBuildError({ text: t('could_not_select_the_maps_error', { error: reasonOf(err) }) }))}
                    className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                  >
                    <PackagePlus className="w-4 h-4" />
                    {tp(shownCount, 'add_the_maps_shown_in_the_list', {
                      n: shownCount.toLocaleString(locale),
                    })}
                  </button>
                )}
              </div>
            )}

            {/* Summary Metrics */}
            {packMapIds.length > 0 && <div className="grid grid-cols-4 gap-2">
              <MetricBox
                label={t('total_files')}
                value={(preview?.totalFilesCount ?? 0).toLocaleString(locale)}
              />
              <MetricBox
                label={t('size_uncompressed')}
                value={formatBytes(preview?.totalUncompressedBytes ?? 0)}
              />
              <MetricBox
                label={t('files_left_out')}
                value={(
                  (preview?.skippedVanillaCount ?? 0) +
                  (preview?.skippedUnusedSceneryCount ?? 0)
                ).toLocaleString(locale)}
              />
              <MetricBox
                label={t('linux_case_fixes')}
                value={String(preview?.caseFixedCount ?? 0)}
              />
            </div>}

            {/* Split Packs Preview */}
            {preview?.splitGroupsPreview && preview.splitGroupsPreview.length > 0 && (
              <div className="bg-violet-950/35 border border-violet-500/35 rounded-lg p-2.5 max-h-28 overflow-y-auto">
                <div className="text-xs font-semibold text-violet-200 mb-1">
                  {tp(
                    preview.splitGroupsPreview.length,
                    'separate_zip_packs_will_be_created'
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {preview.splitGroupsPreview.map((g) => (
                    <span
                      key={g.groupKey}
                      className="px-2 py-0.5 rounded bg-zinc-950/80 border border-violet-500/30 font-mono text-[10px] text-violet-200"
                    >
                      {g.packFileName} ({g.mapCount})
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Same archive path, different files on disk */}
            {preview && preview.collisionWarnings?.length > 0 && (
              <div className="bg-orange-950/40 border border-orange-600/40 rounded-lg p-2.5 max-h-24 overflow-y-auto">
                <div className="text-xs font-semibold text-orange-300 mb-1">
                  {t('file_name_collisions_only_one_version', {
                    count: preview.collisionWarnings.length,
                  })}
                </div>
                <div className="space-y-0.5 text-[10px] font-mono text-orange-200/90">
                  {preview.collisionWarnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              </div>
            )}

            {/* Missing Asset Warnings */}
            {preview && preview.missingWarningsCount > 0 && (
              <div className="bg-amber-950/50 border border-amber-600/40 rounded-lg p-2.5 max-h-28 overflow-y-auto">
                <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5 mb-1">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {t('warning_missing_files_detected_on_disk', { count: preview.missingWarningsCount })}
                </div>
                <p className="mb-1 text-[11px] text-amber-100">{t('the_pack_includes_these_maps_with_a_file')}</p>
                <div className="space-y-0.5 text-[11px] font-mono text-amber-200/90">
                  {preview.missingWarnings.map((w, i) => (
                    <div key={i}>
                      • {t('map_missing_file', { map: w.mapName, file: `${w.category}/${w.referencedName}` })}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Searchable Archive File Tree */}
            {packMapIds.length > 0 && <div className="flex-1 min-h-0 flex flex-col bg-zinc-950 border border-zinc-800 rounded-lg overflow-hidden">
              <div className="px-3 py-2 border-b border-zinc-800 flex items-center justify-between gap-2 bg-zinc-900/50">
                <span className="text-xs font-semibold text-zinc-300">
                  {t('archive_contents_preview', {
                    count: `${filteredPreviewFiles.length}${preview?.filesTruncated ? '+' : ''}`,
                  })}
                  {loadingPreview ? ` • ${t('recalculating')}` : ''}
                </span>
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={fileTreeFilter}
                    onChange={(e) => setFileTreeFilter(e.target.value)}
                    placeholder={t('filter_by_path')}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded pl-7 pr-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-violet-500"
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-zinc-900 font-mono text-[11px]">
                {filteredPreviewFiles.length === 0 ? (
                  <div className="p-6 text-center text-zinc-500 font-sans text-xs">
                    {t('no_files_to_show')}
                  </div>
                ) : (
                  filteredPreviewFiles.map((f) => (
                    <div
                      key={f.archivePath}
                      className="px-3 py-1.5 flex items-center justify-between hover:bg-zinc-900/60"
                    >
                      <div className="min-w-0 pr-3">
                        <div className="text-zinc-200 truncate">{f.archivePath}</div>
                        {f.caseAliasOf ? (
                          <div className="text-[10px] text-orange-300">
                            {t('second_spelling_for_linux_same_file', {
                              name: f.caseAliasOf.split('/').pop() ?? '',
                            })}
                          </div>
                        ) : (
                          f.caseRenamedFrom && (
                            <div className="text-[10px] text-orange-300">
                              {t('linux_fix_from_name', { name: f.caseRenamedFrom })}
                            </div>
                          )
                        )}
                      </div>
                      <div className="flex items-center gap-3 shrink-0 text-zinc-400">
                        <span
                          title={t('sample_maps_maps', { maps: (f.sampleMaps || []).join(', ') })}
                          className="text-[10px] bg-zinc-900 px-1.5 py-0.5 rounded text-zinc-400"
                        >
                          {tp(f.usedByMapsCount, 'maps_4')}
                        </span>
                        <span className="w-16 text-right">{formatBytes(f.sizeBytes)}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>}

            {/* Build Result Banner */}
            {(buildError || previewError) && (
              <div role="alert" className="bg-red-950/80 border border-red-700 rounded-lg px-3 py-2 text-xs text-red-200 flex items-center justify-between gap-3">
                <span>{buildError?.text ?? previewError}</span>
                {buildError?.retry && (
                  <button type="button" onClick={() => void handleBuildPack(buildError.retry?.replaceFile)}
                    className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 shrink-0 cursor-pointer">{t('try_again')}</button>
                )}
              </div>
            )}

            {existingFile && (
              <div className="bg-amber-950/50 border border-amber-600/40 rounded-lg p-3 space-y-2 text-xs text-amber-100">
                <div>{t('this_folder_already_has_the_file_file', { file: existingFile })}</div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setExistingFile(null)}
                    className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">{t('cancel')}</button>
                  <button type="button" onClick={() => void handleBuildPack(existingFile)}
                    className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer">{t('replace_the_file')}</button>
                </div>
              </div>
            )}

            {buildResult && buildResult.warnings && buildResult.warnings.length > 0 && (
              <div className="bg-amber-950/50 border border-amber-600/40 rounded-lg p-2.5 max-h-24 overflow-y-auto text-[10px] font-mono text-amber-200/90">
                <div className="text-xs font-semibold font-sans text-amber-300 mb-1">
                  {t('notes_on_the_pack', { count: buildResult.warnings.length })}
                </div>
                {buildResult.warnings.map((w, i) => (
                  <div key={i}>• {w}</div>
                ))}
              </div>
            )}

            {buildResult && (
              <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-lg p-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-emerald-200 truncate">
                      {buildResult.splitArchiveCount
                        ? tp(
                            buildResult.splitArchiveCount,
                            'created_separate_zip_packs_size',
                            { size: formatBytes(buildResult.sizeBytes) }
                          )
                        : t('created_name_size', {
                            name: buildResult.fileName,
                            size: formatBytes(buildResult.sizeBytes),
                          })}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-400 truncate">
                      {buildResult.outputPath}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openPathInExplorer(buildResult.outputPath)}
                    className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-100 flex items-center gap-1 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> {t('show_folder')}
                  </button>
                  {buildResult.downloadUrl && (
                    <a
                      href={buildResult.downloadUrl}
                      download={buildResult.fileName}
                      className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" /> {t('download')}
                    </a>
                  )}
                </div>
              </div>
            )}

            {asking && preview && (
              <div className="bg-violet-950/35 border border-violet-500/35 rounded-lg p-3 space-y-2 text-xs text-violet-100">
                <div>{t('this_is_a_large_pack_maps_with_files', {
                  maps: tp(packMapIds.length, 'maps_4', { n: packMapIds.length.toLocaleString(locale) }),
                  files: tp(preview.totalFilesCount, 'files_2', { n: preview.totalFilesCount.toLocaleString(locale) }), size: formatBytes(preview.totalUncompressedBytes),
                })}</div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setAsking(false)}
                    className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">{t('cancel')}</button>
                  <button type="button" onClick={() => void handleBuildPack()}
                    className="px-3 py-1.5 rounded bg-violet-600 hover:bg-violet-500 text-white font-semibold cursor-pointer">{t('build_it')}</button>
                </div>
              </div>
            )}

            {/* Build Action Footer */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => { if (large && preview) setAsking(true); else void handleBuildPack(); }}
                disabled={building || asking || packMapIds.length === 0 || (large && loadingPreview)}
                className="px-5 py-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-violet-950/50 transition-all cursor-pointer"
              >
                <Archive className="w-4 h-4" />
                {building
                  ? t('building_the_pack')
                  : large && loadingPreview
                  ? t('counting_the_size')
                  : splitBy !== 'none' && outputFormat === 'zip'
                  ? tp(packMapIds.length, 'build_separate_packs_maps', {
                      n: packMapIds.length.toLocaleString(locale),
                    })
                  : tp(packMapIds.length, 'build_the_pack_maps', {
                      n: packMapIds.length.toLocaleString(locale),
                    })}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const PackOptionCheckbox: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}> = ({ checked, onChange, label, hint, disabled }) => (
  <label className={'flex items-start gap-2 ' + (disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}>
    <input
      type="checkbox"
      checked={checked && !disabled}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-violet-500"
    />
    <div>
      <div className="text-xs text-zinc-200 leading-snug">{label}</div>
      {hint && <div className="text-[10px] text-zinc-500 leading-snug">{hint}</div>}
    </div>
  </label>
);

const MetricBox: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2.5">
    <div className="text-[10px] text-zinc-500 truncate">{label}</div>
    <div className="font-mono text-sm font-bold text-zinc-100 mt-0.5">{value}</div>
  </div>
);
