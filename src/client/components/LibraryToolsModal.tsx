import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CaseMismatchReport,
  DuplicateGroup,
  DuplicatesResponse,
  FirstNamesResult,
  IndexMetaResponse,
  LibraryMoveResult,
  LibraryRestoreResult,
  LibrarySwapResult,
  UnusedSceneryReport,
} from '@shared/apiTypes';
import { withNames } from '@shared/nearCopyTypes';
import { locale, t, tp, tr, tText } from '../i18n';
import { recordText, takenText } from '../utils/carriedRecords';
import { jobRequest, postJob } from '../utils/jobRequest';
import { formatBytes, openPathInExplorer } from '../utils/mapCache';
import { useModalDismiss } from '../utils/useModalDismiss';
import { ArchiveCleanerPanel } from './ArchiveCleanerPanel';
import { DeletedMapsPanel, useDeletedMaps } from './DeletedMapsPanel';
import { FaultsPanel } from './FaultsPanel';
import { NearCopiesPanel, useNearCopies } from './NearCopiesPanel';
import { SimilarPictures, type SimilarityScope } from './MapSimilarityModal';
import { RandomNamesPanel } from './RandomNamesPanel';
import { ResultBox } from './ResultBox';
import type { LibraryNote } from './UndoBar';
import { AlertTriangle, Archive, CaseSensitive, CheckCircle2, ChevronDown, Columns2, Copy, FolderOpen, ImageOff, Images, PencilLine, RefreshCw, Trash2, Wrench, X } from 'lucide-react';

export type LibraryToolsTab = 'duplicates' | 'near' | 'unused' | 'deleted' | 'faults' | 'names' | 'pictures' | 'case' | 'archive';
/** Tabs that load what they show themselves */
const OWN_PANEL: LibraryToolsTab[] = ['near', 'deleted', 'faults', 'names', 'pictures', 'archive'];

interface LibraryToolsModalProps {
  open: boolean;
  initialTab: LibraryToolsTab;
  /** Opens with a search for maps of the same ground */
  sameGround?: boolean;
  libraryReady: boolean;
  /** Maps of the library whose file is there more than once */
  exactCopies?: number;
  onClose: () => void;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  /** Maps moved out of the library here (`partial`: some of them failed), so the pack selection can drop them */
  onMapsRemoved?: (attempted: string[], partial: boolean, result: LibraryMoveResult) => void;
  /** Maps got their first names back here */
  onMapsRenamed?: (result: FirstNamesResult) => void;
  onMapsRestored?: (result: LibraryRestoreResult) => void;
  /** Deleted maps took the places of their copies here */
  onMapsSwapped?: (result: LibrarySwapResult) => void;
  /** Counts the deletions undone in the bar at the bottom edge */
  undone?: number;
  /** So many steps can still be undone there */
  depth?: number;
  /** A step that moved no file, for that bar, and what undoes the step it offers */
  onStep?: (note: LibraryNote) => void;
  onUndo?: () => void;
  /** The maps whose scenery pictures the search for similar ones can start from */
  similarity: SimilarityScope;
}

const GROUPS_PAGE = 150;
const UNUSED_PAGE = 400;

async function getJson<T>(url: string, isValid: (data: T) => boolean): Promise<T> {
  const data = await jobRequest<T>(url);
  if (!isValid(data)) throw new Error('HTTP 200');
  return data;
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(locale);
}

export const LibraryToolsModal: React.FC<LibraryToolsModalProps> = ({ open, initialTab, sameGround, libraryReady, exactCopies = 0, onClose, onMetaUpdated, onMapsRemoved, onMapsRenamed, onMapsRestored, onMapsSwapped, undone = 0, depth = 0, onStep, onUndo, similarity }) => {
  const [tab, setTab] = useState<LibraryToolsTab>(initialTab);
  const [more, setMore] = useState(false);
  const nearCopies = useNearCopies(undone, depth);
  const deletedMaps = useDeletedMaps();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Why the list of a tab could not be loaded, until it is loaded again
  const [loadErrors, setLoadErrors] = useState<Partial<Record<LibraryToolsTab, string>>>({});
  const [result, setResult] = useState<LibraryMoveResult | null>(null);
  const [confirming, setConfirming] = useState(false);

  // Duplicates
  const [dups, setDups] = useState<DuplicatesResponse | null>(null);
  const [keepByGroup, setKeepByGroup] = useState<Record<string, string>>({});
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => new Set());
  const [groupsShown, setGroupsShown] = useState(GROUPS_PAGE);

  // Unused sceneries
  const [unused, setUnused] = useState<UnusedSceneryReport | null>(null);
  const [selectedNames, setSelectedNames] = useState<Set<string>>(() => new Set());
  const [unusedShown, setUnusedShown] = useState(UNUSED_PAGE);

  // Letter case of file names (Linux)
  const [caseReport, setCaseReport] = useState<CaseMismatchReport | null>(null);
  const [selectedCase, setSelectedCase] = useState<Set<string>>(() => new Set());

  const loadFailed = (which: LibraryToolsTab) => (err: unknown) =>
    setLoadErrors((prev) => ({ ...prev, [which]: err instanceof Error ? err.message : String(err) }));

  const loadDuplicates = () => {
    getJson<DuplicatesResponse>('/api/library/duplicates', (d) => Array.isArray(d?.groups))
      .then((d) => {
        setDups(d);
        setKeepByGroup(Object.fromEntries(d.groups.map((g) => [g.suggestedKeepId, g.suggestedKeepId])));
        // Exact copies (one name) are pre-selected; groups with different names stay untouched by default
        setSelectedGroups(new Set(d.groups.filter((g) => g.sameName).map((g) => g.suggestedKeepId)));
        setGroupsShown(GROUPS_PAGE);
      })
      .catch(loadFailed('duplicates'));
  };

  const loadUnused = () => {
    getJson<UnusedSceneryReport>('/api/library/unused-scenery', (d) => Array.isArray(d?.items))
      .then((d) => {
        setUnused(d);
        setSelectedNames(new Set());
        setUnusedShown(UNUSED_PAGE);
      })
      .catch(loadFailed('unused'));
  };

  const loadCase = () => {
    getJson<CaseMismatchReport>('/api/library/case-mismatches', (d) => Array.isArray(d?.files))
      .then((d) => {
        setCaseReport(d);
        // Renaming to the one spelling all maps use is safe, so every such file starts selected
        setSelectedCase(new Set(d.files.filter((f) => f.renameTo).map(caseKey)));
      })
      .catch(loadFailed('case'));
  };

  const loadTab = (which: LibraryToolsTab) => {
    setError(null);
    setLoadErrors((prev) => ({ ...prev, [which]: undefined }));
    if (which === 'duplicates') loadDuplicates();
    else if (which === 'unused') loadUnused();
    else if (which === 'case') loadCase();
  };

  // The modal stays mounted between openings: every opening starts from fresh lists (maps and files change)
  const wasOpenRef = useRef(false);
  const loadedRef = useRef({ duplicates: false, unused: false, case: false });
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    let which = tab;
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      loadedRef.current = { duplicates: false, unused: false, case: false };
      which = initialTab;
      setTab(initialTab);
      setMore(false);
      setDups(null);
      setUnused(null);
      setCaseReport(null);
      setLoadErrors({});
      setResult(null);
      setError(null);
      setConfirming(false);
    }
    if ((which === 'duplicates' || which === 'unused' || which === 'case') && !loadedRef.current[which]) {
      loadedRef.current[which] = true;
      loadTab(which);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, initialTab]);

  useEffect(() => {
    if (open && sameGround) void nearCopies.search({ ground: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sameGround]);

  useEffect(() => {
    if (open && tab === 'duplicates' && undone) loadTab(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undone]);

  const dupMoveIds = useMemo(() => {
    if (!dups) return [];
    const ids: string[] = [];
    for (const g of dups.groups) {
      if (!selectedGroups.has(g.suggestedKeepId)) continue;
      const keep = keepByGroup[g.suggestedKeepId] ?? g.suggestedKeepId;
      for (const f of g.files) if (f.id !== keep) ids.push(f.id);
    }
    return ids;
  }, [dups, selectedGroups, keepByGroup]);

  const unusedSelectedBytes = useMemo(() => {
    if (!unused) return 0;
    return unused.items.reduce((acc, i) => (selectedNames.has(i.name) ? acc + i.size : acc), 0);
  }, [unused, selectedNames]);

  const backdropProps = useModalDismiss(open, onClose, busy);
  if (!open) return null;

  const runMove = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res =
        tab === 'duplicates'
          ? await postJob<LibraryMoveResult>('/api/library/duplicates/move', { mapIds: dupMoveIds })
          : tab === 'unused'
          ? await postJob<LibraryMoveResult>('/api/library/unused-scenery/move', {
              names: Array.from(selectedNames),
            })
          : await postJob<LibraryMoveResult>('/api/library/case-mismatches/rename', {
              files: (caseReport?.files ?? [])
                .filter((f) => selectedCase.has(caseKey(f)))
                .map((f) => ({ category: f.category, diskName: f.diskName })),
            });
      setResult(res);
      if (res.meta) onMetaUpdated(res.meta);
      if (tab === 'duplicates' && res.moved > 0) onMapsRemoved?.(dupMoveIds, res.failed.length > 0, res);
      loadTab(tab);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  /** The last search for near copies goes on with the new names */
  function renamed(result: FirstNamesResult) {
    nearCopies.remember(nearCopies.near.report);
    nearCopies.setNear((now) => ({ ...now, report: now.report && { ...now.report, groups: withNames(now.report.groups, result.renamed) } }));
    onMapsRenamed?.(result);
  }

  const moveCount =
    tab === 'duplicates' ? dupMoveIds.length : tab === 'unused' ? selectedNames.size : selectedCase.size;
  const isRename = tab === 'case';
  const moreOpen = more || tab === 'faults' || tab === 'names' || tab === 'case' || tab === 'pictures' || tab === 'archive';
  const openTab = (id: LibraryToolsTab) => {
    setTab(id);
    setConfirming(false);
    setResult(null);
  };
  const tabButton = (id: LibraryToolsTab, label: string, icon: React.ReactNode) => (
    <button
      key={id}
      type="button"
      disabled={busy || (id !== 'archive' && !libraryReady)}
      aria-pressed={tab === id}
      onClick={() => openTab(id)}
      className={`px-3 py-1.5 rounded-md font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 ${
        tab === id ? 'bg-zinc-800 text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'
      }`}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div
      {...backdropProps}
      aria-labelledby="collection-cleanup-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden text-xs">
        <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-4">
          <div>
            <h2 id="collection-cleanup-title" className="text-base font-bold text-zinc-100 flex items-center gap-2">
              <Archive className="w-5 h-5 text-emerald-400" /> {t('clean_up')}
            </h2>
            {tab !== 'archive' && tab !== 'pictures' && tab !== 'names' && tab !== 'faults' && tab !== 'deleted' && <p className="text-[11px] text-zinc-400">
              {tr('files_are_moved_to_path_with_a_restore', {
                path: <code>data/backups/</code>,
              })}
            </p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t('close_clean_up')}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 py-2 border-b border-zinc-800 flex flex-wrap items-center gap-1">
          {tabButton('near', t('near_copies'), <Columns2 className="w-3.5 h-3.5" />)}
          {tabButton('deleted', t('bin'), <Trash2 className="w-3.5 h-3.5" />)}
          {tab === 'duplicates' && tabButton('duplicates', t('verified_duplicates'), <Copy className="w-3.5 h-3.5" />)}
          {tabButton('unused', t('unused_sceneries'), <ImageOff className="w-3.5 h-3.5" />)}
          <button
            type="button"
            aria-expanded={moreOpen}
            disabled={busy}
            onClick={() => setMore(!moreOpen)}
            className="px-3 py-1.5 rounded-md font-semibold flex items-center gap-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            {t('more')}
            <ChevronDown className={`w-3.5 h-3.5 ${moreOpen ? 'rotate-180' : ''}`} />
          </button>
          {moreOpen && (
            <>
              {tabButton('faults', t('faults_in_maps'), <Wrench className="w-3.5 h-3.5" />)}
              {tabButton('names', t('names_with_a_random_ending'), <PencilLine className="w-3.5 h-3.5" />)}
              {tabButton('pictures', t('similar_pictures'), <Images className="w-3.5 h-3.5" />)}
              {tabButton('case', t('letter_case_linux'), <CaseSensitive className="w-3.5 h-3.5" />)}
              {tabButton('archive', t('clean_archive'), <Archive className="w-3.5 h-3.5" />)}
            </>
          )}
          {!OWN_PANEL.includes(tab) && <button
            type="button"
            disabled={busy}
            onClick={() => loadTab(tab)}
            title={t('refresh_list')}
            aria-label={t('refresh_list')}
            className="ml-auto p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3">
          {!libraryReady && tab !== 'archive' && <p role="status" className="text-amber-300">{t('the_maps_are_still_being_read')}</p>}
          {tab === 'near' && exactCopies > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-zinc-300">
              {tp(exactCopies, 'map_files_are_in_the_library_more_than')}
              <button
                type="button"
                onClick={() => openTab('duplicates')}
                className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> {t('show_exact_copies')}
              </button>
            </div>
          )}
          {tab === 'archive' ? <ArchiveCleanerPanel onMetaUpdated={onMetaUpdated}/> : tab === 'pictures' ? <SimilarPictures {...similarity}/> : tab === 'near' ? <NearCopiesPanel search={nearCopies} onMetaUpdated={onMetaUpdated} onMapsRemoved={onMapsRemoved} undone={undone} onStep={onStep} onUndo={onUndo}/> : tab === 'deleted' ? <DeletedMapsPanel list={deletedMaps} undone={undone} onRestored={onMapsRestored} onSwapped={onMapsSwapped} onStep={onStep} onUndo={onUndo}/>
            : tab === 'faults' ? <FaultsPanel undone={undone} onMetaUpdated={onMetaUpdated} onMapsRemoved={onMapsRemoved} onUndo={onUndo}/> : tab === 'names' ? <RandomNamesPanel undone={undone} onRenamed={renamed} onMetaUpdated={onMetaUpdated} onMapsRemoved={onMapsRemoved} onStep={onStep} onUndo={onUndo}/> : tab === 'duplicates' ? (
            !dups ? !loadErrors.duplicates && (
              <div className="text-zinc-500">{t('loading_duplicate_groups')}</div>
            ) : dups.groups.length === 0 ? (
              <div className="text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" /> {t('there_are_no_maps_with_the_same_content')}
              </div>
            ) : (
              <>
                <div className="text-zinc-400 leading-relaxed">
                  {tp(dups.totalGroups, 'groups_of_identical_maps')} (
                  {tp(dups.totalRemovable, 'redundant_copies')}).{' '}
                  {tr('by_default_only_groups_where_all_copies', {
                    sameName: <strong>{t('the_same_name')}</strong>,
                  })}{' '}
                  {t('copies_with_different_names_may')}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedGroups(new Set(dups.groups.map((g) => g.suggestedKeepId)))}
                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {t('select_all_groups')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedGroups(new Set())}
                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {t('deselect_all')}
                  </button>
                </div>
                {dups.groups.slice(0, groupsShown).map((g) => (
                  <DuplicateGroupCard
                    key={g.suggestedKeepId}
                    group={g}
                    selected={selectedGroups.has(g.suggestedKeepId)}
                    keepId={keepByGroup[g.suggestedKeepId] ?? g.suggestedKeepId}
                    onToggle={() =>
                      setSelectedGroups((prev) => {
                        const next = new Set(prev);
                        if (next.has(g.suggestedKeepId)) next.delete(g.suggestedKeepId);
                        else next.add(g.suggestedKeepId);
                        return next;
                      })
                    }
                    onKeep={(id) => setKeepByGroup((prev) => ({ ...prev, [g.suggestedKeepId]: id }))}
                  />
                ))}
                {dups.groups.length > groupsShown && (
                  <button
                    type="button"
                    onClick={() => setGroupsShown((n) => n + GROUPS_PAGE)}
                    className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {t('show_more_groups', { count: dups.groups.length - groupsShown })}
                  </button>
                )}
              </>
            )
          ) : tab === 'case' ? !(loadErrors.case && !caseReport) && (
            <CaseMismatchPanel report={caseReport} selected={selectedCase} onSelect={setSelectedCase} />
          ) : !unused ? !loadErrors.unused && (
            <div className="text-zinc-500">{t('counting_scenery_files_used_by_maps')}</div>
          ) : (
            <>
              <div className="text-zinc-400 leading-relaxed">
                {tr('folder_path', { path: <code className="text-zinc-300">{unused.folder}</code> })}{' '}
                {tp(unused.totalFiles, 'image_files')},{' '}
                {tp(unused.usedFiles, 'used_by_maps_of_the_library')},{' '}
                {tp(unused.vanillaSkipped, 'default_game_files_skipped')}.{' '}
                <strong className="text-amber-200">{unused.unusedCount}</strong>{' '}
                {tp(unused.unusedCount, 'unused_size', { size: formatBytes(unused.unusedBytes) })}
              </div>
              {unused.unavailableSources.length > 0 && (
                <div role="alert" className="bg-amber-950/40 border border-amber-600/40 rounded-lg px-3 py-2 text-amber-100">
                  {t('these_map_folders_cannot_be_read_now_2',
                    { folders: unused.unavailableSources.map((s) => s.path).join(', ') })}
                </div>
              )}
              <div className="bg-amber-950/40 border border-amber-600/40 rounded-lg px-3 py-2 text-amber-100 flex gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {t(
                    'only_maps_of_the_library_count'
                  )}
                </span>
              </div>
              {unused.items.length > 0 && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedNames(new Set(unused.items.map((i) => i.name)))}
                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {t('select_all_2', { count: unused.items.length })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedNames(new Set())}
                    className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    {t('deselect')}
                  </button>
                </div>
              )}
              <div className="divide-y divide-zinc-800/70 border border-zinc-800 rounded-lg">
                {unused.items.slice(0, unusedShown).map((item) => (
                  <label
                    key={item.name}
                    className="px-3 py-1.5 flex items-center justify-between gap-3 hover:bg-zinc-800/40 cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedNames.has(item.name)}
                        onChange={() =>
                          setSelectedNames((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.name)) next.delete(item.name);
                            else next.add(item.name);
                            return next;
                          })
                        }
                        className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                      />
                      <span className="font-mono text-zinc-200 truncate">{item.name}</span>
                    </span>
                    <span className="font-mono text-zinc-500 shrink-0">
                      {formatBytes(item.size)} • {formatDate(item.mtimeMs)}
                    </span>
                  </label>
                ))}
              </div>
              {unused.items.length > unusedShown && (
                <button
                  type="button"
                  onClick={() => setUnusedShown((n) => n + UNUSED_PAGE)}
                  className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  {t('show_more', { count: unused.items.length - unusedShown })}
                </button>
              )}
              {unused.truncated && (
                <div className="text-[11px] text-zinc-500">{t('the_list_shows_the_5000_largest_files')}</div>
              )}
            </>
          )}
        </div>

        {!OWN_PANEL.includes(tab) && <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/60 space-y-2">
          {(error || loadErrors[tab]) && (
            <div role="alert" className="bg-red-950/80 border border-red-700 rounded px-3 py-1.5 text-red-200">{error || loadErrors[tab]}</div>
          )}
          {result && (
            <ResultBox done={result.moved} failed={result.failed.length} title={<>
                {isRename
                  ? tp(result.moved, 'renamed_files')
                  : tp(result.moved, 'moved_files')}
                {result.failed.length > 0 &&
                  `, ${t('failed_name_error', {
                    count: result.failed.length,
                    name: result.failed[0].name,
                    error: result.failed[0].error,
                  })}`}
                . {takenText(result)}
              </>}>
              {result.backupDir && (
                <button
                  type="button"
                  onClick={() => openPathInExplorer(result.backupDir!)}
                  className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> {isRename ? t('change_list') : t('backup')}
                </button>
              )}
            </ResultBox>
          )}
          <div className="flex items-center justify-between gap-3">
            <span className="text-zinc-400">
              {tab === 'duplicates'
                ? tp(moveCount, 'to_move_map_files')
                : tab === 'unused'
                ? tp(moveCount, 'selected_files_size', {
                    size: formatBytes(unusedSelectedBytes),
                  })
                : tp(moveCount, 'to_rename_files')}
            </span>
            {confirming ? (
              <div className="flex items-center gap-2">
                <span className="text-amber-200">
                  {isRename
                    ? tp(moveCount, 'rename_files_letter_case_only')
                    : tp(moveCount, 'move_files_to_backup')}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                  className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={runMove}
                  className="px-3 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {busy ? (isRename ? t('renaming') : t('moving')) : isRename ? t('yes_rename') : t('yes_move')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy || moveCount === 0 || (tab === 'unused' && !!unused?.unavailableSources.length)}
                onClick={() => setConfirming(true)}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-40 cursor-pointer"
              >
                {isRename ? t('rename_files') : t('move_to_backup')}
              </button>
            )}
          </div>
        </div>}
      </div>
    </div>
  );
};

const caseKey = (f: { category: string; diskName: string }) => `${f.category}/${f.diskName}`;

/** "1 map", "3 maps" */
const mapsLabel = (n: number) => tp(n, 'maps_4');

const CaseMismatchPanel: React.FC<{
  report: CaseMismatchReport | null;
  selected: Set<string>;
  onSelect: (next: Set<string>) => void;
}> = ({ report, selected, onSelect }) => {
  if (!report) return <div className="text-zinc-500">{t('checking_scenery_and_texture_file_names')}</div>;
  if (report.files.length === 0) {
    return (
      <div className="text-emerald-300 flex items-center gap-2">
        <CheckCircle2 className="w-4 h-4" /> {t('all_file_names_match_the_maps_letter')}
      </div>
    );
  }
  const renamable = report.files.filter((f) => f.renameTo);
  const others = report.files.filter((f) => !f.renameTo);
  const kind = (category: string) => (category === 'textures' ? t('texture') : t('scenery'));
  const mapsOf = (f: CaseMismatchReport['files'][number]) => f.spellings.reduce((acc, s) => acc + s.mapCount, 0);
  return (
    <>
      <div className="text-zinc-400 leading-relaxed">
        {t('files_whose_letter_case_in_maps_differs', {
          count: report.files.length,
          maps: mapsLabel(report.affectedMaps),
        })}{' '}
        {t(
          'windows_and_the_opensoldat_client_ignore'
        )}
      </div>
      {renamable.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-semibold text-zinc-200">
            {t('a_rename_is_enough_all_maps_spell', { count: renamable.length })}
          </div>
          <div className="divide-y divide-zinc-800/70 border border-zinc-800 rounded-lg">
            {renamable.map((f) => (
              <label
                key={caseKey(f)}
                className="px-3 py-1.5 flex items-center justify-between gap-3 hover:bg-zinc-800/40 cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={selected.has(caseKey(f))}
                    onChange={() => {
                      const next = new Set(selected);
                      if (next.has(caseKey(f))) next.delete(caseKey(f));
                      else next.add(caseKey(f));
                      onSelect(next);
                    }}
                    className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                  />
                  <span className="font-mono text-zinc-400 truncate">{f.diskName}</span>
                  <span className="text-zinc-600">→</span>
                  <span className="font-mono text-emerald-300 truncate">{f.renameTo}</span>
                </span>
                <span className="text-zinc-500 shrink-0" title={f.spellings[0].sampleMaps.join(', ')}>
                  {kind(f.category)} • {mapsLabel(mapsOf(f))}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
      {others.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-semibold text-zinc-200">{t('spelled_several_ways_in_maps', { count: others.length })}</div>
          <div className="text-zinc-400 leading-relaxed">
            {t(
              'on_windows_a_file_can_have_only_one',
              { option: t('fix_letter_case_for_linux_servers') }
            )}
          </div>
          <div className="divide-y divide-zinc-800/70 border border-zinc-800 rounded-lg">
            {others.map((f) => (
              <div key={caseKey(f)} className="px-3 py-1.5 flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="font-mono text-zinc-200">{f.diskName}</span>
                  <span className="block text-[11px] text-zinc-500 font-mono">
                    {f.spellings.length > 1
                      ? f.spellings.map((s) => `${s.name} (${s.mapCount})`).join(' • ')
                      : t('file_outside_the_game_folder_folder', { folder: f.folder })}
                  </span>
                </span>
                <span className="text-zinc-500 shrink-0">
                  {kind(f.category)} • {mapsLabel(mapsOf(f))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
};

const DuplicateGroupCard: React.FC<{
  group: DuplicateGroup;
  selected: boolean;
  keepId: string;
  onToggle: () => void;
  onKeep: (id: string) => void;
}> = ({ group, selected, keepId, onToggle, onKeep }) => (
  <div className={`border rounded-lg ${selected ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-zinc-800'}`}>
    <label className="px-3 py-2 flex items-center justify-between gap-3 cursor-pointer">
      <span className="flex items-center gap-2 min-w-0">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
        />
        <span className="font-mono font-semibold text-zinc-100 truncate">{group.files[0].baseName}</span>
        <span className="font-mono text-[10px] text-zinc-500">CRC {group.crcHex}</span>
      </span>
      {group.sameName ? (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/25 shrink-0">
          {tp(group.files.length, 'identical_copies')}
        </span>
      ) : (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-500/35 shrink-0">
          {t('different_names_check_the_server_map')}
        </span>
      )}
    </label>
    <div className="px-3 pb-2 space-y-1">
      {group.files.map((f) => (
        <label key={f.id} className="flex items-center justify-between gap-3 cursor-pointer">
          <span className="flex items-center gap-2 min-w-0">
            <input
              type="radio"
              name={`keep-${group.suggestedKeepId}`}
              checked={keepId === f.id}
              onChange={() => onKeep(f.id)}
              className="border-zinc-700 bg-zinc-900 text-emerald-500"
            />
            <span className={`text-[10px] w-14 shrink-0 ${keepId === f.id ? 'text-emerald-300' : 'text-zinc-500'}`}>
              {keepId === f.id ? t('keep') : selected ? t('to_backup') : '—'}
            </span>
            <span className="font-mono text-zinc-300 truncate" title={f.fullPath}>
              {f.fullPath}
            </span>
            {f.record && <span className={`shrink-0 ${f.record.excluded ? 'text-rose-300' : 'text-amber-200'}`}>{recordText(f.record)}</span>}
          </span>
          <span className="text-zinc-500 shrink-0">
            {tText(f.sourceLabel)} • {formatBytes(f.fileSize)} • {formatDate(f.mtimeMs)}
          </span>
        </label>
      ))}
    </div>
  </div>
);
