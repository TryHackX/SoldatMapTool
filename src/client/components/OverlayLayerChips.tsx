import type { ReactNode } from 'react';
import { Bot, ChevronDown, CircleDot, Flag, Gift, Grid, Hexagon, ImagePlay, ShieldAlert, Users } from 'lucide-react';
import { isPropRenderable, type PmsMapData } from '@shared/pmsParser';
import { POLY_TYPES, SPAWN_TYPES } from '@shared/soldatConstants';
import { EditorColorInput } from '../editor/components/EditorFields';
import { t } from '../i18n';
import type { OverlayLayers } from '../renderer/types';
import { setOutlineColor, useOutlineColor } from '../utils/outlineColor';
import { setSceneryMotion, useSceneryMotion } from '../utils/sceneryMotion';
import { MenuButton, MenuItem } from './Menu';

const ACTIVE = {
  emerald: 'bg-emerald-500/15 text-emerald-200 border-emerald-500/40',
  rose: 'bg-rose-500/15 text-rose-200 border-rose-500/40',
  sky: 'bg-sky-500/15 text-sky-200 border-sky-500/40',
  cyan: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/40',
  amber: 'bg-amber-500/15 text-amber-200 border-amber-500/40',
};

/** A button that turns one layer of a map picture on and off */
export function LayerChip({ active, onClick, label, title, icon, badge, accent = 'emerald', iconOnly }: {
  active: boolean;
  onClick: () => void;
  label: string;
  title?: string;
  icon?: ReactNode;
  badge?: number | string;
  accent?: keyof typeof ACTIVE;
  /** Where there is no room for the words */
  iconOnly?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title || label}
      aria-label={iconOnly ? [label, badge].filter(Boolean).join(' ') : undefined}
      data-layer-chip=""
      className={`px-2 py-1 rounded text-xs font-medium border transition-colors flex items-center gap-1 cursor-pointer ${
        active
          ? ACTIVE[accent]
          : 'bg-zinc-900/90 text-zinc-400 border-zinc-800 hover:text-zinc-200 hover:border-zinc-700'
      }`}
    >
      {icon}
      {!iconOnly && <span>{label}</span>}
      {(typeof badge === 'string' || !!badge && badge > 0) && (
        <span className="font-mono text-[10px] px-1 rounded bg-black/35 text-zinc-300">
          {badge}
        </span>
      )}
    </button>
  );
}

/** How many of each kind a map has: the numbers on the layer buttons */
export interface OverlayCounts {
  flags: number;
  spawns: number;
  bonuses: number;
  colliders: number;
  specialPolys: number;
  waypoints: number;
  gifs: number;
}

export function overlayCounts(map: PmsMapData): OverlayCounts {
  const counts: OverlayCounts = { flags: 0, spawns: 0, bonuses: 0, colliders: 0, specialPolys: 0, waypoints: 0, gifs: 0 };
  for (const spawn of map.spawnpoints) {
    const kind = spawn.active ? SPAWN_TYPES[spawn.team] : undefined;
    if (!kind) continue;
    if (kind.category === 'flag') counts.flags++;
    else if (kind.category === 'spawn') counts.spawns++;
    else counts.bonuses++;
  }
  for (const collider of map.colliders) if (collider.active) counts.colliders++;
  for (const polygon of map.polygons) if (POLY_TYPES[polygon.polyType]?.isSpecial) counts.specialPolys++;
  for (const waypoint of map.waypoints) if (waypoint.active) counts.waypoints++;
  for (const prop of map.props) {
    if (isPropRenderable(prop, map.scenery.length) && /\.gif$/i.test(map.scenery[prop.style - 1].filename)) counts.gifs++;
  }
  return counts;
}

/**
 * The layer buttons of a map picture. The main preview, the comparison of near copies and the ratings preview
 * show this one row, so a layer has the same name, icon and colour everywhere.
 */
export function OverlayLayerChips({ layers, onToggle, counts, short }: {
  layers: OverlayLayers;
  onToggle: (layer: keyof OverlayLayers) => void;
  /** Without the wireframe and the sectors, which stand under "More" there */
  short?: boolean;
  /** Left out where the row stands for two maps at once */
  counts?: Partial<OverlayCounts>;
}) {
  return <>
    <LayerChip
      active={layers.showFlags}
      onClick={() => onToggle('showFlags')}
      icon={<Flag className="w-3.5 h-3.5 text-red-400" />}
      label={t('Flags')}
      badge={counts?.flags}
      accent="rose"
    />
    <LayerChip
      active={layers.showSpawns}
      onClick={() => onToggle('showSpawns')}
      icon={<Users className="w-3.5 h-3.5 text-sky-400" />}
      label={t('Spawn points')}
      badge={counts?.spawns}
      accent="sky"
    />
    <LayerChip
      active={layers.showBonuses}
      onClick={() => onToggle('showBonuses')}
      icon={<Gift className="w-3.5 h-3.5 text-emerald-400" />}
      label={t('Bonuses')}
      title={t('Kits (grenades, medikits and the other bonuses), the bow and the stationary gun')}
      badge={counts?.bonuses}
      accent="emerald"
    />
    <LayerChip
      active={layers.showColliders}
      onClick={() => onToggle('showColliders')}
      icon={<CircleDot className="w-3.5 h-3.5 text-cyan-400" />}
      label={t('Colliders')}
      title={t('The circles of the colliders: they stop bullets at the dashed ring, soldiers walk through')}
      badge={counts?.colliders}
      accent="cyan"
    />
    <PolyTypesChip active={layers.showPolyTypes} onClick={() => onToggle('showPolyTypes')} count={counts?.specialPolys} />
    {!short && <LayerChip
      active={layers.showWireframe}
      onClick={() => onToggle('showWireframe')}
      label={t('Wireframe')}
      title={t('Wireframe: the triangles of the polygons')}
    />}
    <OutlineChip active={layers.showOutline} onClick={() => onToggle('showOutline')} />
    <LayerChip
      active={layers.showWaypoints}
      onClick={() => onToggle('showWaypoints')}
      icon={<Bot className="w-3.5 h-3.5 text-yellow-400" />}
      label={t('Bots')}
      badge={counts?.waypoints}
    />
    {!short && <LayerChip
      active={layers.showGrid}
      onClick={() => onToggle('showGrid')}
      icon={<Grid className="w-3.5 h-3.5 text-zinc-400" />}
      label={t('Sectors')}
    />}
  </>;
}

export function PolyTypesChip({ active, onClick, count, iconOnly }: { active: boolean; onClick: () => void; count?: number; iconOnly?: boolean }) {
  return (
    <LayerChip
      active={active}
      onClick={onClick}
      icon={<ShieldAlert className="w-3.5 h-3.5 text-amber-400" />}
      label={t('Polygon types')}
      title={t('Colour the polygons of special types and name them')}
      badge={count}
      accent="amber"
      iconOnly={iconOnly}
    />
  );
}

/** The button of the outline and, while it is drawn, the choice of its colour: in a narrow toolbar both go to the next line */
export function OutlineChip({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <span className="inline-flex items-center gap-1">
      <LayerChip
        active={active}
        onClick={onClick}
        icon={<Hexagon className="w-3.5 h-3.5 text-cyan-200" />}
        label={t('Outline')}
        title={t('Outline terrain that can collide with a player')}
        accent="cyan"
      />
      {active && <OutlineColorChoice />}
    </span>
  );
}

/** The same button where it has to stay narrow: the choice of the colour is in a list, and choosing one shows the outline */
export function OutlineMenu({ active, onClick, iconOnly }: { active: boolean; onClick: () => void; iconOnly?: boolean }) {
  const { byType, color } = useOutlineColor();
  const choose = (next: { byType: boolean; color: string }) => { setOutlineColor(next); if (!active) onClick(); };
  return (
    <span className="inline-flex items-stretch">
      <LayerChip active={active} onClick={onClick} icon={<Hexagon className="w-3.5 h-3.5 text-cyan-200" />} label={t('Outline')}
        title={t('Outline terrain that can collide with a player')} accent="cyan" iconOnly={iconOnly} />
      <MenuButton name={t('Colour of the outline')} title={t('Colour of the outline')} button={<ChevronDown className="w-3 h-3" />}
        className="px-1 rounded border border-zinc-800 bg-zinc-900/90 text-zinc-300 hover:text-zinc-100 flex items-center cursor-pointer">
        <MenuItem radio checked={byType} onSelect={() => choose({ byType: true, color })}
          title={t('Every side of the outline has the colour of its polygon type, for example red for Deadly. Normal terrain is white.')}>{t('By type')}</MenuItem>
        <MenuItem radio checked={!byType} onSelect={() => choose({ byType: false, color })} title={t('The whole outline has one colour that you choose.')}>{t('One colour')}</MenuItem>
        <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800">
          <EditorColorInput value={color} onChange={(e) => choose({ byType: false, color: e.target.value })} aria-label={t('Choose the colour of the outline')} className="h-5 w-7 cursor-pointer bg-transparent" />
          {t('Choose the colour of the outline')}
        </label>
      </MenuButton>
    </span>
  );
}

/** Colours the outline by polygon type or all in one colour. One choice for all windows and for screenshots. */
export function OutlineColorChoice() {
  const { byType, color } = useOutlineColor();
  const option = (on: boolean) => `px-2 py-1 font-medium transition-colors cursor-pointer ${on ? 'bg-cyan-500/15 text-cyan-200' : 'text-zinc-400 hover:text-zinc-200'}`;
  return (
    <span className="inline-flex items-stretch overflow-hidden rounded border border-zinc-800 bg-zinc-900/90 text-xs" role="group" aria-label={t('Colour of the outline')}>
      <button type="button" data-layer-chip="" aria-pressed={byType} className={option(byType)} onClick={() => setOutlineColor({ byType: true, color })}
        title={t('Every side of the outline has the colour of its polygon type, for example red for Deadly. Normal terrain is white.')}>
        {t('By type')}
      </button>
      <button type="button" data-layer-chip="" aria-pressed={!byType} className={option(!byType)} onClick={() => setOutlineColor({ byType: false, color })}
        title={t('The whole outline has one colour that you choose.')}>
        {t('One colour')}
      </button>
      {/* A click leaves the focus where it is, so the keys of a window work on once a colour is picked */}
      {!byType && <EditorColorInput value={color} onChange={(e) => setOutlineColor({ byType: false, color: e.target.value })} onMouseDown={(e) => e.preventDefault()}
        aria-label={t('Colour of the outline')} title={t('Choose the colour of the outline')} className="h-6 w-7 cursor-pointer bg-transparent px-0.5" />}
    </span>
  );
}

/** Plays or stops the animated GIF scenery. One choice for all windows, so this button is the same in each of them. */
export function SceneryMotionChip({ count }: { count?: number }) {
  const moving = useSceneryMotion();
  return (
    <LayerChip
      active={moving}
      onClick={() => setSceneryMotion(!moving)}
      icon={<ImagePlay className="w-3.5 h-3.5 text-emerald-400" />}
      label={t('GIFs')}
      title={t('Play the animated GIF scenery like the game does. Turned off, every GIF stands on its first picture, as in screenshots.')}
      badge={count}
    />
  );
}

/** Flags, spawn points, bonuses and colliders at once: all off while any of them shows, all on otherwise */
export function toggledObjects<L extends OverlayLayers>(layers: L): L {
  const anyOn = layers.showFlags || layers.showSpawns || layers.showBonuses || layers.showColliders;
  return { ...layers, showFlags: !anyOn, showSpawns: !anyOn, showBonuses: !anyOn, showColliders: !anyOn };
}

export function AllObjectsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-layer-chip=""
      className="ml-0.5 px-2 py-1 rounded text-[11px] bg-zinc-800 hover:bg-zinc-700 text-zinc-300 transition-colors cursor-pointer"
      title={t('Show or hide all objects (flags, spawn points, bonuses, colliders)')}
    >
      {t('All objects')}
    </button>
  );
}
