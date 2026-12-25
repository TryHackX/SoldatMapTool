import React, { useEffect, useMemo, useState } from 'react';
import { AssetStatus, MapIndexEntry, MapUserDataPatch, ResolvedAssetInfo } from '@shared/apiTypes';
import {
  POLY_TYPES,
  SPAWN_TYPES,
  STEPS_NAMES,
  WEATHER_NAMES,
} from '@shared/soldatConstants';
import { polyTypeName, spawnTypeName, t, tr, tText } from '../i18n';
import { memoIgnoringCallbacks } from '../editor/memoIgnoringCallbacks';
import { FoldSection } from '../editor/components/EditorPanelCard';
import { CopiesOfMap } from './CopiesOfMap';
import type { useOwnWords } from '../utils/ownWords';
import { MapJudgement } from './MapJudgement';
import { MenuButton, MenuItem } from './Menu';
import { PictureMapsButton, usePictureUse } from './PictureMaps';
import { formatBytes, openPathInExplorer } from '../utils/mapCache';
import {
  AlertTriangle,
  Ban,
  ChevronDown,
  FileImage,
  FilePenLine,
  FolderOpen,
  Info,
  Server,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';

interface MapInspectorDrawerProps {
  map: MapIndexEntry | null;
  /** These are still the details of the map before: they stay to be seen, and nothing can be done with them */
  outdated?: boolean;
  loadingDetails?: boolean;
  detailsError?: string | null;
  /** Change with the library and with the owner's ratings, so that both are read again */
  libraryRevision: number;
  ratingsRevision: string;
  /** His stars, categories and exclusions, given anywhere in the library */
  ownWords: ReturnType<typeof useOwnWords>;
  onSelectMapById: (mapId: string) => void;
  onCompareWith: (mapId: string) => void;
  /** Without a tab the Workshop opens on what the map needs */
  onOpenWorkshop: (tab?: 'missing') => void;
  /** Opens the New map window with this map as the plan */
  onDrawOnPlan: () => void;
  onServer: () => void;
  /** Only passed while Settings → Map management is on */
  onRenameMap?: () => void;
  onDeleteMap?: () => void;
  onUpdateUserData: (mapId: string, patch: MapUserDataPatch) => void;
  /** Shows the maps with this scenery picture */
  onPicture: (file: string) => void;
  knownTags: string[];
}

const NO_COPIES: string[] = [];
const NO_PICTURES: string[] = [];
const ACTION = 'py-1 px-2 rounded-md border text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer';

export const MapInspectorDrawer = memoIgnoringCallbacks(function MapInspectorDrawer({
  map,
  outdated = false,
  loadingDetails,
  detailsError,
  libraryRevision,
  ratingsRevision,
  ownWords,
  onSelectMapById,
  onCompareWith,
  onOpenWorkshop,
  onDrawOnPlan,
  onServer,
  onRenameMap,
  onDeleteMap,
  onUpdateUserData,
  onPicture,
  knownTags,
}: MapInspectorDrawerProps) {
  const [tab, setTab] = useState<'stats' | 'assets'>('stats');
  const [hideUnusedScenery, setHideUnusedScenery] = useState(true);
  const [tagInput, setTagInput] = useState('');
  useEffect(() => setTagInput(''), [map?.id]);

  const mapTags = map?.tags ?? [];
  // The field for a tag stands there while the map has one, or once it was asked for
  const [tagging, setTagging] = useState('');
  const taggable = mapTags.length > 0 || tagging === map?.id;
  const addTag = (raw: string) => {
    const tag = raw.replace(/[",]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!map || !tag) return;
    if (!mapTags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      onUpdateUserData(map.id, { addTags: [tag] });
    }
    setTagInput('');
  };

  const uniqueSceneryAssets = useMemo(() => {
    if (!map) return [];
    const byName = new Map<string, ResolvedAssetInfo>();
    for (const sc of map.sceneryAssets) {
      if (hideUnusedScenery && sc.usedCount === 0) continue;
      const key = sc.referencedName.toLowerCase();
      const prev = byName.get(key);
      if (prev) {
        byName.set(key, { ...prev, usedCount: prev.usedCount + sc.usedCount });
      } else {
        byName.set(key, sc);
      }
    }
    return Array.from(byName.values()).sort((a, b) => {
      if (a.status === 'missing' && b.status !== 'missing') return -1;
      if (b.status === 'missing' && a.status !== 'missing') return 1;
      if (!a.isVanilla && b.isVanilla) return -1;
      if (a.isVanilla && !b.isVanilla) return 1;
      return b.usedCount - a.usedCount;
    });
  }, [map, hideUnusedScenery]);
  const pictureUse = usePictureUse(tab === 'assets' ? uniqueSceneryAssets.map((asset) => asset.referencedName) : NO_PICTURES, libraryRevision);

  if (!map) {
    return (
      <aside className="w-72 2xl:w-80 shrink-0 bg-zinc-900/90 border-l border-zinc-800/90 flex items-center justify-center p-6 text-center text-xs text-zinc-500">
        {detailsError ? (
          <span className="text-red-300">{t('Could not load map details: {error}', { error: detailsError })}</span>
        ) : loadingDetails ? (
          t('Loading map details...')
        ) : (
          t('Choose a map from the list on the left to see its details and files.')
        )}
      </aside>
    );
  }

  const spawnEntries = Object.entries(map.spawnTeamCounts)
    .map(([k, count]) => ({ meta: SPAWN_TYPES[Number(k)], team: Number(k), count }))
    .filter((x) => x.count > 0)
    .sort((a, b) => a.team - b.team);

  const polyEntries = Object.entries(map.polyTypeCounts)
    .map(([k, count]) => ({ meta: POLY_TYPES[Number(k)], id: Number(k), count }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);

  return (
    <aside aria-busy={outdated} className={'w-72 2xl:w-80 shrink-0 bg-zinc-900/90 border-l border-zinc-800/90 flex flex-col h-full overflow-y-auto select-none' + (outdated ? ' opacity-60 transition-opacity delay-200' : '')}>
      <fieldset disabled={outdated} className="contents">
      {/* The map, what the owner said of it, its copies, its key numbers and what can be done with the file */}
      <div className="p-3 border-b border-zinc-800/80 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-1.5 font-mono text-sm font-bold text-zinc-100">
              <span className="truncate" title={map.baseName}>{map.baseName}</span>
              {map.favorite && <Star className="w-3.5 h-3.5 shrink-0 text-yellow-400" fill="currentColor" role="img" aria-label={t('Favourite')} />}
            </h2>
            <p className="text-[11px] text-zinc-400 truncate">
              {map.title || t('The map has no description')}
            </p>
            <div className="flex items-center gap-1.5 mt-1 text-[10px]">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: map.badgeColor }}
              />
              <span className="text-zinc-300 font-medium truncate">{tText(map.modeGroupName)}</span>
              <span className="text-zinc-600">•</span>
              <span className="font-mono text-zinc-400">
                {map.prefix === '__none__' ? t('without prefix') : map.prefix}
              </span>
            </div>
          </div>
          <span
            className={`text-[10px] px-2 py-0.5 rounded font-medium shrink-0 border ${
              map.isVanillaMap
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
            }`}
          >
            {map.isVanillaMap ? t('From the game') : t('Custom')}
          </span>
        </div>

        <MapJudgement mapId={map.id} revision={libraryRevision + '/' + ratingsRevision} words={ownWords} />
        <CopiesOfMap mapId={map.id} identical={map.duplicateMapIds ?? NO_COPIES} revision={libraryRevision + '/' + ratingsRevision} onCompare={onCompareWith} onOpen={onSelectMapById} />

        <div className="grid grid-cols-2 gap-1.5">
          <MiniCounter label={t('Polygons')} value={map.polygonCount} />
          <MiniCounter label={t('Active sceneries')} value={map.activePropCount} />
          <MiniCounter label={t('Colliders')} value={map.activeColliderCount} />
          <MiniCounter label={t('Spawn points')} value={map.activeSpawnCount} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onRenameMap && (
            <button type="button" onClick={onRenameMap} title={t('Rename the map file (F2)')} className={ACTION + ' border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'}>
              <FilePenLine className="w-3.5 h-3.5 text-cyan-300 shrink-0" />{t('Rename')}
            </button>
          )}
          {onDeleteMap && (
            <button type="button" onClick={onDeleteMap} title={t('Move the map file to the backup folder (Del)')} className={ACTION + ' border-red-500/35 bg-red-600/10 text-red-200 hover:bg-red-600/25'}>
              <Trash2 className="w-3.5 h-3.5 text-red-400 shrink-0" />{t('Delete')}
            </button>
          )}
          <button type="button" onClick={() => onOpenWorkshop()} title={t('Fix scenery sizes, merge layers, find missing files or protect walls. The window opens on what this map needs.')}
            className={ACTION + ' border-amber-500/35 bg-amber-600/15 text-amber-200 hover:bg-amber-600/30'}>
            <Wrench className="w-3.5 h-3.5 text-amber-400 shrink-0" />{t('Repair and optimize')}
          </button>
          <button type="button" onClick={() => openPathInExplorer(map.fullPath)} title={t('Show in folder: {path}', { path: map.fullPath })} aria-label={t('Show the map file in its folder')}
            className={ACTION + ' border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'}>
            <FolderOpen className="w-3.5 h-3.5 shrink-0" />{t('Folder')}
          </button>
          <MenuButton title={t('More for this map')} className={ACTION + ' border-zinc-700 text-zinc-300 hover:bg-zinc-800'} button={<>{t('More')}<ChevronDown className="w-3 h-3" /></>}>
            <MenuItem icon={<Star className="w-3.5 h-3.5 text-yellow-400" fill={map.favorite ? 'currentColor' : 'none'} />}
              onSelect={() => onUpdateUserData(map.id, { favorite: !map.favorite })}>{map.favorite ? t('Remove from favourites') : t('Add to favourites')}</MenuItem>
            {!taggable && <MenuItem icon={<Tag className="w-3.5 h-3.5" />} onSelect={() => setTagging(map.id)}>{t('Add a tag')}</MenuItem>}
            <MenuItem icon={<Sparkles className="w-3.5 h-3.5 text-cyan-300" />} title={t('The Map AI draws a new map that keeps the broad layout of this one. Every shape is drawn anew.')}
              onSelect={onDrawOnPlan}>{t('Draw on the plan of this map')}</MenuItem>
            <MenuItem icon={<Server className="w-3.5 h-3.5 text-violet-400" />} title={t('Repairs copies of the maps where needed, checks them and packs them with their pictures, all in one go.')}
              onSelect={onServer}>{t('Make ready for a server')}</MenuItem>
          </MenuButton>
        </div>

        {/* User tags (stored in data/user-data.json, searchable with tag:name) */}
        {taggable && <div className="flex flex-wrap items-center gap-1">
          <Tag className="w-3 h-3 text-zinc-500 shrink-0" />
          {mapTags.map((tag) => (
            <span
              key={tag}
              className="flex items-center gap-0.5 pl-1.5 pr-0.5 py-0.5 rounded bg-zinc-800 border border-zinc-700/70 text-[10px] text-zinc-200"
            >
              #{tag}
              <button
                type="button"
                onClick={() => onUpdateUserData(map.id, { removeTags: [tag] })}
                aria-label={t('Remove tag {tag}', { tag })}
                className="text-zinc-500 hover:text-red-300 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <input
            type="text"
            autoFocus={tagging === map.id}
            value={tagInput}
            list="sms-known-tags"
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag(tagInput);
              }
            }}
            onBlur={() => tagInput.trim() && addTag(tagInput)}
            placeholder={mapTags.length ? '+ tag' : t('Add tag (Enter)…')}
            aria-label={t('Add a tag to the map')}
            className="flex-1 min-w-16 bg-transparent border-b border-zinc-800 focus:border-emerald-500/60 px-1 py-0.5 text-[10px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none"
          />
          <datalist id="sms-known-tags">
            {knownTags.map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
        </div>}

        {map.missingAssetsCount > 0 && (
          <div className="bg-amber-500/15 border border-amber-500/40 rounded-md px-2.5 py-1.5 text-[11px] text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <div>
              {tr(
                map.missingAssetsCount === 1
                  ? '{count} image file is missing on disk!'
                  : '{count} image files are missing on disk!',
                { count: <strong>{map.missingAssetsCount}</strong> }
              )}
              <button type="button" className="block font-semibold underline underline-offset-2 cursor-pointer"
                onClick={()=>onOpenWorkshop('missing')}>{t('Review missing files')}</button>
            </div>
          </div>
        )}

        {(map.limitViolations?.length > 0 || map.parseWarnings?.length > 0) && (
          <div className="bg-red-500/10 border border-red-500/40 rounded-md p-2 text-[11px] text-red-200 space-y-1">
            <div className="flex items-center gap-1.5 font-semibold">
              <Ban className="w-3.5 h-3.5 text-red-400 shrink-0" />
              {map.limitViolations?.length > 0
                ? t("Soldat won't load this map, it is over the limits of the game:")
                : t('Damaged PMS file:')}
            </div>
            {map.limitViolations?.map((v) => (
              <div key={v.key} className="font-mono text-[10px]">
                •{' '}
                {t('{label}: {value} (game limit: {limit})', {
                  label: tText(v.label),
                  value: v.value,
                  limit: v.limit,
                })}
                {/* Names the button above in the same words */}
                {v.key === 'maxProps' && ` — ${t('{button} will help', { button: t('Repair and optimize') })}`}
              </div>
            ))}
            {map.parseWarnings?.map((w, i) => (
              <div key={i} className="font-mono text-[10px] text-amber-200">
                • {tText(w)}
              </div>
            ))}
          </div>
        )}

      </div>

      {/* Tabs */}
      <div className="grid grid-cols-2 border-b border-zinc-800/80 text-xs font-medium">
        <button
          type="button"
          aria-pressed={tab === 'stats'}
          onClick={() => setTab('stats')}
          className={`py-2 flex items-center justify-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
            tab === 'stats'
              ? 'border-emerald-500 text-emerald-300 bg-emerald-500/5'
              : 'border-transparent text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Info className="w-3.5 h-3.5" />
          {t('Parameters')}
        </button>
        <button
          type="button"
          aria-pressed={tab === 'assets'}
          onClick={() => setTab('assets')}
          className={`py-2 flex items-center justify-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
            tab === 'assets'
              ? 'border-emerald-500 text-emerald-300 bg-emerald-500/5'
              : 'border-transparent text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <FileImage className="w-3.5 h-3.5" />
          {t('Files ({count})', { count: 1 + uniqueSceneryAssets.length })}
        </button>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
        {tab === 'stats' ? (
          <>
            <FoldSection card title={t('Terrain and surroundings')}>
              <div className="space-y-1.5">
                <StatRow label={t('Source')} value={tText(map.sourceLabel)} />
                <StatRow
                  label={t('Polygon size')}
                  value={t('{w} × {h} units', { w: Math.round(map.polyBounds.width), h: Math.round(map.polyBounds.height) })}
                  mono
                />
                <StatRow
                  label={t('Size with the sceneries')}
                  value={t('{w} × {h} units', { w: Math.round(map.fullBounds.width), h: Math.round(map.fullBounds.height) })}
                  mono
                />
                <StatRow label={t('.pms size')} value={formatBytes(map.fileSize)} mono />
                <StatRow
                  label="CRC32 (OpenSoldat)"
                  value={`0x${(map.crc32 >>> 0).toString(16).toUpperCase()}`}
                  mono
                />
                <StatRow
                  label={t('Weather')}
                  value={WEATHER_NAMES[map.weather] ? t(WEATHER_NAMES[map.weather]) : t('Type {n}', { n: map.weather })}
                />
                <StatRow
                  label={t('Ground (footsteps)')}
                  value={STEPS_NAMES[map.steps] ? t(STEPS_NAMES[map.steps]) : t('Type {n}', { n: map.steps })}
                />
                <StatRow
                  label={t('Jet fuel')}
                  value={map.startJet > 0 ? `${map.startJetGame} (${map.startJet})` : t('None (0)')}
                  mono
                />
                <StatRow
                  label={t('Packs: grenades / medikits')}
                  value={`${map.grenadePacks} / ${map.medikits}`}
                  mono
                />
                <div className="flex items-center justify-between pt-1">
                  <span className="text-zinc-400">{t('Background colours:')}</span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className="w-5 h-4 rounded border border-zinc-700"
                      title={t('Top: RGB({r}, {g}, {b})', {
                        r: map.bgColorTop.r,
                        g: map.bgColorTop.g,
                        b: map.bgColorTop.b,
                      })}
                      style={{
                        backgroundColor: `rgb(${map.bgColorTop.r}, ${map.bgColorTop.g}, ${map.bgColorTop.b})`,
                      }}
                    />
                    <span className="text-zinc-600">→</span>
                    <span
                      className="w-5 h-4 rounded border border-zinc-700"
                      title={t('Bottom: RGB({r}, {g}, {b})', {
                        r: map.bgColorBtm.r,
                        g: map.bgColorBtm.g,
                        b: map.bgColorBtm.b,
                      })}
                      style={{
                        backgroundColor: `rgb(${map.bgColorBtm.r}, ${map.bgColorBtm.g}, ${map.bgColorBtm.b})`,
                      }}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1 text-zinc-400">
                  <span>{t('Sceneries:')}</span>
                  <span>{t('Back:')} <strong className="text-zinc-200 font-mono">{map.propLevelCounts[0]}</strong></span>
                  <span>{t('Middle:')} <strong className="text-zinc-200 font-mono">{map.propLevelCounts[1]}</strong></span>
                  <span>{t('Front:')} <strong className="text-zinc-200 font-mono">{map.propLevelCounts[2]}</strong></span>
                </div>
                <StatRow label={t('Bot waypoints')} value={String(map.activeWaypointCount)} mono />
              </div>
            </FoldSection>

            <FoldSection card title={t('Spawn points, flags and bonuses')}>
              {spawnEntries.length === 0 ? (
                <div className="text-zinc-500 text-[11px]">{t('No spawn points on the map.')}</div>
              ) : (
                <div className="divide-y divide-zinc-800/60">
                  {spawnEntries.map(({ meta, team, count }) => (
                    <div key={team} className="px-2.5 py-1.5 flex items-center justify-between">
                      <span className="flex items-center gap-2 truncate">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: meta?.color || '#94a3b8' }}
                        />
                        <span className="text-zinc-200 truncate">
                          {meta ? spawnTypeName(meta) : t('Type {n}', { n: team })}
                        </span>
                      </span>
                      <span className="font-mono text-zinc-300 bg-zinc-800 px-1.5 py-0.5 rounded text-[11px]">
                        {count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </FoldSection>

            <FoldSection card title={t('Polygon types')}>
              <div className="divide-y divide-zinc-800/60">
                {polyEntries.map(({ meta, id, count }) => (
                  <div key={id} className="px-2.5 py-1.5 flex items-center justify-between">
                    <span className="flex items-center gap-2 truncate">
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: meta?.color || '#64748b' }}
                      />
                      <span className="text-zinc-300 truncate">
                        {meta ? polyTypeName(meta) : t('Type #{n}', { n: id })}
                      </span>
                    </span>
                    <span className="font-mono text-zinc-400 text-[11px]">{count}</span>
                  </div>
                ))}
              </div>
            </FoldSection>
          </>
        ) : (
          /* Assets / Dependencies Auditor Tab */
          <div className="space-y-3">
            <div>
              <SectionTitle title={t('Main texture')} />
              <div className="mt-1 space-y-1">
                <AssetRowCard asset={map.textureInfo} mapId={map.id} />
                {map.textureInfo.edgeDiskName && (
                  <div className="text-[10px] font-mono text-emerald-300/80 px-2">
                    {t('+ edges: textures/edges/{name}', { name: map.textureInfo.edgeDiskName })}
                  </div>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <SectionTitle title={t('Sceneries ({count})', { count: uniqueSceneryAssets.length })} />
                {map.unusedSceneryCount > 0 && (
                  <label className="flex items-center gap-1 text-[10px] text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hideUnusedScenery}
                      onChange={(e) => setHideUnusedScenery(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-900"
                    />
                    {t('Hide unused ({count})', { count: map.unusedSceneryCount })}
                  </label>
                )}
              </div>

              {uniqueSceneryAssets.length === 0 ? (
                <div className="text-zinc-500 text-[11px]">{t('The map uses no sceneries.')}</div>
              ) : (
                <div className="space-y-1.5">
                  {uniqueSceneryAssets.map((sc) => (
                    <AssetRowCard key={sc.referencedName} asset={sc} mapId={map.id} maps={pictureUse[sc.referencedName]} onPicture={onPicture} />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      </fieldset>
    </aside>
  );
});

const AssetRowCard: React.FC<{
  asset: ResolvedAssetInfo; mapId: string;
  /** So many maps have this scenery picture */
  maps?: number;
  onPicture?: (file: string) => void;
}> = ({ asset, mapId, maps, onPicture }) => {
  // Sceneries are shown with the in-game #00FF00 color key applied (transparent instead of a green box)
  const previewUrl =
    asset.status !== 'missing' && asset.referencedName
      ? `/api/assets?category=${encodeURIComponent(asset.category)}&name=${encodeURIComponent(
          asset.referencedName
        )}&convert=png${asset.category === 'scenery-gfx' ? '&colorkey=1' : ''}&mapId=${encodeURIComponent(mapId)}`
      : null;

  const badge = getStatusBadge(asset.status);

  return (
    <div className="bg-zinc-950/75 border border-zinc-800/80 rounded-lg p-2 flex items-center gap-2.5">
      <div className="w-10 h-10 rounded bg-zinc-900 border border-zinc-800 flex items-center justify-center overflow-hidden shrink-0">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={asset.referencedName}
            className="max-w-full max-h-full object-contain"
            loading="lazy"
          />
        ) : (
          <AlertTriangle className="w-4 h-4 text-red-400" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="font-mono text-[11px] font-medium text-zinc-100 truncate" title={asset.referencedName}>
          {asset.referencedName || t('(default)')}
        </div>
        {asset.diskName && asset.diskName !== asset.referencedName && (
          <div
            className="text-[10px] font-mono text-zinc-400 truncate"
            title={t('File on disk: {name}', { name: asset.diskName })}
          >
            → {asset.diskName}
          </div>
        )}
        <div className="flex items-center justify-between mt-1">
          <span className={`text-[9px] px-1.5 py-0.5 rounded border font-medium ${badge.cls}`}>
            {badge.label}
          </span>
          <span className="flex items-center gap-1 text-[10px] font-mono text-zinc-500">
            {asset.usedCount > 0 ? `×${asset.usedCount}` : t('0 (unused)')}{' '}
            {asset.fileSize > 0 ? `• ${formatBytes(asset.fileSize)}` : ''}
            {onPicture && <PictureMapsButton short count={maps} onOpen={() => onPicture(asset.referencedName)} />}
          </span>
        </div>
      </div>
    </div>
  );
};

function getStatusBadge(status: AssetStatus): { label: string; cls: string } {
  switch (status) {
    case 'vanilla':
      return {
        label: t('From the game (Soldat)'),
        cls: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
      };
    case 'custom':
      return {
        label: t('Custom (for the pack)'),
        cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    case 'png-override':
      return {
        label: t('Custom (.PNG HD)'),
        cls: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
      };
    case 'case-mismatch':
      return {
        label: t('Letter case (Linux)'),
        cls: 'bg-orange-500/15 text-orange-300 border-orange-500/35',
      };
    case 'missing':
      return {
        label: t('MISSING FILE!'),
        cls: 'bg-red-500/20 text-red-300 border-red-500/40',
      };
  }
}

const SectionTitle: React.FC<{ title: string }> = ({ title }) => (
  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
    {title}
  </div>
);

const StatRow: React.FC<{ label: string; value: string; mono?: boolean }> = ({
  label,
  value,
  mono,
}) => (
  <div className="flex items-center justify-between gap-2">
    <span className="text-zinc-400">{label}:</span>
    <span className={`text-zinc-200 truncate ${mono ? 'font-mono text-[11px]' : ''}`}>
      {value}
    </span>
  </div>
);

const MiniCounter: React.FC<{ label: string; value: number }> = ({ label, value }) => (
  <div className="bg-zinc-950/60 border border-zinc-800/80 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
    <span className="text-zinc-400 text-[11px]">{label}</span>
    <span className="font-mono font-bold text-zinc-100 text-xs">{value}</span>
  </div>
);
