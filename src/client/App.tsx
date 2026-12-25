import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EditorDraftSummary,
  ExtraMapSource,
  IndexMetaResponse,
  MapCompactEntry,
  MapIndexEntry,
  MapQueryRequest,
  MapUserDataPatch,
  ScanProgressStatus,
  MapSortField,
} from '@shared/apiTypes';
import { PmsMapData } from '@shared/pmsParser';
import { computeMapBounds } from '@shared/pmsCompiler';
import { BuiltinPrefixOverrides, CustomPrefixRule } from '@shared/prefixUtils';
import { parseSearchQuery } from '@shared/searchQuery';
import { ErrorBoundary } from './components/ErrorBoundary';
import { locale, t, tr } from './i18n';
import type { LibraryToolsTab } from './components/LibraryToolsModal';
import type { WorkshopTab } from './components/MapWorkshopModal';
import type { ScreenshotMode } from './components/ScreenshotModal';
import { MapBrowserPanel, naturalOrder, type RowOf } from './components/MapBrowserPanel';
import { MapPointerMenu } from './components/MapPointerMenu';
import { MapViewport } from './components/MapViewport';
import { LibraryTopBar } from './components/LibraryTopBar';
import { SelectionBar } from './components/SelectionBar';
import type { ShownView } from './renderer/mapFilm';
import { DEFAULT_RENDER_LAYERS, RenderLayerVisibility } from './renderer/types';
import { clearSoldatAssetCache } from './renderer/assetLoader';
import {
  clearClientMapCaches,
  fetchAndParseMap,
  fetchIndexMeta,
  fetchMapDetails,
  fetchScanStatus,
  openPathInExplorer,
  queryMatchingMapCompacts,
  queryMatchingMapIds,
  reasonOf,
  saveAppConfig,
  saveCustomPrefixRules,
  updateMapUserData,
} from './utils/mapCache';
import { useFileManagement } from './utils/useFileManagement';
import { useMapList } from './utils/useMapList';
import { useMapSelection } from './utils/useMapSelection';
import { isAnyModalOpen } from './utils/useModalDismiss';
import { useTrainingStateWatch } from './utils/trainingWatch';
import { UndoBar } from './components/UndoBar';
import { CommandPalette } from './components/CommandPalette';
import { NewVersionNotice, RestartDialog } from './components/RestartDialog';
import type { SettingsPart } from './components/SettingsModal';
import type { PaletteCommand } from './utils/commandSearch';
import { libraryCommands, mapsNamed, programCommands } from './utils/libraryCommands';
import { useProgramState } from './utils/useProgramState';
import { savedSidebar, useLibraryFilters, type SavedFilters, type SidebarView } from './utils/useLibraryFilters';
import { MapBulkDeleteDialog, MapManageDialog } from './components/MapManageDialogs';
import { RefreshCw, X } from 'lucide-react';
import { OwnWorkNotice } from './components/OwnWorkNotice';
import { EditorDraftRecoveryBanner } from './editor/components/EditorDraftRecoveryBanner';
import { claimDraft } from './editor/keptMaps';
import { ProjectFilePicker } from './editor/components/ProjectFilePicker';
import type { EditorValidationIssueUI } from './editor/components/EditorRightDock';
import { jobRequest } from './utils/jobRequest';
import { emptySelection, isEditableProject } from './editor/EditorDocument';
import { probableMode } from './editor/choiceHistory';
import { issueText } from './editor/issueText';
import { drawOnPlanOf } from './editor/mapAiSession';
import { canRuleOut, reachHints } from './editor/reachHints';
import { useDeferredValidation } from './editor/useDeferredValidation';
import { CRUST_PRESETS, CRUST_THICKNESS, ISLAND, RELIEF } from './editor/terrainPresets';
import { useEditorController } from './editor/useEditorController';

// The editor UI loads with the first opened map (the browser alone never needs it)
const EditorCommandPalette = lazy(() =>
  import('./editor/components/EditorCommandPalette').then((m) => ({ default: m.EditorCommandPalette }))
);
const PictureBar = lazy(() => import('./editor/components/PictureBar').then((m) => ({ default: m.PictureBar })));
const EditorImageTraceModal = lazy(() =>
  import('./editor/components/EditorImageTraceModal').then((m) => ({ default: m.EditorImageTraceModal }))
);
const EditorLeftDock = lazy(() =>
  import('./editor/components/EditorLeftDock').then((m) => ({ default: m.EditorLeftDock }))
);
const TunnelDock = lazy(()=>import('./editor/components/TunnelComposer').then(m=>({default:m.TunnelDock})));
const ReachLegend = lazy(() => import('./editor/components/ReachLegend').then((m) => ({ default: m.ReachLegend })));
const TunnelWorkspaceDock = lazy(()=>import('./editor/components/TunnelWorkspaceDock').then(m=>({default:m.TunnelWorkspaceDock})));
const EditorNewMapModal = lazy(() =>
  import('./editor/components/EditorNewMapModal').then((m) => ({ default: m.EditorNewMapModal }))
);
const EditorSaveModal = lazy(() =>
  import('./editor/components/EditorSaveModal').then((m) => ({ default: m.EditorSaveModal }))
);
const EditorStatusBar = lazy(() =>
  import('./editor/components/EditorStatusBar').then((m) => ({ default: m.EditorStatusBar }))
);
const EditorSymmetryModal = lazy(() =>
  import('./editor/components/EditorSymmetryModal').then((m) => ({ default: m.EditorSymmetryModal }))
);
const EditorPointerMenu = lazy(() =>
  import('./editor/components/EditorPointerMenu').then((m) => ({ default: m.EditorPointerMenu }))
);
const EditorShortcutsModal = lazy(() =>
  import('./editor/components/EditorShortcutsModal').then((m) => ({ default: m.EditorShortcutsModal }))
);
const EditorToasts = lazy(() =>
  import('./editor/components/EditorToasts').then((m) => ({ default: m.EditorToasts }))
);
const EditorToolRail = lazy(() =>
  import('./editor/components/EditorToolRail').then((m) => ({ default: m.EditorToolRail }))
);
const EditorTopBar = lazy(() =>
  import('./editor/components/EditorTopBar').then((m) => ({ default: m.EditorTopBar }))
);
const EarlierSaves = lazy(() => import('./editor/components/EarlierSaves').then((m) => ({ default: m.EarlierSaves })));
const EditorRightDock = lazy(() =>
  import('./editor/components/EditorRightDock').then((m) => ({ default: m.EditorRightDock }))
);

// Modals are code-split: their chunks load on first opening, so the start-up bundle stays small
const PrefixSidebar = lazy(() => import('./components/PrefixSidebar').then(m=>({default:m.PrefixSidebar})));
const MapInspectorDrawer = lazy(() =>
  import('./components/MapInspectorDrawer').then(m => ({ default: m.MapInspectorDrawer })),
);
const MapWorkshopModal = lazy(() =>
  import('./components/MapWorkshopModal').then((m) => ({ default: m.MapWorkshopModal }))
);
const MapSimilarityModal = lazy(() => import('./components/MapSimilarityModal').then(m => ({ default: m.MapSimilarityModal })));
const SelectedMapsCompare = lazy(() => import('./components/SelectedMapsCompare').then(m => ({ default: m.SelectedMapsCompare })));
const PreviewCompare = lazy(() => import('./components/SelectedMapsCompare').then(m => ({ default: m.PreviewCompare })));
const TrainingLibraryModal = lazy(() => import('./components/TrainingLibraryModal').then(m => ({ default: m.TrainingLibraryModal })));
const ServerPackModal = lazy(() => import('./components/ServerPackModal').then((m) => ({ default: m.ServerPackModal })));
const PackBuilderModal = lazy(() =>
  import('./components/PackBuilderModal').then((m) => ({ default: m.PackBuilderModal }))
);
const PrefixStudioModal = lazy(() =>
  import('./components/PrefixStudioModal').then((m) => ({ default: m.PrefixStudioModal }))
);
const ScreenshotModal = lazy(() =>
  import('./components/ScreenshotModal').then((m) => ({ default: m.ScreenshotModal }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const LibraryToolsModal = lazy(() =>
  import('./components/LibraryToolsModal').then((m) => ({ default: m.LibraryToolsModal }))
);

/**
 * True from the first time `open` is set: a lazy modal is mounted on first use and then stays mounted,
 * so its form state survives closing exactly like before code splitting.
 */
function useMountedAfterFirstOpen(open: boolean): boolean {
  const openedRef = useRef(open);
  if (open) openedRef.current = true;
  return openedRef.current;
}

// One list for "nothing yet", so a panel that gets it is not drawn again
const NONE: never[] = [];
const UI_STATE_KEY = 'soldat-map-studio.ui.v1';

interface PersistedUiState extends SavedFilters {
  sortField?: MapSortField;
  sortDir?: 'asc' | 'desc';
  viewMode?: 'list' | 'grid';
  layers?: Partial<RenderLayerVisibility>;
  editorLayers?: Partial<RenderLayerVisibility>;
  packMapIds?: string[]; // where the ticked maps were kept before useMapSelection
  activeMapId?: string | null;
  panels?: { sidebar?: boolean; inspector?: boolean };
  sidebarView?: Partial<SidebarView>;
}

/**
 * Preferences survive restarts; storage may be unavailable (private mode, blocked site data), in which
 * case the app silently starts with defaults.
 */
function loadPersistedUiState(): PersistedUiState {
  try {
    const raw = window.localStorage.getItem(UI_STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as PersistedUiState) : {};
  } catch {
    return {};
  }
}

const scanPhaseLabel = (phase: ScanProgressStatus['phase']): string =>
  phase === 'discovering'
    ? t('finding files')
    : phase === 'indexing'
    ? t('indexing')
    : phase === 'finalizing'
    ? t('finishing')
    : t('idle');

export const App: React.FC = () => {
  const [persisted] = useState(loadPersistedUiState);
  const [meta, setMeta] = useState<IndexMetaResponse | null>(null);
  const [liveScanStatus, setLiveScanStatus] = useState<ScanProgressStatus | null>(null);
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  /** What else did not work, as a whole sentence */
  const [problem, setProblem] = useState<string | null>(null);

  const filters = useLibraryFilters(persisted, meta);
  const [sort, setSort] = useState<Required<Pick<MapQueryRequest, 'sortField' | 'sortDir'>>>(() => {
    const sortField = persisted.sortField ?? 'name';
    return { sortField, sortDir: persisted.sortDir ?? naturalOrder(sortField) };
  });
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(persisted.viewMode === 'grid' ? 'grid' : 'list');

  const [metaRevision, setMetaRevision] = useState(0);
  // Re-runs only the list query (favourites / tags changed) without reloading the active map
  const [listRevision, setListRevision] = useState(0);
  const knownNamesByIdRef = useRef<Map<string, string>>(new Map());

  // Selected map & WebGL2 data
  const [activeMapId, setActiveMapId] = useState<string | null>(
    typeof persisted.activeMapId === 'string' ? persisted.activeMapId : null
  );
  // Geometry and details load independently; both are tagged with their map id so the viewport,
  // exporter and workshop never pair map A's data with map B's name.
  const [loadedDetails, setLoadedDetails] = useState<MapIndexEntry | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [loadedMap, setLoadedMap] = useState<{ id: string; data: PmsMapData } | null>(null);
  const [compareCandidates, setCompareCandidates] = useState<Array<{ id: string; baseName: string }>>([]);
  const [loadingMap, setLoadingMap] = useState(false);
  const [mapLoadError, setMapLoadError] = useState<string | null>(null);
  const compactsByIdRef = useRef<Map<string, MapCompactEntry>>(new Map());
  const rememberCompact = (item: MapCompactEntry) => {
    knownNamesByIdRef.current.set(item.id, item.baseName);
    compactsByIdRef.current.set(item.id, item);
  };
  // Consistent pairs for actions (screenshot, workshop, inspector): null until both match the selection
  const activeMapData = loadedMap && loadedMap.id === activeMapId ? loadedMap.data : null;
  const activeMapDetails = loadedDetails && loadedDetails.id === activeMapId ? loadedDetails : null;
  // The details of the map before stay in the panel, switched off, until those of the next one are there
  const panelDetails = activeMapDetails ?? (detailsError ? null : loadedDetails);
  // The viewport keeps showing the previously loaded map (with ITS own name) until the new one is ready
  const viewportEntry: MapIndexEntry | MapCompactEntry | null = loadedMap
    ? loadedDetails && loadedDetails.id === loadedMap.id
      ? loadedDetails
      : compactsByIdRef.current.get(loadedMap.id) ?? null
    : null;
  const [layers, setLayers] = useState<RenderLayerVisibility>(() => ({
    ...DEFAULT_RENDER_LAYERS,
    ...(persisted.layers ?? {}),
  }));
  // The editor switches markers on for its tools; the library and its screenshots keep their own choice
  const [editorLayers, setEditorLayers] = useState<RenderLayerVisibility>(() => ({
    ...layers,
    ...(persisted.editorLayers ?? {}),
  }));

  const selection = useMapSelection(persisted.packMapIds, meta);
  const [sidebarView, setSidebarView] = useState<SidebarView>(() => savedSidebar(persisted.sidebarView, persisted));
  const [panels, setPanels] = useState<{ sidebar: boolean; inspector: boolean }>(() => ({
    sidebar: persisted.panels?.sidebar !== false,
    inspector: persisted.panels?.inspector !== false,
  }));
  // Keep the user's wide-screen preferences while the library uses overlay panels.
  const [compact, setCompact] = useState(() => window.innerWidth < 1300);
  const [drawer, setDrawer] = useState<'sidebar'|'inspector'|'list'|null>(null);
  const visible = compact ? {sidebar:drawer==='sidebar',inspector:drawer==='inspector'} : panels;
  const togglePanel = (key:keyof typeof panels) => {
    if (compact) setDrawer(prev => prev === key ? null : key);
    else setPanels(prev => ({...prev,[key]:!prev[key]}));
  };
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 1299px)');
    const resize = () => { setCompact(narrow.matches); setDrawer(null); };
    const escape = (e:KeyboardEvent) => { if (!e.defaultPrevented && e.key === 'Escape') setDrawer(null); };
    narrow.addEventListener('change',resize);
    window.addEventListener('keydown',escape);
    return () => {
      narrow.removeEventListener('change',resize);
      window.removeEventListener('keydown',escape);
    };
  },[]);

  // Persist preferences (debounced)
  useEffect(() => {
    const t = setTimeout(() => {
      const state: PersistedUiState = {
        ...filters.remembered,
        ...sort,
        viewMode,
        layers,
        editorLayers,
        activeMapId,
        panels,
        sidebarView: { ...sidebarView, search: '' },
      };
      try {
        window.localStorage.setItem(UI_STATE_KEY, JSON.stringify(state));
      } catch {
        // Storage full or unavailable: preferences are a convenience only
      }
    }, 600);
    return () => clearTimeout(t);
  }, [
    filters.remembered,
    sort,
    viewMode,
    layers,
    editorLayers,
    activeMapId,
    panels,
    sidebarView,
  ]);

  // Modals & Live Repair Preview
  const [packModalOpen, setPackModalOpen] = useState(false);
  const [serverPack, setServerPack] = useState<{ open: boolean; maps: Array<{ id: string; name: string }> }>({ open: false, maps: [] });
  const [prefixStudioOpen, setPrefixStudioOpen] = useState(false);
  const [screenshotModalState, setScreenshotModalState] = useState<{
    open: boolean;
    mode: ScreenshotMode;
  }>({ open: false, mode: 'single' });
  const shownView = useRef<ShownView | null>(null);
  const [workshopModalState, setWorkshopModalState] = useState<{
    open: boolean;
    tab?: WorkshopTab;
    forList?: boolean;
  }>({ open: false });
  const [livePreviewMap, setLivePreviewMap] = useState<{
    forMapId: string;
    data: PmsMapData;
    banner: string;
    layerQuality?: number;
  } | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsPart, setSettingsPart] = useState<SettingsPart>();
  const openSettings = (part?: SettingsPart) => {
    setSettingsPart(part);
    setSettingsModalOpen(true);
  };
  const [paletteOpen, setPaletteOpen] = useState(false);
  const viewCommands = useRef<(() => PaletteCommand[]) | null>(null);
  const program = useProgramState();
  const [restarting, setRestarting] = useState(false);
  /** The new version whose notice he closed */
  const [versionSeen, setVersionSeen] = useState('');
  const newVersion = program.state && (program.state.newer || program.oldPage) ? `${program.state.version}/${program.state.built}` : '';
  const canRestart = !!program.state?.canRestart || program.oldPage;
  const [similarityOpen, setSimilarityOpen] = useState(false);
  // The maps in the comparison window, as they were selected when it was opened
  const [comparedIds, setComparedIds] = useState<string[]>();
  const [previewCompared, setPreviewCompared] = useState(false);
  /** The map of the list the right button was pressed on */
  const [mapMenu, setMapMenu] = useState<{ map: MapCompactEntry; x: number; y: number } | null>(null);
  const [trainingOpen, setTrainingOpen] = useState(false);
  const [libraryToolsState, setLibraryToolsState] = useState<{ open: boolean; tab: LibraryToolsTab }>({
    open: false,
    tab: 'duplicates',
  });

  const applyMetaUpdate = useCallback((nextMeta: IndexMetaResponse) => {
    // Files may have changed on disk (new/overwritten _f/_o maps): never serve stale parsed maps or details
    clearClientMapCaches();
    setMeta(nextMeta);
    setLiveScanStatus(nextMeta.scanStatus);
    setMetaRevision((r) => r + 1);
    if (!nextMeta.scanStatus.scanning) {
      setScanning(false);
    }
    setActiveMapId((prev) => prev ?? nextMeta.defaultMapId);
  }, []);

  const triggerLoadMeta = useCallback(
    async (forceRefresh = false) => {
      setScanning(true);
      setScanError(null);
      if (forceRefresh) clearSoldatAssetCache(); // textures / sceneries may have been edited on disk
      try {
        const nextMeta = await fetchIndexMeta(forceRefresh);
        applyMetaUpdate(nextMeta);
        if (nextMeta.scanStatus.scanning) {
          setScanning(true);
        }
      } catch (err) {
        setScanError(reasonOf(err));
        setScanning(false);
      }
    },
    [applyMetaUpdate]
  );

  useEffect(() => {
    triggerLoadMeta(false);
  }, [triggerLoadMeta]);

  // A background training run or another window can move maps between AI categories: the sidebar counts and the
  // loaded library pages are refreshed together, as after closing the training window. Another tab can also delete or
  // add maps: then the whole library is read again.
  useTrainingStateWatch(trainingOpen, () => setListRevision((r) => r + 1),
    meta?.index, () => void triggerLoadMeta(false));

  // Poll background scan progress when indexing massive 50k+ map collections.
  // Self-rescheduling (no overlapping polls). When the scan ends, the finished index is fetched BEFORE
  // liveScanStatus changes — changing it ends this effect, which used to drop the final index update.
  useEffect(() => {
    if (!liveScanStatus?.scanning) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const st = await fetchScanStatus();
        if (stopped) return;
        if (!st.scanning) {
          const freshMeta = await fetchIndexMeta(false);
          applyMetaUpdate(freshMeta);
          if (!freshMeta.scanStatus.scanning) return; // a queued follow-up scan keeps us polling
        } else {
          setLiveScanStatus(st);
        }
      } catch {
        // Ignore transient poll error
      }
      if (!stopped) timer = setTimeout(poll, 350);
    };
    timer = setTimeout(poll, 350);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [liveScanStatus?.scanning, applyMetaUpdate]);

  // Only the "Selected" view filters by the ticked maps: elsewhere ticking a map must keep the same query, or the list
  // treats it as a filter change, jumps to the top and forgets the Shift-click anchor
  const queryPackIds = filters.statusFilter === 'in_pack' ? selection.list : undefined;

  // Build current query request object
  const baseQueryRequest: MapQueryRequest = useMemo(
    () => ({ ...filters.query, packMapIds: queryPackIds, ...sort }),
    [filters.query, queryPackIds, sort]
  );

  const { pages, show: selectMapById } = useMapList({
    query: baseQueryRequest,
    revision: metaRevision + '/' + listRevision,
    ready: !!meta,
    activeMapId,
    onOpen: (id) => {
      setLivePreviewMap(null);
      setActiveMapId(id);
    },
    onOutdated: () => void triggerLoadMeta(false),
    onRows: (items) => items.forEach(rememberCompact),
  });
  const totalFiltered = pages.total;

  const handleSelectMapAt = useCallback((idx: number, item: MapCompactEntry) => {
    setDrawer(null);
    pages.select(item.id, idx);
    setActiveMapId(item.id);
  }, [pages]);

  // Load full PMS geometry + detailed asset audit when activeMapId changes
  useEffect(() => {
    setLivePreviewMap((prev) => (prev && prev.forMapId === activeMapId ? prev : null));
    if (!activeMapId) {
      setLoadedMap(null);
      setLoadedDetails(null);
      return;
    }
    let cancelled = false;
    setLoadingMap(true);
    setLoadingDetails(true);
    setMapLoadError(null);
    setDetailsError(null);

    const requestedId = activeMapId;
    fetchAndParseMap(requestedId)
      .then((parsed) => {
        if (!cancelled) setLoadedMap({ id: requestedId, data: parsed });
      })
      .catch((err) => {
        if (cancelled) return;
        // A remembered map that no longer exists (renamed/deleted) falls back to the default map
        if (err?.status === 404 && meta?.defaultMapId && meta.defaultMapId !== activeMapId) {
          setActiveMapId(meta.defaultMapId);
          return;
        }
        setMapLoadError(reasonOf(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingMap(false);
      });

    fetchMapDetails(requestedId)
      .then((details) => {
        if (!cancelled) {
          knownNamesByIdRef.current.set(details.id, details.baseName);
          setLoadedDetails(details);
        }
      })
      .catch((err) => {
        if (!cancelled) setDetailsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingDetails(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeMapId, metaRevision]);

  // He mostly walks downwards: the next map is read once the open one is there
  const nextMapId = activeMapData ? pages.at(pages.activeIndex + 1)?.id : undefined;
  useEffect(() => {
    if (!nextMapId) return;
    fetchAndParseMap(nextMapId).catch(() => { /* Read again, with a message, when it is opened */ });
    fetchMapDetails(nextMapId).catch(() => {});
  }, [nextMapId]);

  // Ticked maps: what the bar above the list works on
  const { toggle: toggleTick, add: addTicks, drop: dropTicks } = selection;
  const handleSelectRange = useCallback(async (last: RowOf, clicked: RowOf, add: boolean) => {
    const from = Math.min(last.index, clicked.index), to = Math.max(last.index, clicked.index);
    try {
      const ids = await pages.ids(from, to);
      if (!ids) files.setNote({ text: t('The library has changed meanwhile. Nothing was selected: choose the maps again.') });
      // The map clicked last has moved: there is no range, only this map
      else if (ids[last.index - from] !== last.id) toggleTick(clicked.id);
      else if (add) addTicks(ids);
      else dropTicks(ids);
    } catch (err) {
      setProblem(t('Could not select the maps: {error}', { error: reasonOf(err) }));
    }
  }, [pages, toggleTick, addTicks, dropTicks]);

  const selectMaps = (req: MapQueryRequest) => {
    queryMatchingMapIds(req)
      .then(addTicks)
      .catch((err) => setProblem(t('Could not select the maps: {error}', { error: reasonOf(err) })));
  };
  const clearSelection = () => {
    selection.clear();
    if (filters.statusFilter === 'in_pack') filters.setStatusFilter('all');
  };

  function closeTrainingLibrary(openMapId?: string) {
    if (openMapId) selectMapById(openMapId);
    setTrainingOpen(false);
    // Both exits can change sidebar counts, filter matches and star ordering.
    setListRevision((r) => r + 1);
  }

  const files = useFileManagement({ pages, selection, activeMapId, setActiveMapId, selectMapById, applyMetaUpdate });

  const handleSaveConfig = async (soldatPath: string, extraSources: ExtraMapSource[]) => {
    setScanning(true);
    try {
      const nextMeta = await saveAppConfig(soldatPath, extraSources);
      clearSoldatAssetCache();
      applyMetaUpdate(nextMeta);
    } finally {
      setScanning(false);
    }
  };

  const handleSaveCustomRules = async (rules: CustomPrefixRule[], overrides: BuiltinPrefixOverrides) => {
    applyMetaUpdate(await saveCustomPrefixRules(rules, overrides));
  };

  const handleResolveBatchCandidates = useCallback(async () => {
    if (selection.ids.size > 0) {
      return await queryMatchingMapCompacts({
        statusFilter: 'in_pack',
        packMapIds: selection.list,
        ...sort,
      });
    }
    return await queryMatchingMapCompacts(baseQueryRequest);
  }, [selection.list, sort, baseQueryRequest]);

  const getMapLabelById = useCallback((id: string) => {
    return knownNamesByIdRef.current.get(id) || id;
  }, []);

  const isBgScanning = Boolean(liveScanStatus?.scanning || scanning);
  const scanPct =
    liveScanStatus && liveScanStatus.totalFiles > 0
      ? Math.round((liveScanStatus.scannedFiles / liveScanStatus.totalFiles) * 100)
      : 0;

  // Favourite / tags: saved on the server, then patched into every cached copy of that map (no list reload)
  const userDataQueryRef = useRef({ statusFilter: filters.statusFilter, search: filters.debouncedSearch });
  userDataQueryRef.current = { statusFilter: filters.statusFilter, search: filters.debouncedSearch };
  const handleUpdateUserData = useCallback(async (mapId: string, patch: MapUserDataPatch) => {
    try {
      const res = await updateMapUserData(mapId, patch);
      const apply = <T extends MapCompactEntry>(entry: T): T => ({ ...entry, favorite: res.favorite, tags: res.tags });
      pages.patch(mapId, apply);
      const known = compactsByIdRef.current.get(mapId);
      if (known) compactsByIdRef.current.set(mapId, apply(known));
      setLoadedDetails((d) => (d && d.id === mapId ? apply(d) : d));
      setMeta((prev) => (prev ? { ...prev, favoriteMapsCount: res.favoriteMapsCount, userTags: res.userTags } : prev));
      // Only a list that depends on favourites / tags re-runs its query (and the active map is not reloaded)
      const q = userDataQueryRef.current;
      const dependsOnUserData =
        q.statusFilter === 'favorites' ||
        parseSearchQuery(q.search).terms.some(
          (t) => (t.kind === 'flag' && t.flag === 'fav') || (t.kind === 'field' && t.field === 'tag')
        );
      if (dependsOnUserData) setListRevision((r) => r + 1);
    } catch (err) {
      setProblem(t('Could not save the favourite or the tags: {error}', { error: reasonOf(err) }));
    }
  }, []);
  const knownTags = useMemo(() => (meta?.userTags ?? []).map((t) => t.tag), [meta?.userTags]);

  // Related versions of the active map (X, X_f, X_o, X_f_o) for the compare menu
  const activeBaseName = activeMapDetails?.baseName ?? null;
  useEffect(() => {
    if (!activeBaseName || !activeMapId) {
      setCompareCandidates([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      jobRequest<{ items: Array<{ id: string; baseName: string }> }>(`/api/maps/${encodeURIComponent(activeMapId)}/versions`)
        .then(({ items }) => {
          if (!cancelled) setCompareCandidates(items);
        })
        .catch(() => {
          if (!cancelled) setCompareCandidates([]);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeBaseName, activeMapId, metaRevision]);

  const previewActive = Boolean(livePreviewMap && livePreviewMap.forMapId === activeMapId);
  // A preview that is gone takes its comparison with it
  useEffect(() => { if (!previewActive) setPreviewCompared(false); }, [previewActive]);

  const workshopMounted = useMountedAfterFirstOpen(workshopModalState.open);
  const similarityMounted = useMountedAfterFirstOpen(similarityOpen);
  const similarityScope = { ids: selection.list, query: baseQueryRequest, totalFiltered, activeId: activeMapId,
    activeName: activeMapDetails?.baseName, onCompare: setComparedIds };
  const prefixStudioMounted = useMountedAfterFirstOpen(prefixStudioOpen);
  const packModalMounted = useMountedAfterFirstOpen(packModalOpen);
  const serverPackMounted = useMountedAfterFirstOpen(serverPack.open);
  const makeReadyForServer = (ids: string[]) => setServerPack({ open: true, maps: ids.map((id) => ({ id, name: getMapLabelById(id) })) });
  const screenshotMounted = useMountedAfterFirstOpen(screenshotModalState.open);
  const settingsMounted = useMountedAfterFirstOpen(settingsModalOpen);
  const libraryToolsMounted = useMountedAfterFirstOpen(libraryToolsState.open);

  const editor = useEditorController({
    layers: editorLayers,
    onChangeLayers: setEditorLayers,
    onMetaUpdated: applyMetaUpdate,
    onSavedToLibrary: selectMapById,
  });
  useEffect(() => { if (editor.isOpen) setDrawer(null); }, [editor.isOpen]);

  const manageListedMap = (kind: 'rename' | 'delete', id: string) => {
    fetchMapDetails(id).then((map) => files.setAction({ kind, map })).catch((err) => setProblem(reasonOf(err)));
  };

  // F2 / Del act on the selected map while map management is on (not while typing or in a dialog)
  useEffect(() => {
    if (!files.enabled || editor.isOpen || !activeMapDetails) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 'F2' && e.key !== 'Delete') return;
      if (isAnyModalOpen() || document.querySelector('[role="dialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      files.setAction({ kind: e.key === 'F2' ? 'rename' : 'delete', map: activeMapDetails });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [files.enabled, editor.isOpen, activeMapDetails]);

  useEffect(() => {
    if (editor.isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k' || e.defaultPrevented || isAnyModalOpen()) return;
      e.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor.isOpen]);

  const projectInput=useRef<HTMLInputElement>(null);
  const openProjectPicker=()=>projectInput.current?.click();

  // While the editor is open the screenshot shows its map, so the file name and the size estimate come from it
  // too, not from the map selected in the browser (a new map has no browser entry at all)
  const editorSnapshot = editor.isOpen ? editor.snapshot : null;
  const editorScreenshotEntry = useMemo(() => {
    if (!screenshotModalState.open || !editorSnapshot) return null;
    const { polyBounds, fullBounds } = computeMapBounds(editorSnapshot.map);
    const source = activeMapDetails?.baseName === editorSnapshot.currentBaseName ? activeMapDetails : null;
    return { id: source?.id ?? '', baseName: editorSnapshot.currentBaseName, polyBounds, fullBounds,
      prefix: source?.prefix ?? '', modeGroupId: source?.modeGroupId ?? '',
      modeGroupName: source?.modeGroupName ?? '' } as MapIndexEntry;
  }, [screenshotModalState.open, editorSnapshot, activeMapDetails]);

  const handleEditCurrentMap = useCallback(() => {
    const targetData = loadedMap?.data;
    // The details drawer can already show a newly selected map whose file is still loading
    if (!targetData || loadedMap.id !== activeMapId) return;
    const baseName =
      (loadedDetails && loadedDetails.id === loadedMap.id
        ? loadedDetails.baseName
        : compactsByIdRef.current.get(loadedMap.id)?.baseName) ?? null;
    editor.openMapInEditor({
      map: targetData,
      sourceMapId: loadedMap.id,
      sourceBaseName: baseName,
    });
  }, [loadedMap, loadedDetails, editor, activeMapId]);

  /** The map open in the editor makes way: what is not saved of it goes to the discarded ones as well. */
  const openDiscarded = async ({ draftId }: EditorDraftSummary) => {
    const draft = await claimDraft(draftId);
    if (editor.isOpen) editor.closeEditor(true);
    editor.openMapInEditor({ ...draft, startDirty: true });
  };
  const drawOnPlan = () => {
    if (!activeMapDetails) return;
    drawOnPlanOf(activeMapDetails);
    editor.setNewMapModalOpen(true);
  };
  const basicCommands = () => programCommands({ onSettings: openSettings, onRestart: canRestart ? () => setRestarting(true) : undefined,
    onNewMap: () => editor.setNewMapModalOpen(true), onOpenProject: openProjectPicker });
  const paletteCommands = (): PaletteCommand[] => [
    ...basicCommands(),
    ...libraryCommands({
      meta, busy: isBgScanning, map: activeMapDetails, versions: compareCandidates, ticked: selection.ids.size, managing: files.enabled, filters, viewMode,
      onRefresh: () => triggerLoadMeta(true), onRate: () => setTrainingOpen(true), onPrefixes: () => setPrefixStudioOpen(true),
      onCleanUp: (tab) => setLibraryToolsState({ open: true, tab }), onWorkshop: (what) => setWorkshopModalState({ open: true, ...what }),
      onScreenshot: (mode) => setScreenshotModalState({ open: true, mode }), onFindSimilar: () => setSimilarityOpen(true), onEdit: handleEditCurrentMap,
      onRename: () => activeMapDetails && files.setAction({ kind: 'rename', map: activeMapDetails }),
      onDelete: () => activeMapDetails && files.setAction({ kind: 'delete', map: activeMapDetails }),
      onFavorite: () => activeMapDetails && void handleUpdateUserData(activeMapDetails.id, { favorite: !activeMapDetails.favorite }),
      onShowFile: () => activeMapDetails && void openPathInExplorer(activeMapDetails.fullPath), onDrawOnPlan: drawOnPlan,
      onCompareWith: (id) => activeMapId && setComparedIds([activeMapId, id]), onCompareTicked: () => setComparedIds(selection.list), onDeleteTicked: () => files.setBulk(selection.list),
      onPack: () => setPackModalOpen(true), onServer: () => activeMapId && makeReadyForServer([activeMapId]), onServerTicked: () => makeReadyForServer(selection.list), onTickAll: () => selectMaps(baseQueryRequest), onClearTicked: clearSelection, onTogglePanel: togglePanel, onViewMode: setViewMode,
      onSort: (sortField) => setSort({ sortField, sortDir: naturalOrder(sortField) }),
    }),
    ...(viewCommands.current?.() ?? []),
  ];

  const knownEditorAssetSets = useMemo(() => {
    if (!editor.assetCatalog) return { textures: null, sceneries: null };
    return {
      textures: new Set(editor.assetCatalog.textures.map((item) => item.name.toLowerCase())),
      sceneries: new Set(editor.assetCatalog.sceneries.map((item) => item.name.toLowerCase())),
    };
  }, [editor.assetCatalog]);

  const [validationHints, setValidationHints] = useState(false);
  const editorModeHint = editor.snapshot?.sourceMapId === activeMapDetails?.id ? activeMapDetails?.modeGroupId : undefined;
  const editorMode = editor.snapshot && probableMode(editor.snapshot, editorModeHint);
  const deferredValidation = useDeferredValidation(editor.snapshot?.map ?? null, {
    knownTexturesLower: knownEditorAssetSets.textures,
    knownSceneriesLower: knownEditorAssetSets.sceneries,
    mapBaseName: editor.snapshot ? editor.snapshot.currentBaseName || editor.snapshot.sourceBaseName : null,
    climb: editorMode === 'climb',
    includeHints: validationHints,
    documentId: editor.snapshot?.draftId,
  });
  const editorValidationIssues: EditorValidationIssueUI[] = useMemo(() => {
    return deferredValidation.issues.map((issue) => {
      return {
        id: issue.id,
        severity: issue.severity,
        message: issueText(issue),
        selection: issue.selection,
        focusBounds: issue.focusBounds,
        focusPoint: issue.focusPoint,
        fix: issue.fix,
      };
    });
  }, [deferredValidation.issues]);
  const reachCertain = !!editor.snapshot && !!editorMode && canRuleOut(editor.snapshot.map, editorMode);
  const editorReachHints = useMemo(() => (reachCertain && editor.snapshot ? reachHints(editor.reach.picture, editor.snapshot.map.spawnpoints) : []),
    [reachCertain, editor.reach.picture, editor.snapshot?.map.spawnpoints]);
  const editorErrorCount = editorValidationIssues.filter((i) => i.severity === 'error').length;
  const editorWarningCount = editorValidationIssues.filter((i) => i.severity === 'warning').length;

  return (
    <div className="h-screen w-screen flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      <ProjectFilePicker ref={projectInput} onError={message=>{
        if (editor.isOpen) editor.notify('error',message); else setProblem(message);
      }} onOpen={({baseName,map})=>{
        if (!editor.closeEditor()) {
          if (!window.confirm(t('Discard unsaved changes and open {name}?',{name:baseName}))) return;
          editor.closeEditor(true);
        }
        editor.openMapInEditor({map,initialBaseName:baseName,projectFile:true});
      }}/>
      {/* Top Application Header Bar (or Editor Top Bar when editing) */}
      {editor.isOpen && editor.snapshot ? (
        <ErrorBoundary className="shrink-0 max-h-[40vh]">
        <Suspense fallback={<div className="h-11 shrink-0 bg-zinc-900/95 border-b border-zinc-800" />}>
        <EditorTopBar
          snapshot={editor.snapshot}
          isDirty={editor.isDirty}
          canUndo={editor.canUndo}
          canRedo={editor.canRedo}
          validationErrors={editorErrorCount}
          validationWarnings={editorWarningCount}
          validationPending={deferredValidation.pending}
          onUndo={editor.undo}
          onRedo={editor.redo}
          onOpenNewMap={() => editor.setNewMapModalOpen(true)}
          onOpenProject={openProjectPicker}
          onSaveProject={(asNew)=>void editor.saveProject(asNew)}
          hasProjectFile={editor.hasProjectFile}
          onOpenSave={() => editor.setSaveWindow('save')}
          onOpenSymmetry={() => editor.setSymmetryModalOpen(true)}
          sceneryMirrorOn={!!editor.snapshot?.sceneryMirror}
          onOpenValidation={() => { editor.setPanelsHidden(false); editor.setRightTab('validation'); }}
          onOpenCommandPalette={() => editor.setCommandPaletteOpen(true)}
          onExitEditor={(force) => {
            editor.closeEditor(force);
          }}
          onSaveAndLeave={() => void editor.saveAndLeave()}
          panelsHidden={editor.panelsHidden}
          onTogglePanels={() => editor.setPanelsHidden((v) => !v)}
          hasSaveTarget={editor.hasSaveTarget}
          onQuickSave={() => void editor.quickSave()}
          lastAutosaveAt={editor.lastAutosaveAt}
          autosaveFailed={editor.autosaveFailed}
        />
        </Suspense>
        </ErrorBoundary>
      ) : (
      <LibraryTopBar
        meta={meta}
        scanning={isBgScanning}
        panels={visible}
        listShown={drawer === 'list'}
        onTogglePanel={togglePanel}
        onToggleList={() => setDrawer((prev) => (prev === 'list' ? null : 'list'))}
        onNewMap={() => editor.setNewMapModalOpen(true)}
        onCleanUp={() => setLibraryToolsState({ open: true, tab: meta && !isBgScanning ? 'near' : 'archive' })}
        onRefresh={() => triggerLoadMeta(true)}
        wrong={program.state?.wrong ?? 0}
        onSettings={() => openSettings()}
        onFindCommand={() => setPaletteOpen(true)}
      />
      )}

      {/* Crash-Recovery Banner for Unsaved Map Editor Drafts */}
      <EditorDraftRecoveryBanner
        isEditorOpen={editor.isOpen}
        onRecoverDraft={(opts) => editor.openMapInEditor({ ...opts, startDirty: true })}
      />

      {newVersion && newVersion !== versionSeen && (
        <NewVersionNotice canRestart={canRestart} onRestart={() => setRestarting(true)} onClose={() => setVersionSeen(newVersion)} />
      )}
      <OwnWorkNotice onOpenSettings={() => openSettings('copies')} />

      {/* Live Background Indexing Progress Banner */}
      {liveScanStatus?.scanning && (
        <div className="bg-emerald-950/80 border-b border-emerald-700/50 px-4 py-1.5 flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 text-emerald-200 truncate">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
            <span>
              {t('Indexing the map collection ({phase}):', { phase: scanPhaseLabel(liveScanStatus.phase) })}{' '}
              <strong className="font-mono">
                {liveScanStatus.scannedFiles.toLocaleString(locale)} /{' '}
                {liveScanStatus.totalFiles.toLocaleString(locale)}
              </strong>{' '}
              {liveScanStatus.mapsPerSec > 0 && `• ${t('{n} maps/s', { n: liveScanStatus.mapsPerSec })}`}{' '}
              {liveScanStatus.currentFile && `• ${liveScanStatus.currentFile}`}
            </span>
          </div>
          <div className="w-48 h-1.5 bg-zinc-950 rounded-full overflow-hidden shrink-0">
            <div
              className="h-full bg-emerald-400 transition-all duration-200"
              style={{ width: `${scanPct}%` }}
            />
          </div>
        </div>
      )}

      {([[scanError && t('Could not read the library: {error}', { error: scanError }), setScanError], [problem, setProblem]] as const).map(([text, set], i) => text && (
        <div key={i} role="alert" className="bg-red-950 border-b border-red-800 px-4 py-2 text-xs text-red-200 flex items-center justify-between gap-3">
          <span>{text}</span>
          <button
            type="button"
            onClick={() => set(null)}
            title={t('Close')}
            aria-label={t('Close')}
            className="text-red-300 hover:text-red-100 cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      ))}

      {/* Invalid Soldat folder warning (nothing can be rendered or packed without it) */}
      {meta && !meta.validSoldatDir && !liveScanStatus?.scanning && (
        <div className="bg-amber-950/90 border-b border-amber-700/60 px-4 py-2 text-xs text-amber-100 flex items-center justify-between gap-3">
          <span>
            {tr(
              'The Soldat game folder {path} does not exist or has no {maps} folder — textures, sceneries and maps will not be visible.',
              { path: <code className="font-mono">{meta.soldatPath}</code>, maps: <code>maps/</code> }
            )}
          </span>
          <button
            type="button"
            onClick={() => openSettings()}
            className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer shrink-0"
          >
            {t('Set the Soldat folder')}
          </button>
        </div>
      )}

      {/* Main Workspace (WebGL2 MapViewport stays mounted in slot 1 across Browser <-> Editor switches!) */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {!editor.isOpen && drawer && compact && <button type="button" aria-label={t('Close')}
          className={`absolute inset-0 z-30 bg-black/50 ${drawer==='list'?'md:hidden':''}`} onClick={()=>setDrawer(null)}/>}
        {editor.isOpen && editor.snapshot ? (
          <ErrorBoundary className="w-80 shrink-0">
          <Suspense fallback={null}>
            <EditorToolRail
              activeTool={editor.activeTool}
              onSelectTool={editor.setActiveTool}
              selectionFilter={editor.selectionFilter}
              onChangeSelectionFilter={editor.setSelectionFilter}
            />
            <div className={editor.panelsHidden ? 'hidden' : 'contents'}>
            <EditorLeftDock
              key={editor.snapshot.draftId}
              documentState={editor.snapshot}
              modeHint={editorModeHint}
              onDeleteSelected={editor.handleDeleteSelection}
              onSelectSceneries={()=>{editor.setActiveTool('select');editor.selectSceneryFilter();}}
              activeTab={editor.leftTab}
              onChangeTab={editor.setLeftTab}
              onUpdateSelection={editor.updateSelection}
              onFocusBounds={editor.focusWorldRect}
              layers={editorLayers}
              onChangeLayers={setEditorLayers}
              locks={editor.locks}
              onChangeLocks={editor.setLocks}
              snap={editor.snap}
              onChangeSnap={editor.setSnap}
              blueprint={editor.blueprint}
              onChangeBlueprint={editor.setBlueprint}
              onOpenImageTrace={() => editor.setImageTraceModalOpen(true)}
              assetCatalog={editor.assetCatalog}
              assetsFailed={editor.assetsFailed}
              onRefreshAssets={editor.refreshAssetCatalog}
              placement={editor.placement}
              onChangePlacement={editor.setPlacement}
              onSelectTool={editor.setActiveTool}
              onApplyMapTexture={(texName) => editor.updateHeader({ texture: texName })}
              activePrefab={editor.activePrefab}
              onSelectPrefab={editor.setActivePrefab}
              onReplaceSelectedScenery={editor.replaceSelectedScenery}
              recentSceneries={editor.recentSceneries}
            />
            </div>
          </Suspense>
          </ErrorBoundary>
        ) : (
          <>
            {visible.sidebar && <div className={compact?'absolute inset-y-0 left-0 z-40 bg-zinc-900 shadow-xl':'contents'}>
              <ErrorBoundary className="w-64 2xl:w-72 shrink-0">
              <Suspense fallback={<div className="w-64 2xl:w-72 shrink-0" />}>
              <PrefixSidebar
                totalMaps={meta?.totalMaps ?? 0}
                customMapsCount={meta?.customMapsCount ?? 0}
                vanillaMapsCount={meta?.vanillaMapsCount ?? 0}
                brokenMapsCount={meta?.brokenMapsCount ?? 0}
                duplicateMapsCount={meta?.duplicateMapsCount ?? 0}
                incompatibleMapsCount={meta?.incompatibleMapsCount ?? 0}
                caseMismatchMapsCount={meta?.caseMismatchMapsCount ?? 0}
                favoriteMapsCount={meta?.favoriteMapsCount ?? 0}
                selectedCount={selection.ids.size}
                userTags={meta?.userTags ?? NONE}
                onSearchTag={filters.searchTag}
                modeGroups={meta?.modeGroups ?? NONE}
                sources={meta?.sources ?? NONE}
                unavailableSources={meta?.scanStatus.unavailableSources ?? NONE}
                selectedModeGroupIds={filters.selectedModeGroupIds}
                selectedPrefixes={filters.selectedPrefixes}
                selectedSourceIds={filters.selectedSourceIds}
                onToggleModeGroup={(id, multi) => filters.toggleCategory('group', id, multi)}
                onTogglePrefix={(prefix, multi) => filters.toggleCategory('prefix', prefix, multi)}
                onToggleSource={filters.toggleSource}
                onClearCategories={filters.clearCategories}
                onSelectMaps={selectMaps}
                onOpenPrefixStudio={() => setPrefixStudioOpen(true)}
                statusFilter={filters.statusFilter}
                onChangeStatusFilter={filters.setStatusFilter}
                extraFilters={filters.extraFilters}
                onChangeExtraFilters={filters.setExtraFilters}
                onOpenCaseTools={() => setLibraryToolsState({ open: true, tab: 'case' })}
                aiCategories={filters.aiCategories}
                onToggleAiCategory={(id, multi) => filters.toggleCategory('ai', id, multi)}
                aiMinStars={filters.aiMinStars}
                onChangeAiMinStars={filters.setAiMinStars}
                aiRefreshKey={metaRevision + '/' + listRevision}
                view={sidebarView}
                onChangeView={(patch) => setSidebarView((prev) => ({ ...prev, ...patch }))}
              />
              </Suspense>
              </ErrorBoundary>
            </div>}

            <div className={drawer==='list'?'absolute inset-y-0 left-0 z-40 bg-zinc-900 shadow-xl md:contents':'hidden md:contents'}>
            <ErrorBoundary className="w-80 shrink-0">
            <MapBrowserPanel
              totalFiltered={totalFiltered}
              getItemAt={pages.at}
              onEnsureRange={pages.ensure}
              activeMapId={activeMapId}
              activeIndex={pages.activeIndex}
              onSelectMapAt={handleSelectMapAt}
              packMapIds={selection.ids}
              onToggleMapInPack={toggleTick}
              onMapMenu={(map, at) => setMapMenu({ map, ...at })}
              onSelectRange={handleSelectRange}
              onSelectAllResults={() => selectMaps(baseQueryRequest)}
              selectionBar={selection.ids.size > 0 && (
                <SelectionBar
                  count={selection.ids.size}
                  onCompare={() => setComparedIds(selection.list)}
                  onDelete={files.enabled ? () => files.setBulk(selection.list) : undefined}
                  onFindSimilar={() => setSimilarityOpen(true)}
                  onScreenshots={() => setScreenshotModalState({ open: true, mode: 'batch' })}
                  onSheet={() => setScreenshotModalState({ open: true, mode: 'sheet' })}
                  onWorkshop={() => setWorkshopModalState({ open: true, forList: true })}
                  onBuildPack={() => setPackModalOpen(true)}
                  onServer={() => makeReadyForServer(selection.list)}
                  onClear={clearSelection}
                />
              )}
              onOpenTrainingLibrary={() => setTrainingOpen(true)}
              activeFilters={filters.active}
              onClearFilters={filters.clearAll}
              searchQuery={filters.searchQuery}
              onChangeSearchQuery={filters.setSearchQuery}
              sortField={sort.sortField}
              sortDir={sort.sortDir}
              onChangeSort={(sortField, sortDir) => setSort({ sortField, sortDir })}
              viewMode={viewMode}
              onChangeViewMode={setViewMode}
              jump={pages.jump}
              ratingsRevision={metaRevision + '/' + listRevision}
              listError={pages.error}
              onRetryList={() => setListRevision((r) => r + 1)}
            />
            </ErrorBoundary>
            </div>
          </>
        )}

        <ErrorBoundary fallbackTitle={t('WebGL2 map view rendering error')}>
          <MapViewport
            mapEntry={
              editor.isOpen
                ? null
                : livePreviewMap && livePreviewMap.forMapId === activeMapId
                ? activeMapDetails
                : viewportEntry
            }
            mapKey={
              editor.isOpen && editor.snapshot
                ? `editor:${editor.snapshot.draftId}`
                : livePreviewMap && livePreviewMap.forMapId === activeMapId
                ? activeMapId
                : loadedMap?.id ?? null
            }
            mapData={
              editor.isOpen && editor.snapshot
                ? editor.snapshot.map
                : livePreviewMap && livePreviewMap.forMapId === activeMapId
                ? livePreviewMap.data
                : loadedMap?.data ?? null
            }
            actionsEnabled={
              editor.isOpen ? Boolean(editor.snapshot?.map) : Boolean(activeMapData && activeMapDetails)
            }
            loading={!editor.isOpen && loadingMap}
            error={!editor.isOpen ? mapLoadError : null}
            layers={editor.isOpen ? editorLayers : layers}
            onChangeLayers={editor.isOpen ? setEditorLayers : setLayers}
            onOpenFullSizeModal={() => setScreenshotModalState({ open: true, mode: 'single' })}
            onMakeFilm={() => setScreenshotModalState({ open: true, mode: 'film' })}
            shownView={shownView}
            viewCommands={viewCommands}
            previewModeBanner={
              !editor.isOpen && livePreviewMap && livePreviewMap.forMapId === activeMapId
                ? livePreviewMap.banner
                : null
            }
            previewLayerQuality={
              !editor.isOpen && livePreviewMap && livePreviewMap.forMapId === activeMapId
                ? livePreviewMap.layerQuality ?? null
                : null
            }
            onClearPreviewMode={() => setLivePreviewMap(null)}
            compareCandidates={compareCandidates}
            onStartCompare={(mapId) => activeMapId && setComparedIds([activeMapId, mapId])}
            onCompareWithOriginal={previewActive && activeMapDetails ? () => setPreviewCompared(true) : null}
            editorBridge={editor.viewportBridge}
            editorPanel={<>{editor.tracedPicture.picture && <Suspense fallback={null}><PictureBar tool={editor.tracedPicture} onMore={() => editor.setImageTraceModalOpen(true)} /></Suspense>}
              {editor.reach.shown && <Suspense fallback={null}><ReachLegend reach={editor.reach} hints={editorReachHints} certain={reachCertain}
              flags={!!editor.snapshot?.map.spawnpoints.some((s) => s.active && [5, 6, 14].includes(s.team))} /></Suspense>}</>}
            onEditCurrentMap={handleEditCurrentMap}
          />
        </ErrorBoundary>

        {editor.isOpen && editor.snapshot ? (
          <div className={editor.panelsHidden ? 'hidden' : 'contents'}>
          <ErrorBoundary className="w-80 shrink-0">
          <Suspense fallback={null}>
          <EditorRightDock
            tunnelPanel={editor.activeTool==='climb_tunnel' ? <TunnelWorkspaceDock workspace={editor.tunnelWorkspace}
              map={editor.snapshot.map} locked={editor.locks.polygons} onFinish={editor.finishTunnel} focus={editor.focusWorldRect}>
              <TunnelDock key={editor.snapshot.draftId}
              settings={editor.tunnelSettings} setSettings={editor.setTunnelSettings} method={editor.tunnelMethod}
              setMethod={editor.setTunnelMethod} path={editor.tunnelPath} setPath={editor.setTunnelPath} draft={editor.tunnelDraft}
              onExample={editor.useTunnelExample} onApply={editor.applyTunnel} locked={editor.locks.polygons} contextMap={editor.snapshot.map}
              workspace={editor.tunnelWorkspace}/>
              </TunnelWorkspaceDock> : null}
            earlierSaves={editor.rightTab === 'history' && <EarlierSaves key={editor.snapshot.draftId} query={editor.versionsQuery} saves={editor.saves} map={editor.snapshot.map}
              onOpen={(version) => void editor.openVersion(version)} onPutBack={(version) => void editor.putBack(version)} onOpenDraft={openDiscarded}/>}
            activeTab={editor.rightTab}
            onChangeTab={editor.setRightTab}
            snapshot={editor.snapshot}
            activeTool={editor.activeTool}
            selectionSummary={editor.selectionSummary}
            brush={editor.brush}
            onChangeBrush={editor.setBrush}
            placement={editor.placement}
            onChangePlacement={editor.setPlacement}
            assetCatalog={editor.assetCatalog}
            texDims={editor.texDims}
            sceneryPreviewDims={editor.sceneryPreviewDims}
            preferClassicBmp={editorLayers.preferClassicBmp}
            validationIssues={editorReachHints.length ? [...editorValidationIssues, ...editorReachHints] : editorValidationIssues}
            weldSharedVertices={editor.snap.weldSharedVertices}
            validationPending={deferredValidation.pending}
            validationHintsEnabled={validationHints}
            onToggleValidationHints={setValidationHints}
            onFixValidationIssue={(issue) => issue.fix && editor.applyValidationFix(issue.fix)}
            onRemoveUnusedScenery={editor.removeUnusedScenery}
            findSafeRepairs={editor.findSafeRepairs}
            solidTexture={editor.solidTexture}
            onRepairEverythingSafe={editor.repairEverythingSafe}
            playtest={editor.playtest}
            playtestTeam={editor.playtestTeam}
            onChangePlaytestTeam={(tm) => {
              editor.setPlaytestTeam(tm);
              if (editor.playtest?.active) {
                editor.spawnPlaytestSoldier(
                  editor.playtest.x,
                  editor.playtest.y,
                  tm,
                  editor.playtestCarryingFlag
                );
              }
            }}
            playtestCarryingFlag={editor.playtestCarryingFlag}
            onChangePlaytestCarryingFlag={(cf) => {
              editor.setPlaytestCarryingFlag(cf);
              if (editor.playtest?.active) {
                editor.spawnPlaytestSoldier(
                  editor.playtest.x,
                  editor.playtest.y,
                  editor.playtestTeam,
                  cf
                );
              }
            }}
            onRespawnPlaytest={() => editor.spawnPlaytestSoldier()}
            onApplySurfaceCrust={editor.applySurfaceCrust}
            onApplyReliefShading={editor.applyReliefShading}
            onSubdividePolygons={editor.handleSubdividePolygons}
            onGenerateProceduralIsland={editor.handleGenerateProceduralIsland}
            onCommitMutation={editor.commitMutation}
            onUpdateSelection={editor.updateSelection}
            onDuplicate={editor.handleDuplicateSelection}
            onDelete={editor.handleDeleteSelection}
            onPropDrawOrder={editor.handlePropDrawOrder}
            onPolygonDrawOrder={editor.handlePolygonDrawOrder}
            onResetPolygonUv={editor.resetSelectedPolygonsUvWorldAligned}
            onFlipPolygonWinding={editor.flipSelectedPolygonsWinding}
            onUpdateHeader={editor.updateHeader}
            onJumpToHistory={editor.jumpToHistory}
            onFocusBounds={editor.focusWorldRect}
            onSetValidationFocus={editor.setValidationFocus}
          />
          </Suspense>
          </ErrorBoundary>
          </div>
        ) : (
          visible.inspector && <div className={compact?'absolute inset-y-0 right-0 z-40 flex bg-zinc-900 shadow-xl':'contents'}>
            <ErrorBoundary className="w-72 2xl:w-80 shrink-0">
            <Suspense fallback={<div className="w-72 2xl:w-80 shrink-0" />}>
              <MapInspectorDrawer
                map={panelDetails}
                outdated={panelDetails !== activeMapDetails}
                loadingDetails={loadingDetails}
                detailsError={detailsError}
                libraryRevision={metaRevision}
                ratingsRevision={listRevision}
                onRated={() => setListRevision((r) => r + 1)}
                onSelectMapById={selectMapById}
                onCompareWith={(mapId) => activeMapId && setComparedIds([activeMapId, mapId])}
                onOpenWorkshop={(tab) => setWorkshopModalState({ open: true, tab })}
                onServer={() => activeMapId && makeReadyForServer([activeMapId])}
                onDrawOnPlan={drawOnPlan}
                onRenameMap={files.enabled ? () => activeMapDetails && files.setAction({ kind: 'rename', map: activeMapDetails }) : undefined}
                onDeleteMap={files.enabled ? () => activeMapDetails && files.setAction({ kind: 'delete', map: activeMapDetails }) : undefined}
                onUpdateUserData={handleUpdateUserData}
                knownTags={knownTags}
              />
            </Suspense>
            </ErrorBoundary>
          </div>
        )}
      </div>

      {editor.isOpen && (
        <ErrorBoundary className="fixed bottom-10 right-4 z-40 w-80">
        <Suspense fallback={null}>
          <EditorToasts toasts={editor.toasts} onDismiss={editor.dismissToast} />
          <EditorShortcutsModal open={editor.shortcutsOpen} onClose={() => editor.setShortcutsOpen(false)} />
        </Suspense>
        </ErrorBoundary>
      )}

      {editor.isOpen && (
        <ErrorBoundary overlay>
        <Suspense fallback={null}>
          <EditorPointerMenu editor={editor} onShowMaps={(search) => {
            filters.clearAll();
            filters.setSearchQuery(search);
            editor.notify('info', t('The map list shows them when you leave the editor.'));
          }} />
        </Suspense>
        </ErrorBoundary>
      )}

      {/* Editor Status Bar */}
      {editor.isOpen && editor.snapshot && (
        <ErrorBoundary className="shrink-0 max-h-[40vh]">
        <Suspense fallback={<div className="h-7 shrink-0 bg-zinc-950 border-t border-zinc-800/90" />}>
        <EditorStatusBar
          map={editor.snapshot.map}
          activeTool={editor.activeTool}
          cursor={editor.cursor}
          zoom={editor.zoom}
          selectionSummary={editor.selectionSummary}
          isDirty={editor.isDirty}
        />
        </Suspense>
        </ErrorBoundary>
      )}

      {/* Modals */}
      <ErrorBoundary overlay fallbackTitle={t('Could not load the application window (e.g. after an update) — refresh the page')}>
      <Suspense fallback={null}>
      {similarityMounted && <MapSimilarityModal open={similarityOpen} onClose={() => setSimilarityOpen(false)}
        {...similarityScope} onOpenMap={id => {
          selectMapById(id);
          setSimilarityOpen(false);
        }}/>}
      {mapMenu && !editor.isOpen && (
        <MapPointerMenu key={mapMenu.x + '/' + mapMenu.y} {...mapMenu} ticked={selection.ids.has(mapMenu.map.id)} selectedCount={selection.ids.size}
          onTick={() => toggleTick(mapMenu.map.id)}
          onRename={files.enabled ? () => manageListedMap('rename', mapMenu.map.id) : undefined}
          onDelete={files.enabled ? () => manageListedMap('delete', mapMenu.map.id) : undefined}
          onRepair={() => setWorkshopModalState({ open: true })}
          onCompareWith={(id) => setComparedIds([mapMenu.map.id, id])}
          onCompareSelected={() => setComparedIds(selection.list)}
          onDeleteSelected={files.enabled ? () => files.setBulk(selection.list) : undefined}
          onClose={() => setMapMenu(null)} />
      )}
      {comparedIds && <SelectedMapsCompare ids={comparedIds} onClose={() => setComparedIds(undefined)}/>}
      {previewCompared && previewActive && livePreviewMap && activeMapDetails && <PreviewCompare map={activeMapDetails} preview={livePreviewMap.data} onClose={() => setPreviewCompared(false)}/>}
      {trainingOpen && <TrainingLibraryModal onClose={closeTrainingLibrary}
        query={baseQueryRequest} ids={selection.list} activeId={activeMapId}/>}
      {workshopMounted && (
      <MapWorkshopModal
        open={workshopModalState.open}
        initialTab={workshopModalState.tab}
        forList={workshopModalState.forList}
        onClose={() => setWorkshopModalState((s) => ({ ...s, open: false }))}
        currentMapEntry={activeMapDetails}
        currentMapData={activeMapData}
        preferClassicBmp={layers.preferClassicBmp}
        batchCount={selection.ids.size > 0 ? selection.ids.size : totalFiltered}
        batchSourceLabel={selection.ids.size > 0 ? t('from the selected maps') : t('from the current filter')}
        onResolveBatchCandidates={handleResolveBatchCandidates}
        onApplyLivePreviewMap={(previewData, bannerText, layerQuality) => {
          if (activeMapId) {
            setLivePreviewMap({
              forMapId: activeMapId,
              data: previewData,
              banner: bannerText,
              layerQuality,
            });
          }
        }}
        onMetaUpdated={applyMetaUpdate}
        onSelectMapById={selectMapById}
      />
      )}

      {prefixStudioMounted && (
      <PrefixStudioModal
        open={prefixStudioOpen}
        onClose={() => setPrefixStudioOpen(false)}
        customRules={meta?.customRules ?? []}
        builtinPrefixOverrides={meta?.builtinPrefixOverrides ?? {}}
        discoveredSubprefixes={meta?.discoveredSubprefixes ?? []}
        onShowSeries={filters.showSeries}
        onSaveRules={handleSaveCustomRules}
      />
      )}

      {serverPackMounted && <ServerPackModal {...serverPack} onClose={() => setServerPack((s) => ({ ...s, open: false }))} onMetaUpdated={applyMetaUpdate} />}

      {packModalMounted && (
      <PackBuilderModal
        open={packModalOpen}
        onClose={() => setPackModalOpen(false)}
        packMapIds={selection.list}
        getMapLabelById={getMapLabelById}
        onRemoveMapFromPack={toggleTick}
        onClearPack={clearSelection}
        shownCount={totalFiltered}
        onAddAllShown={() => queryMatchingMapIds(baseQueryRequest).then(addTicks)}
      />
      )}

      {screenshotMounted && (
      <ScreenshotModal
        open={screenshotModalState.open}
        initialMode={screenshotModalState.mode}
        onClose={() => setScreenshotModalState((s) => ({ ...s, open: false }))}
        currentMapEntry={editorScreenshotEntry ?? activeMapDetails}
        currentMapData={editorSnapshot ? editorSnapshot.map : activeMapData}
        currentLayers={layers}
        shownView={shownView}
        batchCount={selection.ids.size > 0 ? selection.ids.size : totalFiltered}
        batchSourceLabel={selection.ids.size > 0 ? t('from the selected maps') : t('from the current filter')}
        onResolveBatchCandidates={handleResolveBatchCandidates}
      />
      )}

      {settingsMounted && (
      <SettingsModal
        open={settingsModalOpen}
        part={settingsPart}
        wrong={program.state?.wrong ?? 0}
        onShowBadMaps={() => {
          setSettingsModalOpen(false);
          filters.clearAll();
          filters.setStatusFilter('incompatible');
        }}
        onRestart={canRestart ? () => setRestarting(true) : undefined}
        onClose={() => { setSettingsModalOpen(false); void program.look(); }}
        soldatPath={meta?.soldatPath ?? ''}
        extraSources={meta?.extraSources ?? []}
        unavailableSources={meta?.scanStatus.unavailableSources ?? []}
        onRestored={(next) => {
          clearSoldatAssetCache();
          applyMetaUpdate(next);
          setListRevision((r) => r + 1);
          files.readEnabled();
        }}
        onSaveConfig={handleSaveConfig}
        mapManagement={files.enabled}
        onChangeMapManagement={files.changeEnabled}
        onMetaUpdated={applyMetaUpdate}
      />
      )}

      {files.action && (
        <MapManageDialog
          key={files.action.kind + ':' + files.action.map.id}
          action={files.action}
          onClose={() => files.setAction(null)}
          onRename={files.rename}
          onDelete={files.remove}
        />
      )}

      {files.bulk && (
        <MapBulkDeleteDialog
          ids={files.bulk}
          onClose={() => files.setBulk(null)}
          onDelete={files.removeMany}
        />
      )}

      {libraryToolsMounted && (
      <LibraryToolsModal
        open={libraryToolsState.open}
        initialTab={libraryToolsState.tab}
        libraryReady={!!meta && !isBgScanning}
        exactCopies={meta?.duplicateMapsCount}
        onClose={() => setLibraryToolsState((st) => ({ ...st, open: false }))}
        onMetaUpdated={applyMetaUpdate}
        onMapsRemoved={files.onRemoved}
        onMapsRenamed={files.onRenamed}
        onMapsRestored={files.onRestored}
        onMapsSwapped={files.onSwapped}
        undone={files.undone}
        onStep={files.setNote}
        onUndo={files.note?.undo ? () => files.undoLast.current?.() : undefined}
        similarity={{ ...similarityScope, onOpenMap: (id) => {
          selectMapById(id);
          setLibraryToolsState((st) => ({ ...st, open: false }));
        } }}
      />
      )}
      </Suspense>

      <Suspense fallback={null}>
      {editor.newMapModalOpen && (
      <EditorNewMapModal
        open={editor.newMapModalOpen}
        onClose={() => editor.setNewMapModalOpen(false)}
        availableTextures={(editor.assetCatalog?.textures ?? []).map((tx) => tx.name)}
        referenceMap={activeMapDetails}
        hasUnsavedChanges={editor.isOpen && editor.isDirty}
        onSaveFirst={editor.saveOpenMap}
        onOpenDraft={openDiscarded}
        onOpenProject={openProjectPicker}
        onCreateMap={options => {
          // The user confirmed in the dialog: close the old document (its draft goes too) before the new one
          if (editor.isOpen) editor.closeEditor(true);
          editor.openMapInEditor({...options,startDirty:true});
        }}
      />
      )}

      {editor.snapshot && (
        <EditorSaveModal
          open={editor.saveWindow !== null}
          leaveAfterSave={editor.saveWindow === 'leave'}
          onClose={editor.closeSaveWindow}
          snapshot={editor.snapshot}
          onSave={editor.saveMapToDisk}
        />
      )}

      {editor.snapshot && (
        <EditorSymmetryModal
          open={editor.symmetryModalOpen}
          onClose={() => editor.setSymmetryModalOpen(false)}
          snapshot={editor.snapshot}
          selectionSummary={editor.selectionSummary}
          onSetPreviewAxisX={editor.setSymmetryAxisX}
          onApplyMirror={editor.applyMirror}
          onMirrorScenery={editor.mirrorSceneryFrom}
          onStopSceneryMirror={editor.stopSceneryMirror}
        />
      )}

      {editor.snapshot && (
        <EditorImageTraceModal
          open={editor.imageTraceModalOpen}
          onClose={() => editor.setImageTraceModalOpen(false)}
          map={editor.snapshot.map}
          assetCatalog={editor.assetCatalog}
          preferClassicBmp={editorLayers.preferClassicBmp}
          tool={editor.tracedPicture}
        />
      )}

      {editor.isOpen && (
      <EditorCommandPalette
        open={editor.commandPaletteOpen}
        onClose={() => editor.setCommandPaletteOpen(false)}
        selection={editor.snapshot?.selection ?? emptySelection()}
        layers={editorLayers}
        onChangeLayers={setEditorLayers}
        snap={editor.snap}
        onChangeSnap={editor.setSnap}
        onSelectTool={editor.setActiveTool}
        onUndo={editor.undo}
        onRedo={editor.redo}
        onDuplicate={editor.handleDuplicateSelection}
        onDelete={editor.handleDeleteSelection}
        onSelectAll={editor.handleSelectAll}
        onWorldAlignUvs={editor.resetSelectedPolygonsUvWorldAligned}
        onFlipWinding={editor.flipSelectedPolygonsWinding}
        onOpenSymmetry={() => editor.setSymmetryModalOpen(true)}
        onOpenImageTrace={() => editor.setImageTraceModalOpen(true)}
        onApplyGrassCrust={() =>
          editor.applySurfaceCrust({ ...CRUST_PRESETS.grass, thickness: CRUST_THICKNESS })
        }
        onApplyReliefShading={() =>
          editor.applyReliefShading(RELIEF)
        }
        onSubdividePolygons={editor.handleSubdividePolygons}
        onGenerateIsland={() =>
          editor.handleGenerateProceduralIsland({ ...ISLAND, seed: Math.floor(Math.random() * 99999) })
        }
        onOpenSave={() => editor.setSaveWindow('save')}
        onOpenNewMap={() => editor.setNewMapModalOpen(true)}
        onSelectRightTab={(tab) => { editor.setPanelsHidden(false); editor.setRightTab(tab); }}
        extraActions={[
          { id: 'repair_safe', label: t('Repair everything safe'), category: t('Transform & Geometry'), run: editor.repairEverythingSafe },
          {id:'remove_unused_scenery',label:t('Remove unused scenery entries'),category:t('Scenery'),run:editor.removeUnusedScenery},
          { id: 'sel_similar', label: t('Select similar objects'), category: t('Edit'), shortcut: 'Ctrl+Shift+A', needs: 'anything', run: editor.selectSimilar },
          { id: 'sel_invert', label: t('Invert selection'), category: t('Edit'), shortcut: 'Ctrl+I', run: editor.invertSelection },
          { id: 'view_frame_sel', label: t('Zoom to the selection'), category: t('View'), shortcut: 'Shift+F', needs: 'anything', run: editor.frameSelection },
          { id: 'view_frame_map', label: t('Zoom to the whole map'), category: t('View'), shortcut: 'Home', run: editor.frameMap },
          { id: 'view_reach', label: t('Where a soldier can get to'), category: t('View'), run: editor.reach.toggle },
          { id: 'view_panels', label: t('Hide / show the side panels'), category: t('View'), shortcut: 'F4', run: () => editor.setPanelsHidden((v) => !v) },
          { id: 'panel_map', label: t('Map settings'), category: t('Panels'), run: () => {
            editor.setActiveTool('select');
            editor.updateSelection(emptySelection());
            editor.setPanelsHidden(false);
            editor.setRightTab('properties');
          } },
          { id: 'help_shortcuts', label: t('Keyboard shortcuts'), category: t('Help'), shortcut: '?', run: () => editor.setShortcutsOpen(true) },
          { id: 'order_poly_front', label: t('Polygons to the front'), category: t('Edit'), shortcut: 'Shift+PgUp', needs: 'polygons', run: () => editor.handlePolygonDrawOrder('front') },
          { id: 'order_poly_back', label: t('Polygons to the back'), category: t('Edit'), shortcut: 'Shift+PgDn', needs: 'polygons', run: () => editor.handlePolygonDrawOrder('back') },
          { id: 'act_save_project', label: t('Save project'), category: t('File'), shortcut: editor.snapshot && isEditableProject(editor.snapshot) ? 'Ctrl+S' : undefined, run: () => void editor.saveProject() },
          ...(editor.hasProjectFile ? [{ id: 'act_save_project_as', label: t('Save project as…'), category: t('File'), run: () => void editor.saveProject(true) }] : []),
          { id: 'act_open_project', label: t('Open project file'), category: t('File'), run: () => projectInput.current?.click() },
          ...basicCommands().filter(({ id }) => id !== 'new' && id !== 'project' && !(id === 'restart' && !canRestart)),
        ]}
      />
      )}
      </Suspense>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteOpen ? paletteCommands() : NONE}
        placeholder={t('Type what you want to do, or the name of a map')} findMaps={(name) => mapsNamed(name, selectMapById)} />
      {restarting && program.state && (
        <RestartDialog state={program.state} pageOnly={program.oldPage} onClose={() => setRestarting(false)}
          unsaved={editor.isOpen && editor.isDirty && editor.snapshot ? { name: editor.snapshot.currentBaseName, saveFirst: editor.saveOpenMap, keep: editor.keepDraft } : undefined} />
      )}
      {files.note && !editor.isOpen && <UndoBar note={files.note} undoRef={files.undoLast} onUndone={files.onUndone} onClose={files.closeNote}/>}
      </ErrorBoundary>
    </div>
  );
};
