import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BuildingPreview } from './BuildingPreview';
import {
  EditorAssetCatalogResponse,
  EditorAssetItem,
  EditorPrefabItem,
  SceneryContent,
} from '@shared/apiTypes';
import { groupFormedBy, objectsOfGroup } from '@shared/objectGroups';
import { computePropAabb, PmsBounds } from '@shared/pmsParser';
import { POLY_TYPES, SPAWN_TYPES } from '@shared/soldatConstants';
import {
  Boxes,
  ChevronDown,
  ChevronRight,
  Sparkles,
  Eye,
  EyeOff,
  FolderKanban,
  Image as ImageIcon,
  Images,
  Layers,
  ListTree,
  LocateFixed,
  MousePointerClick,
  Lock,
  Plus,
  RefreshCw,
  Replace,
  Search,
  Trash2,
  Unlock,
} from 'lucide-react';
import { polyTypeName, searchWords, spawnTypeName, t, tp } from '../../i18n';
import { RenderLayerVisibility } from '../../renderer/types';
import {
  computeSelectionSummary,
  countSelectedObjects,
  emptySelection,
  extractSelectionBundle,
  type EditorDocumentSnapshot,
} from '../EditorDocument';
import { useEditorLesson } from '../useEditorLesson';
import { SceneryIndex } from '../scenerySearch';
import { useSceneryContents } from '../useSceneryContents';
import { nextSceneryReview } from '../choiceHistory';
import { SceneryAssistant } from './SceneryAssistant';
import { propsUsingScenery, sceneryStem, sceneryUsageCounts } from '../sceneryOps';
import { mapAssetSource } from '../../renderer/mapAssetSource';
import { selectableFilter } from '../layerLocks';
import { mergeSelections } from '../spatialIndex';
import { memoIgnoringCallbacks } from '../memoIgnoringCallbacks';
import { AllObjectsButton, toggledObjects } from '../../components/OverlayLayerChips';
import { FoldSection } from './EditorPanelCard';
import { OverlayPanel, type OverlayPanelProps } from './OverlayPanel';
import { GroupSwitches } from './GroupParts';
import type { EditorGroups } from '../useGroups';
import {
  EditorLayerLocks,
  EditorPlacementDefaults,
  EditorSelection,
  EditorSnapSettings,
  EditorToolId,
  LeftDockTab,
} from '../types';

interface EditorLeftDockProps extends OverlayPanelProps {
  documentState: EditorDocumentSnapshot;
  modeHint?: string;
  onDeleteSelected: () => void;
  onSelectSceneries: () => void;
  activeTab: LeftDockTab;
  onChangeTab: (tab: LeftDockTab) => void;
  onUpdateSelection: (sel: EditorSelection) => void;
  groups: EditorGroups;
  onFocusBounds: (b: { left: number; right: number; top: number; bottom: number }) => void;
  layers: RenderLayerVisibility;
  onChangeLayers: (next: RenderLayerVisibility) => void;
  locks: EditorLayerLocks;
  onChangeLocks: (next: EditorLayerLocks) => void;
  snap: EditorSnapSettings;
  onChangeSnap: (next: EditorSnapSettings) => void;
  assetCatalog: EditorAssetCatalogResponse | null;
  assetsFailed: boolean;
  onRefreshAssets: () => void;
  placement: EditorPlacementDefaults;
  onChangePlacement: (next: EditorPlacementDefaults) => void;
  onSelectTool: (tool: EditorToolId) => void;
  onApplyMapTexture: (textureName: string) => void;
  activePrefab: EditorPrefabItem | null;
  onSelectPrefab: (prefab: EditorPrefabItem | null) => void;
  onReplaceSelectedScenery: (filename: string) => void;
  recentSceneries: string[];
  /** Stands in the Scenery assistant instead of all else while something is proposed */
  proposal: React.ReactNode;
  onDecorate: () => void;
  onDrawPartAgain: () => void;
  /** Shows the maps with this scenery picture */
  onPicture: (file: string) => void;
}

/** Names of the categories of the descriptions of the pictures (taxonomy.json) */
const contentName = (category: string): string | undefined => ({
  structure: t('buildings_and_walls'), signage: t('signs_and_lettering'), vegetation: t('plants'), equipment: t('equipment'),
  backdrop: t('backgrounds'), picture: t('pictures_and_photos'), abstract: t('shapes'), ground: t('ground'), character: t('characters'),
  effect: t('effects'), rock: t('rocks'), vehicle: t('vehicles'), sky: t('sky'), decal: t('marks_and_stains'), remains: t('remains'),
  water: t('water'), weapon: t('weapons'),
} as Record<string, string>)[category];

const GRID_SIZES = [4, 8, 16, 32, 64, 128];

const EditorLeftDockPanel: React.FC<EditorLeftDockProps> = ({
  documentState, modeHint, onDeleteSelected, onSelectSceneries,
  activeTab,
  onChangeTab,
  onUpdateSelection,
  groups,
  onFocusBounds,
  layers,
  onChangeLayers,
  locks,
  onChangeLocks,
  snap,
  onChangeSnap,
  overlay, overlayShown, onShowOverlay, onChangeOverlay, onOverlayHome, onRemoveOverlay, onChooseDrawing, onOpenImageTrace, onDrawOverlay,
  assetCatalog,
  assetsFailed,
  onRefreshAssets,
  placement,
  onChangePlacement,
  onSelectTool,
  onApplyMapTexture,
  activePrefab,
  onSelectPrefab,
  onReplaceSelectedScenery,
  recentSceneries,
  proposal,
  onDecorate,
  onDrawPartAgain,
  onPicture,
}) => {
  const { map, selection, openGroup } = documentState;
  // Outliner state
  const [outlinerQuery, setOutlinerQuery] = useState('');
  const [outlinerCategory, setOutlinerCategory] = useState<
    'all' | 'polygon' | 'prop' | 'spawn' | 'collider' | 'waypoint'
  >('all');
  const [outlinerLimit, setOutlinerLimit] = useState(250);
  const [unfoldedGroups, setUnfoldedGroups] = useState<readonly number[]>([]);

  // Asset browser state
  const [category, setAssetCategory] = useState<'scenery-gfx' | 'textures'>('scenery-gfx');
  const assistant=activeTab==='assistant';
  const assetCategory=assistant?'scenery-gfx':category;
  const lesson=useEditorLesson(documentState,assistant,modeHint);
  const [swap,setSwap]=useState(true);
  const replace=assistant&&swap&&!!selection.props.length;
  const isOpen=selectableFilter(map,layers,locks).prop;
  const locked=selection.props.some(i=>!isOpen(i));
  const mixed=!!(selection.polygons.length||selection.vertices.length||selection.spawns.length||selection.colliders.length||selection.waypoints.length);
  function chooseImage(name:string){
    if(replace){
      if(!locked)onReplaceSelectedScenery(name);
      return;
    }
    if(assistant)setSwap(false);
    onChangePlacement({ ...placement, sceneryFilename: name });
    onSelectTool('scenery');
  }
  function focus(index=selection.props[0]){
    const prop=map.props[index];
    if(!prop)return;
    const b=computePropAabb(prop),padding=Math.max(60,b.width,b.height);
    onFocusBounds({left:b.left-padding,right:b.right+padding,top:b.top-padding,bottom:b.bottom+padding});
  }
  const inspected=React.useRef(new Set<string>());
  const [tip,setTip]=useState<{index:number;reason:string}>();
  function inspect(){
    const eligible=(i:number)=>!selection.props.includes(i)&&isOpen(i);
    let found=nextSceneryReview(map,eligible,inspected.current);
    if(!found){
      inspected.current.clear();
      found=nextSceneryReview(map,eligible,inspected.current);
    }
    if(!found){setTip({index:-1,reason:t('no_other_visible_scenery_check_layer')});return;}
    inspected.current.add(found.key);
    setTip({index:found.index,reason:found.reason==='marker'?t('check_visibility_of_the_spawn_or_flag'):
      found.reason==='overlap'?t('the_outlines_overlap_check_the_visible'):t('check_the_size_and_position')});
    setSwap(true);onSelectSceneries();
    onUpdateSelection({...emptySelection(),props:[found.index]});
    focus(found.index);
  }
  const [assetQuery, setAssetQuery] = useState('');
  const [assetSourceFilter, setAssetSourceFilter] = useState<'all' | 'vanilla' | 'custom'>('all');
  const [assetLimit, setAssetLimit] = useState(120);
  const [assetUsedOnly, setAssetUsedOnly] = useState(false);
  const [contentKind, setContentKind] = useState('');
  const [loadedDims, setLoadedDims] = useState<Record<string, string>>({});
  const assetSource = mapAssetSource(map);
  const thumbUrl = (kind: 'scenery-gfx' | 'textures', name: string) =>
    `/api/assets?category=${kind}&name=${encodeURIComponent(name)}&convert=png${kind === 'scenery-gfx' ? '&colorkey=1' : ''}${
      assetSource ? '&mapId=' + encodeURIComponent(assetSource.mapId) + '&scope=' + encodeURIComponent(assetSource.key) : ''}`;

  // Prefabs state
  const [prefabs, setPrefabs] = useState<EditorPrefabItem[]>([]);
  const [buildings,setBuildings]=useState<import('@shared/buildingPrefabs').BuildingPrefab[]>([]);
  const [buildingQuery,setBuildingQuery]=useState('');
  const [typedPrefabName, setPrefabName] = useState<string | null>(null);
  const [savingPrefab, setSavingPrefab] = useState(false);
  const [prefabError, setPrefabError] = useState('');
  const [prefabList, setPrefabList] = useState<'loading' | 'failed' | 'ready'>('loading');

  // The prefab of a group takes its name, unless another one is typed
  const prefabName = typedPrefabName ?? (activeTab === 'prefabs' ? groupFormedBy(map, selection)?.name : undefined) ?? '';

  const loadPrefabs = useCallback(async () => {
    setPrefabList((now) => (now === 'failed' ? 'loading' : now));
    try {
      const res = await fetch('/api/editor/prefabs');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = (await res.json()) as { prefabs: EditorPrefabItem[];buildings?:typeof buildings };
      setPrefabs(data.prefabs ?? []);
      setBuildings(data.buildings??[]);
      setPrefabList('ready');
    } catch {
      setPrefabList('failed');
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'prefabs') {
      void loadPrefabs();
    }
  }, [activeTab, loadPrefabs]);

  const handleSaveSelectionAsPrefab = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prefabName.trim()) return;
    const extracted = extractSelectionBundle(map, selection);
    if (!extracted) return;
    setSavingPrefab(true);
    try {
      const res = await fetch('/api/editor/prefabs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: prefabName.trim(),
          bounds: extracted.bounds,
          bundle: extracted.bundle,
        }),
      });
      if (res.ok) {
        setPrefabName(null);
        setPrefabError('');
        await loadPrefabs();
      } else {
        const body = await res.json().catch(() => null);
        setPrefabError(body?.error || t('could_not_save_the_prefab'));
      }
    } catch {
      setPrefabError(t('could_not_save_the_prefab'));
    } finally {
      setSavingPrefab(false);
    }
  };

  const handleDeletePrefab = async (id: string) => {
    const name = prefabs.find((p) => p.id === id)?.name ?? '';
    if (!window.confirm(t('delete_the_prefab_name_this_cannot', { name }))) return;
    try {
      const res = await fetch(`/api/editor/prefabs/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setPrefabError(body?.error || t('could_not_delete_the_prefab'));
        return;
      }
      setPrefabError('');
      if (activePrefab?.id === id) onSelectPrefab(null);
      await loadPrefabs();
    } catch {
      setPrefabError(t('could_not_delete_the_prefab'));
    }
  };

  // Build Outliner items
  // Built only while the Outliner tab is shown: on a 5000-polygon map the list cost a few ms on every drag frame
  const outlinerItems = useMemo(() => {
    if (activeTab !== 'outliner') return [];
    const q = outlinerQuery.trim().toLowerCase();
    const list: Array<{
      kind: 'polygon' | 'prop' | 'spawn' | 'collider' | 'waypoint';
      index: number;
      group: number | undefined;
      label: string;
      sub: string;
      color: string;
      selected: boolean;
      bounds: { left: number; right: number; top: number; bottom: number };
    }> = [];
    const named = new Set(q ? map.editorGroups?.filter(({ name }) => name.toLowerCase().includes(q)).map(({ id }) => id) : []);
    const passes = (group: number | undefined, ...texts: string[]) =>
      !q || (group !== undefined && named.has(group)) || texts.some((text) => text.toLowerCase().includes(q));

    if (outlinerCategory === 'all' || outlinerCategory === 'polygon') {
      const selSet = new Set(selection.polygons);
      for (let i = 0; i < map.polygons.length; i++) {
        const p = map.polygons[i];
        const meta = POLY_TYPES[p.polyType];
        const typeLabel = meta ? polyTypeName(meta) : t('type_3', { n: p.polyType });
        const label = `${t('polygon')} #${i + 1}`;
        if (!passes(p.group, label, typeLabel)) continue;
        const xs = p.vertices.map((v) => v.x);
        const ys = p.vertices.map((v) => v.y);
        list.push({
          kind: 'polygon',
          index: i,
          group: p.group,
          label,
          sub: typeLabel,
          color: meta?.color || '#64748b',
          selected: selSet.has(i),
          bounds: {
            left: Math.min(...xs),
            right: Math.max(...xs),
            top: Math.min(...ys),
            bottom: Math.max(...ys),
          },
        });
      }
    }

    if (outlinerCategory === 'all' || outlinerCategory === 'prop') {
      const selSet = new Set(selection.props);
      for (let i = 0; i < map.props.length; i++) {
        const p = map.props[i];
        if (!p.active) continue;
        const scName = map.scenery[p.style - 1]?.filename || t('missing_2');
        const label = `${t('scenery_2')} #${i + 1}`;
        if (!passes(p.group, label, scName)) continue;
        const aabb: PmsBounds = computePropAabb(p);
        list.push({
          kind: 'prop',
          index: i,
          group: p.group,
          label,
          sub: `${scName} (L${p.level})`,
          color: p.level === 2 ? '#fbbf24' : p.level === 1 ? '#34d399' : '#38bdf8',
          selected: selSet.has(i),
          bounds: aabb,
        });
      }
    }

    if (outlinerCategory === 'all' || outlinerCategory === 'spawn') {
      const selSet = new Set(selection.spawns);
      for (let i = 0; i < map.spawnpoints.length; i++) {
        const sp = map.spawnpoints[i];
        if (!sp.active) continue;
        const meta = SPAWN_TYPES[sp.team];
        const sName = meta ? spawnTypeName(meta) : t('type_3', { n: sp.team });
        const label = `${t('spawn')} #${i + 1}`;
        if (!passes(sp.group, label, sName)) continue;
        list.push({
          kind: 'spawn',
          index: i,
          group: sp.group,
          label,
          sub: `${sName} (${sp.x}, ${sp.y})`,
          color: meta?.color || '#38bdf8',
          selected: selSet.has(i),
          bounds: { left: sp.x - 40, right: sp.x + 40, top: sp.y - 40, bottom: sp.y + 40 },
        });
      }
    }

    if (outlinerCategory === 'all' || outlinerCategory === 'collider') {
      const selSet = new Set(selection.colliders);
      for (let i = 0; i < map.colliders.length; i++) {
        const col = map.colliders[i];
        if (!col.active) continue;
        const label = `${t('collider')} #${i + 1}`;
        const sub = `Ø ${Math.round(col.radius)} (${Math.round(col.x)}, ${Math.round(col.y)})`;
        if (!passes(col.group, label, sub)) continue;
        const r = Math.max(24, Math.abs(col.radius));
        list.push({
          kind: 'collider',
          index: i,
          group: col.group,
          label,
          sub,
          color: '#22d3ee',
          selected: selSet.has(i),
          bounds: { left: col.x - r, right: col.x + r, top: col.y - r, bottom: col.y + r },
        });
      }
    }

    if (outlinerCategory === 'all' || outlinerCategory === 'waypoint') {
      const selSet = new Set(selection.waypoints);
      for (let i = 0; i < map.waypoints.length; i++) {
        const wp = map.waypoints[i];
        if (!wp.active) continue;
        const label = `${t('waypoint')} #${i + 1}`;
        const sub = `${t('path', { n: wp.pathNum })} • ${tp(wp.connections.length, 'links')}`;
        if (!passes(wp.group, label, sub)) continue;
        list.push({
          kind: 'waypoint',
          index: i,
          group: wp.group,
          label,
          sub,
          color: wp.pathNum === 2 ? '#60a5fa' : '#facc15',
          selected: selSet.has(i),
          bounds: { left: wp.x - 40, right: wp.x + 40, top: wp.y - 40, bottom: wp.y + 40 },
        });
      }
    }

    return list;
  }, [map, selection, outlinerQuery, outlinerCategory, activeTab]);

  // The groups stand first, each with its objects when it is unfolded, then what is in no group
  const outlinerRows = useMemo(() => {
    const q = outlinerQuery.trim().toLowerCase();
    return [
      ...(outlinerItems.length ? map.editorGroups ?? [] : []).flatMap((group) => {
        const items = outlinerItems.filter((item) => item.group === group.id);
        const unfolded = unfoldedGroups.includes(group.id) || group.id === openGroup || (q !== '' && !group.name.toLowerCase().includes(q));
        return items.length ? [{ group, items, unfolded }, ...(unfolded ? items : [])] : [];
      }),
      ...outlinerItems.filter((item) => item.group === undefined),
    ];
  }, [outlinerItems, map.editorGroups, unfoldedGroups, openGroup, outlinerQuery]);

  // How many props of the open map draw each scenery (by stem: "x.bmp" and its "x.png" are one image in game)
  const sceneryUsage = useMemo(() => sceneryUsageCounts(map), [map.props, map.scenery]);

  // One card per image: the .bmp name (what maps store; 1.7.1 then loads its .png twin), marked HD
  const sceneryCards = useMemo(() => {
    const byStem = new Map<string, EditorAssetItem & { hdTwin?: boolean }>();
    for (const item of assetCatalog?.sceneries ?? []) {
      const stem = sceneryStem(item.name);
      const prev = byStem.get(stem);
      if (!prev) {
        byStem.set(stem, item);
        continue;
      }
      const itemIsBmp = item.name.toLowerCase().endsWith('.bmp');
      const keep = itemIsBmp ? item : prev;
      byStem.set(stem, { ...keep, hdTwin: true });
    }
    return Array.from(byStem.values());
  }, [assetCatalog]);

  const assetsShown = activeTab === 'assets' || (assistant && !proposal);
  const { contents, ready: contentsReady, problem: contentsProblem } = useSceneryContents(assetsShown, assetCatalog);
  const sceneryIndex = useMemo(() => (contentsReady ? new SceneryIndex(sceneryCards.map((card) => card.name), contents, searchWords()) : null),
    [sceneryCards, contents, contentsReady]);
  const contentKinds = useMemo(() => sceneryIndex?.categories(12).filter(contentName) ?? [], [sceneryIndex]);
  const usedStems = assetUsedOnly ? sceneryUsage : null;
  const filteredAssets = useMemo(() => {
    if (!assetsShown) return [];
    const indexed = assetCategory === 'scenery-gfx' && sceneryIndex;
    const rawList: Array<EditorAssetItem & { hdTwin?: boolean; content?: SceneryContent }> = indexed
      ? indexed.find(assetQuery).map((row) => ({ ...sceneryCards[row], content: indexed.contentOf(row) }))
      : assetCategory === 'scenery-gfx' ? sceneryCards : assetCatalog?.textures ?? [];
    const q = indexed ? '' : assetQuery.trim().toLowerCase();
    return rawList.filter((item) => {
      if (indexed && contentKinds.includes(contentKind) && item.content?.category !== contentKind) return false;
      if (assetSourceFilter === 'vanilla' && !item.isVanilla) return false;
      if (assetSourceFilter === 'custom' && item.isVanilla) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      if (usedStems && assetCategory === 'scenery-gfx' && !usedStems.has(sceneryStem(item.name))) return false;
      return true;
    });
  }, [assetsShown, sceneryCards, sceneryIndex, contentKind, contentKinds, assetCatalog, assetCategory, assetQuery, assetSourceFilter, usedStems]);

  const canSavePrefab =
    selection.polygons.length +
      selection.props.length +
      selection.spawns.length +
      selection.colliders.length +
      selection.waypoints.length >
    0;

  return (
    <aside className="w-68 2xl:w-76 shrink-0 bg-zinc-900/95 border-r border-zinc-800/90 flex flex-col h-full select-none">
      {/* Dock Tabs */}
      <div className="grid grid-cols-4 border-b border-zinc-800 text-[11px] font-semibold">
        {(
          [
            ['layers', t('layers'), <Layers key="l" className="w-3.5 h-3.5" />],
            ['outliner', t('objects'), <ListTree key="o" className="w-3.5 h-3.5" />],
            ['assets', t('assets'), <ImageIcon key="a" className="w-3.5 h-3.5" />],
            ['prefabs', t('prefabs'), <Boxes key="p" className="w-3.5 h-3.5" />],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            aria-pressed={activeTab === id}
            onClick={() => onChangeTab(id)}
            className={`py-2 px-1 flex flex-col items-center justify-center gap-0.5 border-b-2 transition-colors cursor-pointer ${
              activeTab === id
                ? 'border-cyan-400 text-cyan-200 bg-cyan-500/10'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {icon}
            <span className="truncate max-w-full">{label}</span>
          </button>
        ))}
      </div>

      <button type="button" className={'flex items-center justify-between gap-1 border-b border-zinc-800 px-3 py-2 text-[11px] font-semibold hover:bg-cyan-950/60 '+(assistant?'bg-cyan-950/70 text-cyan-100':'text-cyan-300')}
        onClick={()=>{onChangeTab('assistant');if(!assistant){setSwap(true);onSelectSceneries();}}}
        aria-pressed={assistant}>
        <span className="flex items-center gap-1.5"><Sparkles size={14}/>{t('scenery_assistant')}</span>
        <span className={lesson.active?'text-emerald-300':'rounded bg-cyan-950 px-1.5 text-cyan-200'}>
          {lesson.status==='error'?t('retry'):lesson.active?t('learning',{n:lesson.total}):t('ai')}
        </span>
      </button>
      {/* Tab Body */}
      <div key={activeTab} className="flex-1 overflow-y-auto p-3 text-xs space-y-4">
        {activeTab === 'layers' && (
          <>
            {/* Object Layers: Show/Hide + Lock */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  {t('layers')}
                </span>
                <AllObjectsButton onClick={() => onChangeLayers(toggledObjects(layers))} />
              </div>
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg divide-y divide-zinc-800/70">
                <LayerControlRow
                  label={t('polygons_2')}
                  count={map.polygons.length}
                  visible={layers.showPolygons}
                  locked={locks.polygons}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showPolygons: !layers.showPolygons })
                  }
                  onToggleLocked={() => onChangeLocks({ ...locks, polygons: !locks.polygons })}
                />
                <LayerControlRow
                  label={t('back_scenery_0')}
                  count={map.props.filter((p) => p.active && p.level === 0).length}
                  visible={layers.showSceneryBack}
                  locked={locks.sceneryBack}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showSceneryBack: !layers.showSceneryBack })
                  }
                  onToggleLocked={() =>
                    onChangeLocks({ ...locks, sceneryBack: !locks.sceneryBack })
                  }
                />
                <LayerControlRow
                  label={t('middle_scenery_1')}
                  count={map.props.filter((p) => p.active && p.level === 1).length}
                  visible={layers.showSceneryMid}
                  locked={locks.sceneryMid}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showSceneryMid: !layers.showSceneryMid })
                  }
                  onToggleLocked={() => onChangeLocks({ ...locks, sceneryMid: !locks.sceneryMid })}
                />
                <LayerControlRow
                  label={t('front_scenery_2')}
                  count={map.props.filter((p) => p.active && p.level === 2).length}
                  visible={layers.showSceneryFront}
                  locked={locks.sceneryFront}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showSceneryFront: !layers.showSceneryFront })
                  }
                  onToggleLocked={() =>
                    onChangeLocks({ ...locks, sceneryFront: !locks.sceneryFront })
                  }
                />
                {layers.showSceneryFront && (
                  <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 bg-zinc-900/40">
                    <span className="text-[11px] text-zinc-400">{t('front_cover_opacity')}</span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      aria-label={t('front_cover_opacity')}
                      value={Math.round(layers.frontSceneryOpacity * 100)}
                      onChange={(e) =>
                        onChangeLayers({
                          ...layers,
                          frontSceneryOpacity: Number(e.target.value) / 100,
                        })
                      }
                      className="w-24 accent-cyan-400"
                    />
                  </div>
                )}
                <LayerControlRow
                  label={t('flags')}
                  visible={layers.showFlags}
                  locked={locks.flags}
                  onToggleVisible={() => onChangeLayers({ ...layers, showFlags: !layers.showFlags })}
                  onToggleLocked={() => onChangeLocks({ ...locks, flags: !locks.flags })}
                />
                <LayerControlRow
                  label={t('spawn_points')}
                  visible={layers.showSpawns}
                  locked={locks.spawns}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showSpawns: !layers.showSpawns })
                  }
                  onToggleLocked={() => onChangeLocks({ ...locks, spawns: !locks.spawns })}
                />
                <LayerControlRow
                  label={t('bonuses')}
                  visible={layers.showBonuses}
                  locked={locks.bonuses}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showBonuses: !layers.showBonuses })
                  }
                  onToggleLocked={() => onChangeLocks({ ...locks, bonuses: !locks.bonuses })}
                />
                <LayerControlRow
                  label={t('colliders_2')}
                  count={map.colliders.filter((c) => c.active).length}
                  visible={layers.showColliders}
                  locked={locks.colliders}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showColliders: !layers.showColliders })
                  }
                  onToggleLocked={() => onChangeLocks({ ...locks, colliders: !locks.colliders })}
                />
                <LayerControlRow
                  label={t('bot_waypoints')}
                  count={map.waypoints.filter((w) => w.active).length}
                  visible={layers.showWaypoints}
                  locked={locks.waypoints}
                  onToggleVisible={() =>
                    onChangeLayers({ ...layers, showWaypoints: !layers.showWaypoints })
                  }
                  onToggleLocked={() => onChangeLocks({ ...locks, waypoints: !locks.waypoints })}
                />
              </div>
            </div>

            {/* Snap & Grid Settings */}
            <div className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {t('snapping_and_joining')}
              </div>
              <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-2.5 space-y-2">
                <CheckboxRow
                  checked={snap.snapToGrid}
                  onChange={(v) => onChangeSnap({ ...snap, snapToGrid: v })}
                  label={`${t('snap_to_grid')} [G]`}
                />
                <label className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400 text-[11px]">{t('grid_size_units')}</span>
                  <select
                    value={snap.gridSize}
                    onChange={(e) => onChangeSnap({ ...snap, gridSize: Number(e.target.value) })}
                    className="w-20 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-100"
                  >
                    {GRID_SIZES.map((gs) => <option key={gs} value={gs}>{gs}</option>)}
                  </select>
                </label>
                <FoldSection title={t('more_snapping')}>
                  {snap.snapToGrid && (
                    <p className="text-[10px] text-zinc-500 leading-snug">
                      {t('only_a_corner_close_to_the_pointer_wins')}
                    </p>
                  )}
                  <CheckboxRow
                    checked={snap.snapToVertices}
                    onChange={(v) => onChangeSnap({ ...snap, snapToVertices: v })}
                    label={t('snap_to_polygon_corners')}
                  />
                  <CheckboxRow
                    checked={snap.snapToEdges}
                    onChange={(v) => onChangeSnap({ ...snap, snapToEdges: v })}
                    label={t('snap_to_polygon_edges')}
                  />
                  <CheckboxRow
                    checked={snap.angleSnap}
                    onChange={(v) => onChangeSnap({ ...snap, angleSnap: v })}
                    label={t('snap_angles_to_15_steps')}
                  />
                  <CheckboxRow
                    checked={snap.smartGuides}
                    onChange={(v) => onChangeSnap({ ...snap, smartGuides: v })}
                    label={t('smart_alignment_guides')}
                  />
                  <CheckboxRow
                    checked={snap.weldSharedVertices}
                    onChange={(v) => onChangeSnap({ ...snap, weldSharedVertices: v })}
                    label={t('move_corners_that_polygons_share')}
                  />
                  {!snap.weldSharedVertices && (
                    <p className="text-[10px] text-zinc-500 leading-snug">
                      {t('only_the_corner_of_the_polygon_you_press')}
                    </p>
                  )}
                </FoldSection>
              </div>
            </div>

            <OverlayPanel {...{ overlay, overlayShown, onShowOverlay, onChangeOverlay, onOverlayHome, onRemoveOverlay, onChooseDrawing, onOpenImageTrace, onDrawOverlay }} />
          </>
        )}

        {activeTab === 'outliner' && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2" />
              <input
                type="text"
                value={outlinerQuery}
                onChange={(e) => {
                  setOutlinerQuery(e.target.value);
                  setOutlinerLimit(250);
                }}
                placeholder={t('filter_objects')}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-md pl-8 pr-2.5 py-1.5 text-xs text-zinc-100 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1">
              {(
                [
                  ['all', t('all')],
                  ['polygon', t('polygons_2')],
                  ['prop', t('sceneries_2')],
                  ['spawn', t('spawns_2')],
                  ['collider', t('colliders_2')],
                  ['waypoint', t('bots')],
                ] as const
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={outlinerCategory === cat}
                  onClick={() => {
                    setOutlinerCategory(cat);
                    setOutlinerLimit(250);
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                    outlinerCategory === cat
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                      : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="text-[10px] text-zinc-500">
              {t('showing_shown_of_total_objects', {
                shown: outlinerRows.slice(0, outlinerLimit).reduce((n, row) => n + ('items' in row ? (row.unfolded ? 0 : row.items.length) : 1), 0),
                total: outlinerItems.length,
              })}
            </div>

            <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg divide-y divide-zinc-800/60">
              {outlinerRows.slice(0, outlinerLimit).map((item) => {
                if ('items' in item) {
                  const { group, items, unfolded } = item, all = { ...emptySelection(), ...objectsOfGroup(map, group.id) };
                  const selected = items.every((one) => one.selected), dim = group.hidden ? 'text-zinc-500' : '';
                  const focus = () => {
                    const bounds = computeSelectionSummary(map, all).bounds;
                    if (bounds) onFocusBounds(bounds);
                  };
                  return (
                    <div key={`group-${group.id}`} className={`pr-2.5 flex items-center gap-1 ${selected ? 'bg-cyan-500/15 text-cyan-100' : 'hover:bg-zinc-900'}`}>
                      <button type="button" aria-expanded={unfolded} aria-label={t('objects_of_name', { name: group.name })}
                        onClick={() => setUnfoldedGroups((now) => (now.includes(group.id) ? now.filter((id) => id !== group.id) : [...now, group.id]))}
                        className="pl-1.5 py-2 text-zinc-400 hover:text-zinc-100 cursor-pointer">
                        {unfolded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      </button>
                      <button type="button" aria-pressed={selected} onDoubleClick={focus}
                        onClick={(e) => onUpdateSelection(e.shiftKey ? mergeSelections(selection, all, 'toggle') : all)}
                        className="flex-1 min-w-0 py-1.5 flex items-center gap-1.5 text-left cursor-pointer">
                        <Boxes className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        <span className={'text-[11px] font-semibold truncate ' + dim}>{group.name}</span>
                        <span className="font-mono text-[10px] text-zinc-500">({countSelectedObjects(all)})</span>
                      </button>
                      <GroupSwitches group={group} onClose={groups.close} />
                    </div>
                  );
                }
                const singleSel: EditorSelection = {
                  ...emptySelection(),
                  ...(item.kind === 'polygon' ? { polygons: [item.index] } : {}),
                  ...(item.kind === 'prop' ? { props: [item.index] } : {}),
                  ...(item.kind === 'spawn' ? { spawns: [item.index] } : {}),
                  ...(item.kind === 'collider' ? { colliders: [item.index] } : {}),
                  ...(item.kind === 'waypoint' ? { waypoints: [item.index] } : {}),
                };
                // One object of a group is taken from the inside
                const select = (next: EditorSelection) => (item.group === undefined ? onUpdateSelection(next) : groups.enter(item.group, next));
                return (
                  <div
                    key={`${item.kind}-${item.index}`}
                    className={`pr-2.5 flex items-center gap-2 ${item.group === undefined ? '' : 'pl-4 '}${
                      item.selected ? 'bg-cyan-500/15 text-cyan-100' : 'hover:bg-zinc-900'
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={item.selected}
                      onClick={(e) => select(e.shiftKey ? mergeSelections(selection, singleSel, 'toggle') : singleSel)}
                      onDoubleClick={() => onFocusBounds(item.bounds)}
                      className="flex-1 min-w-0 pl-2.5 py-1.5 flex items-center gap-2 text-left cursor-pointer"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] truncate">{item.label}</div>
                        <div className="text-[10px] text-zinc-500 truncate">{item.sub}</div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        select(singleSel);
                        onFocusBounds(item.bounds);
                      }}
                      title={t('focus_camera_on_object')}
                      className="p-1 rounded text-zinc-500 hover:text-cyan-300 hover:bg-zinc-800 shrink-0 cursor-pointer"
                    >
                      <LocateFixed className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
              {outlinerItems.length === 0 && (
                <div className="p-3 text-center text-zinc-500 text-[11px]">
                  {t('no_matching_objects')}
                </div>
              )}
            </div>

            {outlinerRows.length > outlinerLimit && (
              <button
                type="button"
                onClick={() => setOutlinerLimit((n) => n + 300)}
                className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
              >
                {t('show_more_remaining_left', {
                  remaining: outlinerRows.length - outlinerLimit,
                })}
              </button>
            )}
          </div>
        )}

        {assistant && proposal}
        {assetsShown && (
          <div className="space-y-2.5">
            {assistant && <button type="button" onClick={onDecorate} title={t('the_map_ai_proposes_scenery_colliders')}
              className="flex w-full items-center justify-center gap-1.5 rounded bg-cyan-600 px-2 py-1.5 text-[11px] font-bold text-white hover:bg-cyan-500 cursor-pointer"><Sparkles size={13}/>{t('decorate_the_map')}</button>}
            {assistant && <button type="button" onClick={onDrawPartAgain} title={t('outline_a_part_of_the_map_and_the_map_ai')}
              className="flex w-full items-center justify-center gap-1.5 rounded border border-cyan-700 px-2 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-950 cursor-pointer"><Sparkles size={13}/>{t('draw_a_part_again')}</button>}
            {assistant?<SceneryAssistant lesson={lesson} map={map} props={selection.props} replace={replace} onPick={chooseImage}
              onChange={value=>{setSwap(value);if(value)onSelectSceneries();}} onFocus={()=>focus()} onRemove={onDeleteSelected}
              onInspect={inspect} tip={tip&&(tip.index===-1||selection.props[0]===tip.index)?tip.reason:undefined}
              onChoose={()=>{setSwap(true);onSelectSceneries();}} locked={locked} mixed={mixed} brush={placement.sceneryFilename}/>
              :<div className="grid grid-cols-2 gap-1 bg-zinc-950 p-1 rounded-lg border border-zinc-800">
              <button
                type="button"
                onClick={() => {
                  setAssetCategory('scenery-gfx');
                  setAssetLimit(120);
                }}
                className={`py-1 rounded text-[11px] font-semibold cursor-pointer ${
                  assetCategory === 'scenery-gfx'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t('sceneries_3', { count: sceneryCards.length })}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAssetCategory('textures');
                  setAssetLimit(120);
                }}
                className={`py-1 rounded text-[11px] font-semibold cursor-pointer ${
                  assetCategory === 'textures'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t('textures_2', { count: assetCatalog?.textures.length ?? 0 })}
              </button>
            </div>}

            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={assetQuery}
                  onChange={(e) => {
                    setAssetQuery(e.target.value);
                    setAssetLimit(120);
                  }}
                  placeholder={assetCategory === 'scenery-gfx' ? t('name_or_what_it_shows') : t('search_files')}
                  aria-label={t('search_pictures')}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-md pl-8 pr-2 py-1.5 text-xs text-zinc-100 focus:border-cyan-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={onRefreshAssets}
                title={t('read_the_list_of_files_from_the_disk')}
                className="p-1.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  ['all', t('all')],
                  ['vanilla', t('from_the_game')],
                  ['custom', t('custom_2')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setAssetSourceFilter(id)}
                  className={`px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
                    assetSourceFilter === id
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                      : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
              {assetCategory === 'scenery-gfx' && (
                <button
                  type="button"
                  onClick={() => setAssetUsedOnly((v) => !v)}
                  aria-pressed={assetUsedOnly}
                  title={t('show_only_the_sceneries_this_map_uses')}
                  className={`ml-auto px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
                    assetUsedOnly
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                      : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  {t('in_this_map')}
                </button>
              )}
            </div>

            {assetCategory === 'scenery-gfx' && contentKinds.length > 0 && (
              <div role="group" aria-label={t('what_the_picture_shows')} className="flex flex-wrap gap-1">
                {contentKinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={contentKind === kind}
                    onClick={() => {
                      setContentKind((now) => (now === kind ? '' : kind));
                      setAssetLimit(120);
                    }}
                    className={`px-2 py-0.5 rounded-full text-[10px] border cursor-pointer ${
                      contentKind === kind
                        ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                        : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {contentName(kind)}
                  </button>
                ))}
              </div>
            )}
            {assetCategory === 'scenery-gfx' && contentsProblem && <p role="alert" className="text-[11px] text-amber-200 break-words">{contentsProblem}</p>}

            {!assistant && assetCategory === 'scenery-gfx' && recentSceneries.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] text-zinc-500">{t('recently_stamped')}</div>
                <div className="flex flex-wrap gap-1">
                  {recentSceneries.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => {
                        onChangePlacement({ ...placement, sceneryFilename: name });
                        onSelectTool('scenery');
                      }}
                      title={name}
                      className={`w-9 h-9 rounded border flex items-center justify-center overflow-hidden cursor-pointer ${
                        placement.sceneryFilename.toLowerCase() === name.toLowerCase()
                          ? 'border-cyan-400/70 bg-cyan-500/10'
                          : 'border-zinc-800 bg-zinc-950 hover:border-zinc-600'
                      }`}
                    >
                      <img
                        src={thumbUrl('scenery-gfx', name)}
                        alt={name}
                        loading="lazy"
                        className="max-w-full max-h-full object-contain"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {assetsFailed ? (
              <ListProblem text={t('could_not_read_the_files')} onRetry={onRefreshAssets} />
            ) : filteredAssets.length === 0 && (
              <div className="text-center text-zinc-500 text-[11px] py-4">{assetCatalog ? t('no_files_match') : t('loading')}</div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {filteredAssets.slice(0, assetLimit).map((item) => {
                const isSelected =
                  assetCategory === 'scenery-gfx'
                    ? sceneryStem(placement.sceneryFilename) === sceneryStem(item.name)
                    : map.texture === item.name;
                const dimKey = thumbUrl(assetCategory, item.name);
                const tooLongForPms = assetCategory === 'textures' ? item.name.length > 24 : item.name.length>50;
                const usedCount = assetCategory === 'scenery-gfx' ? sceneryUsage.get(sceneryStem(item.name)) ?? 0 : 0;
                return (
                  <div key={item.name} className="relative group">
                  <button
                    type="button"
                    disabled={tooLongForPms||replace&&locked}
                    onClick={() => {
                      if (assetCategory === 'scenery-gfx') {
                        chooseImage(item.name);
                      } else if (!tooLongForPms) {
                        onApplyMapTexture(item.name);
                      }
                    }}
                    title={
                      assetCategory === 'scenery-gfx'
                        ? ('content' in item && item.content?.caption ? item.content.caption + '\n' : '') +
                          (replace?t('replace_with_name',{name:item.name}):t('select_name_for_scenery_tool', { name: item.name }))
                        : tooLongForPms
                        ? t('the_name_of_the_texture_is_longer_than', { name: item.name })
                        : t('set_map_main_texture_to_name', { name: item.name })
                    }
                    className={`w-full p-1.5 rounded-lg border text-left transition-colors flex flex-col gap-1 ${
                      tooLongForPms
                        ? 'opacity-45 cursor-not-allowed bg-zinc-950/60 border-red-900/40 text-zinc-500'
                        : isSelected
                        ? 'cursor-pointer bg-cyan-500/15 border-cyan-400/60 text-cyan-100'
                        : 'cursor-pointer bg-zinc-950/80 border-zinc-800 hover:border-zinc-700 text-zinc-300'
                    }`}
                  >
                    <div className="h-16 rounded bg-zinc-900/90 flex items-center justify-center overflow-hidden">
                      <img
                        src={dimKey}
                        alt={item.name}
                        loading="lazy"
                        onLoad={(e) => {
                          const el = e.currentTarget;
                          if (el.naturalWidth > 0 && !loadedDims[dimKey]) {
                            setLoadedDims((prev) => ({
                              ...prev,
                              [dimKey]: `${el.naturalWidth}×${el.naturalHeight}`,
                            }));
                          }
                        }}
                        className="max-w-full max-h-full object-contain"
                      />
                    </div>
                    <div className="font-mono text-[10px] truncate w-full">{item.name}</div>
                    <div className="flex items-center justify-between gap-1 text-[9px] text-zinc-500 w-full">
                      <span className="truncate">
                        {loadedDims[dimKey] || (item.name.toLowerCase().endsWith('.png') ? 'PNG' : 'BMP')}
                        {'hdTwin' in item && item.hdTwin && (
                          <span className="ml-1 text-amber-300" title={t('an_hd_png_version_is_loaded_instead')}>
                            HD
                          </span>
                        )}
                      </span>
                      {usedCount > 0 && (
                        <span className="px-1 rounded bg-cyan-500/20 text-cyan-200 font-semibold" title={t('used_in_this_map', { count: usedCount })}>
                          ×{usedCount}
                        </span>
                      )}
                      <span
                        className={item.isVanilla ? 'text-sky-400' : 'text-emerald-400'}
                        title={item.isVanilla ? t('comes_with_soldat') : t('custom_file')}
                      >
                        {item.isVanilla ? t('from_the_game_2') : t('custom')}
                      </span>
                    </div>
                  </button>
                  {assetCategory === 'scenery-gfx' && (
                    <div className="absolute top-1 right-1 hidden group-hover:flex group-focus-within:flex gap-0.5">
                      <button
                        type="button"
                        onClick={() => onPicture(item.name)}
                        title={t('which_maps_use_this_picture')}
                        aria-label={t('which_maps_use_this_picture')}
                        className="p-1 rounded bg-zinc-950/90 border border-zinc-700 text-zinc-300 hover:text-violet-200 cursor-pointer"
                      >
                        <Images className="w-3 h-3" />
                      </button>
                      {usedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onUpdateSelection({ ...emptySelection(), props: propsUsingScenery(map, item.name) })}
                          title={t('select_all_in_the_map', { count: usedCount })}
                          className="p-1 rounded bg-zinc-950/90 border border-zinc-700 text-zinc-300 hover:text-cyan-200 cursor-pointer"
                        >
                          <MousePointerClick className="w-3 h-3" />
                        </button>
                      )}
                      {selection.props.length > 0 && !assistant && (
                        <button
                          type="button"
                          onClick={() => onReplaceSelectedScenery(item.name)}
                          title={t('use_this_image_for_the_selected', { count: selection.props.length })}
                          className="p-1 rounded bg-zinc-950/90 border border-zinc-700 text-zinc-300 hover:text-amber-200 cursor-pointer"
                        >
                          <Replace className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                  </div>
                );
              })}
            </div>

            {filteredAssets.length > assetLimit && (
              <button
                type="button"
                onClick={() => setAssetLimit((n) => n + 120)}
                className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
              >
                {t('show_more_remaining_left', {
                  remaining: filteredAssets.length - assetLimit,
                })}
              </button>
            )}
          </div>
        )}

        {activeTab === 'prefabs' && (
          <div className="space-y-3">
            <form
              onSubmit={handleSaveSelectionAsPrefab}
              className="bg-zinc-950/80 border border-zinc-800 rounded-lg p-2.5 space-y-2"
            >
              {prefabError && <p role="alert" className="text-[11px] text-red-300">{prefabError}</p>}
              <div className="text-[11px] font-semibold text-zinc-200 flex items-center gap-1.5">
                <FolderKanban className="w-3.5 h-3.5 text-cyan-400" />
                <span>{t('save_the_selection_as_a_prefab')}</span>
              </div>
              <input
                type="text"
                value={prefabName}
                onChange={(e) => setPrefabName(e.target.value)}
                placeholder={t('name_of_the_prefab_e_g_bunker')}
                maxLength={60}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-zinc-100 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!canSavePrefab || !prefabName.trim() || savingPrefab}
                className="w-full py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-35 text-xs font-semibold text-white flex items-center justify-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('save_prefab')}</span>
              </button>
            </form>

            {activePrefab && (
              <div className="bg-emerald-500/15 border border-emerald-500/40 rounded-lg p-2.5 flex items-center justify-between gap-2 text-[11px] text-emerald-100">
                <span className="truncate">
                  {t('stamping_name_click_map', { name: activePrefab.name })}
                </span>
                <button
                  type="button"
                  onClick={() => onSelectPrefab(null)}
                  className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-200 cursor-pointer shrink-0"
                >
                  {t('stop')}
                </button>
              </div>
            )}

            {!!buildings.length&&<details className="rounded border border-zinc-700 p-2">
              <summary className="cursor-pointer text-xs text-cyan-200">{t('buildings_from_maps_read_only')} ({buildings.length})</summary>
              <input className="my-2 w-full bg-zinc-950 p-1 text-xs" placeholder={t('filter_by_map_or_building_part')}
                value={buildingQuery} onChange={e=>setBuildingQuery(e.target.value)}/>
              <div className="max-h-72 overflow-y-auto">
                {buildings.filter(p=>(p.name+' '+p.labels.join(' ')).toLowerCase().includes(buildingQuery.toLowerCase())).map(p=>
                  <button type="button" className="flex items-center gap-2 w-full border-t border-zinc-800 px-1 py-2 text-left text-xs hover:bg-zinc-800 aria-pressed:bg-cyan-950"
                    key={p.id} aria-pressed={activePrefab?.id===p.id} onClick={()=>onSelectPrefab(activePrefab?.id===p.id?null:p)}
                    title={[p.source,...p.required].join('\n')}>
                    <BuildingPreview item={p}/>
                    <span className="min-w-0"><span className="block truncate">{p.name}</span>
                      <span className="block text-[10px] text-zinc-400">{Math.round(p.bounds.width)} × {Math.round(p.bounds.height)} · {t('custom_files',{n:p.required.length})}</span>
                    </span>
                  </button>)}
              </div>
            </details>}
            <div className="space-y-1.5">
              {prefabs.map((pf) => {
                const selected = activePrefab?.id === pf.id;
                return (
                  <div
                    key={pf.id}
                    className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                      selected
                        ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-100'
                        : 'bg-zinc-950/70 border-zinc-800 text-zinc-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectPrefab(selected ? null : pf)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="font-semibold text-xs truncate">{pf.name}</div>
                      <div className="text-[10px] text-zinc-400 font-mono">
                        {t('polys_polygons_props_sceneries', {
                          polys: pf.bundle.polygons.length,
                          props: pf.bundle.props.length,
                        })}{' '}
                        •{' '}
                        {Math.round(pf.bounds.width)}×{Math.round(pf.bounds.height)}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeletePrefab(pf.id)}
                      title={t('delete_prefab')}
                      className="p-1 rounded text-zinc-500 hover:text-red-300 hover:bg-zinc-800 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
              {prefabList === 'failed' ? (
                <ListProblem text={t('could_not_read_your_prefabs')} onRetry={() => void loadPrefabs()} />
              ) : prefabs.length === 0 && (
                <div className="text-center text-zinc-500 text-[11px] py-4">
                  {prefabList === 'loading' ? t('loading') : t('select_any_map_elements_and_save_them')}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};

const ListProblem: React.FC<{ text: string; onRetry: () => void }> = ({ text, onRetry }) => (
  <div role="alert" className="flex items-center justify-between gap-2 rounded border border-red-500/35 bg-red-500/10 px-2 py-1.5 text-[11px] text-red-200">
    <span>{text}</span>
    <button type="button" onClick={onRetry} className="shrink-0 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
      {t('try_again')}
    </button>
  </div>
);

const LayerControlRow: React.FC<{
  label: string;
  count?: number;
  visible: boolean;
  locked: boolean;
  onToggleVisible: () => void;
  onToggleLocked: () => void;
}> = ({ label, count, visible, locked, onToggleVisible, onToggleLocked }) => (
  <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
    <span className={`truncate text-xs ${visible ? 'text-zinc-200' : 'text-zinc-500'}`}>
      {label}
      {count !== undefined && (
        <span className="ml-1.5 font-mono text-[10px] text-zinc-500">({count})</span>
      )}
    </span>
    <div className="flex items-center gap-1 shrink-0">
      <button
        type="button"
        onClick={onToggleVisible}
        aria-pressed={visible}
        aria-label={`${label}: ${visible ? t('hide_layer') : t('show_layer')}`}
        title={visible ? t('hide_layer') : t('show_layer')}
        className={`p-1 rounded cursor-pointer ${
          visible ? 'text-emerald-400 hover:bg-zinc-800' : 'text-zinc-600 hover:text-zinc-300'
        }`}
      >
        {visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
      </button>
      <button
        type="button"
        onClick={onToggleLocked}
        aria-pressed={locked}
        aria-label={`${label}: ${locked ? t('unlock_layer') : t('lock_layer')}`}
        title={locked ? t('unlock_layer') : t('lock_layer_nothing_on_it_can_be_selected')}
        className={`p-1 rounded cursor-pointer ${
          locked ? 'text-amber-400 bg-amber-500/15' : 'text-zinc-600 hover:text-zinc-300'
        }`}
      >
        {locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
      </button>
    </div>
  </div>
);

const CheckboxRow: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="rounded border-zinc-700 bg-zinc-900 accent-cyan-400"
    />
    <span>{label}</span>
  </label>
);

// Skips the many re-renders caused by pointer movement (see memoIgnoringCallbacks)
export const EditorLeftDock = memoIgnoringCallbacks(EditorLeftDockPanel);
