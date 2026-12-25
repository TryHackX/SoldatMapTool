import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapCompactEntry, MapIndexEntry } from '@shared/apiTypes';
import { PmsMapData } from '@shared/pmsParser';
import { plannedPicture } from '@shared/screenshots';
import { locale, t, tp, tr } from '../i18n';
import {
  buildScreenshotFileName,
  checkScreenshotFolder,
  drawPictureToCopy,
  type ExportMapContext,
  type ExportResultInfo,
  generateFullSizeScreenshot,
  hasClearBackground,
  resolveScreenshotSubfolder,
} from '../renderer/FullSizeExporter';
import {
  batchProgressAfter,
  distinctOutputNames,
  needsQuestion,
  parseBatchProgress,
  planBatch,
  resumeBatch,
  type BatchProgress,
} from '../utils/screenshotBatch';
import type { ShownView } from '../renderer/mapFilm';
import { DEFAULT_RENDER_LAYERS, FullSizeExportSettings, RenderLayerVisibility } from '../renderer/types';
import type { CopiedPicture } from '../utils/copyPicture';
import {
  fetchAndParseMap,
  formatBytes,
  pickSystemFolder,
  queryMatchingMapCompacts,
} from '../utils/mapCache';
import { setOutlineColor, useDrawnOutlineColor, useOutlineColor } from '../utils/outlineColor';
import { useModalDismiss } from '../utils/useModalDismiss';
import { OutlineColorChoice } from './OverlayLayerChips';
import { MapFilmPanel } from './MapFilmPanel';
import { MapSheetPanel } from './MapSheetPanel';
import { intoView, ResultBox } from './ResultBox';
import { Choices, FolderButton, RunError, RunProgress, SavedFile } from './ScreenshotParts';
import {
  AlertTriangle,
  Camera,
  FolderOpen,
  History,
  Layers,
  Square,
  X,
} from 'lucide-react';

type BatchSettings = Omit<FullSizeExportSettings, 'ifExists'> & { skipExisting: boolean };

/** What a large batch would write, shown before it starts */
interface BatchQuestion {
  count: number;
  existing: number;
  bytes: number;
  freeBytes: number | null;
  smaller: Array<{ scale: number; bytes: number }>;
}

interface SavedBatchJob {
  ids: string[];
  total: number;
  startedAt: number;
  settings: BatchSettings;
}

// An interrupted batch (closed tab, crash, Stop) can be resumed: ids + settings in one key, progress in another
// (rewriting up to 50k ids after every map would be far too slow)
const BATCH_JOB_KEY = 'soldat-map-studio.screenshot-batch.v1';
const BATCH_PROGRESS_KEY = 'soldat-map-studio.screenshot-batch-progress.v1';

type SavedBatch = { job: SavedBatchJob; progress: BatchProgress };

function loadSavedBatchJob(): SavedBatch | null {
  try {
    const job = JSON.parse(localStorage.getItem(BATCH_JOB_KEY) || 'null') as SavedBatchJob | null;
    if (!job || !Array.isArray(job.ids) || job.ids.length === 0 || !job.settings) return null;
    return { job, progress: parseBatchProgress(localStorage.getItem(BATCH_PROGRESS_KEY)) };
  } catch {
    return null;
  }
}

function storeBatchJob(job: SavedBatchJob): void {
  try {
    localStorage.setItem(BATCH_JOB_KEY, JSON.stringify(job));
    localStorage.setItem(BATCH_PROGRESS_KEY, '0');
  } catch {
    // Storage full / unavailable: the batch still runs, it just cannot be resumed
  }
}

// The failed maps and the skip count are kept with the position, so Resume neither forgets a missing picture nor
// reports the batch as finished without errors
function storeBatchProgress(progress: BatchProgress): void {
  try {
    localStorage.setItem(BATCH_PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    // Ignore
  }
}

function clearSavedBatchJob(): void {
  try {
    localStorage.removeItem(BATCH_JOB_KEY);
    localStorage.removeItem(BATCH_PROGRESS_KEY);
  } catch {
    // Ignore
  }
}

/** One picture of this map, one of each map of the list, all of them on one picture, or a film */
export type ScreenshotMode = 'single' | 'batch' | 'sheet' | 'film';

/** The widths people know by name, offered beside the sizes in percent */
const WIDTHS: number[] = [1920, 3840];

interface ScreenshotModalProps {
  open: boolean;
  initialMode: ScreenshotMode;
  onClose: () => void;
  currentMapEntry: MapIndexEntry | MapCompactEntry | null;
  currentMapData: PmsMapData | null;
  currentLayers: RenderLayerVisibility;
  /** What the view above the map shows, for a film */
  shownView: React.RefObject<ShownView | null>;
  batchCount: number;
  batchSourceLabel: string;
  onResolveBatchCandidates: () => Promise<MapCompactEntry[]>;
}

export const ScreenshotModal: React.FC<ScreenshotModalProps> = ({
  open,
  initialMode,
  onClose,
  currentMapEntry,
  currentMapData,
  currentLayers,
  shownView,
  batchCount,
  batchSourceLabel,
  onResolveBatchCandidates,
}) => {
  const [mode, setMode] = useState<ScreenshotMode>('single');
  const [scale, setScale] = useState<number>(1.0);
  const [width, setWidth] = useState<number>();
  const [boundsMode, setBoundsMode] = useState<'poly' | 'full'>('poly');
  const [paddingPx, setPaddingPx] = useState<number>(64);
  const [format, setFormat] = useState<'png' | 'webp' | 'jpeg'>('png');
  const [includeWatermark, setIncludeWatermark] = useState(false);
  const [subfolderMode, setSubfolderMode] = useState<'none' | 'mode' | 'prefix'>('none');
  const [skipExisting, setSkipExisting] = useState(true);
  const [customFolder, setCustomFolder] = useState('');
  const [exportLayers, setExportLayers] = useState<RenderLayerVisibility>(currentLayers);
  const [look, setLook] = useState<'preview' | 'map' | 'own'>('preview');
  const outline = useOutlineColor();
  const outlineColor = useDrawnOutlineColor();

  const [running, setRunning] = useState(false);
  const [panelRuns, setPanelRuns] = useState(false);
  const busy = running || panelRuns;
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<(ExportResultInfo & { draw?: () => Promise<CopiedPicture> }) | null>(null);
  const [batchStats, setBatchStats] = useState<{
    done: number;
    skipped: number;
    failed: number;
    total: number;
    firstError: string | null;
    stoppedEarly: boolean;
    folder: string;
  } | null>(null);
  const [batchMaps, setBatchMaps] = useState<MapCompactEntry[] | null>(null);
  const [question, setQuestion] = useState<BatchQuestion | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const [savedJob, setSavedJob] = useState<SavedBatch | null>(null);

  useEffect(() => {
    if (open) {
      setSavedJob(loadSavedBatchJob());
      setMode(initialMode);
      setExportLayers(currentLayers);
      setLook('preview');
      setQuestion(null);
      setError(null);
      setLastResult(null);
      setBatchStats(null);
      setProgress(0);
      setStatusText('');
    }
  }, [open, initialMode, currentLayers]);

  const manyMaps = mode === 'batch' || mode === 'sheet';
  useEffect(() => {
    if (!open || !manyMaps) return;
    let current = true;
    setBatchMaps(null);
    // When this fails, the start of the batch asks again and says why
    onResolveBatchCandidates().then((maps) => { if (current) setBatchMaps(maps); }, () => {});
    return () => { current = false; };
  }, [open, manyMaps, onResolveBatchCandidates]);

  const batchPlan = useMemo(
    () => batchMaps && planBatch(batchMaps, { scale, width, boundsMode, paddingPx, format }),
    [batchMaps, scale, width, boundsMode, paddingPx, format]
  );

  const backdropProps = useModalDismiss(open, onClose, busy);

  if (!open) return null;

  const picture = currentMapEntry && plannedPicture(currentMapEntry, { scale, width, boundsMode, paddingPx, format });
  const tooLarge = batchPlan ? batchMaps!.length - batchPlan.fitting.length : 0;
  const seeThrough = exportLayers.showSceneryFront && exportLayers.frontSceneryOpacity < 1;
  const hasRoom = (bytes: number) => question?.freeBytes == null || bytes <= question.freeBytes;
  const blocked = mode === 'single' ? !picture?.fits : batchPlan?.fitting.length === 0;

  const toggleExportLayer = (key: keyof RenderLayerVisibility) => {
    setLook('own');
    setExportLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const chooseSize = (size: number) => {
    const known = WIDTHS.includes(size);
    setWidth(known ? size : undefined);
    if (!known) setScale(size);
  };

  // JPG files know no see-through places
  const clearBackground = hasClearBackground({ layers: exportLayers, format });
  const toggleClearBackground = () => {
    setQuestion(null);
    setLook('own');
    setExportLayers((prev) => ({ ...prev, showBackground: clearBackground }));
    if (!clearBackground && format === 'jpeg') setFormat('png');
  };

  // A question already asked is about the settings of that moment
  const change = <T,>(set: (value: T) => void) => (value: T) => {
    setQuestion(null);
    set(value);
  };

  const handleStopBatch = () => {
    abortRef.current?.abort();
  };

  const applyBatchSettings = (b: BatchSettings) => {
    setScale(b.scale);
    setWidth(b.width);
    setBoundsMode(b.boundsMode);
    setPaddingPx(b.paddingPx);
    setFormat(b.format);
    setExportLayers(b.layers);
    setLook('own');
    if (b.layers.showOutline) setOutlineColor({ byType: !b.outlineColor, color: b.outlineColor ?? outline.color });
    setIncludeWatermark(b.includeWatermark);
    setSubfolderMode(b.subfolderMode);
    setSkipExisting(b.skipExisting);
    setCustomFolder(b.customFolder ?? '');
  };

  /** `agreed` is the answer to the question before a large batch: the size to make them in */
  const handleGenerate = async (resume?: SavedBatch, agreed?: { scale: number; width?: number }) => {
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    setError(null);
    setLastResult(null);
    setBatchStats(null);
    setQuestion(null);
    const card: NonNullable<ExportMapContext['card']> = {};

    try {
      if (mode === 'single') {
        if (!currentMapEntry) throw new Error(t('No map selected.'));
        const mapData = currentMapData ?? (await fetchAndParseMap(currentMapEntry.id));
        const settings: FullSizeExportSettings = {
          scale,
          width,
          boundsMode,
          paddingPx,
          format,
          layers: exportLayers,
          outlineColor,
          includeWatermark,
          subfolderMode,
          ifExists: 'number',
          customFolder: customFolder || undefined,
        };
        const res = await generateFullSizeScreenshot(
          mapData,
          currentMapEntry.baseName,
          settings,
          {
            prefix: currentMapEntry.prefix,
            modeGroupId: currentMapEntry.modeGroupId,
            modeGroupName: currentMapEntry.modeGroupName,
            signal: controller.signal,
          },
          (p, msg) => {
            setProgress(p);
            setStatusText(msg);
          }
        );
        setLastResult({ ...res, draw: () => drawPictureToCopy(mapData, currentMapEntry.baseName, settings) });
      } else {
        setStatusText(t('Fetching the list of maps for batch rendering...'));
        // A resumed batch uses exactly its saved settings (also "skip existing": the user may have chosen to
        // overwrite old screens) and continues after the maps it had already processed
        const batch: BatchSettings = resume
          ? resume.job.settings
          : {
              ...(agreed ?? { scale, width }),
              boundsMode,
              paddingPx,
              format,
              layers: exportLayers,
              outlineColor,
              includeWatermark,
              subfolderMode,
              skipExisting,
              customFolder: customFolder || undefined,
            };
        if (resume) applyBatchSettings(batch);
        else {
          setScale(batch.scale);
          setWidth(batch.width);
        }
        let candidates = resume
          ? await queryMatchingMapCompacts({ statusFilter: 'in_pack', packMapIds: resume.job.ids })
          : planBatch(batchMaps ?? (await onResolveBatchCandidates()), batch).fitting;
        const { skipExisting: skip, ...rest } = batch;
        const full: FullSizeExportSettings = { ...rest, ifExists: skip ? 'skip' : 'replace' };
        // Names are decided over the whole batch in its saved order, so a resumed batch writes the same files
        const order = new Map((resume ? resume.job.ids : candidates.map((c) => c.id)).map((id, i) => [id, i]));
        const outputNames = distinctOutputNames(
          [...candidates].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
          (entry, name) => (resolveScreenshotSubfolder(full, entry) ?? '') + '/' + buildScreenshotFileName(name, full)
        );
        const plan = resume ? resumeBatch(resume.job.ids, resume.progress, candidates) : null;
        if (plan) {
          // The server returns its own order: restore the batch order, drop what worked and retry what failed
          candidates = plan.todo;
          if (candidates.length === 0) {
            clearSavedBatchJob();
            setSavedJob(null);
            setStatusText(t('This batch was already finished.'));
            return;
          }
        } else if (candidates.length === 0) {
          throw new Error(t('No maps to batch-generate screenshots for.'));
        }
        const folder = await checkScreenshotFolder(
          candidates.map((entry) => ({
            fileName: buildScreenshotFileName(outputNames.get(entry.id) ?? entry.baseName, full),
            subfolder: resolveScreenshotSubfolder(full, entry),
          })),
          full.customFolder
        );
        const existing = new Set(skip ? folder.existing.map((i) => candidates[i].id) : []);
        if (!resume && !agreed) {
          const missing = candidates.filter((entry) => !existing.has(entry.id));
          const { bytes } = planBatch(missing, batch);
          if (needsQuestion(missing.length, bytes, folder.freeBytes)) {
            setQuestion({
              count: missing.length,
              existing: existing.size,
              bytes,
              freeBytes: folder.freeBytes,
              smaller: [0.5, 0.25].filter((s) => batch.width || s < batch.scale)
                .map((s) => ({ scale: s, bytes: planBatch(candidates, { ...batch, scale: s, width: undefined }).bytes }))
                .filter((s) => !batch.width || s.bytes < bytes),
            });
            return;
          }
        }
        if (!resume) {
          storeBatchJob({ ids: candidates.map((c) => c.id), total: candidates.length, startedAt: Date.now(), settings: batch });
        }
        setSavedJob(null);

        // Progress is counted over the whole batch, so a second interruption still resumes at the right map
        const total = resume ? resume.job.total : candidates.length;
        // Maps that worked before count once; the failed ones are tried again and counted by this run
        let completed = plan ? Math.min(plan.doneBefore, total) : 0;
        let skipped = plan ? plan.skipped : 0;
        let failed = 0;
        const retryLeft = new Set(plan?.retry ?? []);
        const failedIds: string[] = [];
        let cursor = plan ? Math.min(resume!.progress.processed, total) : 0;
        let consecutiveFailures = 0;
        let firstError: string | null = null;
        let stoppedEarly = false;
        let lastOut: ExportResultInfo | null = null;
        let paused = performance.now();

        for (const entry of candidates) {
          if (controller.signal.aborted) break;

          const position = order.get(entry.id) ?? cursor;
          if (existing.has(entry.id)) {
            skipped++;
            completed++;
          } else try {
            const { width, height } = plannedPicture(entry, batch);
            setStatusText(`[${completed + 1} / ${total}] ${entry.baseName} (${width} × ${height} px)...`);
            setProgress(completed / total);
            const parsed = await fetchAndParseMap(entry.id);
            const res = await generateFullSizeScreenshot(
              parsed,
              outputNames.get(entry.id) ?? entry.baseName,
              full,
              {
                prefix: entry.prefix,
                modeGroupId: entry.modeGroupId,
                modeGroupName: entry.modeGroupName,
                signal: controller.signal,
                card,
              }
            );
            lastOut = res;
            if (res.skipped) skipped++;
            completed++;
            consecutiveFailures = 0;
          } catch (itemErr) {
            if (controller.signal.aborted) break;
            console.warn(`Could not render map ${entry.baseName}:`, itemErr);
            completed++;
            failed++;
            failedIds.push(entry.id);
            consecutiveFailures++;
            if (!firstError) {
              firstError = `${entry.baseName}: ${itemErr instanceof Error ? itemErr.message : String(itemErr)}`;
            }
          }
          retryLeft.delete(entry.id);
          cursor = Math.max(cursor, position + 1);
          // Saved before a stop too, so the map that failed last is retried on Resume
          storeBatchProgress(batchProgressAfter(cursor, skipped, retryLeft, failedIds));
          // 10 failures in a row = systematic problem (unwritable folder, lost GPU): stop instead of grinding on
          if (consecutiveFailures >= 10) {
            stoppedEarly = true;
            break;
          }

          // Lets the Stop button and the progress bar work also while thousands of existing pictures are passed over
          if (performance.now() - paused > 50) {
            setProgress(completed / total);
            await new Promise((r) => setTimeout(r, 0));
            paused = performance.now();
          }
        }

        setBatchStats({ done: completed, skipped, failed, total, firstError, stoppedEarly, folder: folder.folder });
        // Finished batches are forgotten; stopped or interrupted ones stay resumable
        if (!controller.signal.aborted && !stoppedEarly) clearSavedBatchJob();
        else setSavedJob(loadSavedBatchJob());
        setLastResult(lastOut);
        setStatusText(
          controller.signal.aborted
            ? tp(total, 'Stopped after processing {done} / {n} map.', 'Stopped after processing {done} / {n} maps.', {
                done: completed,
              })
            : tp(
                completed,
                'Done! Processed {n} map (existing skipped: {skipped}, errors: {failed}).',
                'Done! Processed {n} maps (existing skipped: {skipped}, errors: {failed}).',
                { skipped, failed }
              )
        );
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      card.renderer?.destroy(true);
      setRunning(false);
      abortRef.current = null;
    }
  };

  return (
    <div
      {...backdropProps}
      aria-label={t('Screenshots of maps')}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/60 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Camera className="w-5 h-5 text-emerald-400" />
            <h2 className="text-base font-bold text-zinc-100">
              {t('Screenshots of maps')}
            </h2>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            aria-label={t('Close the screenshot generator')}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 overflow-y-auto text-xs">
          {/* What to make */}
          <div className="grid grid-cols-[1fr_1fr_auto_auto] gap-1.5 bg-zinc-950 border border-zinc-800 p-1 rounded-lg">
            {([
              ['single', t('This map ({name})', { name: currentMapEntry?.baseName || '—' })],
              ['batch', tp(batchCount, '{n} map ({source})', '{n} maps ({source})', {
                n: batchCount.toLocaleString(locale),
                source: batchSourceLabel,
              })],
              ['sheet', t('One sheet')],
              ['film', t('Film')],
            ] as const).map(([kind, name]) => (
              <button
                key={kind}
                type="button"
                disabled={busy}
                aria-pressed={mode === kind}
                onClick={() => change(setMode)(kind)}
                className={`py-2 px-3 min-w-0 rounded-md font-semibold break-words transition-colors cursor-pointer ${
                  mode === kind
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {name}
              </button>
            ))}
          </div>

          {mode === 'sheet' && (
            <MapSheetPanel maps={batchMaps} format={format} onFormat={setFormat} customFolder={customFolder || undefined} onRunning={setPanelRuns} />
          )}
          {mode === 'film' && (
            <MapFilmPanel
              view={shownView.current}
              name={currentMapEntry?.baseName ?? 'map'}
              subfolder={currentMapEntry ? resolveScreenshotSubfolder({ subfolderMode }, currentMapEntry) : undefined}
              customFolder={customFolder || undefined}
              onRunning={setPanelRuns}
            />
          )}

          {(mode === 'single' || mode === 'batch') && <>

          {savedJob && mode === 'batch' && !running && (
            <div className="bg-sky-950/50 border border-sky-500/40 rounded-lg px-3 py-2 flex items-center justify-between gap-3 text-sky-100">
              <div className="flex items-center gap-2 min-w-0">
                <History className="w-4 h-4 text-sky-300 shrink-0" />
                <span className="truncate">
                  {tp(
                    savedJob.job.total,
                    'Interrupted batch: {done} of {n} map (started {date}). Resuming continues from map {next} with the same settings.',
                    'Interrupted batch: {done} of {n} maps (started {date}). Resuming continues from map {next} with the same settings.',
                    {
                      done: Math.max(0, Math.min(savedJob.progress.processed, savedJob.job.total) - savedJob.progress.failedIds.length).toLocaleString(locale),
                      n: savedJob.job.total.toLocaleString(locale),
                      date: new Date(savedJob.job.startedAt).toLocaleString(locale, {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      }),
                      next: Math.min(savedJob.progress.processed, savedJob.job.total) + 1,
                    }
                  )}
                  {savedJob.progress.failedIds.length > 0 &&
                    ' ' + tp(savedJob.progress.failedIds.length,
                      '{n} map that failed is tried again first.', '{n} maps that failed are tried again first.')}
                </span>
              </div>
              <div className="flex gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleGenerate(savedJob)}
                  className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer"
                >
                  {t('Resume')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearSavedBatchJob();
                    setSavedJob(null);
                  }}
                  className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  {t('Discard')}
                </button>
              </div>
            </div>
          )}

          <fieldset disabled={running} className="min-w-0 space-y-3.5">
            <Choices label={t('Size')} value={width ?? scale} onChange={change(chooseSize)}
              options={[[1, '100%'], [2, '200%'], [WIDTHS[0], t('1920 px wide')], [WIDTHS[1], t('4K (3840 px wide)')]]} />
            <div className="grid grid-cols-[1.5fr_1fr] gap-4">
              <Choices label={t('What to show')} value={look}
                onChange={change((next) => {
                  setLook(next);
                  setExportLayers(next === 'preview' ? currentLayers : DEFAULT_RENDER_LAYERS);
                })}
                options={[['preview', t('As in the preview')], ['map', t('Map only')]]} />
              <Choices label={t('File format')} value={format} onChange={change(setFormat)}
                options={[['png', 'PNG'], ['jpeg', 'JPG']]} />
            </div>
            <label className="flex items-center gap-2 text-zinc-300 cursor-pointer"
              title={t('Leaves out the background of the map, so the picture can be laid over another one. It is saved as PNG or WEBP.')}>
              <input type="checkbox" checked={clearBackground} onChange={toggleClearBackground} className="rounded border-zinc-700 bg-zinc-900" />
              {t('Transparent background')}
            </label>

            {(seeThrough || exportLayers.pixelatedFilter) && (
              <p className="flex items-center gap-1.5 text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {[
                  seeThrough && t('The cover will be see-through (X-ray).'),
                  exportLayers.pixelatedFilter && t('Pixels will have sharp edges.'),
                ].filter(Boolean).join(' ')}
              </p>
            )}

            <div className="bg-zinc-950 border border-zinc-800 rounded-lg px-3.5 py-2">
              {mode === 'single' ? picture && (
                <div className={`font-mono text-sm font-bold ${picture.fits ? 'text-emerald-300' : 'text-red-300'}`}>
                  {t('{w} × {h} px, about {size}', { w: picture.width, h: picture.height, size: formatBytes(picture.bytes) })}
                </div>
              ) : (
                <div className="font-mono text-sm font-bold text-emerald-300">
                  {batchPlan
                    ? tp(batchPlan.fitting.length, '{n} picture, about {size}', '{n} pictures, about {size}', {
                        n: batchPlan.fitting.length.toLocaleString(locale),
                        size: formatBytes(batchPlan.bytes),
                      })
                    : t('Counting…')}
                </div>
              )}
              {mode === 'single' && picture && !picture.fits && (
                <div className="text-red-200">
                  {t('The {width}×{height} px image exceeds the limit of {limit} px per side — reduce the scale.',
                    { width: picture.width, height: picture.height, limit: picture.limit })}
                </div>
              )}
              {mode === 'batch' && tooLarge > 0 && (
                <div className="text-amber-200">
                  {tp(tooLarge, '{n} map is too large for this file type and is left out.',
                    '{n} maps are too large for this file type and are left out.', { n: tooLarge.toLocaleString(locale) })}
                </div>
              )}
            </div>

            <details className="bg-zinc-950/40 border border-zinc-800 rounded-lg">
              <summary className="px-3 py-2 font-semibold text-zinc-300 cursor-pointer">{t('More')}</summary>
              <div className="px-3 pb-3 space-y-3.5">
                <div className="grid grid-cols-2 gap-4">
                  <Choices label={t('Smaller pictures')} value={width ?? scale} onChange={change(chooseSize)}
                    options={[[0.25, '25%'], [0.5, '50%']]} />
                  <Choices label={t('Other file format')} value={format} onChange={change(setFormat)} options={[['webp', 'WEBP']]} />
                  <Choices label={t('Framing')} value={boundsMode} onChange={change(setBoundsMode)}
                    options={[['poly', t('Polygon Bounds')], ['full', t('Full (+Sceneries)')]]} />
                  <Choices label={t('Padding around the map')} value={paddingPx} onChange={change(setPaddingPx)}
                    options={[0, 32, 64, 128, 256].map((p) => [p, `${p}`])} />
                </div>

                <div className="bg-zinc-950/75 border border-zinc-800 rounded-lg p-3 space-y-2">
                  <span className="font-semibold text-zinc-300 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-emerald-400" />
                    {t('Layers visible in the generated screenshot')}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    <LayerToggleBox
                      checked={exportLayers.showBackground}
                      onChange={() => toggleExportLayer('showBackground')}
                      label={t('Background (Gradient)')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showPolygons}
                      onChange={() => toggleExportLayer('showPolygons')}
                      label={t('Polygons & Textures')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showSmoothEdges}
                      onChange={() => toggleExportLayer('showSmoothEdges')}
                      label={t('HD Terrain Edges')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showSceneryBack}
                      onChange={() => toggleExportLayer('showSceneryBack')}
                      label={t('Sceneries Back')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showSceneryMid}
                      onChange={() => toggleExportLayer('showSceneryMid')}
                      label={t('Sceneries Middle')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showSceneryFront}
                      onChange={() => toggleExportLayer('showSceneryFront')}
                      label={t('Sceneries Front')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.preferClassicBmp}
                      onChange={() => toggleExportLayer('preferClassicBmp')}
                      label={t('Soldat 1.6 Textures (.bmp)')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showFlags}
                      onChange={() => toggleExportLayer('showFlags')}
                      label={t('Flags (Alpha/Bravo)')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showSpawns}
                      onChange={() => toggleExportLayer('showSpawns')}
                      label={t('Player Spawns')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showBonuses}
                      onChange={() => toggleExportLayer('showBonuses')}
                      label={t('Bonuses & Weapons')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showColliders}
                      onChange={() => toggleExportLayer('showColliders')}
                      label={t('Colliders')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showPolyTypes}
                      onChange={() => toggleExportLayer('showPolyTypes')}
                      label={t('Polygon Physics')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showWaypoints}
                      onChange={() => toggleExportLayer('showWaypoints')}
                      label={t('Bot Paths')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showWireframe}
                      onChange={() => toggleExportLayer('showWireframe')}
                      label={t('Triangle Mesh')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showOutline}
                      onChange={() => toggleExportLayer('showOutline')}
                      label={t('Terrain Outline')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.showGrid}
                      onChange={() => toggleExportLayer('showGrid')}
                      label={t('Sectors / Axes')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.frontSceneryOpacity < 1}
                      onChange={() => {
                        setLook('own');
                        setExportLayers((prev) => ({ ...prev, frontSceneryOpacity: prev.frontSceneryOpacity < 1 ? 1 : 0.35 }));
                      }}
                      label={t('See-through cover (X-ray)')}
                    />
                    <LayerToggleBox
                      checked={exportLayers.pixelatedFilter}
                      onChange={() => toggleExportLayer('pixelatedFilter')}
                      label={t('Sharp pixels')}
                    />
                  </div>
                  {exportLayers.showOutline && <div className="flex items-center gap-2 text-zinc-300">{t('Colour of the outline')}: <OutlineColorChoice /></div>}
                </div>

                <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeWatermark}
                    onChange={(e) => setIncludeWatermark(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-900"
                  />
                  {t('Add a label with the map name and size in the corner')}
                </label>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="screenshot-folder" className="block font-medium text-zinc-300 mb-1">
                      {tr('Output folder (default: {path})', { path: <code>exports/screenshots</code> })}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        id="screenshot-folder"
                        type="text"
                        value={customFolder}
                        onChange={(e) => change(setCustomFolder)(e.target.value)}
                        placeholder="exports/screenshots"
                        className="flex-1 bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1 font-mono text-zinc-200 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const chosen = await pickSystemFolder(t('Choose the folder to save 100% screenshots in'));
                          if (chosen) change(setCustomFolder)(chosen);
                        }}
                        title={t('Choose a folder...')}
                        aria-label={t('Choose a folder...')}
                        className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 shrink-0 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="screenshot-grouping" className="block font-medium text-zinc-300 mb-1">
                      {t('Subfolder grouping')}
                    </label>
                    <select
                      id="screenshot-grouping"
                      value={subfolderMode}
                      onChange={(e) => change(setSubfolderMode)(e.target.value as 'none' | 'mode' | 'prefix')}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1 text-zinc-200 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="none">{t('None (all in one folder)')}</option>
                      <option value="mode">{t('By game mode (RSCS, Trenchwars, CTF...)')}</option>
                      <option value="prefix">{t('By prefix (ctf_cs, tw, kz...)')}</option>
                    </select>
                  </div>
                </div>
                {mode === 'batch' && (
                  <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={skipExisting}
                      onChange={(e) => change(setSkipExisting)(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
                    />
                    {t('Skip pictures that exist already')}
                  </label>
                )}
              </div>
            </details>
          </fieldset>

          {question && !running && (
            <div ref={intoView} role="alertdialog" aria-label={t('Before the batch starts')} className="bg-amber-950/50 border border-amber-500/40 rounded-lg p-3 space-y-2 text-amber-100">
              <div className="font-semibold">
                {tp(question.count, 'This will make {n} picture, about {size}.', 'This will make {n} pictures, about {size}.', {
                  n: question.count.toLocaleString(locale),
                  size: formatBytes(question.bytes),
                })}
              </div>
              {question.existing > 0 && (
                <div>
                  {tp(question.existing, '{n} picture exists already and stays as it is.', '{n} pictures exist already and stay as they are.', {
                    n: question.existing.toLocaleString(locale),
                  })}
                </div>
              )}
              {question.freeBytes !== null && (
                <div>{t('Free space on that disk: {size}.', { size: formatBytes(question.freeBytes) })}</div>
              )}
              {!hasRoom(question.bytes) && (
                <div className="text-red-200 font-semibold">
                  {t('They do not fit there. Choose a smaller size or a folder on another disk.')}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={!hasRoom(question.bytes)} onClick={() => handleGenerate(undefined, { scale, width })}
                  className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold cursor-pointer">
                  {t('Make them')}
                </button>
                {question.smaller.map((s) => (
                  <button key={s.scale} type="button" disabled={!hasRoom(s.bytes)} onClick={() => handleGenerate(undefined, { scale: s.scale })}
                    className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-100 font-semibold cursor-pointer">
                    {t('Make them at {scale}% (about {size})', { scale: s.scale * 100, size: formatBytes(s.bytes) })}
                  </button>
                ))}
                <button type="button" onClick={() => setQuestion(null)}
                  className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                  {t('Cancel')}
                </button>
              </div>
            </div>
          )}

          {/* Progress Bar */}
          {running && <RunProgress value={progress} text={statusText} />}

          {error && <RunError>{error}</RunError>}

          {batchStats && !running && (
            <ResultBox
              done={batchStats.done - batchStats.failed}
              failed={batchStats.failed}
              stopped={batchStats.done < batchStats.total}
              title={tp(
                batchStats.total,
                'Processed {done} / {n} map (skipped: {skipped}, errors: {failed})',
                'Processed {done} / {n} maps (skipped: {skipped}, errors: {failed})',
                { done: batchStats.done, skipped: batchStats.skipped, failed: batchStats.failed }
              )}
            >
              {batchStats.stoppedEarly && <div>{t('Stopped after 10 errors in a row.')}</div>}
              {batchStats.firstError && <div className="font-mono break-words text-red-200">{batchStats.firstError}</div>}
              <FolderButton path={lastResult?.outputPath ?? batchStats.folder} />
            </ResultBox>
          )}

          {lastResult && !batchStats && !running && <SavedFile key={lastResult.outputPath} result={lastResult} draw={lastResult.draw} />}
          </>}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-between">
          <span className="text-[11px] text-zinc-500">
            {tr('Screenshots are saved on disk in {path}', {
              path: <code>{customFolder || 'exports/screenshots/'}</code>,
            })}
          </span>
          <div className="flex items-center gap-2">
            {running && (
              <button
                type="button"
                onClick={handleStopBatch}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                {mode === 'batch' ? t('Stop') : t('Cancel')}
              </button>
            )}
            {(mode === 'single' || mode === 'batch') && <button
              type="button"
              disabled={running || blocked || question !== null}
              onClick={() => handleGenerate()}
              className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-emerald-950/50 cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              {running
                ? t('Rendering...')
                : mode === 'single'
                ? width
                  ? t('Generate Screenshot {w} px wide', { w: width })
                  : t('Generate {scale}% Screenshot', { scale: Math.round(scale * 100) })
                : tp(batchPlan?.fitting.length ?? batchCount, 'Generate {n} Screenshot', 'Generate {n} Screenshots', {
                    n: (batchPlan?.fitting.length ?? batchCount).toLocaleString(locale),
                  })}
            </button>}
          </div>
        </div>
      </div>
    </div>
  );
};

const LayerToggleBox: React.FC<{
  checked: boolean;
  onChange: () => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <label className="flex items-center gap-2 text-zinc-300 cursor-pointer hover:text-zinc-100">
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      className="rounded border-zinc-700 bg-zinc-900 text-emerald-500"
    />
    <span className="truncate">{label}</span>
  </label>
);
