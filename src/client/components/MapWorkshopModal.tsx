import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DerivedTargetCheck,
  FixMapResponse,
  IndexMetaResponse,
  MapCompactEntry,
  MapFixAnalysisResponse,
  MapIndexEntry,
  MapOptimizePlanResponse,
  OptimizeMapOptions,
  OptimizeSaveResponse,
  SceneryFixIssueGroup,
} from '@shared/apiTypes';
import {
  cloneMapWithPropFixes,
  makeDerivedMapName,
  PmsMapData,
} from '@shared/pmsParser';
import { locale, t, tp, tr, tText } from '../i18n';
import {
  buildOptimizePreview,
  checkOptimizeTarget,
  executeSceneryOptimization,
  fetchOptimizePlan,
  FidelityReport,
  OptimizePreview,
  optimizeOptionsKey,
  resolveSupersample,
  SAVING_PROGRESS,
  SupersampleChoice,
} from '../renderer/SceneryLayerBaker';
import { OptimizeBatchProgress, OptimizeBatchSummary, runOptimizeBatch } from '../renderer/optimizeBatch';
import {
  fetchIndexMeta,
  formatBytes,
  openPathInExplorer,
  pickSystemFolder,
} from '../utils/mapCache';
import { carriedText } from '../utils/carriedRecords';
import { jobRequest, postJob } from '../utils/jobRequest';
import { repairSizes, scanSizes, takenNames, type SizeRepair, type SizeScan } from '../utils/sizeRepairBatch';
import { useModalDismiss } from '../utils/useModalDismiss';
import { useWallDraft, WallProtectionPanel } from './WallProtectionPanel';
import { MissingSceneryPanel, useMissingDraft } from './MissingSceneryPanel';
import { ResultBox } from './ResultBox';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FolderOpen,
  ImageOff,
  Layers,
  Play,
  Search,
  Shield,
  Wrench,
  X,
} from 'lucide-react';

export type WorkshopTab = 'optimize' | 'missing' | 'walls' | 'fix';

interface MapWorkshopModalProps {
  open: boolean;
  /** Without one the window opens on what the map needs */
  initialTab?: WorkshopTab;
  /** Opens on the list of maps instead of the current one */
  forList?: boolean;
  onClose: () => void;
  currentMapEntry: MapIndexEntry | MapCompactEntry | null;
  currentMapData: PmsMapData | null;
  preferClassicBmp: boolean;
  batchCount: number;
  batchSourceLabel: string;
  onResolveBatchCandidates: () => Promise<MapCompactEntry[]>;
  onApplyLivePreviewMap: (previewData: PmsMapData, bannerText: string, layerQuality?: number) => void;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onSelectMapById: (mapId: string) => void;
}

export const MapWorkshopModal: React.FC<MapWorkshopModalProps> = ({
  open,
  initialTab,
  forList = false,
  onClose,
  currentMapEntry,
  currentMapData,
  preferClassicBmp,
  batchCount,
  batchSourceLabel,
  onResolveBatchCandidates,
  onApplyLivePreviewMap,
  onMetaUpdated,
  onSelectMapById,
}) => {
  const [tab, setTab] = useState<WorkshopTab>(initialTab ?? 'optimize');
  const followNeeds = useRef(false);
  const [wallBusy, setWallBusy] = useState(false);
  const [missingBusy, setMissingBusy] = useState(false);
  const [wallNameLength,setWallNameLength] = useState(16);
  // Painted walls, lists and reports live here, not in their tabs: a look at another tab or closing the Workshop must
  // not throw them away. Walls are keyed by map id and CRC, so a changed map starts clean.
  const wallDraft = useWallDraft();
  const missingDraft = useMissingDraft();
  const [maxBaseLength, setMaxBaseLength] = useState<number>(24);

  // Scenery sizes 1.7.1 (`_f`)
  const [fixScope, setFixScope] = useState<'single' | 'batch'>('single');
  const [fixDestination, setFixDestination] = useState<
    'soldat_maps' | 'exports_fixed' | 'custom'
  >('soldat_maps');
  const [fixCustomFolder, setFixCustomFolder] = useState('');
  const [fixRemoveUnused, setFixRemoveUnused] = useState(true);

  const [analysis, setAnalysis] = useState<MapFixAnalysisResponse | null>(null);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);
  const [selectedIssueKeys, setSelectedIssueKeys] = useState<Set<string>>(() => new Set());
  const [fixingSingle, setFixingSingle] = useState(false);
  const [fixSingleResult, setFixSingleResult] = useState<FixMapResponse | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);
  const [pendingFixOverwrite, setPendingFixOverwrite] = useState<DerivedTargetCheck | null>(null);
  const [fixOverwriteExisting, setFixOverwriteExisting] = useState(false);

  // Batch _f scanner & fixer state. The names in a scan belong to the map list and the settings it was made with.
  const [sizeScan, setSizeScan] = useState<(SizeScan & { list: () => Promise<MapCompactEntry[]>; target: string }) | null>(null);
  const [selectedBatchMapIds, setSelectedBatchMapIds] = useState<Set<string>>(() => new Set());
  const [sizeRepair, setSizeRepair] = useState<(SizeRepair & { replacedEarlier: boolean }) | null>(null);
  const [sizeJob, setSizeJob] = useState<{ kind: 'scan' | 'repair'; done: number; total: number; stopping?: boolean } | null>(null);
  const sizeStopRef = useRef<AbortController | null>(null);
  const sizeTarget = JSON.stringify([maxBaseLength, fixDestination, fixCustomFolder]);
  const currentScan = sizeScan && sizeScan.list === onResolveBatchCandidates && sizeScan.target === sizeTarget ? sizeScan : null;
  const batchItems = currentScan?.items ?? null;
  const batchTaken = useMemo(() => takenNames(batchItems ?? []), [batchItems]);

  // Merge layers or archive (`_o`, `_a`)
  const [mergeBack, setMergeBack] = useState(true);
  const [mergeMid, setMergeMid] = useState(true);
  const [mergeFront, setMergeFront] = useState(true);
  const [supersampleChoice, setSupersampleChoice] = useState<SupersampleChoice>('auto');
  const [pendingOptOverwrite, setPendingOptOverwrite] = useState<DerivedTargetCheck | null>(null);
  const [maxTilePx, setMaxTilePx] = useState<2048 | 4096>(2048);
  const [preserveGiantProps, setPreserveGiantProps] = useState(true);
  const [giantPropThresholdPx, setGiantPropThresholdPx] = useState(1600);
  const [skipIsolatedSingleProps, setSkipIsolatedSingleProps] = useState(true);
  const [optRemoveUnused, setOptRemoveUnused] = useState(true);
  const [fixFirst, setFixFirst] = useState(false);
  // Archive (`_a`): merged layers plus the map's own copies of every file it still uses
  const [archiveMode, setArchiveMode] = useState(false);
  const [optClassicBmp, setOptClassicBmp] = useState(preferClassicBmp);
  const [optDestination, setOptDestination] = useState<
    'soldat_maps' | 'exports_optimized' | 'custom'
  >('soldat_maps');
  const [optCustomFolder, setOptCustomFolder] = useState('');

  const [optPlan, setOptPlan] = useState<MapOptimizePlanResponse | null>(null);
  const [loadingOptPlan, setLoadingOptPlan] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [optProgress, setOptProgress] = useState(0);
  const [optStatus, setOptStatus] = useState('');
  const [optResult, setOptResult] = useState<(OptimizeSaveResponse & { quality: number }) | null>(null);
  const [optError, setOptError] = useState<string | null>(null);
  const [optPreview, setOptPreview] = useState<OptimizePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const abortOptRef = useRef<AbortController | null>(null);

  // Batch Optimize Sceneries (`_o`) for the pack / current filter
  const [optScope, setOptScope] = useState<'single' | 'batch'>('single');
  const [optBatchOverwriteOwn, setOptBatchOverwriteOwn] = useState(false);
  const [optBatchRunning, setOptBatchRunning] = useState(false);
  const [optBatchProgress, setOptBatchProgress] = useState<OptimizeBatchProgress | null>(null);
  const [optBatchSummary, setOptBatchSummary] = useState<OptimizeBatchSummary | null>(null);
  const [optBatchError, setOptBatchError] = useState<string | null>(null);

  // Layout effects run before paint, so reopening never flashes the previous tab or results
  useLayoutEffect(() => {
    if (!open) return;
    setTab(initialTab ?? 'optimize');
    followNeeds.current = !initialTab && !forList;
    setFixScope(forList ? 'batch' : 'single');
    setOptScope(forList ? 'batch' : 'single');
  }, [open, initialTab, forList]);

  useLayoutEffect(() => {
    if (open) setOptClassicBmp(preferClassicBmp);
  }, [open, preferClassicBmp]);

  useLayoutEffect(() => {
    if (!open) return;
    setFixError(null);
    setFixSingleResult(null);
    setOptError(null);
    setOptResult(null);
    setPendingFixOverwrite(null);
    setPendingOptOverwrite(null);
  }, [open, currentMapEntry?.id]);

  // An overwrite confirmation covers the file that was checked: options that change the output (archive mode,
  // name length, destination) make the next click check the new target again
  useLayoutEffect(() => {
    setPendingFixOverwrite(null);
  }, [maxBaseLength, fixDestination, fixCustomFolder]);

  // A preview / plan belongs to one map; switching maps discards them
  useEffect(() => {
    setOptPreview(null);
    setOptPlan(null);
  }, [currentMapEntry?.id]);

  const supersample = resolveSupersample(supersampleChoice, optPlan);

  // The sizes and the merging plan are asked for in every tab, because the line about the needs of the map shows both
  useEffect(() => {
    if (!open || !currentMapEntry) return;
    let cancelled = false;
    setLoadingAnalysis(true);
    setFixError(null);
    // Never show (or apply!) the previous map's issues while this map is being analyzed
    setAnalysis(null);
    setSelectedIssueKeys(new Set());

    jobRequest<MapFixAnalysisResponse>(`/api/workshop/fix-analyze/${encodeURIComponent(currentMapEntry.id)}?maxLen=${maxBaseLength}`)
      .then((parsed) => {
        if (cancelled) return;
        setAnalysis(parsed);
        setSelectedIssueKeys(
          new Set(parsed.issues.filter((i) => i.recommended).map((i) => i.key))
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setAnalysis(null);
        setSelectedIssueKeys(new Set());
        setFixError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingAnalysis(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, currentMapEntry?.id, maxBaseLength]);

  const analysisMatchesMap = Boolean(analysis && currentMapEntry && analysis.mapId === currentMapEntry.id);
  const wrongSizes = (analysisMatchesMap ? analysis?.issues ?? [] : [])
    .filter((i) => i.recommended)
    .reduce((acc, i) => acc + i.propIndices.length, 0);
  const missingFiles = currentMapEntry?.missingAssetsCount ?? 0;
  useLayoutEffect(() => {
    if (!open || !followNeeds.current || !(missingFiles || wrongSizes)) return;
    followNeeds.current = false;
    setTab(missingFiles ? 'missing' : 'fix');
  }, [open, missingFiles, wrongSizes]);


  const optOptions: OptimizeMapOptions = useMemo(
    () => ({
      mergeBack,
      mergeMid,
      mergeFront,
      supersample,
      maxTilePx,
      preserveGiantProps,
      giantPropThresholdPx,
      skipIsolatedSingleProps,
      removeUnusedScenery: optRemoveUnused,
      preferClassicBmp: optClassicBmp,
      maxBaseLength,
      destination: optDestination,
      customOutputFolder: optCustomFolder || undefined,
      fixFirst,
      archive: archiveMode,
    }),
    [
      fixFirst,
      archiveMode,
      mergeBack,
      mergeMid,
      mergeFront,
      supersample,
      maxTilePx,
      preserveGiantProps,
      giantPropThresholdPx,
      skipIsolatedSingleProps,
      optRemoveUnused,
      optClassicBmp,
      maxBaseLength,
      optDestination,
      optCustomFolder,
    ]
  );
  useLayoutEffect(() => {
    setPendingOptOverwrite(null);
  }, [optOptions]);

  // The destination is irrelevant for the plan
  const planOptionsKey = currentMapEntry ? optimizeOptionsKey(currentMapEntry.id, optOptions) : '';
  useEffect(() => {
    if (!open || !currentMapEntry) return;
    const controller = new AbortController();
    setLoadingOptPlan(true);
    const timer = setTimeout(() => {
      fetchOptimizePlan(currentMapEntry.id, optOptions, controller.signal)
        .then((plan) => {
          setOptPlan(plan);
          setOptError(null);
        })
        .catch((err) => {
          if ((err as Error)?.name !== 'AbortError') {
            setOptError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          // A superseded request must not hide the spinner of the request that replaced it
          if (!controller.signal.aborted) setLoadingOptPlan(false);
        });
    }, 120);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, planOptionsKey]);

  const busy = fixingSingle || sizeJob !== null || optimizing || previewing || optBatchRunning || wallBusy || missingBusy;
  const backdropProps = useModalDismiss(open, onClose, busy);

  // The target each overwrite check was made for: a check answered after the map or the options changed describes
  // a file that is no longer the target, so its prompt is dropped instead of approving the new one
  const fixTargetKeyRef = useRef('');
  fixTargetKeyRef.current = JSON.stringify([currentMapEntry?.id, maxBaseLength, fixDestination, fixCustomFolder]);
  const optTargetKeyRef = useRef('');
  optTargetKeyRef.current = JSON.stringify([currentMapEntry?.id, optOptions]);

  if (!open) return null;

  const derivedFixName = currentMapEntry
    ? makeDerivedMapName(currentMapEntry.baseName, '_f', maxBaseLength)
    : t('map_f');
  // A map that already is an Optimize result holds baked layers: baking them again only blurs them (the batch skips
  // such maps too); the original map should be optimized instead
  const mergedFrom = optPlan && optPlan.mapId === currentMapEntry?.id ? optPlan.mergedFrom : undefined;
  // The server decides the final name (`_f_o` only when fixFirst really repaired something)
  const derivedOptName =
    optPlan && currentMapEntry && optPlan.mapId === currentMapEntry.id
      ? optPlan.derivedBaseName
      : currentMapEntry
      ? makeDerivedMapName(currentMapEntry.baseName, archiveMode ? '_a' : '_o', maxBaseLength)
      : archiveMode
      ? t('map_a')
      : t('map_o');
  const batchMapsLabel = tp(batchCount, 'maps_4', { n: batchCount.toLocaleString(locale) });
  const planFixCount =
    optPlan && currentMapEntry && optPlan.mapId === currentMapEntry.id ? optPlan.appliedPropFixes?.length ?? 0 : 0;

  const selectedPropFixCount = (analysisMatchesMap ? analysis?.issues || [] : [])
    .filter((i) => selectedIssueKeys.has(i.key))
    .reduce((acc, i) => acc + i.propIndices.length, 0);

  const handleToggleIssueKey = (key: string) => {
    setSelectedIssueKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleLivePreviewFix = () => {
    if (!currentMapData || !analysis || !analysisMatchesMap) return;
    const fixesMap = new Map<number, { width: number; height: number }>();
    for (const issue of analysis.issues) {
      if (!selectedIssueKeys.has(issue.key)) continue;
      for (const pIdx of issue.propIndices) {
        fixesMap.set(pIdx, { width: issue.expectedWidth, height: issue.expectedHeight });
      }
    }
    const previewPms = cloneMapWithPropFixes(currentMapData, fixesMap);
    onApplyLivePreviewMap(
      previewPms,
      tp(
        fixesMap.size,
        'preview_of_the_1_7_1_repair_sceneries',
        { name: derivedFixName }
      )
    );
    onClose();
  };

  const sizeRequest = { maxBaseLength, destination: fixDestination, customOutputFolder: fixCustomFolder || undefined };

  // `approved` is the check the owner confirmed: the save may replace only that file
  const handleApplySingleFix = async (approved: DerivedTargetCheck | null = null) => {
    if (!currentMapEntry || !analysisMatchesMap) return;
    const targetKey = fixTargetKeyRef.current;
    setFixingSingle(true);
    setFixError(null);
    setFixSingleResult(null);
    setPendingFixOverwrite(null);

    try {
      if (!approved) {
        const check = await postJob<DerivedTargetCheck>('/api/workshop/fix-check', { mapId: currentMapEntry.id, ...sizeRequest });
        if (fixTargetKeyRef.current !== targetKey) return;
        if (check.mapExists) {
          setPendingFixOverwrite(check);
          return;
        }
      }

      const { result, meta } = await postJob<{ result: FixMapResponse; meta?: IndexMetaResponse }>('/api/workshop/fix-apply', {
        mapId: currentMapEntry.id,
        ...sizeRequest,
        selectedIssueKeys: Array.from(selectedIssueKeys),
        removeUnusedScenery: fixRemoveUnused,
        overwriteExisting: Boolean(approved),
        expectedOutputPath: approved?.outputMapPath,
      });
      setFixSingleResult(result);
      if (meta) onMetaUpdated(meta);
    } catch (err) {
      setFixError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingSingle(false);
    }
  };

  /** Runs a long job of the size tab with progress; its Stop button aborts the signal */
  const runSizeJob = async (kind: 'scan' | 'repair', work: (onProgress: (done: number, total: number) => void, stop: AbortSignal) => Promise<void>) => {
    const stop = new AbortController();
    sizeStopRef.current = stop;
    setSizeJob({ kind, done: 0, total: 0 });
    setFixError(null);
    setSizeRepair(null);
    try {
      await work((done, total) => setSizeJob({ kind, done, total, stopping: stop.signal.aborted }), stop.signal);
    } catch (err) {
      setFixError(err instanceof Error ? err.message : String(err));
    } finally {
      setSizeJob(null);
      sizeStopRef.current = null;
    }
  };

  const handleScanBatchIssues = () => runSizeJob('scan', async (onProgress, stop) => {
    const candidates = await onResolveBatchCandidates();
    const scan = await scanSizes(candidates.map((c) => c.id), sizeRequest, onProgress, stop);
    setSizeScan({ ...scan, list: onResolveBatchCandidates, target: sizeTarget });
    // Maps that already have a _f sibling or collide with another map's name are not ticked by default
    const taken = takenNames(scan.items);
    setSelectedBatchMapIds(new Set(scan.items.filter((i) => !i.alreadyHasFixedSibling && !taken.has(i.mapId)).map((i) => i.mapId)));
  });

  const handleApplyBatchFix = () => runSizeJob('repair', async (onProgress, stop) => {
    if (!currentScan) return;
    const summary = await repairSizes(
      currentScan.items.filter((i) => selectedBatchMapIds.has(i.mapId)),
      { ...sizeRequest, removeUnusedScenery: fixRemoveUnused, overwriteExisting: fixOverwriteExisting },
      onProgress,
      stop
    );
    setSizeRepair({ ...summary, replacedEarlier: fixOverwriteExisting });
    const fixed = new Set(summary.fixedMapIds);
    setSizeScan({ ...currentScan, items: currentScan.items.map((i) => (fixed.has(i.mapId) ? { ...i, alreadyHasFixedSibling: true } : i)) });
    setSelectedBatchMapIds((prev) => new Set([...prev].filter((id) => !fixed.has(id))));
    if (fixed.size > 0 && fixDestination === 'soldat_maps') onMetaUpdated(await fetchIndexMeta(true));
  });

  const previewIsCurrent =
    optPreview !== null &&
    currentMapEntry !== null &&
    optPreview.optionsKey === optimizeOptionsKey(currentMapEntry.id, optOptions);

  const handleBuildPreview = async () => {
    if (!currentMapEntry || !currentMapData) return;
    const controller = new AbortController();
    abortOptRef.current = controller;
    setPreviewing(true);
    setOptError(null);
    setOptProgress(0);
    try {
      const preview = await buildOptimizePreview(
        currentMapEntry.id,
        currentMapData,
        optOptions,
        (p, msg) => {
          setOptProgress(p);
          setOptStatus(msg);
        },
        controller.signal
      );
      setOptPreview(preview);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setOptError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setPreviewing(false);
      abortOptRef.current = null;
    }
  };

  const handleShowPreviewInViewport = () => {
    if (!optPreview || !currentMapEntry) return;
    const f = optPreview.fidelity;
    const quality = previewQuality(optPreview);
    const banner = t('preview_of_the_merged_map_name_pms_ss', { name: derivedOptName, ss: quality });
    onApplyLivePreviewMap(
      optPreview.previewMap,
      f
        ? `${banner} — ${t('sharpness_pct_of_the_original_avg', {
            pct: f.sharpnessPct,
            diff: f.meanAbsDiff,
          })}`
        : banner,
      quality
    );
    onClose();
  };

  // `approved` is the check the owner confirmed: the save may replace only that file
  const handleRunOptimization = async (approved: DerivedTargetCheck | null = null) => {
    if (!currentMapEntry || !currentMapData) return;
    const targetKey = optTargetKeyRef.current;
    const controller = new AbortController();
    abortOptRef.current = controller;
    setOptimizing(true);
    setOptError(null);
    setOptResult(null);
    setOptProgress(0);
    setPendingOptOverwrite(null);

    try {
      if (!approved) {
        const check = await checkOptimizeTarget(currentMapEntry.id, optOptions);
        if (optTargetKeyRef.current !== targetKey) return;
        if (check.mapExists) {
          setPendingOptOverwrite(check);
          return;
        }
      }
      const { result, meta } = await executeSceneryOptimization(
        currentMapEntry.id,
        currentMapData,
        optOptions,
        (p, msg) => {
          setOptProgress(p);
          setOptStatus(msg);
        },
        controller.signal,
        // Reuse the tiles of an up-to-date preview instead of baking everything again
        previewIsCurrent && optPreview ? { plan: optPreview.plan, tiles: optPreview.tiles } : undefined,
        approved ? { overwritePolicy: 'always', expectedOutputPath: approved.outputMapPath } : undefined
      );
      setOptResult({ ...result, quality: optOptions.supersample });
      onMetaUpdated(meta);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setOptError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setOptimizing(false);
      abortOptRef.current = null;
    }
  };

  const handleRunOptimizeBatch = async () => {
    const controller = new AbortController();
    abortOptRef.current = controller;
    setOptBatchRunning(true);
    setOptBatchError(null);
    setOptBatchSummary(null);
    setOptBatchProgress(null);
    try {
      const candidates = await onResolveBatchCandidates();
      if (candidates.length === 0) throw new Error(t('there_are_no_maps_to_work_on_neither'));
      const summary = await runOptimizeBatch(
        candidates,
        optOptions,
        supersampleChoice,
        optBatchOverwriteOwn,
        setOptBatchProgress,
        controller.signal
      );
      setOptBatchSummary(summary);
      if (summary.done > 0 && optDestination === 'soldat_maps') {
        // Commits skipped the per-map rescan; pick up all new `_o` maps at once
        try {
          onMetaUpdated(await fetchIndexMeta(true));
        } catch {
          // The index catches up on the next scan
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setOptBatchError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setOptBatchRunning(false);
      setOptBatchProgress(null);
      abortOptRef.current = null;
    }
  };

  const openTab = (id: WorkshopTab) => {
    followNeeds.current = false;
    setTab(id);
  };
  const planOfMap = optPlan && optPlan.mapId === currentMapEntry?.id ? optPlan : null;
  const mergeable = planOfMap && !mergedFrom ? planOfMap.groups.reduce((acc, g) => acc + g.propIndices.length, 0) : 0;
  const needs: Array<[WorkshopTab, string]> = [];
  if (missingFiles) needs.push(['missing', tp(missingFiles, 'missing_files_4')]);
  if (wrongSizes) needs.push(['fix', tp(wrongSizes, 'sceneries_with_a_wrong_size')]);
  if (mergeable) needs.push(['optimize', tp(mergeable, 'sceneries_to_merge')]);

  // It stands on top while the map has wrong sizes, because merging would bake them into the layers
  const fixFirstOption = (
    <label className="flex items-start gap-2.5 bg-zinc-950/80 border border-amber-500/25 rounded-lg p-3 cursor-pointer">
      <input
        type="checkbox"
        checked={fixFirst}
        onChange={(e) => setFixFirst(e.target.checked)}
        className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-amber-500"
      />
      <span className="space-y-0.5">
        <span className="block font-semibold text-zinc-200">
          {tr('fix_the_1_7_1_scenery_sizes_first_like_f', { f: <code>_f</code> })}
        </span>
        <span className="block text-[11px] text-zinc-400 leading-relaxed">
          {tr(
            'merging_a_map_with_stretched_sceneries',
            { name: <code>_f_o</code> }
          )}
          {fixFirst && optPlan && optPlan.mapId === currentMapEntry?.id && (
            <span className={planFixCount > 0 ? 'text-amber-300' : 'text-zinc-500'}>
              {' '}
              {planFixCount > 0
                ? tp(
                    planFixCount,
                    'this_map_sceneries_will_be_fixed_before'
                  )
                : t('this_map_needs_no_fixes_the_result_will')}
            </span>
          )}
        </span>
      </span>
    </label>
  );

  const nameLength = (
    <label className="flex flex-wrap items-center gap-2 text-zinc-300">
      {t('map_name_length_limit')}
      <select
        value={tab === 'walls' ? wallNameLength : maxBaseLength}
        disabled={busy}
        onChange={(e) => (tab === 'walls' ? setWallNameLength : setMaxBaseLength)(Number(e.target.value))}
        className="bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1 text-zinc-200 focus:outline-none focus:border-amber-500"
        title={t('maximum_filename_length_before_pms')}
      >
        <option value={16}>{t('16_characters_for_older_tools')}</option>
        <option value={20}>{t('20_characters')}</option>
        <option value={24}>{t('24_characters')}</option>
        <option value={32}>{t('32_characters')}</option>
      </select>
    </label>
  );

  const optDestinationLabel =
    optDestination === 'soldat_maps'
      ? t('soldat_maps_visible_in_the_game_right')
      : optDestination === 'exports_optimized'
      ? archiveMode
        ? 'exports/archived_maps'
        : 'exports/optimized_maps'
      : optCustomFolder.trim() || t('custom_folder_none_chosen');

  const reductionPct =
    optPlan && optPlan.totalActivePropsBefore > 0
      ? Math.max(
          0,
          Math.round(
            ((optPlan.totalActivePropsBefore - optPlan.estimatedTotalPropsAfter) /
              optPlan.totalActivePropsBefore) *
              100
          )
        )
      : 0;

  return (
    <div
      {...backdropProps}
      aria-label={t('map_workshop')}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className={'bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full flex flex-col overflow-hidden '+(tab==='walls'?'max-w-[1720px] max-h-[96dvh]':'max-w-5xl max-h-[92vh]')}>
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/70 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0">
              <Wrench className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 className="text-base font-bold text-zinc-100">
                {t('map_workshop')}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {t('scenery_repair_optimization_and_wall')}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={t('close_workshop')}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <fieldset disabled={busy} className="min-w-0 px-5 py-2.5 bg-zinc-950/50 border-b border-zinc-800 space-y-2 text-xs">
          <div className="flex w-fit flex-wrap items-center bg-zinc-950 border border-zinc-800 rounded-lg p-1 gap-1">
            {([
              ['optimize', Layers, t('merge_layers_or_archive')],
              ['missing', ImageOff, t('missing_scenery')],
              ['walls', Shield, t('wall_protection')],
              ['fix', Wrench, t('scenery_sizes_1_7_1')],
            ] as const).map(([id, Icon, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                onClick={() => openTab(id)}
                className={`px-3.5 py-1.5 rounded-md font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  tab === id ? 'bg-amber-600 text-white shadow' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>
          {currentMapEntry && (
            <div className="flex flex-wrap items-center gap-2 text-zinc-300">
              <span>{tr('what_name_needs', { name: <strong className="text-zinc-100">{currentMapEntry.baseName}</strong> })}</span>
              {needs.map(([id, label]) => (
                <button key={id} type="button" onClick={() => openTab(id)}
                  className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer">
                  {label}
                </button>
              ))}
              {loadingAnalysis || (loadingOptPlan && !planOfMap) ? (
                <span className="text-zinc-500">{t('checking_the_map')}</span>
              ) : needs.length === 0 && analysisMatchesMap && planOfMap ? (
                <span className="text-emerald-300">{t('nothing_the_files_are_there_the_sizes')}</span>
              ) : null}
            </div>
          )}
        </fieldset>

        {/* Body */}
        {tab==='missing' ? <MissingSceneryPanel current={currentMapEntry} batchCount={batchCount}
          batchLabel={batchSourceLabel} resolve={onResolveBatchCandidates} busy={missingBusy} setBusy={setMissingBusy} maxLength={maxBaseLength}
          draft={missingDraft} settings={<MoreSettings>{nameLength}</MoreSettings>}/>
        : tab==='walls' ? <WallProtectionPanel current={currentMapEntry} batchCount={batchCount}
          batchLabel={batchSourceLabel} resolve={onResolveBatchCandidates} busy={wallBusy} setBusy={setWallBusy} maxLength={wallNameLength}
          draft={wallDraft} more={<MoreSettings>{nameLength}</MoreSettings>}/> : tab === 'fix' ? (
          <div className="flex-1 min-h-0 flex flex-col p-5 space-y-4 overflow-y-auto text-xs">
            <div className="flex">
              <ScopeSwitch value={fixScope} chosen="text-amber-300 border-amber-500/30" locked={busy}
                onChange={(scope) => { setFixScope(scope); setFixError(null); }}
                single={t('current_map_name_derived_pms', {
                  name: currentMapEntry?.baseName || '—',
                  derived: derivedFixName,
                })}
                batch={t('find_and_fix_source', { count: batchMapsLabel, source: batchSourceLabel })}/>
            </div>

            {/* Destination Selector: locked while a target check or a save is running */}
            <fieldset disabled={busy} className="min-w-0 bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 grid grid-cols-12 gap-3 items-center">
              <div className="col-span-5">
                <label className="block text-[11px] text-zinc-400 mb-1">
                  {tr('where_to_save_the_files_files', { files: <code>*_f.pms</code> })}
                </label>
                <select
                  value={fixDestination}
                  onChange={(e) =>
                    setFixDestination(
                      e.target.value as 'soldat_maps' | 'exports_fixed' | 'custom'
                    )
                  }
                  className="w-full bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="soldat_maps">
                    {t('straight_into_soldat_maps_visible')}
                  </option>
                  <option value="exports_fixed">
                    {t('separate_project_folder_exports_fixed')}
                  </option>
                  <option value="custom">{t('custom_folder_on_disk')}</option>
                </select>
              </div>

              <div className="col-span-7">
                {fixDestination === 'custom' ? (
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      {t('target_folder_path')}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={fixCustomFolder}
                        onChange={(e) => setFixCustomFolder(e.target.value)}
                        placeholder={t('choose_a_folder')}
                        className="flex-1 bg-zinc-900 border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-200"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const p = await pickSystemFolder(t('choose_where_to_save_the_f_pms_maps'));
                          if (p) setFixCustomFolder(p);
                        }}
                        className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                      >
                        {t('browse')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-zinc-400 leading-relaxed">
                    <strong className="text-zinc-200">{t('how_does_the_automatic_1_7_1_fix_work')}</strong>{' '}
                    {tr(
                      'it_finds_sceneries_the_old_mapmaker',
                      {
                        pot: <code>64×64</code>,
                        a: <code>25×17</code>,
                        b: <code>41×67</code>,
                        hd: <code>4.5×</code>,
                      }
                    )}
                  </div>
                )}
              </div>
            </fieldset>
            <MoreSettings>
              <fieldset disabled={busy} className="min-w-0">
              <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fixRemoveUnused}
                  onChange={(e) => setFixRemoveUnused(e.target.checked)}
                  className="rounded border-zinc-700 bg-zinc-900 text-amber-500"
                />
                {t('also_remove_unused_scenery_entries')}
              </label>
              </fieldset>
              {nameLength}
            </MoreSettings>

            {fixScope === 'single' ? (
              <>
                {/* Single Map Diagnostic Table */}
                <div className="flex-1 min-h-48 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-col overflow-hidden">
                  <div className="px-3.5 py-2 bg-zinc-900/70 border-b border-zinc-800 flex items-center justify-between">
                    <span className="font-semibold text-zinc-200">
                      {tr('scenery_check_of_map_name', {
                        name: <code className="text-amber-300">{currentMapEntry?.baseName}</code>,
                      })}
                      {loadingAnalysis ? ` • ${t('analysing_2')}` : ''}
                    </span>
                    {analysis && (
                      <span className="text-[11px] text-zinc-400">
                        {tr('sceneries_to_repair_selected_of_total', {
                          selected: <strong className="text-amber-300 font-mono">{selectedPropFixCount}</strong>,
                          total: analysis.totalActiveProps,
                          dead: (
                            <strong className="font-mono text-zinc-300">
                              {analysis.unusedSceneryCount}
                            </strong>
                          ),
                        })}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 overflow-y-auto divide-y divide-zinc-900">
                    {!currentMapEntry ? (
                      <div className="p-8 text-center text-zinc-500">
                        {t('choose_a_map_on_the_list_to_check')}
                      </div>
                    ) : !analysis || !analysisMatchesMap || loadingAnalysis ? (
                      <div className="p-8 text-center text-zinc-500">
                        {fixError && !loadingAnalysis
                          ? t('could_not_analyse_this_map_details_below')
                          : t('checking_scenery_sizes_against')}
                      </div>
                    ) : analysis.issues.length === 0 ? (
                      <div className="p-8 text-center space-y-1.5">
                        <CheckCircle2 className="w-7 h-7 text-emerald-400 mx-auto" />
                        <div className="font-semibold text-emerald-300">
                          {t('all_sceneries_on_this_map_already')}
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          {t('no_scenery_is_stretched_or_enlarged_4_5')}
                        </div>
                      </div>
                    ) : (
                      analysis.issues.map((issue) => {
                        const checked = selectedIssueKeys.has(issue.key);
                        return (
                          <label
                            key={issue.key}
                            className={`px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-zinc-900/60 ${
                              checked ? 'bg-amber-500/5' : ''
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => handleToggleIssueKey(issue.key)}
                                className="rounded border-zinc-700 bg-zinc-900 text-amber-500"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono font-bold text-zinc-100">
                                    {issue.sceneryName}
                                  </span>
                                  <span
                                    className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                                      issue.recommended
                                        ? 'bg-amber-500/15 text-amber-200 border-amber-500/35'
                                        : 'bg-zinc-800 text-zinc-400 border-zinc-700'
                                    }`}
                                  >
                                    {issue.recommended ? t('certain_1_7_1_error') : t('optional_difference')}
                                  </span>
                                  {issue.isVanilla && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/25">
                                      {t('from_the_game_soldat')}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-zinc-400 mt-0.5">
                                  {tText(issue.reasonLabel)} • {t('authors_scale_sample')}{' '}
                                  <code className="font-mono text-zinc-300">
                                    {issue.sampleScaleX.toFixed(2)} × {issue.sampleScaleY.toFixed(2)}
                                  </code>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-3 shrink-0 font-mono">
                              <SceneryFixThumbs key={analysis.mapId + ':' + issue.sceneryName} mapId={analysis.mapId} issue={issue} />
                              <div className="text-right">
                                <span className="text-red-300 line-through">
                                  {issue.pmsWidth}×{issue.pmsHeight}
                                </span>{' '}
                                <span className="text-zinc-500">→</span>{' '}
                                <span className="text-emerald-300 font-bold">
                                  {issue.expectedWidth}×{issue.expectedHeight}
                                </span>
                              </div>
                              <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px]">
                                ×{issue.propIndices.length}
                              </span>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>

                {fixError && (
                  <div className="bg-red-950/80 border border-red-700 rounded-lg px-3.5 py-2 text-red-200">
                    {fixError}
                  </div>
                )}

                {pendingFixOverwrite && (
                  <OverwriteConfirmPanel
                    check={pendingFixOverwrite}
                    onConfirm={() => handleApplySingleFix(pendingFixOverwrite)}
                    onCancel={() => setPendingFixOverwrite(null)}
                  />
                )}

                {fixSingleResult && (
                  <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-lg p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-semibold text-emerald-200">
                          {tr('saved_the_repaired_map_file_sceneries', {
                            file: <code>{fixSingleResult.outputFileName}</code>,
                            fixed: fixSingleResult.fixedPropCount,
                            removed: fixSingleResult.removedUnusedSceneryCount,
                          })}
                        </div>
                        <div className="text-[11px] font-mono text-zinc-400 truncate">
                          {fixSingleResult.outputPath}
                        </div>
                        {fixSingleResult.removedLostPropCount > 0 && <div>{tp(fixSingleResult.removedLostPropCount,
                          'objects_without_a_picture_were_left_out')}</div>}
                        {fixSingleResult.madeSolid && <div>{t('nothing_was_solid_players_fell_through')}</div>}
                        {fixSingleResult.records && (
                          <div className={fixSingleResult.records.error ? 'text-amber-200' : undefined}>{carriedText(fixSingleResult.records)}</div>
                        )}
                        {fixSingleResult.backupDir && (
                          <div className="text-[11px] text-sky-300 truncate" title={fixSingleResult.backupDir}>
                            {t('previous_version_of_the_file_saved', { dir: fixSingleResult.backupDir })}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openPathInExplorer(fixSingleResult.outputPath)}
                        className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" /> {t('show_folder')}
                      </button>
                      {fixSingleResult.newMapId && (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectMapById(fixSingleResult.newMapId!);
                            onClose();
                          }}
                          className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" /> {t('open_name', { name: fixSingleResult.derivedBaseName })}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Single Fix Footer */}
                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    disabled={selectedPropFixCount === 0 || !currentMapData}
                    onClick={handleLivePreviewFix}
                    className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-amber-200 border border-amber-500/30 font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Eye className="w-4 h-4 text-amber-400" />
                    {t('preview_of_the_repair_in_the_map_view')}
                  </button>

                  <button
                    type="button"
                    disabled={
                      fixingSingle ||
                      loadingAnalysis ||
                      !analysisMatchesMap ||
                      (selectedPropFixCount === 0 &&
                        (!fixRemoveUnused || (analysis?.unusedSceneryCount ?? 0) === 0))
                    }
                    onClick={() => handleApplySingleFix(null)}
                    className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white font-bold flex items-center gap-2 shadow-lg shadow-amber-950/50 cursor-pointer"
                  >
                    <Wrench className="w-4 h-4" />
                    {fixingSingle
                      ? t('saving')
                      : t('fix_and_save_name_pms', { name: derivedFixName })}
                  </button>
                </div>
              </>
            ) : (
              /* Batch Collection Scanner & Fixer */
              <div className="flex-1 min-h-48 flex flex-col space-y-3">
                <div className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5">
                  <div>
                    <div className="font-semibold text-zinc-200">
                      {t('find_maps_with_wrong_1_7_1_scenery_sizes', {
                        count: batchMapsLabel,
                        source: batchSourceLabel,
                      })}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {tr('searches_e_g_all_rscs_maps_cs_de', {
                        cs: <code>ctf_cs_</code>,
                        de: <code>ctf_de_</code>,
                        tw: <code>tw_</code>,
                        ttw: <code>ttw_</code>,
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy || batchCount === 0}
                    onClick={handleScanBatchIssues}
                    className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-amber-300 border border-amber-500/30 font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Search className="w-4 h-4" />
                    {t('look_for_maps_with_1_7_1_errors')}
                  </button>
                </div>

                {sizeJob && (
                  <div role="status" className="space-y-1.5">
                    <div className="flex items-center justify-between gap-3 text-zinc-300">
                      <span>
                        {sizeJob.kind === 'scan' ? t('scanning_maps') : t('fixing_the_selected_maps')}{' '}
                        {sizeJob.total > 0 && t('done_of_total', { done: sizeJob.done.toLocaleString(locale), total: sizeJob.total.toLocaleString(locale) })}
                      </span>
                      <button
                        type="button"
                        disabled={sizeJob.stopping}
                        onClick={() => {
                          sizeStopRef.current?.abort();
                          setSizeJob((job) => job && { ...job, stopping: true });
                        }}
                        className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white font-semibold cursor-pointer"
                      >
                        {t('stop')}
                      </button>
                    </div>
                    <div className="w-full h-2 bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
                      <div className="h-full bg-amber-500 transition-all duration-150" style={{ width: `${(100 * sizeJob.done) / Math.max(1, sizeJob.total)}%` }} />
                    </div>
                  </div>
                )}

                <fieldset disabled={busy} className="min-w-0 flex-1 min-h-44 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-col overflow-hidden">
                  {currentScan && (currentScan.unreadable > 0 || currentScan.checked < currentScan.total) && (
                    <div className="px-3.5 py-2 text-[11px] text-amber-300 border-b border-zinc-800">
                      {currentScan.checked < currentScan.total &&
                        t('stopped_after_done_of_total_maps', { done: currentScan.checked, total: currentScan.total }) + ' '}
                      {currentScan.unreadable > 0 &&
                        tp(currentScan.unreadable, 'maps_could_not_be_read_and_were_not')}
                    </div>
                  )}
                  {currentScan && currentScan.skippedResults > 0 && (
                    <div className="px-3.5 py-2 text-[11px] text-sky-300 border-b border-zinc-800">
                      {tp(currentScan.skippedResults, 'left_out_maps_that_already_are_repaired')}
                    </div>
                  )}
                  {batchItems === null ? (
                    <div className="p-8 text-center text-zinc-500">
                      {sizeScan
                        ? t('the_map_list_or_the_settings')
                        : t('click_button_to_find_every_map', {
                            button: t('look_for_maps_with_1_7_1_errors'),
                          })}
                    </div>
                  ) : batchItems.length === 0 ? (
                    <div className="p-8 text-center text-emerald-300 font-semibold">
                      {t('no_broken_1_7_1_maps_found')}
                    </div>
                  ) : (
                    <>
                      <div className="px-3.5 py-2 bg-zinc-900/70 border-b border-zinc-800 flex items-center justify-between">
                        <span className="font-semibold text-zinc-200">
                          {t('maps_with_scenery_errors_selected', {
                            count: batchItems.length,
                            selected: selectedBatchMapIds.size,
                          })}
                        </span>
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedBatchMapIds(new Set(batchItems.map((i) => i.mapId)))
                            }
                            className="text-amber-300 hover:underline cursor-pointer"
                          >
                            {t('select_all')}
                          </button>
                          <span className="text-zinc-700">•</span>
                          <button
                            type="button"
                            onClick={() => setSelectedBatchMapIds(new Set())}
                            className="text-zinc-400 hover:text-zinc-200 cursor-pointer"
                          >
                            {t('select_none')}
                          </button>
                        </div>
                      </div>
                      <div className="flex-1 overflow-y-auto divide-y divide-zinc-900">
                        {batchItems.map((item) => {
                          const checked = selectedBatchMapIds.has(item.mapId);
                          return (
                            <label
                              key={item.mapId}
                              className="px-3.5 py-2 flex items-center justify-between gap-3 cursor-pointer hover:bg-zinc-900/60"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setSelectedBatchMapIds((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(item.mapId)) next.delete(item.mapId);
                                      else next.add(item.mapId);
                                      return next;
                                    });
                                  }}
                                  className="rounded border-zinc-700 bg-zinc-900 text-amber-500"
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono font-bold text-zinc-100">
                                      {item.baseName}
                                    </span>
                                    <span className="text-zinc-500">→</span>
                                    <span className="font-mono text-amber-300 font-semibold">
                                      {item.derivedBaseName}.pms
                                    </span>
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                      {tText(item.modeGroupName)}
                                    </span>
                                    {item.alreadyHasFixedSibling && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                        {t('already_has_an_f_file_on_disk')}
                                      </span>
                                    )}
                                    {batchTaken.has(item.mapId) && (
                                      <span
                                        className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/30"
                                        title={t('once_the_names_are_shortened_both_maps')}
                                      >
                                        {t('same_name_as_the_result_of_name', { name: batchTaken.get(item.mapId)! })}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] font-mono text-zinc-400 truncate mt-0.5">
                                    {item.issueSummary.join(' • ')}
                                  </div>
                                </div>
                              </div>
                              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-500/30 shrink-0">
                                {tp(item.affectedPropCount, 'sceneries_to_fix')}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </>
                  )}
                </fieldset>

                {fixError && (
                  <div className="bg-red-950/80 border border-red-700 rounded-lg px-3.5 py-2 text-red-200">
                    {fixError}
                  </div>
                )}

                {sizeRepair && currentScan && (
                  <ResultBox
                    done={sizeRepair.fixedMapIds.length}
                    failed={sizeRepair.failed.length}
                    stopped={sizeRepair.cancelled || sizeRepair.stoppedEarly}
                    title={tp(
                      sizeRepair.fixedMapIds.length,
                      'created_fixed_f_pms_maps_sceneries',
                      { props: sizeRepair.totalFixedProps }
                    )}
                  >
                    {sizeRepair.madeSolid > 0 && <div className="text-[11px] text-zinc-300">{madeSolidText(sizeRepair.madeSolid)}</div>}
                    {(sizeRepair.cancelled || sizeRepair.stoppedEarly) && (
                      <div className="text-amber-200">
                        {sizeRepair.stoppedEarly
                          ? t('stopped_after_done_of_total_maps_because', { done: sizeRepair.done, total: sizeRepair.total })
                          : t('stopped_after_done_of_total_maps', { done: sizeRepair.done, total: sizeRepair.total })}
                      </div>
                    )}
                    {sizeRepair.skippedExistingCount > 0 && (
                      <div className="text-[11px] text-sky-300">
                        {sizeRepair.replacedEarlier
                          ? tp(
                              sizeRepair.skippedExistingCount,
                              'skipped_maps_their_f_files_were_not_made'
                            )
                          : tp(
                              sizeRepair.skippedExistingCount,
                              'skipped_maps_whose_f_file_already'
                            )}
                      </div>
                    )}
                    {sizeRepair.failed.length > 0 && (
                      <details className="text-[11px] text-red-300">
                        <summary className="cursor-pointer">
                          {t('errors_e_g_map_error', {
                            count: sizeRepair.failed.length,
                            map: sizeRepair.failed[0].mapId,
                            error: sizeRepair.failed[0].error,
                          })}
                        </summary>
                        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all">
                          {sizeRepair.failed.map((f) => `${f.mapId}: ${f.error}`).join('\n')}
                        </pre>
                      </details>
                    )}
                    {sizeRepair.outputDir && (
                      <button
                        type="button"
                        onClick={() => openPathInExplorer(sizeRepair.outputDir!)}
                        className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" /> {t('open_folder')}
                      </button>
                    )}
                  </ResultBox>
                )}

                <div className="flex items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fixOverwriteExisting}
                      disabled={busy}
                      onChange={(e) => setFixOverwriteExisting(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-900 text-amber-500"
                    />
                    {t('replace_earlier_results_that_nobody')}
                  </label>
                  <button
                    type="button"
                    disabled={busy || !currentScan || selectedBatchMapIds.size === 0}
                    onClick={handleApplyBatchFix}
                    className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white font-bold flex items-center gap-2 shadow-lg shadow-amber-950/50 cursor-pointer"
                  >
                    <Wrench className="w-4 h-4" />
                    {t('fix_selected_maps_f_pms', { count: currentScan ? selectedBatchMapIds.size : 0 })}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Layer merging and archiving */
          <div className="flex-1 min-h-0 grid grid-cols-12 divide-x divide-zinc-800 text-xs overflow-hidden">
            {/* Left Settings Column */}
            <div className="col-span-6 p-5 overflow-y-auto">
            <fieldset disabled={busy} className="min-w-0 space-y-3.5">
              <div role="radiogroup" className="space-y-2">
                <ModeCard checked={!archiveMode} onChoose={() => setArchiveMode(false)} title={tr('merge_the_layers_o', { o: <code>_o</code> })}>
                    {t('merges_dozens_or_hundreds_of_overlapping')}
                </ModeCard>
                {/* The map keeps working when shared files are replaced by other packs or a game update */}
                <ModeCard checked={archiveMode} onChoose={() => setArchiveMode(true)} title={tr('archive_the_map_a_its_own_copy_of_every', { a: <code>_a</code> })}>
                    {t('merges_the_layers_also_with_sceneries')}
                    {archiveMode && (
                      <span className="text-sky-300">
                        {' '}
                        {tr('result_name_to_only_copy_the_files', {
                          name: <code>{derivedOptName}.pms</code>,
                        })}
                      </span>
                    )}
                </ModeCard>
              </div>

              {(wrongSizes > 0 || fixFirst) && fixFirstOption}

              <div>
                <label className="block font-medium text-zinc-300 mb-1">
                  {t('png_layer_quality')}
                </label>
                <select
                  value={String(supersampleChoice)}
                  onChange={(e) =>
                    setSupersampleChoice(
                      e.target.value === 'auto'
                        ? 'auto'
                        : (Number(e.target.value) as 1 | 2 | 3 | 4)
                    )
                  }
                  className="w-full bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-emerald-500"
                >
                  <option value="auto">
                    {t('auto_the_sharpest_that_fits_the_memory', { ss: supersample })}
                  </option>
                  <option value={1}>{t('1_economy_blurry_in_game_thin_details')}</option>
                  <option value={2}>{t('2_medium_slightly_soft_at_1080p_scale_0')}</option>
                  <option value={3}>{t('3_sharp_good_for_1080p_scale_0_333')}</option>
                  <option value={4}>{t('4_maximum_sharpest_hd_sceneries_1440p')}</option>
                </select>
                {optPlan && (
                  <div className="text-[10px] text-zinc-500 mt-1">
                    {t(
                      'layer_size_up_to_mp_mpx_mb_mb_of_memory',
                      {
                        mp: optPlan.estimatedMegapixelsBySupersample[supersample - 1].toFixed(1),
                        mb: Math.round(optPlan.estimatedMegapixelsBySupersample[supersample - 1] * 4),
                      }
                    )}
                  </div>
                )}
              </div>

              {/* Destination */}
              <div>
                <label className="block font-medium text-zinc-300 mb-1">
                  {tr('where_to_save_the_map_map', { map: <code>{derivedOptName}.pms</code> })}
                </label>
                <select
                  value={optDestination}
                  onChange={(e) =>
                    setOptDestination(
                      e.target.value as 'soldat_maps' | 'exports_optimized' | 'custom'
                    )
                  }
                  className="w-full bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-emerald-500"
                >
                  <option value="soldat_maps">
                    {t('straight_into_soldat_maps_scenery_gfx')}
                  </option>
                  <option value="exports_optimized">
                    {archiveMode
                      ? t('separate_folder_exports_archived_maps')
                      : t('separate_folder_exports_optimized_maps')}
                  </option>
                  <option value="custom">{t('custom_folder_on_disk')}</option>
                </select>

                {optDestination === 'custom' && (
                  <div className="flex gap-1.5 mt-2">
                    <input
                      type="text"
                      value={optCustomFolder}
                      onChange={(e) => setOptCustomFolder(e.target.value)}
                      placeholder={t('choose_the_target_folder')}
                      className="flex-1 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 font-mono text-zinc-200"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const p = await pickSystemFolder(t('choose_a_folder_for_the_merged_o_map'));
                        if (p) setOptCustomFolder(p);
                      }}
                      className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                    >
                      ...
                    </button>
                  </div>
                )}
              </div>

              <MoreSettings>
                {!(wrongSizes > 0 || fixFirst) && fixFirstOption}
                <div className="bg-zinc-950/80 border border-zinc-800 rounded-lg p-3 space-y-2">
                  <div className="font-semibold text-zinc-200">
                    {tr('layers_to_merge_as_was_done_by_hand', { map: <code>deagle5</code> })}
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <LayerMergeCard
                      checked={mergeBack}
                      onChange={setMergeBack}
                      title={t('layer_0_back_2')}
                      subtitle={t('behind_the_player')}
                    />
                    <LayerMergeCard
                      checked={mergeMid}
                      onChange={setMergeMid}
                      title={t('layer_1_middle_2')}
                      subtitle={t('behind_the_polygons')}
                    />
                    <LayerMergeCard
                      checked={mergeFront}
                      onChange={setMergeFront}
                      title={t('layer_2_front_2')}
                      subtitle={t('hiding_spots')}
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-zinc-300 mb-1">
                    {t('maximum_png_tile_size')}
                  </label>
                  <select
                    value={maxTilePx}
                    onChange={(e) => setMaxTilePx(Number(e.target.value) as 2048 | 4096)}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 text-zinc-200 focus:outline-none focus:border-emerald-500"
                  >
                    <option value={2048}>{t('2048_2048_px_works_on_every_graphics')}</option>
                    <option value={4096}>{t('4096_4096_px_fewer_files_more_texture')}</option>
                  </select>
                </div>
                <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    {t('the_drawing_order_stays_as_it_is')}
                  </div>

                  <label className="flex items-start gap-2 opacity-90">
                    <input
                      type="checkbox"
                      checked={true}
                      disabled
                      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                    />
                    <div>
                      <div className="text-zinc-200">
                        {tr('always_keep_animated_gif_sceneries', {
                          gif: <code>.gif</code>,
                        })}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {t('splits_the_layer_before_and_after')}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={preserveGiantProps}
                      onChange={(e) => setPreserveGiantProps(e.target.checked)}
                      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                    />
                    <div className="flex-1">
                      <div className="text-zinc-200 flex items-center justify-between gap-2">
                        <span>{tr('keep_huge_backgrounds_and_fog_e_g_file', { file: <code>fade.png</code> })}</span>
                        {preserveGiantProps && (
                          <input
                            type="number"
                            min={500}
                            max={8000}
                            step={100}
                            value={giantPropThresholdPx}
                            onChange={(e) => setGiantPropThresholdPx(Number(e.target.value) || 1600)}
                            className="w-20 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-200"
                            title={t('scenery_size_threshold_in_the_game_world')}
                          />
                        )}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {t('keeps_huge_empty_pictures_of_the_sky')}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipIsolatedSingleProps}
                      onChange={(e) => setSkipIsolatedSingleProps(e.target.checked)}
                      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                    />
                    <div>
                      <div className="text-zinc-200">
                        {t('dont_create_a_new_png_for_a_single')}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={optClassicBmp}
                      onChange={(e) => setOptClassicBmp(e.target.checked)}
                      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                    />
                    <div>
                      <div className="text-zinc-200">
                        {tr('use_the_classic_soldat_1_6_textures_bmp', {
                          bmp: <code>.bmp</code>,
                          png: <code>.png</code>,
                        })}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={optRemoveUnused || archiveMode}
                      disabled={archiveMode}
                      onChange={(e) => setOptRemoveUnused(e.target.checked)}
                      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                    />
                    <div>
                      <div className="text-zinc-200">
                        {tr('remove_old_replaced_scenery_entries', { pms: <code>.pms</code> })}
                      </div>
                    </div>
                  </label>
                </div>
                {nameLength}
              </MoreSettings>
            </fieldset>
            </div>

            {/* Right Plan Preview & Execution Column */}
            <div className="col-span-6 p-5 flex flex-col space-y-3.5 overflow-y-auto">
              <ScopeSwitch value={optScope} chosen="text-emerald-300 border-emerald-500/30" locked={optBatchRunning || optimizing || previewing}
                onChange={setOptScope}
                single={t('current_map_name', { name: currentMapEntry?.baseName || '—' })}
                batch={t('source_3', { count: batchMapsLabel, source: batchSourceLabel })}/>

              {optScope === 'batch' ? (
                <OptimizeBatchPanel
                  batchCount={batchCount}
                  batchSourceLabel={batchSourceLabel}
                  supersampleChoice={supersampleChoice}
                  archive={archiveMode}
                  destinationLabel={optDestinationLabel}
                  canStart={batchCount > 0 && (optDestination !== 'custom' || optCustomFolder.trim().length > 0)}
                  overwriteOwn={optBatchOverwriteOwn}
                  onChangeOverwriteOwn={setOptBatchOverwriteOwn}
                  running={optBatchRunning}
                  progress={optBatchProgress}
                  summary={optBatchSummary}
                  error={optBatchError}
                  onStart={handleRunOptimizeBatch}
                  onCancel={() => abortOptRef.current?.abort()}
                />
              ) : (
              <>
              {mergedFrom && currentMapEntry && (
                <div className="bg-amber-950/40 border border-amber-600/50 rounded-lg px-3 py-2 text-amber-100 flex gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                  <span>
                    {t('name_already_is_a_result_of_merging', { name: currentMapEntry.baseName })}
                    {mergedFrom.original && ' ' + t('merge_the_original_map_original_instead', { original: mergedFrom.original })}
                  </span>
                </div>
              )}
              {/* Summary Metrics */}
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-zinc-500">{t('sceneries_before')}</div>
                  <div className="font-mono text-base font-bold text-zinc-200 mt-0.5">
                    {optPlan?.totalActivePropsBefore ?? '—'}
                  </div>
                </div>
                <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-zinc-500">{t('estimated_after_merging')}</div>
                  <div className="font-mono text-base font-bold text-emerald-300 mt-0.5">
                    {optPlan ? `≤ ${optPlan.estimatedTotalPropsAfter}` : '—'}
                  </div>
                </div>
                <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-zinc-500">{t('object_reduction')}</div>
                  <div className="font-mono text-base font-bold text-amber-300 mt-0.5">
                    {optPlan ? `-${reductionPct}%` : '—'}
                  </div>
                </div>
              </div>

              {/* Planned Layer Groups */}
              <div className="flex-1 min-h-40 bg-zinc-950 border border-zinc-800 rounded-lg flex flex-col overflow-hidden">
                <div className="px-3.5 py-2 bg-zinc-900/70 border-b border-zinc-800 flex items-center justify-between">
                  <span className="font-semibold text-zinc-200">
                    {tr('layer_merging_plan_map', {
                      map: <code className="text-emerald-300">{derivedOptName}.pms</code>,
                    })}
                    {loadingOptPlan ? ` • ${t('recalculating')}` : ''}
                  </span>
                  {optPlan && (
                    <span className="text-[11px] text-zinc-400">
                      {t('groups_groups_kept_separate_kept', {
                        groups: optPlan.groups.length,
                        kept: optPlan.preservedPropsCount,
                      })}
                    </span>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-zinc-900 p-2 space-y-1">
                  {!currentMapEntry ? (
                    <div className="p-6 text-center text-zinc-500">
                      {t('choose_a_map_on_the_list_to_see_how')}
                    </div>
                  ) : !optPlan ? (
                    <div className="p-6 text-center text-zinc-500">
                      {optError && !loadingOptPlan
                        ? t('could_not_compute_the_plan_for_this_map')
                        : t('planning_the_layers_and_tiles')}
                    </div>
                  ) : optPlan.groups.length === 0 ? (
                    <div className="p-6 text-center text-zinc-500">
                      {t('with_these_settings_there_is_nothing')}
                    </div>
                  ) : (
                    optPlan.groups.map((grp) => {
                      const lvlName =
                        grp.level === 0
                          ? t('layer_0_back')
                          : grp.level === 1
                          ? t('layer_1_middle')
                          : t('layer_2_front');
                      return (
                        <div
                          key={grp.groupId}
                          className="px-2.5 py-2 rounded bg-zinc-900/50 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="font-semibold text-zinc-200">
                              {t('layer_run_run', { layer: lvlName, run: grp.runIndex })}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-400">
                              {tp(
                                grp.tileCount,
                                'area_w_h_px_up_to_png_sheets_empty_tiles',
                                { w: Math.round(grp.worldBounds.width), h: Math.round(grp.worldBounds.height) }
                              )}
                            </div>
                          </div>
                          <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                            {tp(grp.propIndices.length, 'merges_sceneries')}
                          </span>
                        </div>
                      );
                    })
                  )}

                  {optPlan && optPlan.preservedSample.length > 0 && (
                    <div className="pt-2 px-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
                        {t('kept_separate', { count: optPlan.preservedPropsCount })}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {optPlan.preservedSample.slice(0, 16).map((pr) => (
                          <span
                            key={pr.propIndex}
                            className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-[10px] text-zinc-400"
                            title={pr.reason}
                          >
                            {pr.sceneryName} (
                            {pr.reason === 'animated_gif'
                              ? 'GIF'
                              : pr.reason === 'missing_image'
                              ? t('missing_image')
                              : pr.reason === 'giant_skybox'
                              ? t('background_or_fog')
                              : pr.reason === 'single_isolated'
                              ? t('isolated')
                              : pr.reason === 'zero_size'
                              ? t('size_0')
                              : pr.reason === 'off_map'
                              ? t('outside_the_map')
                              : t('layer_off')}
                            )
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {(optimizing || previewing) && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11px] text-zinc-300">
                    <span className="truncate pr-2">{optStatus}</span>
                    <span className="font-mono">{Math.round(optProgress * 100)}%</span>
                  </div>
                  <div className="w-full h-2 bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-150"
                      style={{ width: `${Math.round(optProgress * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              {optPreview && !previewing && (
                <FidelityCard
                  preview={optPreview}
                  stale={!previewIsCurrent}
                  onShowInViewport={handleShowPreviewInViewport}
                />
              )}

              {optError && (
                <div className="bg-red-950/80 border border-red-700 rounded-lg px-3.5 py-2 text-red-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{optError}</span>
                </div>
              )}

              {pendingOptOverwrite && !optimizing && (
                <OverwriteConfirmPanel
                  check={pendingOptOverwrite}
                  onConfirm={() => handleRunOptimization(pendingOptOverwrite)}
                  onCancel={() => setPendingOptOverwrite(null)}
                />
              )}

              {optResult && !optimizing && (
                <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                      <div className="font-semibold text-emerald-200 truncate">
                        {t(
                          optResult.archive
                            ? 'done_archive_saved_sceneries_before'
                            : 'done_sceneries_reduced_before_after',
                          {
                            before: optResult.propsBefore,
                            after: optResult.propsAfter,
                            files: tp(optResult.generatedPngFiles.length, 'png_files'),
                            size: formatBytes(optResult.totalPngBytes),
                          }
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 truncate">
                    {optResult.outputMapPath}
                  </div>
                  {/* Quality only means something when layers were baked (an archive may only copy files) */}
                  {(optResult.generatedPngFiles.length > 0 || optResult.removedOrphanPngs > 0) && (
                    <div className="text-[11px] text-zinc-400">
                      {optResult.generatedPngFiles.length > 0 &&
                        t('quality_ss_calculation_mode', {
                          ss: optResult.quality,
                          mode: optResult.floatPrecision
                            ? t('exact_with_every_step_of_transparency')
                            : t('8_bit_this_graphics_card_cannot_do'),
                        })}
                      {optResult.removedOrphanPngs > 0 &&
                        `${optResult.generatedPngFiles.length > 0 ? ' • ' : ''}${tp(
                          optResult.removedOrphanPngs,
                          'removed_unused_pngs_left'
                        )}`}
                    </div>
                  )}
                  {optResult.limitWarnings.length > 0 && (
                    <div className="text-[11px] text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {t('the_map_is_still_over_the_limits', {
                        list: optResult.limitWarnings.map(limitWarningText).join(', '),
                      })}
                    </div>
                  )}
                  {optResult.archive && (
                    <div className="text-[11px] text-sky-200 space-y-0.5">
                      <div>
                        {t('archive_own_copies_of_files_size_texture', {
                          files: tp(optResult.archive.copiedFiles, 'scenery_files'),
                          size: formatBytes(optResult.archive.copiedBytes),
                          texture: optResult.archive.texture
                            ? `${optResult.archive.texture}${optResult.archive.textureEdge ? ` ${t('with_smooth_edges')}` : ''}`
                            : t('not_found'),
                        })}
                      </div>
                      {optResult.archive.missing.length > 0 && (
                        <div className="text-amber-300 flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            {t('not_found_so_still_shared_files', { files: optResult.archive.missing.join(', ') })}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {optResult.madeSolid && <div>{t('nothing_was_solid_players_fell_through')}</div>}
                  {optResult.records && (
                    <div className={optResult.records.error ? 'text-amber-200' : undefined}>{carriedText(optResult.records)}</div>
                  )}
                  {optResult.backupDir && (
                    <div className="text-[11px] text-sky-300 truncate" title={optResult.backupDir}>
                      {t('previous_versions_of_the_overwritten', {
                        dir: optResult.backupDir,
                      })}
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => openPathInExplorer(optResult.outputMapPath)}
                      className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" /> {t('show_folder')}
                    </button>
                    {optResult.newMapId && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectMapById(optResult.newMapId!);
                          onClose();
                        }}
                        className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" /> {t('open_name', { name: optResult.derivedBaseName })}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {(optimizing || previewing) && (
                  <button
                    type="button"
                    disabled={optimizing && optProgress >= SAVING_PROGRESS}
                    title={optimizing && optProgress >= SAVING_PROGRESS ? t('the_map_is_being_saved_so_this_can_no') : undefined}
                    onClick={() => abortOptRef.current?.abort()}
                    className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white font-semibold cursor-pointer"
                  >
                    {t('cancel')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    optimizing ||
                    previewing ||
                    Boolean(mergedFrom) ||
                    !currentMapData ||
                    !optPlan ||
                    optPlan.groups.length === 0
                  }
                  onClick={handleBuildPreview}
                  title={t('merges_the_layers_only_as_a_test')}
                  className="px-4 py-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-emerald-200 border border-emerald-500/30 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <Eye className="w-4 h-4 text-emerald-400" />
                  {previewing ? t('building_the_preview') : t('preview_and_comparison_with_the_original')}
                </button>
                <button
                  type="button"
                  disabled={
                    optimizing ||
                    previewing ||
                    Boolean(mergedFrom) ||
                    !currentMapData ||
                    !optPlan ||
                    // An archive is useful without merging too: it still copies the files
                    (optPlan.groups.length === 0 && !archiveMode)
                  }
                  onClick={() => handleRunOptimization(null)}
                  className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold flex items-center gap-2 shadow-lg shadow-emerald-950/50 cursor-pointer"
                >
                  <Layers className="w-4 h-4" />
                  {optimizing
                    ? t('merging_layers')
                    : previewIsCurrent
                    ? t('save_this_result_as_name_pms', { name: derivedOptName })
                    : archiveMode
                    ? t('archive_and_save_name_pms', { name: derivedOptName })
                    : t('merge_sceneries_and_save_name_pms', { name: derivedOptName })}
                </button>
              </div>
              </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const OptimizeBatchPanel: React.FC<{
  batchCount: number;
  batchSourceLabel: string;
  supersampleChoice: SupersampleChoice;
  archive: boolean;
  destinationLabel: string;
  canStart: boolean;
  overwriteOwn: boolean;
  onChangeOverwriteOwn: (value: boolean) => void;
  running: boolean;
  progress: OptimizeBatchProgress | null;
  summary: OptimizeBatchSummary | null;
  error: string | null;
  onStart: () => void;
  onCancel: () => void;
}> = ({
  batchCount,
  batchSourceLabel,
  supersampleChoice,
  archive,
  destinationLabel,
  canStart,
  overwriteOwn,
  onChangeOverwriteOwn,
  running,
  progress,
  summary,
  error,
  onStart,
  onCancel,
}) => {
  const overall = progress ? (progress.index + progress.mapProgress) / Math.max(1, progress.total) : 0;
  const failures = summary ? summary.items.filter((i) => i.status === 'failed' || (i.status === 'done' && i.detail)) : [];
  const overLimits = summary
    ? summary.items.filter((i) => i.status === 'done' && (i.limitWarnings?.length ?? 0) > 0)
    : [];
  const headline = !summary
    ? ''
    : summary.cancelled
    ? t('cancelled')
    : summary.stoppedEarly
    ? t('stopped_after_5_errors_in_a_row')
    : t('finished');
  const formattedCount = batchCount.toLocaleString(locale);

  return (
    <div className="flex-1 flex flex-col space-y-3.5">
      <div className="bg-zinc-950/80 border border-zinc-800 rounded-lg p-3 space-y-1.5 text-[11px] text-zinc-400 leading-relaxed">
        <div className="font-semibold text-zinc-200 text-xs flex items-center gap-1.5">
          <Layers className="w-4 h-4 text-emerald-400" />
          {t('merging_many_maps_source', {
            count: tp(batchCount, 'maps_4', { n: formattedCount }),
            source: batchSourceLabel,
          })}
        </div>
        <p>
          {t('maps_are_merged_one_after_another')}{' '}
          {supersampleChoice === 'auto'
            ? t('auto_quality_is_chosen_separately')
            : t('fixed_ss_quality_for_all_maps', { ss: supersampleChoice })}
        </p>
        <p>
          {archive
            ? tr(
                'left_out_maps_that_already_are_an_o',
                { o: <code>_o</code>, a: <code>_a</code>, dest: <span className="text-zinc-300">{destinationLabel}</span> }
              )
            : tr(
                'left_out_maps_with_no_sceneries_to_merge',
                { o: <code>_o</code>, dest: <span className="text-zinc-300">{destinationLabel}</span> }
              )}
        </p>
        {archive && (
          <p className="text-sky-300">
            {t('archive_every_map_gets_its_own_copies')}
          </p>
        )}
        <p>{t('not_every_map_is_compared')}</p>
      </div>

      <label className="flex items-start gap-2 text-zinc-300 cursor-pointer">
        <input
          type="checkbox"
          checked={overwriteOwn}
          disabled={running}
          onChange={(e) => onChangeOverwriteOwn(e.target.checked)}
          className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"
        />
        <span>
          {t('replace_earlier_results_of_this_program')}
        </span>
      </label>

      {running && progress && (
        <div className="space-y-1.5">
          <div className="flex justify-between gap-2 text-[11px] text-zinc-300">
            <span className="truncate">
              {tr('map_index_total_name', {
                index: progress.index + 1,
                total: progress.total,
                name: <code className="text-emerald-300">{progress.mapName}</code>,
              })}
            </span>
            <span className="font-mono">{Math.round(overall * 100)}%</span>
          </div>
          <div className="w-full h-2 bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
            <div className="h-full bg-emerald-500 transition-all duration-150" style={{ width: `${Math.round(overall * 100)}%` }} />
          </div>
          <div className="text-[10px] text-zinc-500 truncate">{progress.status}</div>
        </div>
      )}

      {error && (
        <div className="bg-red-950/80 border border-red-700 rounded-lg px-3.5 py-2 text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {summary && !running && (
        <ResultBox
          done={summary.done}
          failed={summary.failed}
          stopped={summary.cancelled || summary.stoppedEarly}
          title={summary.archive
              ? tp(summary.total, 'status_archived_done_of_maps', {
                  status: headline,
                  done: summary.done,
                })
              : tp(summary.total, 'status_merged_done_of_maps', {
                  status: headline,
                  done: summary.done,
                })}
        >
          {summary.done > 0 && (
            <div className="text-[11px] text-zinc-300">
              {t('sceneries_before_after_png_layers_size', {
                before: summary.propsBefore.toLocaleString(locale),
                after: summary.propsAfter.toLocaleString(locale),
                size: formatBytes(summary.pngBytes),
              })}
            </div>
          )}
          {summary.madeSolid > 0 && <div className="text-[11px] text-zinc-300">{madeSolidText(summary.madeSolid)}</div>}
          {summary.archiveFiles > 0 && (
            <div className="text-[11px] text-sky-200">
              {t('own_copies_files_not_found_missing', {
                files: summary.archiveFiles.toLocaleString(locale),
                missing: summary.archiveMissing.toLocaleString(locale),
              })}
            </div>
          )}
          <div className="text-[11px] text-zinc-400">
            {tr('skipped_existing_existing_nothing', {
              existing: summary.skippedExisting,
              nothing: summary.skippedNothingToMerge,
              o: <code>_o / _a</code>,
              derived: summary.skippedDerived,
              failed: summary.failed,
            })}
            {summary.processed < summary.total
              ? ` • ${t('not_processed', { n: summary.total - summary.processed })}`
              : ''}
          </div>
          {overLimits.length > 0 && (
            <div className="text-[11px] text-amber-300 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                {t('still_over_the_soldat_limits', { count: overLimits.length })}{' '}
                {overLimits
                  .slice(0, 8)
                  .map((i) => i.derivedBaseName)
                  .join(', ')}
                {overLimits.length > 8 ? '…' : ''}
              </span>
            </div>
          )}
          {failures.length > 0 && (
            <div className="max-h-28 overflow-y-auto text-[10px] font-mono text-red-200/90 space-y-0.5">
              {failures.slice(0, 100).map((f) => (
                <div key={f.mapId}>
                  • {f.baseName}: {f.detail}
                </div>
              ))}
            </div>
          )}
          {summary.outputDir && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => openPathInExplorer(summary.outputDir!)}
                className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" /> {t('show_folder')}
              </button>
            </div>
          )}
        </ResultBox>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1 mt-auto">
        {running && (
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer"
          >
            {t('cancel')}
          </button>
        )}
        <button
          type="button"
          disabled={running || !canStart}
          onClick={onStart}
          className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold flex items-center gap-2 shadow-lg shadow-emerald-950/50 cursor-pointer"
        >
          <Layers className="w-4 h-4" />
          {running
            ? archive
              ? t('archiving_maps')
              : t('merging_the_layers_of_the_maps')
            : archive
            ? tp(batchCount, 'archive_maps_a_pms', { n: formattedCount })
            : tp(batchCount, 'merge_maps_o_pms', { n: formattedCount })}
        </button>
      </div>
    </div>
  );
};

/** The quality a preview was baked with; the setting may have changed since */
const previewQuality = (preview: OptimizePreview) => Number(JSON.parse(preview.optionsKey).supersample);

function rateFidelity(f: FidelityReport): { label: string; cls: string } {
  const sharp = f.sharpnessPct ?? 100;
  if (sharp < 85) {
    return { label: t('low_the_layers_are_clearly_softer_than'), cls: 'text-red-200 border-red-500/40 bg-red-950/40' };
  }
  if (sharp < 94 && f.meanAbsDiff <= 3) {
    return { label: t('good_colours_match_but_the_layers'), cls: 'text-amber-200 border-amber-500/40 bg-amber-950/30' };
  }
  if (f.meanAbsDiff <= 1.5 && f.pctPixelsOver8 <= 3) {
    return { label: t('very_high_the_result_is_practically'), cls: 'text-emerald-300 border-emerald-500/40 bg-emerald-950/40' };
  }
  if (f.meanAbsDiff <= 3 && f.pctPixelsOver8 <= 8) {
    return { label: t('good_small_sharpness_differences'), cls: 'text-amber-200 border-amber-500/40 bg-amber-950/30' };
  }
  return { label: t('low_visible_differences_raise_the_layer'), cls: 'text-red-200 border-red-500/40 bg-red-950/40' };
}

const madeSolidText = (count: number) => tp(count, 'nothing_was_solid_on_maps_players_fell');

// The server joins each exceeded limit as "<label>: <value> > <limit>"; the label is translated here
function limitWarningText(warning: string): string {
  const m = /^(.+): (\S+) > (\S+)$/.exec(warning);
  return m ? `${tText(m[1])}: ${m[2]} > ${m[3]}` : tText(warning);
}

const FidelityCard: React.FC<{
  preview: OptimizePreview;
  stale: boolean;
  onShowInViewport: () => void;
}> = ({ preview, stale, onShowInViewport }) => {
  const f = preview.fidelity;
  const rating = f ? rateFidelity(f) : null;
  const totalPx = preview.tiles.reduce((acc, tile) => acc + tile.pngWidth * tile.pngHeight, 0);
  return (
    <div className={`rounded-lg p-3 space-y-1.5 border ${rating ? rating.cls : 'border-zinc-800 bg-zinc-950'}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold flex items-center gap-1.5">
          <Eye className="w-4 h-4 shrink-0" />
          {tp(
            preview.tiles.length,
            'result_preview_png_tiles_mpx_mpx_quality',
            { mpx: (totalPx / 1e6).toFixed(1), ss: previewQuality(preview) }
          )}
        </div>
        <button
          type="button"
          onClick={onShowInViewport}
          className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-[11px] font-semibold shrink-0 cursor-pointer"
        >
          {t('show_in_map_view')}
        </button>
      </div>
      {f && rating ? (
        <>
          <div className="text-[11px]">
            {tr('match_with_the_original_as_a_1080p', {
              rating: <strong>{rating.label}</strong>,
            })}
          </div>
          <div className="text-[10px] font-mono opacity-80">
            {t(
              'sharpness_sharp_of_the_original_avg',
              {
                sharp: f.sharpnessPct ?? '—',
                mean: f.meanAbsDiff,
                over8: f.pctPixelsOver8,
                max: f.maxDiff,
                mp: f.sampledMegapixels,
              }
            )}
            {f.worstArea &&
              ` • ${t('worst_area_x_x_y_y_avg_mean', {
                x: Math.round(f.worstArea.left),
                y: Math.round(f.worstArea.top),
                mean: f.worstArea.meanAbsDiff,
              })}`}
          </div>
        </>
      ) : (
        <div className="text-[11px] opacity-80">{t('no_areas_to_compare')}</div>
      )}
      {stale && (
        <div className="text-[11px] text-amber-300">
          {t('the_settings_changed_after_the_preview')}
        </div>
      )}
    </div>
  );
};

/**
 * The scenery image drawn at its current PMS size and at the corrected size, on the same scale, so the
 * stretch (or enlargement) the fix removes is visible at a glance.
 */
const SceneryFixThumbs: React.FC<{ mapId: string; issue: SceneryFixIssueGroup }> = ({ mapId, issue }) => {
  const [failed, setFailed] = useState(false);
  const pw = Math.max(1, Math.abs(issue.pmsWidth));
  const ph = Math.max(1, Math.abs(issue.pmsHeight));
  const ew = Math.max(1, Math.abs(issue.expectedWidth));
  const eh = Math.max(1, Math.abs(issue.expectedHeight));
  const scale = Math.min(64 / Math.max(pw, ew), 34 / Math.max(ph, eh));
  const url = `/api/assets?category=scenery-gfx&name=${encodeURIComponent(issue.sceneryName)}&mapId=${encodeURIComponent(mapId)}&convert=png&colorkey=1`;
  if (failed) return null;
  const box = (w: number, h: number, label: string, cls: string) => (
    <div className="flex flex-col items-center gap-0.5" title={`${label}: ${w}×${h}`}>
      <div className="h-[34px] flex items-end">
        <img
          src={url}
          alt=""
          onError={() => setFailed(true)}
          style={{ width: Math.max(2, Math.round(w * scale)), height: Math.max(2, Math.round(h * scale)) }}
          className={`object-fill rounded-sm border ${cls} bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:8px_8px]`}
        />
      </div>
      <span className="text-[9px] text-zinc-500 font-sans">{label}</span>
    </div>
  );
  return (
    <div className="flex items-end gap-1.5">
      {box(pw, ph, t('now'), 'border-red-500/50')}
      {box(ew, eh, t('after'), 'border-emerald-500/50')}
    </div>
  );
};

function replacedPngFilesText(n: number): string {
  return ` ${tp(n, 'layer_png_files_will_be_replaced_as_well')}`;
}

const OverwriteConfirmPanel: React.FC<{
  check: DerivedTargetCheck;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ check, onConfirm, onCancel }) => (
  <div
    className={`rounded-lg p-3 space-y-2 border ${
      check.existingWasGeneratedByStudio
        ? 'bg-sky-950/50 border-sky-500/40 text-sky-100'
        : 'bg-red-950/60 border-red-500/50 text-red-100'
    }`}
  >
    <div className="flex items-start gap-2">
      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
      <div className="space-y-1 min-w-0">
        <div className="font-semibold">
          {tr('the_file_file_already_exists', { file: <code>{check.derivedBaseName}.pms</code> })}
        </div>
        <div className="text-[11px] opacity-90">
          {check.existingWasGeneratedByStudio
            ? t('this_is_a_previous_soldat_map_studio')
            : check.existingMapTitle
            ? t(
                'warning_this_file_did_not_come',
                { title: check.existingMapTitle }
              )
            : t('warning_this_file_did_not_come_2')}
          {check.existingPngFiles.length > 0 && replacedPngFilesText(check.existingPngFiles.length)}
          {' '}{tr('the_previous_versions_will_go', { dir: <code>data/backups/</code> })}
        </div>
        <div className="text-[10px] font-mono opacity-70 truncate">{check.outputMapPath}</div>
      </div>
    </div>
    <div className="flex justify-end gap-2">
      <button
        type="button"
        onClick={onCancel}
        className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
      >
        {t('cancel')}
      </button>
      <button
        type="button"
        onClick={onConfirm}
        className="px-3 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer"
      >
        {t('replace_the_file')}
      </button>
    </div>
  </div>
);

/** What is rarely changed; closed until somebody needs it */
const MoreSettings: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <details className="bg-zinc-950/40 border border-zinc-800 rounded-lg">
    <summary className="px-3 py-2 font-semibold text-zinc-300 cursor-pointer">{t('more_settings')}</summary>
    <div className="px-3 pb-3 space-y-3">{children}</div>
  </details>
);

const ModeCard: React.FC<{ checked: boolean; onChoose: () => void; title: React.ReactNode; children: React.ReactNode }> = ({ checked, onChoose, title, children }) => (
  <label className={`flex items-start gap-2.5 border rounded-lg p-3 cursor-pointer ${checked ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-zinc-950/80 border-zinc-800'}`}>
    <input type="radio" name="workshop-mode" checked={checked} onChange={onChoose} className="mt-0.5" />
    <span className="space-y-0.5">
      <span className="block font-semibold text-zinc-200">{title}</span>
      <span className="block text-[11px] text-zinc-400 leading-relaxed">{children}</span>
    </span>
  </label>
);

/** The open map or the whole map list. `locked`: a run is on, which the other side must not cover. */
const ScopeSwitch: React.FC<{
  value: 'single' | 'batch';
  onChange: (value: 'single' | 'batch') => void;
  chosen: string;
  locked: boolean;
  single: string;
  batch: string;
}> = ({ value, onChange, chosen, locked, ...labels }) => (
  <div className="grid grid-cols-2 gap-1.5 bg-zinc-950 border border-zinc-800 p-1 rounded-lg shrink-0">
    {(['single', 'batch'] as const).map((scope) => (
      <button
        key={scope}
        type="button"
        aria-pressed={value === scope}
        disabled={locked && value !== scope}
        onClick={() => onChange(scope)}
        className={`px-3 py-1.5 rounded font-semibold truncate cursor-pointer disabled:cursor-not-allowed ${
          value === scope ? `bg-zinc-800 border ${chosen}` : 'text-zinc-400 hover:text-zinc-200'
        }`}
      >
        {labels[scope]}
      </button>
    ))}
  </div>
);

const LayerMergeCard: React.FC<{
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  subtitle: string;
}> = ({ checked, onChange, title, subtitle }) => (
  <label
    className={`p-2 rounded-lg border cursor-pointer transition-colors flex items-start gap-2 ${
      checked
        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-100'
        : 'bg-zinc-900 border-zinc-800 text-zinc-400'
    }`}
  >
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 rounded border-zinc-700 bg-zinc-950 text-emerald-500"
    />
    <div className="min-w-0">
      <div className="font-semibold text-[11px] truncate">{title}</div>
      <div className="text-[10px] opacity-75 truncate">{subtitle}</div>
    </div>
  </label>
);
