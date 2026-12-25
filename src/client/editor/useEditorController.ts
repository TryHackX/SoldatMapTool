import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react';
import {
  EditorPrefabItem,
  IndexMetaResponse,
} from '@shared/apiTypes';
import { useToolKeys } from './shortcutBindings';
import { laserStroke } from './polygonDrawing';
import { createPolygonGestures, isPolygonDrag, type PolygonDrag } from './polygonGestures';
import { createTunnelProject } from '@shared/tunnelProject';
import { useTunnelWorkspace } from './useTunnelWorkspace';
import { appendTunnel, draftOffset, moveDraft, sketchExample } from './tunnelBlueprint';
import {
  PmsMapData,
  PmsPolygon,
} from '@shared/pmsParser';
import { t } from '../i18n';
import { isAnyModalOpen } from '../utils/useModalDismiss';
import { isSceneryEmptyAt } from '../renderer/seeThrough';
import { RenderLayerVisibility } from '../renderer/types';
import {
  cloneSelection,
  computeSelectionExactBounds,
  computeSelectionSummary,
  EditorDocument,
  EditorDocumentSnapshot,
  emptySelection,
  gestureId,
  insertElementBundle,
  hasTunnelDraft,
  isSelectionEmpty,
  rotateSelection,
  scaleSelection,
  toggleWaypointConnection,
  translateSelection,
  updateMapHeader,
  withUpdatedBounds,
  type StepName,
} from './EditorDocument';
import type { ImageTraceMode } from '@shared/imageTracer';
import type { OverlayDrag } from './overlayHandles';
import { pictureSource, type PictureDrag, type PictureSource } from './placedPicture';
import { useMapOverlay } from './useMapOverlay';
import { usePlacedPicture } from './usePlacedPicture';
import { withOverlay } from '@shared/mapOverlay';
import type { Backdrop } from '../renderer/backdrop';
import { pictureAmong } from '../utils/pictureFile';
import { renderEditorOverlay } from './EditorOverlayPainter';
import { hitTestTransformGizmo, transformGizmo } from './transformGizmo';
import { pressObject, selectionOf, type ObjectPress } from './objectPress';
import { paintTypes, type TypeStroke } from './polygonTypeBrush';
import { beginColliderSize, beginHandleDrag, beginMove, dragSelection, isSelectionDrag, type SelectionDrag } from './selectionDrag';
import { keyTarget, resolveEditorKey, walkPart, type EditorKeyAction } from './editorKeys';
import {
  layersOf, openPart, sceneryLayer, showLayer, spawnLayer, type EditorLayer,
} from './layerLocks';
import { rotatePropsInPlace, scaleProps } from './sceneryOps';
import { drawStampSize, putStamp, sampleStamp, scaleStamp, stampGhosts, turnStamp } from './sceneryStamp';
import { createCursorStore } from './cursorStore';
import { areaMode, extendLasso, isAreaDrag, selectArea, type AreaDrag } from './areaSelection';
import { useEditorAssets } from './useEditorAssets';
import { useEditorCore } from './useEditorCore';
import { useEditorSaving } from './useEditorSaving';
import { usePlaytest } from './usePlaytest';
import { useSelectionCommands } from './useSelectionCommands';
import { useTerrainCommands } from './useTerrainCommands';
import { useGroups } from './useGroups';
import { useBotPaths } from './useBotPaths';
import { useSmoothFloors } from './useSmoothFloors';
import { useDecoration } from './useDecoration';
import { isPartDrag, usePartRedraw, type PartDrag } from './usePartRedraw';
import { useReach } from './useReach';
import { canRuleOut } from './reachHints';
import { probableMode } from './choiceHistory';
import { useTunnelOverlay } from './useTunnelOverlay';
import { EditorSpatialIndex, mergeSelections, OBJECT_LIST, seenFirst } from './spatialIndex';
import { placeCollider, placeSpawn, placeWaypoint } from './placeObjects';
import { dragTexture, type TextureDrag } from './textureDrag';
import { dragTunnel, dropTunnel, isTunnelDrag, pressTunnel, type TunnelDrag } from './tunnelGestures';
import { colorAt, paintAt } from './vertexBrush';
import { pressVertices, splitEdgeAt } from './vertexTool';
import { cutAtAxis, groupImages, halfOfEvenShape, imagesOppositeOf } from '@shared/bothHalves';
import type { HalvesMirror, MirrorAxis, SymmetrySide } from '@shared/mirrorAxis';
import { groupById, groupFormedBy, objectsOfGroup, withoutHiddenGroups } from '@shared/objectGroups';
import { mirrorScenery, symmetrizeMap } from '@shared/symmetrizeMap';
import {
  DEFAULT_BRUSH_SETTINGS,
  DEFAULT_EDITOR_SNAP,
  DEFAULT_PLACEMENT_SETTINGS,
  EditorBrushSettings,
  EditorPlacementDefaults,
  EditorSelection,
  EditorSnapSettings,
  EditorToolId,
  LeftDockTab,
  RightDockTab,
  SelectionFilterMode,
  SmartGuideLine,
  SnapIndicator,
} from './types';

interface EditorPointer {
  worldX: number;
  worldY: number;
  clientX: number;
  clientY: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  zoom: number;
}

export interface ViewportEditorBridge {
  active: boolean;
  /** The view "Where a soldier can get to" */
  reachShown: boolean;
  onToggleReach: () => void;
  cursorStyle?: string;
  wantsNativeRuler: () => boolean;
  onPointerDown: (info: EditorPointer & { button: number }) => boolean;
  onPointerMove: (info: EditorPointer) => void;
  onPointerUp: (info: EditorPointer & { button: number }) => void;
  /** The window lost the focus while the button was held: the drag is dropped, as with Escape. */
  onPointerCancel: () => void;
  onDoubleClick: (info: { worldX: number; worldY: number; zoom: number }) => boolean;
  onWheel?: (info: { deltaY: number; altKey: boolean; shiftKey: boolean }) => boolean;
  onContextMenu: (info: Pick<EditorPointer, 'worldX' | 'worldY' | 'zoom' | 'clientX' | 'clientY'>) => boolean;
  /** The overlay while it stands behind the map */
  backdrop?: Backdrop | null;
  renderOverlay: (
    ctx: CanvasRenderingContext2D,
    vw: number,
    vh: number,
    bounds: { left: number; right: number; top: number; bottom: number }
  ) => void;
  onViewportStatus: (info: {
    cursorWorld: { x: number; y: number } | null;
    zoom: number;
    viewCenter: { x: number; y: number };
    focusBounds: (b: { left: number; right: number; top: number; bottom: number }) => void;
  }) => void;
}

type ActivePointerDrag =
  | PictureDrag
  | OverlayDrag
  | PartDrag
  | TunnelDrag
  | SelectionDrag
  | {
      // A scenery just stamped by this press: dragging draws its size (proportional, Shift = free stretch)
      kind: 'prop_stamp_size';
      txId: string;
      propIndex: number;
      baseMap: PmsMapData;
      anchorX: number;
      anchorY: number;
      startClientX: number;
      startClientY: number;
    }
  | AreaDrag
  | {
      kind: 'brush';
      txId: string;
    }
  | (TypeStroke & { kind: 'type_brush'; txId: string })
  | TextureDrag
  | PolygonDrag;

/** The list at the pointer after a click with the right button */
export interface EditorPointerMenu {
  clientX: number;
  clientY: number;
  /** The place on the map, on the grid when things snap to it */
  at: { x: number; y: number };
  /** For the selection, for the overlay that can be moved, or for the empty place */
  on: 'selection' | 'overlay' | 'ground';
}

/**
 * Settings of a tool, with their newest value at hand. A press on the map leaves the dock field first, and what was
 * typed there is saved during that very press, before the next render.
 */
function useToolSettings<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const latest = useRef(initial);
  const set = useCallback((next: SetStateAction<T>) => {
    latest.current = typeof next === 'function' ? (next as (now: T) => T)(latest.current) : next;
    setValue(latest.current);
  }, []);
  return [value, set, latest] as const;
}

export function useEditorController(params: {
  layers: RenderLayerVisibility;
  onChangeLayers: (next: RenderLayerVisibility) => void;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onSavedToLibrary?: (newMapId: string) => void;
  /** The map whose details are open, for the mode of the edited one */
  libraryMap?: { id: string; modeGroupId: string } | null;
}) {
  const { layers, onChangeLayers, onMetaUpdated, onSavedToLibrary, libraryMap } = params;

  const core = useEditorCore(layers, onChangeLayers);
  const {
    docRef, snapshot, setSnapshot, locks, setLocks, toasts, notify, dismissToast,
    unlocked, openLayers, refuseClosed, changeable, commitMutation, commitPanelEdit, updateSelection,
  } = core;
  const groups = useGroups(core);
  const [activeTool, setActiveToolState] = useState<EditorToolId>('select');
  const [snap, setSnap] = useState<EditorSnapSettings>(DEFAULT_EDITOR_SNAP);
  const [brush, setBrush, brushRef] = useToolSettings<EditorBrushSettings>(DEFAULT_BRUSH_SETTINGS);
  const [placement, setPlacement, placementRef] = useToolSettings<EditorPlacementDefaults>(DEFAULT_PLACEMENT_SETTINGS);
  const [leftTab, setLeftTab] = useState<LeftDockTab>('layers');
  const [rightTab, setRightTab] = useState<RightDockTab>('properties');
  const [selectionFilter, setSelectionFilter] = useState<SelectionFilterMode>('all');
  const priorFilter=useRef<SelectionFilterMode|undefined>(undefined);
  const selectSceneryFilter=()=>{
    priorFilter.current??=selectionFilter;
    setSelectionFilter('sceneries');
  };
  useEffect(()=>{
    if((!snapshot||leftTab!=='assistant')&&priorFilter.current!==undefined){
      if(selectionFilter==='sceneries')setSelectionFilter(priorFilter.current);
      priorFilter.current=undefined;
    }
  },[leftTab,!!snapshot,selectionFilter]);
  const [panelsHidden, setPanelsHidden] = useState(false);

  const [activePrefab, setActivePrefab] = useState<EditorPrefabItem | null>(null);

  // Ephemeral viewport / overlay state
  const [cursor] = useState(createCursorStore);
  const [zoom, setZoom] = useState(0.5);
  const focusBoundsRef = useRef<((b: { left: number; right: number; top: number; bottom: number }) => void) | null>(null);
  const [snapIndicator, setSnapIndicator] = useState<SnapIndicator | null>(null);
  const [smartGuides, setSmartGuides] = useState<SmartGuideLine[]>([]);
  // An empty list after an empty list is no change: a new one would paint the overlay again on every move
  const showGuides = useCallback(
    (next: SmartGuideLine[]) => setSmartGuides((now) => (now.length || next.length ? next : now)),
    []
  );
  const [marqueeBox, setMarqueeBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [lassoPoints, setLassoPoints] = useState<Array<{ x: number; y: number }> | null>(null);
  const toolKeys = useToolKeys();
  const [laserPoints, setLaserPoints] = useState<Array<{ x: number; y: number }> | null>(null);
  const [laserPreviewPoints, setLaserPreviewPoints] = useState<Array<{ x: number; y: number }> | null>(null);
  const isOpen = snapshot !== null;
  const tunnelWorkspace = useTunnelWorkspace(docRef,snapshot,setSnapshot,commitMutation,activeTool==='climb_tunnel');
  const {settings:tunnelSettings,setSettings:setTunnelSettings,method:tunnelMethod,setMethod:setTunnelMethod,
    path:tunnelPath,setPath:setTunnelPath,draft:tunnelDraft,open:openTunnel,project:activeTunnel,
    selectKnot,setSection,knotIndex,point:sectionPoint,modified:sectionModified,hasPreview:sectionHasPreview,
    comparing:comparingSections,cancel:cancelSection} = tunnelWorkspace;
  const laserPreviewAtRef = useRef(0);
  const [draftPoints, setDraftPoints] = useState<Array<{ x: number; y: number }>>([]);
  // The place matters here only while something is painted at the pointer: an open outline, a stamp or the brush circle
  const cursorShows = draftPoints.length > 0 || !!activePrefab || ['scenery', 'color_brush', 'light'].includes(activeTool);
  const cursorWorld = useSyncExternalStore(cursor.subscribe, () => (cursorShows ? cursor.get() : null));
  /** The axis that is being chosen in the symmetry window */
  const [axisPreview, setAxisPreview] = useState<MirrorAxis | null>(null);
  const setMirror = useCallback((mirror: HalvesMirror | null) => {
    const doc = docRef.current;
    if (doc) setSnapshot(doc.setMirror(mirror));
  }, []);
  const [pointerMenu, setPointerMenu] = useState<EditorPointerMenu | null>(null);
  const [validationFocus, setValidationFocus] = useState<{ x: number; y: number; radius?: number } | null>(null);

  // Modals
  const [newMapModalOpen, setNewMapModalOpen] = useState(false);
  const [symmetryModalOpen, setSymmetryModalOpen] = useState(false);
  const [imageTraceModalOpen, setImageTraceModalOpen] = useState(false);
  /** The picture of his own that is made ready to be an overlay, or to become polygons (`trace`) */
  const [drawing, setDrawing] = useState<{ picture: File | HTMLCanvasElement; name: string; trace?: boolean } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const spaceHeldRef = useRef(false);
  const activeDragRef = useRef<ActivePointerDrag | null>(null);
  useEffect(() => {
    if (activeTool !== 'poly_shape') return;
    if (activeDragRef.current?.kind === 'shape_drag') activeDragRef.current = null;
    setDraftPoints([]);
  }, [activeTool, placement.polyShapeMode]);
  const viewCenterRef = useRef<{ x: number; y: number } | null>(null);
  // Centre of the visible part of the map: where generated or pasted content goes when the cursor is not on it
  const getViewCenter = useCallback(() => viewCenterRef.current, []);
  const lastClickPickRef = useRef<{ x: number; y: number } | null>(null);

  /** Makes the other half the mirror image of one, as one step, and edits both from then on. */
  const matchHalves = useCallback((mirror: HalvesMirror, side: SymmetrySide, sceneryOnly: boolean): 'done' | 'refused' | 'no-terrain' => {
    const now = docRef.current?.getSnapshot().map;
    if (!now) return 'refused';
    const made = sceneryOnly ? mirrorScenery(now, mirror, side) : symmetrizeMap(now, { axis: mirror, side, swapTeams: mirror.swapTeams })?.map;
    if (!made) return 'no-terrain';
    const next = groupImages(now, made, imagesOppositeOf(made, mirror, side, sceneryOnly ? 'props' : undefined), mirror);
    if (!commitPanelEdit(sceneryOnly ? 'make_the_scenery_of_both_halves_the_same' : 'make_the_map_symmetric', next, emptySelection(), undefined, { alone: true })) return 'refused';
    setMirror(mirror);
    return 'done';
  }, [commitPanelEdit, setMirror]);
  const cutHalvesApart = useCallback((mirror: HalvesMirror) => {
    const now = docRef.current?.getSnapshot().map;
    if (now) commitPanelEdit('cut_polygons_at_the_axis', cutAtAxis(now, mirror), emptySelection(), undefined, { alone: true });
  }, [commitPanelEdit]);

  const focusWorldRect = useCallback(
    (b: { left: number; right: number; top: number; bottom: number }) => {
      focusBoundsRef.current?.(b);
    },
    []
  );

  const map = snapshot?.map ?? null;
  const decoration = useDecoration(core, leftTab === 'assistant');
  const { preview: withProposal, press: pressProposal, pieceUnder } = decoration;
  const part = usePartRedraw(core, focusWorldRect), { overlay: partOverlay, press: pressPart, drag: dragPart, release: releasePart, restore: restorePart } = part;
  const seenMap = part.shown ?? map;
  const shownMap = useMemo(() => seenMap && withProposal(withoutHiddenGroups(seenMap)), [seenMap, withProposal]);

  // Rebuild spatial index whenever map polygons or props change
  const caughtAxis = snap.snapToEdges ? snapshot?.mirror ?? null : null;
  const spatialIndex = useMemo(() => (map ? new EditorSpatialIndex(map, caughtAxis) : null), [map, caughtAxis]);
  const {
    playtest, setPlaytest, playtestTeam, setPlaytestTeam, playtestCarryingFlag, setPlaytestCarryingFlag, spawn: spawnPlaytestSoldier, hold, releaseKeys,
  } = usePlaytest(docRef, map, spatialIndex, activeTool === 'playtest');
  const mode = snapshot && probableMode(snapshot, snapshot.sourceMapId === libraryMap?.id ? libraryMap?.modeGroupId : undefined);
  // The checks say nothing about flags where the search cannot rule them out, so they need none there
  const reach = useReach(map, rightTab === 'validation' && !panelsHidden && !!snapshot && !!mode && canRuleOut(snapshot.map, mode));
  const botPaths = useBotPaths(core);
  const {
    assetCatalog, setAssetCatalog, assetsFailed, refreshAssetCatalog, texDims, solidTexture, sceneryPreviewDims, measureScenery, recentSceneries, rememberStamped,
    removeUnusedScenery, replaceSelectedScenery,
  } = useEditorAssets(core, placement.sceneryFilename, setPlacement);
  const floors = useSmoothFloors(core, map, rightTab === 'validation' && !panelsHidden && !!snapshot, solidTexture);
  const {
    handleDeleteSelection, handleDuplicateSelection, handleCopySelection, handlePasteClipboard, handleSelectAll,
    handlePropDrawOrder, handlePolygonDrawOrder, selectSimilar, invertCurrentSelection,
  } = useSelectionCommands(core, { activeTool, selectionFilter, spatialIndex, gridSize: snap.gridSize, cursor, getViewCenter });

  const selectionSummary = useMemo(
    () =>
      map && snapshot
        ? computeSelectionSummary(map, snapshot.selection)
        : { totalObjects: 0, vertexCount: 0, bounds: null },
    [map, snapshot]
  );

  const dropPictureRef = useRef(() => {});
  /** Everything drawn or placed on the canvas that is no part of the map. */
  const clearCanvas = useCallback(() => {
    setDraftPoints([]);
    setLaserPoints(null);
    setLaserPreviewPoints(null);
    setActivePrefab(null);
    dropPictureRef.current();
    setValidationFocus(null);
    setPointerMenu(null);
    setPlaytest(null);
    reach.reset();
    botPaths.stop();
    floors.stop();
    decoration.drop();
    part.drop();
  }, []);

  const setActiveTool = useCallback(
    (tool: EditorToolId) => {
      setActiveToolState(tool);
      reach.setPicking(false);
      if (tool==='climb_tunnel' || tool==='poly_shape') {
        setRightTab('properties');
        setPanelsHidden(false);
      }
      activeDragRef.current=null;
      setMarqueeBox(null);
      setLassoPoints(null);
      setDraftPoints([]);
      setLaserPoints(null);
      setLaserPreviewPoints(null);
      setActivePrefab(null);
      dropPictureRef.current();
      part.close();
      if (tool === 'playtest') {
        spawnPlaytestSoldier();
      } else {
        setPlaytest(null);
        releaseKeys();
      }
      // Auto-show matching layer when choosing a placement tool so placed items are immediately visible
      const needed: Array<EditorLayer | undefined> =
        tool === 'spawn' ? ['spawns', 'flags', 'bonuses']
        : tool === 'collider' ? ['colliders']
        : tool === 'waypoint' ? ['waypoints']
        : tool === 'scenery' ? [sceneryLayer(placementRef.current.sceneryLevel)]
        : tool === 'climb_tunnel' || tool.startsWith('poly_') ? ['polygons']
        : [];
      const shown = needed.reduce((now, layer) => (layer ? showLayer(now, layer) : now), layers);
      if (shown !== layers) onChangeLayers(shown);
    },
    [layers, onChangeLayers, spawnPlaytestSoldier]
  );

  const saving = useEditorSaving(core, { sectionModified, sectionHasPreview, cancelSection, setActiveTool, closed: clearCanvas, onMetaUpdated, onSavedToLibrary });

  const openMapInEditor = useCallback(
    (opts: {
      map: PmsMapData;
      sourceMapId?: string | null;
      openedMapId?: string | null;
      sourceBaseName?: string | null;
      initialBaseName?: string;
      mapAiMode?: EditorDocumentSnapshot['mapAiMode'];
      drawing?: string;
      draftId?: string;
      startDirty?: boolean;
      projectFile?: boolean;
    }) => {
      const doc = new EditorDocument(opts);
      docRef.current = doc;
      setAssetCatalog(null);
      openTunnel(opts.map);
      setActiveToolState(opts.map.editorTunnels?.length || hasTunnelDraft(opts.map) ? 'climb_tunnel' : 'select');
      if (opts.map.editorTunnels?.length || hasTunnelDraft(opts.map)) {
        setRightTab('properties');
        setPanelsHidden(false);
      }
      activeDragRef.current = null;
      // Recovered drafts are already on disk. Newly generated maps need a first autosave.
      saving.opened(opts.map, opts.startDirty ? opts.draftId : undefined);
      setSnapshot(doc.getSnapshot());
      clearCanvas();
      // Enable key tactical entity layers on entry so spawns, flags, colliders & waypoints are visible
      onChangeLayers({
        ...layers,
        showFlags: true,
        showSpawns: true,
        showBonuses: true,
        showColliders: true,
      });
      void refreshAssetCatalog();
    },
    [layers, onChangeLayers, refreshAssetCatalog, saving.opened, openTunnel, clearCanvas]
  );

  const undo = useCallback(() => {
    const doc = docRef.current;
    if (sectionHasPreview) { cancelSection(); return; }
    if (!doc || !doc.canUndo()) return;
    cancelSection();
    setSnapshot(doc.undo());
  }, [sectionHasPreview,cancelSection]);

  const redo = useCallback(() => {
    const doc = docRef.current;
    if (sectionHasPreview || !doc || !doc.canRedo()) return;
    cancelSection();
    setSnapshot(doc.redo());
  }, [sectionHasPreview,cancelSection]);

  const jumpToHistory = useCallback((depth: number) => {
    const doc = docRef.current;
    if (!doc) return;
    cancelSection();
    setSnapshot(doc.jumpToHistoryDepth(depth));
  }, [cancelSection]);

  const paint = useCallback(
    (x: number, y: number, transactionId: string) => {
      const doc = docRef.current;
      if (!doc || !spatialIndex) return;
      const mode = activeTool === 'light' ? 'light' : 'brush', st = doc.getSnapshot();
      const nextMap = paintAt(st.map, spatialIndex, st.selection, { x, y }, mode, brushRef.current, layers, locks);
      if (nextMap !== st.map) commitMutation(mode === 'light' ? 'light_the_corners' : 'paint_corner_colours', nextMap, undefined, transactionId, { near: { x, y } });
    },
    [activeTool, spatialIndex, layers, locks, commitMutation]
  );

  const paintType = useCallback(
    (stroke: TypeStroke, x: number, y: number, transactionId: string) => {
      const doc = docRef.current;
      if (!doc || !spatialIndex) return;
      const st = doc.getSnapshot();
      const nextMap = paintTypes(stroke, st.map, spatialIndex, st.selection, { x, y }, brushRef.current, layers, locks);
      if (nextMap !== st.map) commitMutation('paint_polygon_types', nextMap, undefined, transactionId, { near: { x, y } });
    },
    [spatialIndex, layers, locks, commitMutation]
  );

  // The types are painted as colours over the map, so they are shown while the brush gives them
  const givesTypes = activeTool === 'color_brush' && brush.paints === 'type';
  const layersRef = useRef(layers);
  layersRef.current = layers;
  useEffect(() => {
    if (!givesTypes || layersRef.current.showPolyTypes) return;
    onChangeLayers({ ...layersRef.current, showPolyTypes: true });
    return () => onChangeLayers({ ...layersRef.current, showPolyTypes: false });
  }, [givesTypes]);

  /** The objects under the pointer as they are drawn, topmost first; pictures that are empty there are marked. */
  const pickAt = useCallback(
    ({ worldX, worldY, zoom }: { worldX: number; worldY: number; zoom: number }, filter: SelectionFilterMode) => {
      if (!spatialIndex) return [];
      return spatialIndex.pickObjectsAtPoint(worldX, worldY, zoom, layers, locks, filter).map((hit) =>
        hit.kind === 'prop' && isSceneryEmptyAt(spatialIndex.map, hit.index, worldX, worldY, zoom, layers.preferClassicBmp) ? { ...hit, hollow: true } : hit);
    },
    [spatialIndex, layers, locks]
  );

  /** What a click or a frame takes for the objects it found: whole groups. The filter for one kind of object takes just the objects. */
  const filtered = selectionFilter !== 'all' && (activeTool === 'select' || activeTool === 'lasso');
  const grow = useCallback((found: EditorSelection) => (filtered ? found : groups.withGroups(found)), [filtered, groups]);

  /** False when the map did not take the mirrored version; a message says why. */
  const applyMirror = useCallback(
    (label: StepName, nextMap: PmsMapData, nextSelection: EditorSelection) => commitPanelEdit(label, nextMap, nextSelection, undefined, { alone: true }) !== undefined,
    [commitPanelEdit]
  );

  // Insert arbitrary CW polygons (from Image-to-Polygons Vectorizer or Procedural Island Generator)
  const insertGeneratedPolygons = useCallback(
    (shape: PmsPolygon[], label: StepName) => {
      const doc = docRef.current;
      if (!doc || shape.length === 0) return false;
      const st = doc.getSnapshot(), added = st.mirror ? halfOfEvenShape(shape, st.mirror) : shape;
      const startIdx = st.map.polygons.length;
      if (!openLayers(['polygons'])) return false;
      return commitMutation(
        label,
        withUpdatedBounds({ ...st.map, polygons: [...st.map.polygons, ...added] }),
        { ...emptySelection(), polygons: added.map((_, i) => startIdx + i) }
      ) !== undefined;
    },
    [openLayers, commitMutation]
  );

  const {
    resetSelectedPolygonsUvWorldAligned, flipSelectedPolygonsWinding, applyValidationFix, findSafeRepairs, repairEverythingSafe, applySurfaceCrust, applyReliefShading,
    handleSubdividePolygons, handleGenerateProceduralIsland,
  } = useTerrainCommands(core, { texDims, solidTexture, assetCatalog, placement, getViewCenter, insertGeneratedPolygons });

  const tracedPicture = usePlacedPicture({ placement, texture: texDims, zoom, getViewCenter, insert: insertGeneratedPolygons });
  const { picture, press: pressPicture, follow: followPicture, drag: dragPicture, restore: restorePicture, resize: resizePicture } = tracedPicture;
  dropPictureRef.current = tracedPicture.drop;
  /** Puts a picture over the map. The other tools rest until it is put in or dropped. */
  const showPicture = (source: PictureSource, mode: ImageTraceMode) => {
    if (!picture) {
      setActiveTool('select');
      updateSelection(emptySelection());
    }
    tracedPicture.show(source, mode);
  };
  const mapOverlay = useMapOverlay(core, { selecting: activeTool === 'select' && !activePrefab, zoom, getViewCenter });
  const { free: overlayFree, press: pressOverlay, drag: dragOverlay, caught } = mapOverlay;
  /** The lines of the overlay catch what the tools for polygons put down. */
  const catchCorners = activeTool.startsWith('poly_') ? caught : null;
  /** Keeps the picture as something to draw after, where it lies. */
  const pinPicture = () => {
    if (!picture) return;
    void mapOverlay.layPicture(picture.source.canvas, picture.source.name, picture);
    tracedPicture.drop();
  };

  const polygonGestures = useMemo(() => createPolygonGestures({
    get placement() { return placementRef.current; },
    texture: texDims,
    hasDocument: () => docRef.current !== null,
    insert: insertGeneratedPolygons,
    inform: message => notify('info', message),
    startDrag: drag => { activeDragRef.current = drag; },
    setDraft: setDraftPoints,
    setLaser: setLaserPoints,
    setLaserPreview: setLaserPreviewPoints,
    lastLaserPreview: laserPreviewAtRef,
    snapEndpoint: (pointer, anchor, visible) => {
      const end = spatialIndex?.snapPoint(pointer.worldX, pointer.worldY, pointer.zoom, snap, { anchorPoint: anchor, overlay: catchCorners });
      if (end && visible) {
        setSnapIndicator(end.indicator);
        showGuides(end.guides);
      }
      return end;
    },
  }), [texDims, insertGeneratedPolygons, notify, spatialIndex, snap, catchCorners]);
  const commitDraftShape = polygonGestures.finishOutline;

  /** Drops the drag that is running, as if the button had never been pressed. */
  const cancelDrag = useCallback(() => {
    const drag = activeDragRef.current;
    activeDragRef.current = null;
    if (!drag) return;
    lastClickPickRef.current = null;
    const doc = docRef.current;
    if (doc && 'txId' in drag) setSnapshot(doc.cancelTransaction(drag.txId));
    if (drag.kind === 'picture') restorePicture(drag);
    if (isPartDrag(drag)) restorePart(drag);
    if ('baseSelection' in drag) updateSelection(drag.baseSelection);
    if (drag.kind === 'shape_drag') setDraftPoints([]);
    setMarqueeBox(null);
    setLassoPoints(null);
    setLaserPoints(null);
    setLaserPreviewPoints(null);
    setSnapIndicator(null);
    showGuides([]);
  }, [updateSelection, showGuides, restorePicture, restorePart]);

  // Global keyboard shortcuts while editor is open. The handlers are rebuilt on every render (they read the
  // latest state) but registered only once per editor session through refs.
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  /** When objects were copied: `now` until another program can have copied something since then */
  const copiedRef = useRef<'now' | 'before'>(undefined);
  /** The picture of the clipboard he was shown last */
  const shownPictureRef = useRef<string>(undefined);
  const keyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const keyUpRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    if (!isOpen) return;
    const releaseHeldKeys = () => {
      spaceHeldRef.current = false;
      releaseKeys();
    };
    const onBlur = () => {
      releaseHeldKeys();
      if (copiedRef.current) copiedRef.current = 'before';
    };
    const onKeyDown = (e: KeyboardEvent) => keyDownRef.current(e);
    const onKeyUp = (e: KeyboardEvent) => keyUpRef.current(e);
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('paste', onPaste);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('blur', onBlur);
      releaseHeldKeys();
    };
  }, [isOpen]);

  /** An edit of the selection by a key, around its middle; what is locked or hidden drops out of it. */
  const editSelection = (
    label: StepName,
    transactionId: string,
    edit: (map: PmsMapData, chosen: EditorSelection, middle: { x: number; y: number }) => PmsMapData
  ) => {
    const st = docRef.current?.getSnapshot();
    const chosen = st && changeable(st.selection);
    const b = chosen && computeSelectionSummary(st.map, chosen).bounds;
    if (b) commitMutation(label, edit(st.map, chosen, { x: (b.left + b.right) * 0.5, y: (b.top + b.bottom) * 0.5 }), chosen, transactionId);
  };

  /** False leaves the key to the browser. */
  const runKey = (action: EditorKeyAction): boolean | void => {
    const weld = { weldSharedVertices: snap.weldSharedVertices };
    switch (action.do) {
      case 'ignore': return;
      case 'pan': spaceHeldRef.current = true; return;
      case 'palette': return setCommandPaletteOpen((v) => !v);
      case 'save': return saving.saveByKey(false);
      case 'save-as': return saving.saveByKey(true);
      case 'panels': return setPanelsHidden((v) => !v);
      case 'shortcuts': return setShortcutsOpen((v) => !v);
      case 'grid': return setSnap((prev) => ({ ...prev, snapToGrid: !prev.snapToGrid }));
      case 'overlay': return mapOverlay.setShown((v) => !v);
      case 'frame-map': return frameMap();
      case 'frame-selection': return frameSelection();
      case 'walk': return hold(action.part, true);
      case 'respawn': return spawnPlaytestSoldier();
      case 'leave-playtest': return setActiveTool('select');
      case 'cancel-drag': return cancelDrag();
      case 'cancel-tunnel': return activeTunnel ? tunnelWorkspace.cancel() : setTunnelPath([]);
      case 'undo': return undo();
      case 'redo': return redo();
      case 'duplicate': return handleDuplicateSelection();
      // Selected text on the page (e.g. a validation message) is copied normally
      case 'copy': {
        if (window.getSelection()?.toString()) return false;
        const copied = handleCopySelection();
        if (copied) copiedRef.current = 'now';
        return copied;
      }
      // The browser says next whether its clipboard holds a picture
      case 'paste': return false;
      case 'delete': return handleDeleteSelection();
      case 'select-all': return handleSelectAll();
      case 'select-similar': return selectSimilar();
      case 'invert': return invertCurrentSelection();
      case 'group': return groups.join();
      case 'ungroup': return groups.takeApart();
      case 'clear-selection': return docRef.current?.getSnapshot().openGroup != null ? groups.leave() : updateSelection(emptySelection());
      case 'order':
        return docRef.current?.getSnapshot().selection.props.length ? handlePropDrawOrder(action.direction) : handlePolygonDrawOrder(action.direction);
      case 'remove-point': return setDraftPoints((points) => points.slice(0, -1));
      case 'close-outline': return commitDraftShape(draftPoints);
      case 'drop-outline': return setDraftPoints([]);
      case 'drop-prefab': return setActivePrefab(null);
      case 'insert-picture': return void tracedPicture.putIn();
      case 'drop-picture': return tracedPicture.drop();
      case 'part-look': return part.look(action.at);
      case 'part-go': return part.go();
      case 'part-leave': return part.job.running ? part.job.stop() : part.close();
      case 'part-freehand': return part.setFreehand((on) => !on);
      case 'brush-radius': return setBrush((prev) => prev.paints === 'type'
        ? { ...prev, typeRadius: Math.max(2, Math.min(256, prev.typeRadius + action.by)) }
        : { ...prev, radius: Math.max(4, Math.min(600, prev.radius + action.by)) });
      case 'light-radius': return setBrush((prev) => ({ ...prev, lightRadius: Math.max(16, Math.min(1200, prev.lightRadius + action.by)) }));
      case 'scale-stamp': return setPlacement((prev) => scaleStamp(prev, action.factor));
      case 'turn-stamp': return setPlacement((prev) => turnStamp(prev, action.degrees));
      case 'scale':
        return editSelection('scale_selection', 'hotkey_scale', (m, chosen, c) => scaleSelection(m, chosen, action.factor, action.factor, c.x, c.y, weld));
      case 'turn':
        return editSelection('rotate_selection', 'hotkey_rotate', (m, chosen, c) =>
          rotateSelection(m, chosen, (action.degrees * Math.PI) / 180, c.x, c.y, weld));
      case 'nudge':
        return editSelection('nudge_selection', 'arrow_nudge', (m, chosen) =>
          translateSelection(m, chosen, action.dx, action.dy, { ...weld, texWidth: texDims.w, texHeight: texDims.h }));
      case 'tool': return setActiveTool(action.tool);
    }
  };

  keyDownRef.current = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && reach.picking && !isAnyModalOpen()) {
      reach.setPicking(false);
      e.preventDefault();
      return;
    }
    const selection = docRef.current?.getSnapshot().selection;
    const action = resolveEditorKey(
      { key: e.key, code: e.code, mod: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey, target: keyTarget(e.target) },
      {
        tool: activeTool,
        toolKeys,
        modal: isAnyModalOpen() || !!document.querySelector('[aria-modal="true"]'),
        drag: activeDragRef.current?.kind ?? null,
        outline: draftPoints.length,
        closable: activeTool === 'poly_shape' && placement.polyShapeMode === 'polygon' && draftPoints.length >= 3,
        prefab: !!activePrefab,
        picture: !!picture,
        part: part.open,
        selected: !!selection && !isSelectionEmpty(selection),
        gridSize: snap.gridSize,
      }
    );
    if (!action) return;
    // Space must not press the last clicked dock button again or scroll a panel
    if (e.code === 'Space' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (runKey(action) !== false) e.preventDefault();
  };

  /** Pictures that were chosen, pasted or dropped: the first one is made ready to lie over the map. */
  const openDrawing = (files: Iterable<File>) => {
    const picture = pictureAmong(files);
    if (picture) setDrawing({ picture, name: picture.name });
    return !!picture;
  };
  pasteRef.current = (e: ClipboardEvent) => {
    if (isAnyModalOpen() || keyTarget(e.target) === 'text' || part.open || activeDragRef.current) return;
    const files = e.clipboardData?.files ?? [], picture = pictureAmong(files), print = picture && `${picture.type} ${picture.size}`;
    // A picture he has seen here already is no newer than the objects
    const objectsFirst = copiedRef.current === 'now' || (copiedRef.current === 'before' && print === shownPictureRef.current);
    if (objectsFirst || !openDrawing(files)) handlePasteClipboard();
    else shownPictureRef.current = print;
    e.preventDefault();
  };

  keyUpRef.current = (e: KeyboardEvent) => {
    if (e.code === 'Space') spaceHeldRef.current = false;
    const part = walkPart(e);
    if (part) hold(part, false);
  };

  // Pointer Down handler invoked by MapViewport
  const handlePointerDown = useCallback(
    (info: EditorPointer & { button: number }): boolean => {
      // The document can be one render ahead of React state: a dock field may have saved its value on blur
      // during this very press, and a drag starting now must build on that value
      const snapshot = docRef.current?.getSnapshot() ?? null;
      const placement = placementRef.current;
      if (!isOpen || !snapshot || !spatialIndex) return false;
      // Middle mouse or Space+LeftDrag or Ruler tool uses MapViewport's native pan/ruler
      if (info.button === 1 || spaceHeldRef.current || activeTool === 'ruler') {
        return false;
      }
      if (info.button !== 0) return false;

      // A press on a proposal, and while one is drawn, moves the view
      if (part.open) {
        const held = pressPart(info.worldX, info.worldY, info.zoom);
        if (held) activeDragRef.current = held;
        return !!held;
      }

      // A press beside the picture moves the view
      if (picture) {
        const held = pressPicture(info.worldX, info.worldY, info.zoom);
        if (held) activeDragRef.current = held;
        return !!held;
      }

      if (activeTool === 'select' && !activePrefab && !reach.picking && pressProposal(info)) return true;

      if (overlayFree && !reach.picking) {
        const held = pressOverlay(info.worldX, info.worldY, info.zoom);
        if (held) {
          activeDragRef.current = held;
          return true;
        }
      }

      const anchor = draftPoints.length > 0 ? draftPoints[draftPoints.length - 1] : null;
      const snapped = spatialIndex.snapPoint(info.worldX, info.worldY, info.zoom, snap, {
        anchorPoint: anchor,
        overlay: catchCorners,
      });
      const sx = snapped.x;
      const sy = snapped.y;

      // The point asked for by the view "Where a soldier can get to"
      if (reach.picking) {
        reach.choosePoint({ x: info.worldX, y: info.worldY });
        return true;
      }

      // Playtest: a click puts the soldier there
      if (activeTool === 'playtest') {
        spawnPlaytestSoldier(info.worldX, info.worldY);
        return true;
      }

      // A prefab chosen in the Prefabs panel is put down, whatever the tool
      if (activePrefab) {
        if (!openLayers(layersOf(activePrefab.bundle))) return true;
        const { nextMap, nextSelection } = insertElementBundle(
          snapshot.map,
          activePrefab.bundle,
          activePrefab.bounds,
          sx,
          sy
        );
        commitMutation(['place_prefab_name', { name: activePrefab.name }], nextMap, nextSelection);
        return true;
      }

      // Tunnel and polygon tools
      if (activeTool==='climb_tunnel') {
        if (locks.polygons) { notify('info',t('unlock_polygons_to_draw_terrain')); return true; }
        activeDragRef.current = pressTunnel({ method: tunnelMethod, path: tunnelPath, project: activeTunnel, knotIndex, point: sectionPoint,
          modified: sectionModified, comparing: comparingSections, selectKnot }, info);
        return true;
      }
      if (polygonGestures.begin(activeTool, info, snapped, draftPoints, locks.polygons)) return true;

      // Colour brush and light; Alt takes the colour under the pointer
      if (givesTypes) {
        // Alt takes the type under the pointer
        if (info.altKey) {
          const [hit] = spatialIndex.pickObjectsAtPoint(info.worldX, info.worldY, info.zoom, layers, locks, 'polygons');
          if (hit) setBrush((prev) => ({ ...prev, polyType: snapshot.map.polygons[hit.index].polyType }));
          return true;
        }
        if (!openLayers(['polygons'])) return true;
        const stroke = { kind: 'type_brush' as const, txId: gestureId('types'), baseMap: snapshot.map, from: { x: info.worldX, y: info.worldY } };
        activeDragRef.current = stroke;
        paintType(stroke, info.worldX, info.worldY, stroke.txId);
        return true;
      }
      if (activeTool === 'color_brush' || activeTool === 'light') {
        if (info.altKey) {
          const color = colorAt(snapshot.map, spatialIndex, info, layers, locks);
          if (color) setBrush((prev) => ({ ...prev, color }));
          return true;
        }
        const txId = gestureId('brush');
        activeDragRef.current = { kind: 'brush', txId };
        paint(info.worldX, info.worldY, txId);
        return true;
      }

      // Texture
      if (activeTool === 'uv') {
        const hits = spatialIndex
          .pickObjectsAtPoint(info.worldX, info.worldY, info.zoom, layers, locks, 'polygons');
        let targetSel = snapshot.selection;
        if (hits.length > 0 && !snapshot.selection.polygons.includes(hits[0].index)) {
          targetSel = info.shiftKey
            ? mergeSelections(snapshot.selection, { ...emptySelection(), polygons: [hits[0].index] }, 'toggle')
            : { ...emptySelection(), polygons: [hits[0].index] };
          updateSelection(targetSel);
        }
        if (targetSel.polygons.length > 0 && unlocked(['polygons'])) {
          activeDragRef.current = {
            kind: 'uv_drag',
            txId: gestureId('uv'),
            baseMap: snapshot.map,
            selection: targetSel,
            startWorldX: info.worldX,
            startWorldY: info.worldY,
            altRotate: info.altKey,
            shiftScale: info.shiftKey && snapshot.selection.polygons.includes(hits[0]?.index ?? -1),
          };
        }
        return true;
      }

      const gizmo = transformGizmo(snapshot.map, snapshot.selection, selectionSummary.bounds, info.zoom);
      let handleAtPointer = hitTestTransformGizmo(info.worldX, info.worldY, info.zoom, gizmo);
      // The object list selects also what is locked or hidden: its handles only say so, and what is free under them comes first
      if (
        handleAtPointer && !info.ctrlKey && ['select', 'lasso', 'vertex', 'scenery'].includes(activeTool) &&
        openPart(snapshot.map, snapshot.selection, layers, locks) !== snapshot.selection
      ) {
        if (!spatialIndex.pickObjectsAtPoint(info.worldX, info.worldY, info.zoom, layers, locks).length) {
          refuseClosed(snapshot.selection);
          return true;
        }
        handleAtPointer = null;
      }
      const lastClick = lastClickPickRef.current;
      const objectPress = {
        shiftKey: info.shiftKey,
        altKey: info.altKey,
        repeated: !!lastClick && Math.hypot(info.clientX - lastClick.x, info.clientY - lastClick.y) <= 4,
        center: gizmo && handleAtPointer === 'move' ? { handles: gizmo.handles.length > 0 } : null,
      };
      const takeObject = (press: ObjectPress) => {
        if (press.selection !== snapshot.selection) updateSelection(press.selection);
        const held = press.drag ? changeable(press.selection) : null;
        if (held) activeDragRef.current = beginMove(snapshot.map, held, info, press.onClick);
        return true;
      };

      // Scenery: the handles of the selection first, then the scenery under the pointer (Alt takes over its picture, size
      // and tint), and on empty space, with Ctrl or "Stamp always" a new one
      if (activeTool === 'scenery') {
        if (info.ctrlKey || !handleAtPointer || handleAtPointer === 'move') {
          if (!info.ctrlKey) {
            const propHits = placement.sceneryStampAlways
              ? []
              : pickAt(info, 'sceneries');
            if (propHits.length > 0 && info.altKey) {
              const picked = snapshot.map.props[seenFirst(propHits)[0].index];
              if (picked) setPlacement((prev) => sampleStamp(prev, snapshot.map, picked));
              return true;
            }
            const press = pressObject(snapshot.map, propHits, snapshot.selection, objectPress, grow);
            if (press) return takeObject(press);
          }

          if (!placement.sceneryFilename) return true;
          const layer = sceneryLayer(placement.sceneryLevel);
          if (layer && !openLayers([layer])) return true;
          const put = (dims: { w: number; h: number }) => {
            const doc = docRef.current!;
            const stamped = putStamp(doc.getSnapshot().map, placement, dims, { x: sx, y: sy });
            const propIndex = stamped.props.length - 1;
            const txId = gestureId('prop_stamp');
            if (!commitMutation('place_scenery', stamped, { ...emptySelection(), props: [propIndex] }, txId)) return null;
            rememberStamped(placement.sceneryFilename);
            return { kind: 'prop_stamp_size' as const, txId, propIndex, baseMap: stamped, anchorX: sx, anchorY: sy, startClientX: info.clientX, startClientY: info.clientY };
          };
          if (sceneryPreviewDims.name === placement.sceneryFilename) {
            activeDragRef.current = put(sceneryPreviewDims);
          } else {
            // Chosen a moment ago: it is put down as soon as the size of its picture is known
            const doc = docRef.current;
            void measureScenery(placement.sceneryFilename).then((dims) => { if (docRef.current === doc) put(dims); });
          }
          return true;
        }
        // The handles are the same for all tools, see below
      }

      // Spawn points
      if (activeTool === 'spawn') {
        if (!openLayers([spawnLayer(placement.spawnTeam)])) return true;
        const spawns = [snapshot.map.spawnpoints.length];
        commitMutation('place_spawn_point', placeSpawn(snapshot.map, { x: sx, y: sy }, placement.spawnTeam), { ...emptySelection(), spawns });
        return true;
      }

      // Colliders
      if (activeTool === 'collider') {
        if (!openLayers(['colliders'])) return true;
        const index = snapshot.map.colliders.length;
        // Placing and the following size drag share one id, so they are one undo step
        const colliderTx = gestureId('col_create');
        const placed = placeCollider(snapshot.map, { x: sx, y: sy }, placement.colliderDiameter);
        if (commitMutation('place_collider', placed, { ...emptySelection(), colliders: [index] }, colliderTx)) {
          activeDragRef.current = beginColliderSize(placed, index, info, colliderTx);
        }
        return true;
      }

      // Bot waypoints: a click places or selects, Shift+click links from the selected one
      if (activeTool === 'waypoint') {
        const wpHits = spatialIndex
          .pickObjectsAtPoint(info.worldX, info.worldY, info.zoom, { ...layers, showWaypoints: true }, locks)
          .filter((h) => h.kind === 'waypoint');

        if (wpHits.length > 0) {
          const clickedWp = wpHits[0].index;
          if (info.shiftKey && snapshot.selection.waypoints.length === 1) {
            const fromWp = snapshot.selection.waypoints[0];
            if (fromWp !== clickedWp) {
              const nextMap = toggleWaypointConnection(snapshot.map, fromWp, clickedWp, info.altKey);
              commitMutation('connect_waypoints', nextMap, snapshot.selection);
              return true;
            }
          }
          return takeObject({ selection: { ...emptySelection(), waypoints: [clickedWp] }, drag: true });
        }

        if (!openLayers(['waypoints'])) return true;
        // Shift also connects the new one from the selected one
        const { waypoints } = snapshot.selection;
        const nextMap = placeWaypoint(snapshot.map, { x: sx, y: sy }, { pathNum: placement.waypointPathNum, action: placement.waypointAction },
          info.shiftKey && waypoints.length === 1 ? waypoints[0] : undefined);
        commitMutation('place_waypoint', nextMap, { ...emptySelection(), waypoints: [nextMap.waypoints.length - 1] });
        return true;
      }

      // Select, lasso and vertex tool: the handles come first, except that in vertex mode a vertex wins
      const vHits = activeTool === 'vertex'
        ? spatialIndex.pickVerticesAtPoint(info.worldX, info.worldY, info.zoom, layers, locks, snap.weldSharedVertices)
        : [];
      if (handleAtPointer && !vHits.length && selectionSummary.bounds && (handleAtPointer !== 'move' || activeTool !== 'select')) {
        activeDragRef.current = beginHandleDrag(handleAtPointer, snapshot.map, snapshot.selection, selectionSummary.bounds, info);
        return true;
      }

      // A double click on an edge splits it (handleDoubleClick)
      if (vHits.length > 0) return takeObject(pressVertices(vHits, snapshot.selection, info));

      // Objects; another click at the same spot takes the next one below
      if (activeTool === 'select') {
        const press = pressObject(snapshot.map, pickAt(info, selectionFilter), snapshot.selection, objectPress, grow);
        if (press) return takeObject(press);
      }

      // A drag from empty space: a frame, or a freehand line with the lasso
      const area = { mode: areaMode(info), baseSelection: cloneSelection(snapshot.selection) };
      if (area.mode === 'replace' && !isSelectionEmpty(snapshot.selection)) updateSelection(emptySelection());
      const { worldX: x, worldY: y } = info;
      if (activeTool === 'lasso') {
        activeDragRef.current = { ...area, kind: 'lasso', points: [{ x, y }] };
        setLassoPoints([{ x, y }]);
      } else {
        activeDragRef.current = { ...area, kind: 'marquee', startX: x, startY: y };
        setMarqueeBox({ x1: x, y1: y, x2: x, y2: y });
      }
      return true;
    },
    [
      reach.picking,
      picture,
      pressPicture,
      part.open,
      pressPart,
      pressProposal,
      overlayFree,
      pressOverlay,
      catchCorners,
      isOpen,
      snapshot,
      spatialIndex,
      activeTool,
      selectionFilter,
      snap,
      draftPoints,
      activePrefab,
      sceneryPreviewDims,
      measureScenery,
      layers,
      locks,
      unlocked,
      openLayers,
      changeable,
      refuseClosed,
      grow,
      selectionSummary,
      commitMutation,
      polygonGestures,
      tunnelMethod, tunnelPath, activeTunnel, sectionPoint, sectionModified, comparingSections, knotIndex, selectKnot,
      notify,
      paint,
      paintType,
      givesTypes,
      pickAt,
      updateSelection,
      spawnPlaytestSoldier,
    ]
  );

  // Pointer Move handler invoked by MapViewport
  const handlePointerMove = useCallback(
    (info: EditorPointer) => {
      if (!isOpen || !snapshot || !spatialIndex) return;

      const drag = activeDragRef.current;
      if (drag?.kind === 'picture') {
        dragPicture(drag, info.worldX, info.worldY, info.shiftKey);
        return;
      }
      if (drag?.kind === 'overlay') {
        dragOverlay(drag, info.worldX, info.worldY, info.shiftKey);
        return;
      }
      if (isPartDrag(drag)) {
        dragPart(drag, info.worldX, info.worldY, info.zoom, info.shiftKey);
        return;
      }
      if (!drag && part.open) {
        cursor.set({ x: info.worldX, y: info.worldY });
        return;
      }
      if (!drag && picture) {
        followPicture(info.worldX, info.worldY);
        cursor.set({ x: info.worldX, y: info.worldY });
        return;
      }
      if (!drag) {
        // Pictures no longer in memory are read before the click asks whether they are empty there
        if (activeTool === 'select' || activeTool === 'scenery') pickAt(info, 'sceneries');
        const anchor = draftPoints.length > 0 ? draftPoints[draftPoints.length - 1] : null;
        const needsSnap =
          activeTool === 'poly_tri' ||
          activeTool === 'poly_strip' ||
          activeTool === 'poly_fan' ||
          activeTool === 'poly_shape' ||
          activeTool === 'vertex' ||
          activeTool === 'scenery' ||
          activeTool === 'spawn' ||
          activeTool === 'collider' ||
          activeTool === 'waypoint';

        if (needsSnap) {
          const snapped = spatialIndex.snapPoint(info.worldX, info.worldY, info.zoom, snap, {
            anchorPoint: anchor,
            overlay: catchCorners,
          });
          cursor.set({ x: snapped.x, y: snapped.y });
          setSnapIndicator(snapped.indicator);
          showGuides(snapped.guides);
        } else {
          cursor.set({ x: info.worldX, y: info.worldY });
          setSnapIndicator(null);
          showGuides([]);
        }
        return;
      }

      if (isSelectionDrag(drag)) {
        const step = dragSelection(drag, info, { spatialIndex, snap, texture: texDims, overlay: caught });
        if (!step) return;
        setSnapIndicator(step.indicator);
        showGuides(step.guides);
        commitMutation(step.label, step.map, drag.selection, drag.txId, { near: { x: drag.startWorldX, y: drag.startWorldY }, fromStart: true });
        return;
      }

      if (drag.kind === 'prop_stamp_size') {
        const base = drag.baseMap.props[drag.propIndex];
        if (!base) return;
        // A click (or a tiny jitter) keeps the stamp at its preset size, centred on the click
        if (Math.hypot(info.clientX - drag.startClientX, info.clientY - drag.startClientY) < 5) {
          commitMutation('place_scenery', drag.baseMap, { ...emptySelection(), props: [drag.propIndex] }, drag.txId, { fromStart: true });
          return;
        }
        const nextProps = [...drag.baseMap.props];
        nextProps[drag.propIndex] = drawStampSize(base, { x: drag.anchorX, y: drag.anchorY }, { x: info.worldX, y: info.worldY }, info.shiftKey);
        commitMutation(
          'place_scenery',
          { ...drag.baseMap, props: nextProps },
          { ...emptySelection(), props: [drag.propIndex] },
          drag.txId,
          { fromStart: true }
        );
        return;
      }

      if (isAreaDrag(drag)) {
        const to = { x: info.worldX, y: info.worldY };
        if (drag.kind === 'lasso') {
          const step = extendLasso(drag, to, info.zoom, performance.now());
          if (step) setLassoPoints([...drag.points]);
          if (!step || !step.select) return;
        } else setMarqueeBox({ x1: drag.startX, y1: drag.startY, x2: to.x, y2: to.y });
        updateSelection(selectArea(drag, to, spatialIndex, activeTool, layers, locks, selectionFilter, grow));
        return;
      }

      if (isTunnelDrag(drag)) {
        const line = dragTunnel(drag, info);
        if (line) setLaserPoints(line);
        return;
      }

      if (isPolygonDrag(drag)) {
        polygonGestures.move(drag, info);
        return;
      }

      if (drag.kind === 'brush') {
        cursor.set({ x: info.worldX, y: info.worldY });
        paint(info.worldX, info.worldY, drag.txId);
        return;
      }

      if (drag.kind === 'type_brush') {
        cursor.set({ x: info.worldX, y: info.worldY });
        paintType(drag, info.worldX, info.worldY, drag.txId);
        return;
      }

      if (drag.kind === 'uv_drag') {
        commitMutation('move_the_texture', dragTexture(drag, { x: info.worldX, y: info.worldY }, texDims), drag.selection, drag.txId,
          { near: { x: drag.startWorldX, y: drag.startWorldY }, fromStart: true });
        return;
      }

    },
    [
      isOpen,
      snapshot,
      spatialIndex,
      activeTool,
      selectionFilter,
      draftPoints,
      snap,
      texDims,
      layers,
      locks,
      grow,
      commitMutation,
      updateSelection,
      paint,
      paintType,
      pickAt,
      polygonGestures,
      picture,
      followPicture,
      dragPicture,
      dragOverlay,
      caught,
      catchCorners,
      part.open,
      dragPart,
    ]
  );

  const handlePointerUp = useCallback((info: EditorPointer) => {
    const drag = activeDragRef.current;
    activeDragRef.current = null;
    if (drag?.kind === 'move') {
      const clicked = !drag.moved;
      lastClickPickRef.current = clicked ? { x: info.clientX, y: info.clientY } : null;
      if (clicked && drag.onClick) updateSelection(drag.onClick);
    }
    if (drag?.kind === 'lasso' && drag.points.length >= 3 && spatialIndex) {
      updateSelection(selectArea(drag, { x: info.worldX, y: info.worldY }, spatialIndex, activeTool, layers, locks, selectionFilter, grow));
    }
    if (isPartDrag(drag)) releasePart(drag, info.worldX, info.worldY, info.zoom);
    if (isPolygonDrag(drag)) {
      polygonGestures.end(drag, info, locks.polygons);
    } else if (isTunnelDrag(drag)) {
      setLaserPoints(null);
      dropTunnel(drag, info, locks.polygons, { setSection, setPath: setTunnelPath });
    }
    setMarqueeBox(null);
    setLassoPoints(null);
    setSnapIndicator(null);
    showGuides([]);
  }, [polygonGestures, spatialIndex, layers, locks, grow, activeTool, selectionFilter, updateSelection, setSection, setTunnelPath, releasePart]);

  const handleDoubleClick = useCallback(
    (info: { worldX: number; worldY: number; zoom: number }): boolean => {
      if (!isOpen || !snapshot || !spatialIndex) return false;
      if (activeTool === 'poly_shape' && placement.polyShapeMode === 'polygon' && draftPoints.length >= 3) {
        commitDraftShape(draftPoints);
        return true;
      }
      // Vertex tool: a double click on an edge splits its triangle and the welded neighbours
      if (activeTool === 'vertex') {
        const edgeHit = spatialIndex.pickNearestPolygonEdge(info.worldX, info.worldY, info.zoom);
        if (edgeHit) {
          if (!changeable({ ...emptySelection(), polygons: [edgeHit.polyIndex] })) return true;
          const split = splitEdgeAt(snapshot.map, edgeHit, snap.weldSharedVertices);
          commitMutation('split_polygon_edge', split.map, split.selection);
          return true;
        }
      }
      if ((activeTool === 'select' || activeTool === 'scenery') && !activePrefab && !picture && !part.open && !(activeTool === 'select' && pieceUnder(info))) {
        const [hit] = seenFirst(pickAt(info, activeTool === 'select' ? selectionFilter : 'sceneries'));
        const group = hit && snapshot.map[OBJECT_LIST[hit.kind]][hit.index].group;
        if (group !== undefined && group !== snapshot.openGroup) {
          groups.enter(group, selectionOf(hit));
          return true;
        }
      }
      return false;
    },
    [isOpen, snapshot, spatialIndex, activeTool, placement.polyShapeMode, draftPoints, snap.weldSharedVertices, commitDraftShape, commitMutation, changeable,
      activePrefab, picture, part.open, pieceUnder, pickAt, selectionFilter, groups.enter]
  );

  const handleWheel = useCallback(
    (info: { deltaY: number; altKey: boolean; shiftKey: boolean }): boolean => {
      if (!isOpen || !info.altKey || info.deltaY === 0) return false;
      // A drag rebuilds the map from the copy taken when it started: this would vanish with the next movement
      if (activeDragRef.current) return true;
      const up = info.deltaY < 0;
      if (picture) {
        resizePicture(up ? 1.05 : 1 / 1.05);
        return true;
      }
      const st = docRef.current?.getSnapshot();
      if (st && groupFormedBy(st.map, st.selection)) {
        const chosen = changeable(st.selection), b = chosen && computeSelectionSummary(st.map, chosen).bounds;
        if (!b) return true;
        const x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2, factor = up ? 1.05 : 1 / 1.05;
        commitMutation(
          info.shiftKey ? 'rotate_selection' : 'scale_selection',
          info.shiftKey ? rotateSelection(st.map, chosen, (up ? -5 : 5) * Math.PI / 180, x, y) : scaleSelection(st.map, chosen, factor, factor, x, y),
          chosen,
          info.shiftKey ? 'wheel_rotate' : 'wheel_scale'
        );
        return true;
      }
      if (st?.selection.props.length) {
        const chosen = changeable({ ...emptySelection(), props: st.selection.props });
        if (!chosen) return true;
        const factor = up ? 1.05 : 1 / 1.05;
        commitMutation(
          info.shiftKey ? 'rotate_sceneries' : 'scale_sceneries',
          info.shiftKey ? rotatePropsInPlace(st.map, chosen.props, up ? -5 : 5) : scaleProps(st.map, chosen.props, factor, factor),
          { ...st.selection, props: chosen.props },
          info.shiftKey ? 'wheel_rotate' : 'wheel_scale'
        );
        return true;
      }
      if (activeTool !== 'scenery') return false;
      // Nothing selected: resize / turn the stamp that follows the cursor
      setPlacement((prev) => (info.shiftKey ? turnStamp(prev, up ? -5 : 5) : scaleStamp(prev, up ? 1.05 : 1 / 1.05)));
      return true;
    },
    [isOpen, activeTool, changeable, commitMutation, picture, resizePicture]
  );

  const handleContextMenu: ViewportEditorBridge['onContextMenu'] = useCallback((info) => {
    const doc = docRef.current;
    if (!isOpen || !doc || !spatialIndex) return false;
    if (activeDragRef.current?.kind === 'shape_drag') {
      activeDragRef.current = null;
      setDraftPoints([]);
      return true;
    }
    if (draftPoints.length > 0) {
      if (activeTool === 'poly_shape' && draftPoints.length >= 3) {
        commitDraftShape(draftPoints);
      } else {
        setDraftPoints([]);
      }
      return true;
    }
    if (activePrefab) {
      setActivePrefab(null);
      return true;
    }
    // A drag rebuilds the map from the copy taken when it started, and the soldier is only watched
    if (activeDragRef.current || activeTool === 'playtest' || picture || part.open) return true;
    if (overlayFree && pressOverlay(info.worldX, info.worldY, info.zoom)) {
      setPointerMenu({ clientX: info.clientX, clientY: info.clientY, at: { x: info.worldX, y: info.worldY }, on: 'overlay' });
      return true;
    }
    const st = doc.getSnapshot();
    const press = pressObject(st.map, pickAt(info, activeTool === 'select' ? selectionFilter : 'all'), st.selection,
      { shiftKey: false, altKey: false, repeated: false, center: null }, grow);
    if (press && press.selection !== st.selection) updateSelection(press.selection);
    const { x, y } = spatialIndex.snapPoint(info.worldX, info.worldY, info.zoom, snap);
    setPointerMenu({ clientX: info.clientX, clientY: info.clientY, at: { x, y }, on: press ? 'selection' : 'ground' });
    return true;
  }, [isOpen, activeTool, draftPoints, activePrefab, picture, part.open, commitDraftShape, spatialIndex, pickAt, selectionFilter, snap, updateSelection, grow, overlayFree, pressOverlay]);

  /** What the list at the pointer puts on the map */
  const placeAt = (at: { x: number; y: number }, what: { spawn: number } | 'collider') => {
    const doc = docRef.current;
    if (!doc) return;
    const { map: now } = doc.getSnapshot();
    if (what === 'collider') {
      if (openLayers(['colliders'])) commitMutation('place_collider', placeCollider(now, at, placement.colliderDiameter), { ...emptySelection(), colliders: [now.colliders.length] });
    } else if (openLayers([spawnLayer(what.spawn)])) {
      commitMutation('place_spawn_point', placeSpawn(now, at, what.spawn), { ...emptySelection(), spawns: [now.spawnpoints.length] });
    }
  };

  const ghosts = useMemo(() => stampGhosts(cursorWorld, activePrefab, activeTool, placement, sceneryPreviewDims),
    [cursorWorld, activePrefab, activeTool, placement, sceneryPreviewDims]);
  const laserPreview = useMemo(() => laserPreviewPoints ? laserStroke(laserPreviewPoints, placement, texDims) : [],
    [laserPreviewPoints, placement, texDims]);
  const openGroup = useMemo(() => {
    const group = snapshot && groupById(snapshot.map, snapshot.openGroup);
    const bounds = group && computeSelectionExactBounds(snapshot.map, { ...emptySelection(), ...objectsOfGroup(snapshot.map, group.id) });
    return bounds ? { name: group.name, bounds } : null;
  }, [snapshot?.map, snapshot?.openGroup]);
  const tunnelOverlay = useTunnelOverlay(activeTool === 'climb_tunnel', snapshot?.map, tunnelWorkspace, laserPoints);

  const renderOverlayCallback = useCallback<ViewportEditorBridge['renderOverlay']>(
    (ctx, vw, vh, bounds) => {
      if (!snapshot) return;
      renderEditorOverlay(ctx, vw, vh, snapshot.map, bounds, {
        activeTool,
        selection: snapshot.selection,
        selectionSummary,
        gridSize: snap.gridSize,
        showEditorGrid: snap.snapToGrid || layers.showGrid,
        cursorWorld,
        snapIndicator,
        smartGuides,
        marqueeBox,
        lassoPoints,
        laserPoints,
        laserPreview,
        closeLaser: placement.strokeMode === 'outline',
        ...tunnelOverlay?.(bounds),
        draftPoints,
        closedDraft: activeTool === 'poly_shape' && placement.polyShapeMode !== 'polygon',
        brushRadius: givesTypes ? brush.typeRadius : activeTool === 'color_brush' ? brush.radius : activeTool === 'light' ? brush.lightRadius : null,
        axis: axisPreview ?? snapshot.mirror,
        bothHalves: !!snapshot.mirror,
        openGroup,
        validationFocus,
        ...ghosts,
        overlay: mapOverlay.painted,
        picture: tracedPicture.overlay,
        playtest,
        reach: reach.overlay,
        decoration: decoration.outlines,
        part: partOverlay,
      });
    },
    [
      snapshot, activeTool, selectionSummary, snap.gridSize, snap.snapToGrid, layers.showGrid, cursorWorld, snapIndicator, smartGuides, marqueeBox,
      lassoPoints, laserPoints, laserPreview, placement.strokeMode, tunnelOverlay, draftPoints, placement.polyShapeMode, givesTypes, brush.typeRadius, brush.radius, brush.lightRadius,
      axisPreview, openGroup, validationFocus, ghosts, mapOverlay.painted, tracedPicture.overlay, playtest, reach.overlay, decoration.outlines, partOverlay,
    ]
  );

  const onViewportStatus = useCallback(
    (info: {
      cursorWorld: { x: number; y: number } | null;
      zoom: number;
      viewCenter: { x: number; y: number };
      focusBounds: (b: { left: number; right: number; top: number; bottom: number }) => void;
    }) => {
      setZoom(info.zoom);
      viewCenterRef.current = info.viewCenter;
      focusBoundsRef.current = info.focusBounds;
      if (!activeDragRef.current && info.cursorWorld === null) {
        cursor.set(null);
      }
    },
    []
  );

  // Shift+F: zoom to the selection; Home: the whole map
  const frameSelection = useCallback(() => {
    const st = docRef.current?.getSnapshot();
    if (!st) return;
    const b = computeSelectionSummary(st.map, st.selection).bounds;
    if (b) focusBoundsRef.current?.(b);
  }, []);
  const frameMap = useCallback(() => {
    const st = docRef.current?.getSnapshot();
    if (st) focusBoundsRef.current?.(withOverlay(st.map.fullBounds, st.map));
  }, []);

  const viewportBridge: ViewportEditorBridge = useMemo(
    () => ({
      active: isOpen,
      cursorStyle:
        part.open ? (part.framing ? 'crosshair' : 'default') : picture ? 'move' : !reach.picking && (activeTool === 'select' || activeTool === 'lasso')
          ? 'default'
          : 'crosshair',
      wantsNativeRuler: () => activeTool === 'ruler' && !spaceHeldRef.current,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: cancelDrag,
      onDoubleClick: handleDoubleClick,
      onWheel: handleWheel,
      onContextMenu: handleContextMenu,
      backdrop: mapOverlay.backdrop,
      renderOverlay: renderOverlayCallback,
      onViewportStatus,
      reachShown: reach.shown,
      onToggleReach: reach.toggle,
    }),
    [
      isOpen,
      activeTool,
      !picture,
      part.open,
      part.framing,
      handlePointerDown,
      handlePointerMove,
      handlePointerUp,
      cancelDrag,
      handleDoubleClick,
      handleWheel,
      handleContextMenu,
      mapOverlay.backdrop,
      renderOverlayCallback,
      onViewportStatus,
      reach.shown,
      reach.picking,
      reach.toggle,
    ]
  );

  return {
    isOpen,
    snapshot,
    isDirty: Boolean(docRef.current?.isDirty()) || sectionModified,
    canUndo: sectionHasPreview || Boolean(docRef.current?.canUndo()),
    canRedo: !sectionHasPreview && Boolean(docRef.current?.canRedo()),
    activeTool,
    setActiveTool,
    selectionFilter,
    setSelectionFilter,
    selectSceneryFilter,
    panelsHidden,
    setPanelsHidden,
    locks,
    setLocks,
    snap,
    setSnap,
    brush,
    setBrush,
    placement,
    setPlacement,
    leftTab,
    setLeftTab,
    rightTab,
    setRightTab,
    assetCatalog,
    assetsFailed,
    refreshAssetCatalog,
    activePrefab,
    setActivePrefab,
    sceneryPreviewDims,
    texDims,
    solidTexture,
    cursor,
    zoom,
    selectionSummary,
    setAxisPreview,
    matchHalves,
    cutHalvesApart,
    setMirror,
    setValidationFocus,
    pointerMenu,
    closePointerMenu: () => setPointerMenu(null),
    placeAt,
    pasteAt: handlePasteClipboard,
    mapOverlay,
    /** Unlocking it takes the tool whose clicks move it. */
    changeOverlay: (...[patch, transactionId]: Parameters<typeof mapOverlay.set>) => {
      if (patch.locked === false) {
        setActiveTool('select');
        mapOverlay.setShown(true);
      }
      mapOverlay.set(patch, transactionId);
    },
    drawing,
    setDrawing,
    openDrawing,
    useDrawing: (made: HTMLCanvasElement) => {
      if (!drawing) return;
      const cleaned = drawing.trace && pictureSource(made, made.width, made.height, drawing.name);
      if (cleaned) {
        showPicture(cleaned, 'alpha');
        // Its ground is clear, so a thin line counts also where the small copy that is traced shows it only faintly
        return tracedPicture.change({ threshold: 40 });
      }
      setActiveTool('select');
      void mapOverlay.layPicture(made, drawing.name);
    },
    playtest,
    playtestTeam,
    setPlaytestTeam,
    playtestCarryingFlag,
    setPlaytestCarryingFlag,
    spawnPlaytestSoldier,
    saveWindow: saving.saveWindow,
    setSaveWindow: saving.setSaveWindow,
    closeSaveWindow: saving.closeSaveWindow,
    newMapModalOpen,
    setNewMapModalOpen,
    tunnelSettings, setTunnelSettings, tunnelMethod, setTunnelMethod, tunnelPath, setTunnelPath, tunnelDraft,
    useTunnelExample: () => {
      const path=sketchExample(getViewCenter() ?? {x:0,y:0},tunnelSettings.clearance);
      setTunnelPath(path);
      const x=path.map(p=>p.x), y=path.map(p=>p.y), pad=tunnelSettings.clearance;
      focusWorldRect({left:Math.min(...x)-pad,right:Math.max(...x)+pad,top:Math.min(...y)-pad,bottom:Math.max(...y)+pad});
    },
    applyTunnel: (markers:boolean) => {
      const current=docRef.current?.getSnapshot().map;
      if (!current || !tunnelDraft?.validation.ok || !tunnelWorkspace.draftReady) return;
      if (locks.polygons || (markers && (locks.spawns || locks.flags))) {
        notify('info',t('unlock_the_affected_layers_before'));
        return;
      }
      const auto=tunnelMethod==='auto';
      const draft=auto ? moveDraft(tunnelDraft,draftOffset(tunnelDraft,getViewCenter() ?? {x:0,y:0})) : tunnelDraft;
      const next=appendTunnel(current,draft,tunnelSettings,markers);
      if (!next) { notify('error',t('with_this_tunnel_the_map_would_be_over')); return; }
      const previous = current.editorTunnels ?? [];
      const recipe = createTunnelProject(draft,tunnelSettings,auto ? undefined : tunnelPath);
      if (!commitMutation('insert_climb_tunnel',
        {...next, editorSketch:undefined, editorTunnels:[...previous,recipe]},emptySelection(),undefined,{alone:true})) return;
      tunnelWorkspace.inserted(previous.length,tunnelSettings);
      if (auto) {
        const xs=draft.stations.flatMap(({left,right})=>[left.x,right.x]), ys=draft.stations.flatMap(({left,right})=>[left.y,right.y]);
        focusWorldRect({left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys)});
      }
      notify('success',t('tunnel_applied_ctrl_z_restores'));
    },
    finishTunnel: () => {
      if (tunnelWorkspace.finish()) notify('success',t('the_tunnel_is_now_made_of_ordinary'));
    },
    symmetryModalOpen,
    setSymmetryModalOpen,
    tracedPicture: { ...tracedPicture, show: showPicture, pin: pinPicture },
    imageTraceModalOpen,
    setImageTraceModalOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
    frameSelection,
    frameMap,
    selectSimilar,
    invertSelection: invertCurrentSelection,
    handlePolygonDrawOrder,
    openMapInEditor,
    saveProject: saving.saveProject,
    hasProjectFile: saving.hasProjectFile,
    /** Saves the way Ctrl+S does. */
    saveOpenMap: () => saving.saveByKey(false),
    keepDraft: saving.keepDraft,
    saveAndLeave: saving.saveAndLeave,
    tunnelWorkspace,
    closeEditor: saving.closeEditor,
    commitMutation: commitPanelEdit,
    updateSelection,
    undo,
    redo,
    jumpToHistory,
    handleDeleteSelection,
    handleDuplicateSelection,
    handleSelectAll,
    handlePropDrawOrder,
    resetSelectedPolygonsUvWorldAligned,
    flipSelectedPolygonsWinding,
    applyValidationFix,
    findSafeRepairs,
    repairEverythingSafe,
    removeUnusedScenery,
    replaceSelectedScenery,
    insertGeneratedPolygons,
    applyMirror,
    applySurfaceCrust,
    applyReliefShading,
    handleSubdividePolygons,
    handleGenerateProceduralIsland,
    // Colour pickers and sliders pass a transaction id: one drag of the picker is one undo step
    updateHeader: (patch: Parameters<typeof updateMapHeader>[1], transactionId?: string) => {
      if (!snapshot) return;
      commitMutation('update_map_settings', updateMapHeader(snapshot.map, patch), undefined, transactionId);
    },
    saveMapToDisk: saving.saveMapToDisk,
    quickSave: saving.quickSave,
    hasSaveTarget: saving.hasSaveTarget,
    openVersion: saving.openVersion,
    putBack: saving.putBack,
    versionsQuery: saving.versionsQuery,
    saves: saving.saves,
    lastAutosaveAt: saving.lastAutosaveAt,
    autosaveFailed: saving.autosaveFailed,
    toasts,
    dismissToast,
    recentSceneries,
    notify,
    focusWorldRect,
    viewportBridge,
    reach,
    botPaths,
    floors,
    decoration,
    part,
    /** Opens "Draw a part again" over the map. The other tools rest until it is closed. */
    drawPartAgain: () => {
      if (part.open) return;
      setActiveTool('select');
      updateSelection(emptySelection());
      decoration.close();
      part.begin();
    },
    /** Opens "Decorate the map" in the left panel, with the tool whose clicks take pieces of a proposal out. */
    decorate: () => {
      setActiveTool('select');
      setPanelsHidden(false);
      setLeftTab('assistant');
      decoration.begin();
    },
    groups,
    /** The map as the view draws it: without hidden groups */
    shownMap,
  };
}
