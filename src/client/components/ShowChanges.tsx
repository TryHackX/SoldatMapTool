import { Diff } from 'lucide-react';
import { mapChanges, type RecordChanges } from '@shared/mapChanges';
import { groundFaults } from '@shared/mapFaults';
import type { MapMove } from '@shared/mapMove';
import type { PairComparison } from '@shared/nearCopyTypes';
import { computePropAabb, isPropAabbOnMap, isPropRenderable, type PmsMapData, type PmsPolygon, type PmsProp } from '@shared/pmsParser';
import { polygonSignedArea2 } from '@shared/polygonGeometry';
import { locale, t } from '../i18n';
import type { ChangeMarks } from '../renderer/changeMarks';
import type { PairSide } from '../utils/stageCamera';
import { LayerChip } from './OverlayLayerChips';

/** What is marked apart: the terrain, the scenery, the objects of the layer buttons and the waypoints of the bots */
const KINDS = ['polygons', 'scenery', 'objects', 'bots'] as const;
type Kind = typeof KINDS[number];
export type ChangeChoice = Record<Kind | 'on', boolean>;

/** The bots wait for a click, as their layer does here: often their whole route was drawn anew, a hundred points at once */
const FIRST_CHOICE: ChangeChoice = { on: false, polygons: true, scenery: true, objects: true, bots: false };
const CHOICE_KEY = 'soldat-map-studio.near-copies.changes.v1';

export function readChangeChoice(stored: unknown): ChangeChoice {
  const saved = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  const choice = { ...FIRST_CHOICE };
  for (const name of ['on', ...KINDS] as const) if (typeof saved[name] === 'boolean') choice[name] = saved[name];
  return choice;
}

export function storedChangeChoice(): ChangeChoice {
  try { return readChangeChoice(typeof window !== 'undefined' ? JSON.parse(window.localStorage.getItem(CHOICE_KEY) ?? 'null') : null); }
  catch { return readChangeChoice(null); }
}

export function storeChangeChoice(choice: ChangeChoice): void {
  try { window.localStorage.setItem(CHOICE_KEY, JSON.stringify(choice)); } catch { /* The choice then lasts until the window closes. */ }
}

const COLORS = { left: '#fb5b6e', right: '#4ade80', changed: '#facc15', newer: '#22d3ee', older: '#c084fc' };

/** The records of one kind that differ */
interface KindChanges {
  left: object[]; right: object[]; changed: Array<[object, object]>;
  /** Sceneries that are the same thing, drawn anew in one of the maps */
  pictures?: Array<[left: object, right: object, newer: PairSide]>;
}
export type SeenChanges = Record<Kind, KindChanges>;

/** A triangle whose corners lie on one line is in many maps, and nobody sees it */
const hasArea = ({ vertices }: PmsPolygon) => Math.abs(polygonSignedArea2(...vertices)) > 0.01;
const isDrawn = (map: PmsMapData) => (p: PmsProp) => isPropRenderable(p, map.scenery.length) && p.alpha > 0 && isPropAabbOnMap(computePropAabb(p));

/** The polygons with a fault of the collision, which a repair makes solid without a change of the picture */
const faultyGround = (map: PmsMapData): Set<number> => {
  const { outward, unlisted, gaps } = groundFaults(map);
  return new Set([...outward, ...unlisted, ...gaps.map(([, polygon]) => polygon)]);
};

/**
 * What differs between the two maps, as far as it can be seen on them. The server looks at the pictures: a scenery with
 * another one in the right map is marked too, though its record may be the same and the list names only the file.
 */
export function seenChanges(left: PmsMapData, right: PmsMapData, move: MapMove | undefined, mirrored: boolean,
  otherPictures: PairComparison['otherPictures'] = []): SeenChanges {
  const found = mapChanges(left, right, move ?? { dx: 0, dy: 0 }, mirrored);
  const other = new Map(otherPictures.map((p) => [p.left + '|' + p.right, p]));
  const file = (map: PmsMapData, p: PmsProp) => map.scenery[p.style - 1]?.filename;
  const picture = ([p, q]: [PmsProp, PmsProp]) => other.get(file(left, p) + '|' + file(right, q));
  const seen = <T extends object>(a: readonly T[], b: readonly T[], { onlyLeft, onlyRight, changed }: RecordChanges,
    onLeft: (record: T) => boolean = () => true, onRight = onLeft): KindChanges => ({
    left: onlyLeft.map((i) => a[i]).filter(onLeft),
    right: onlyRight.map((j) => b[j]).filter(onRight),
    changed: changed.map(([i, j]): [T, T] => [a[i], b[j]]).filter(([p, q]) => onLeft(p) || onRight(q)),
  });
  const scenery = seen(left.props, right.props, { ...found.scenery, changed: [...found.scenery.changed, ...found.scenery.same] }, isDrawn(left), isDrawn(right));
  const pairs = scenery.changed as Array<[PmsProp, PmsProp]>, unlike = new Set(found.scenery.changed.map(([i]): object => left.props[i]));
  const spawns = seen(left.spawnpoints, right.spawnpoints, found.spawns), colliders = seen(left.colliders, right.colliders, found.colliders);
  const faults = [faultyGround(left), faultyGround(right)], collides = found.polygons.same.filter(([i, j]) => faults[0].has(i) !== faults[1].has(j));
  return {
    polygons: seen(left.polygons, right.polygons, { ...found.polygons, changed: [...found.polygons.changed, ...collides] }, hasArea),
    scenery: {
      ...scenery,
      changed: pairs.filter((pair) => { const drawn = picture(pair); return drawn ? !drawn.newer : unlike.has(pair[0]); }),
      pictures: pairs.flatMap((pair): Array<[object, object, PairSide]> => { const newer = picture(pair)?.newer; return newer ? [[...pair, newer]] : []; }),
    },
    objects: { left: [...spawns.left, ...colliders.left], right: [...spawns.right, ...colliders.right], changed: [...spawns.changed, ...colliders.changed] },
    bots: seen(left.waypoints, right.waypoints, found.waypoints),
  };
}

const total = ({ left, right, changed, pictures = [] }: KindChanges) => left.length + right.length + changed.length + pictures.length;

/** The marks of both maps for the chosen kinds. None at all when none of those differs: the maps then stay as they are. */
export function changeMarks(seen: SeenChanges, choice: ChangeChoice): { left: ChangeMarks; right: ChangeMarks } | undefined {
  const left = new Map<object, string>(), right = new Map<object, string>();
  for (const kind of KINDS) {
    if (!choice[kind]) continue;
    for (const record of seen[kind].left) left.set(record, COLORS.left);
    for (const record of seen[kind].right) right.set(record, COLORS.right);
    for (const [p, q] of seen[kind].changed) {
      left.set(p, COLORS.changed);
      right.set(q, COLORS.changed);
    }
    for (const [p, q, newer] of seen[kind].pictures ?? []) {
      left.set(p, newer === 'left' ? COLORS.newer : COLORS.older);
      right.set(q, newer === 'right' ? COLORS.newer : COLORS.older);
    }
  }
  return left.size || right.size ? { left, right } : undefined;
}

/** The button that marks on the maps what differs, the kinds to choose from, and what the colours mean */
export function ShowChanges({ choice, onChoice, seen }: {
  choice: ChangeChoice; onChoice: (next: ChangeChoice) => void;
  /** Missing until both maps are there */
  seen?: SeenChanges;
}) {
  const kinds: Record<Kind, [label: string, title: string]> = {
    polygons: [t('Polygons'), t('Terrain that differs: tinted, with a line around it')],
    scenery: [t('Scenery'), t('Scenery that differs: in a dashed box, also when only its picture is another one')],
    objects: [t('Objects'), t('Flags, spawn points, bonuses and colliders that differ: in a ring, also while their layer is off')],
    bots: [t('Bots'), t('Bot waypoints that differ: in a ring, also while their layer is off')],
  };
  const number = (n: number) => n.toLocaleString(locale), chosen = KINDS.filter((kind) => choice[kind]);
  const legend = [['left', t('Only on the left')], ['right', t('Only on the right')], ['changed', t('Changed')]] as const;
  const pictures = seen?.scenery.pictures?.length ?? 0, square = (color: string) => <span className="size-2.5 rounded-sm" style={{ backgroundColor: color }}/>;
  return <div className="flex grow basis-60 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]" role="group" aria-label={t('Changes marked on the maps')}>
    <LayerChip active={choice.on} onClick={() => onChoice({ ...choice, on: !choice.on })} icon={<Diff className="h-3.5 w-3.5 text-cyan-300"/>}
      label={t('Show changes')} title={t('Marks on both maps what differs and dims the rest.')} accent="cyan"/>
    {/* Hidden, the rest keeps its room: the button stays under the mouse when it is clicked on and off */}
    <div className={choice.on ? 'contents' : 'invisible contents'}>
      <span className="inline-flex items-stretch overflow-hidden rounded border border-zinc-800 bg-zinc-900/90 text-xs">
        {KINDS.map((kind) => <button key={kind} type="button" data-layer-chip="" aria-pressed={choice[kind]} title={kinds[kind][1]}
          className={'flex cursor-pointer items-center gap-1 px-2 py-1 font-medium transition-colors ' +
            (choice[kind] ? 'bg-cyan-500/15 text-cyan-200' : 'text-zinc-400 hover:text-zinc-200')}
          onClick={() => onChoice({ ...choice, [kind]: !choice[kind] })}>
          {kinds[kind][0]}{seen && <span className="rounded bg-black/35 px-1 font-mono text-[10px] text-zinc-300">{number(total(seen[kind]))}</span>}
        </button>)}
      </span>
      {seen && KINDS.every((kind) => !total(seen[kind])) ? <span className="text-zinc-400">{t('Nothing to mark on the maps')}</span>
        : legend.map(([side, label]) => <span key={side} className="flex items-center gap-1 text-zinc-300">{square(COLORS[side])}{label}
          {seen && <span className="text-zinc-400">{number(chosen.reduce((sum, kind) => sum + seen[kind][side].length, 0))}</span>}</span>)}
      {pictures > 0 && <span className="flex items-center gap-1 text-zinc-300" title={t('The same scenery with a larger, newer picture in one map and the older one in the other')}>
        {square(COLORS.newer)}{t('Newer picture')} {square(COLORS.older)}{t('Older picture')}
        <span className="text-zinc-400">{number(choice.scenery ? pictures : 0)}</span></span>}
    </div>
  </div>;
}
