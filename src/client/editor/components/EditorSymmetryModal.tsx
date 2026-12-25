import React, { useEffect, useMemo, useState } from 'react';
import { compareHalves, groupImages, imagesOppositeOf, likelyAxis } from '@shared/bothHalves';
import type { HalvesMirror, MirrorAxis, SymmetrySide } from '@shared/mirrorAxis';
import { groupCopies, wholeGroupsAmong } from '@shared/objectGroups';
import { mirrorMapElements } from '@shared/pmsCompiler';
import { symmetrizeMap } from '@shared/symmetrizeMap';
import { mapLimitCounts, PmsMapData, SOLDAT_MAP_LIMITS } from '@shared/pmsParser';
import { FlipHorizontal2, X } from 'lucide-react';
import { t, tp, type TextKey } from '../../i18n';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { EditorDocumentSnapshot, type StepName } from '../EditorDocument';
import { EditorSelection, SelectionSummary } from '../types';
import { NumberInput } from './EditorFields';

interface EditorSymmetryModalProps {
  open: boolean;
  onClose: () => void;
  snapshot: EditorDocumentSnapshot;
  selectionSummary: SelectionSummary;
  onPreviewAxis: (axis: MirrorAxis | null) => void;
  /** False when the map did not take it; a message says why */
  onApplyMirror: (label: StepName, nextMap: PmsMapData, nextSelection: EditorSelection) => boolean;
  /** Edits both halves from now on, or with null no longer */
  onSetMirror: (mirror: HalvesMirror | null) => void;
  /** Makes one half the mirror image of the other first */
  onMatchHalves: (mirror: HalvesMirror, side: SymmetrySide, sceneryOnly: boolean) => 'done' | 'refused' | 'no-terrain';
  onCutHalvesApart: (mirror: HalvesMirror) => void;
  onSelect: (selection: EditorSelection) => void;
}

type AxisPreset = 'origin' | 'selection_center' | 'map_center' | 'custom';
const middleOf = (b: { left: number; right: number; top: number; bottom: number }) => ({ x: Math.round((b.left + b.right) * 0.5), y: Math.round((b.top + b.bottom) * 0.5) });
/** The axis in words: a line has one number, the point of a turn has two */
const axisText = ({ kind, x, y }: MirrorAxis) => (kind === 'level' ? `Y = ${y}` : kind === 'turn' ? `X = ${x}, Y = ${y}` : `X = ${x}`);

export const EditorSymmetryModal: React.FC<EditorSymmetryModalProps> = ({
  open,
  onClose,
  snapshot,
  selectionSummary,
  onPreviewAxis,
  onApplyMirror,
  onSetMirror,
  onMatchHalves,
  onCutHalvesApart,
  onSelect,
}) => {
  const live = snapshot.mirror;
  const hasSelection = selectionSummary.totalObjects > 0;
  const [scope, setScope] = useState<'selection' | 'whole_map'>(
    hasSelection ? 'selection' : 'whole_map'
  );
  const [mode, setMode] = useState<'mirror_copy' | 'flip_in_place' | 'symmetrize'>('mirror_copy');
  const [keptSide, setKeptSide] = useState<SymmetrySide | 'auto'>('auto');
  const [sceneryOnly, setSceneryOnly] = useState(false);
  const [kind, setKind] = useState<MirrorAxis['kind']>('upright');
  const [axisPreset, setAxisPreset] = useState<AxisPreset>('origin');
  const [custom, setCustom] = useState({ x: 0, y: 0 });
  const [swapTeams, setSwapTeams] = useState<boolean>(true);
  const [mirrorUvs, setMirrorUvs] = useState<boolean>(true);
  const [noTerrain, setNoTerrain] = useState(false);

  useEffect(() => {
    if (open) {
      setScope(selectionSummary.totalObjects > 0 ? 'selection' : 'whole_map');
    }
  }, [open, selectionSummary.totalObjects]);

  const place = axisPreset === 'origin' ? { x: 0, y: 0 }
    : axisPreset === 'selection_center' && selectionSummary.bounds ? middleOf(selectionSummary.bounds)
    : axisPreset === 'map_center' ? middleOf(snapshot.map.polyBounds) : custom;
  const mirror = useMemo<HalvesMirror>(() => ({ kind, x: kind === 'level' ? 0 : place.x, y: kind === 'upright' ? 0 : place.y, swapTeams }),
    [kind, place.x, place.y, swapTeams]);

  useEffect(() => {
    onPreviewAxis(open ? mirror : null);
    return () => onPreviewAxis(null);
  }, [open, mirror, onPreviewAxis]);

  // The window starts at the axis of the editing that is on, or at the one the map seems to be made about
  useEffect(() => {
    if (!open) return;
    const axis = live ?? likelyAxis(snapshot.map);
    if (!axis) return;
    const middle = middleOf(snapshot.map.polyBounds);
    const at = (p: { x: number; y: number }) => (axis.kind === 'level' || axis.x === p.x) && (axis.kind === 'upright' || axis.y === p.y);
    setKind(axis.kind);
    setAxisPreset(at({ x: 0, y: 0 }) ? 'origin' : at(middle) ? 'map_center' : 'custom');
    setCustom({ x: axis.x, y: axis.y });
    if (live) setSwapTeams(live.swapTeams);
  }, [open, live]);

  const report = useMemo(() => (open ? compareHalves(snapshot.map, mirror) : null), [open, snapshot.map, mirror]);

  useEffect(() => setNoTerrain(false), [open, mode, keptSide, mirror]);

  const backdropProps = useModalDismiss(open, onClose);

  if (!open || !report) return null;

  const handleApply = (e: React.FormEvent) => {
    e.preventDefault();
    const useSel = scope === 'selection' && hasSelection;
    if (mode === 'symmetrize') {
      // One half is kept, the other is replaced by its mirror image. Always the whole map.
      const made = symmetrizeMap(snapshot.map, { axis: mirror, side: keptSide, swapTeams });
      if (!made) setNoTerrain(true);
      else if (onApplyMirror('make_the_map_symmetric', groupImages(snapshot.map, made.map, imagesOppositeOf(made.map, mirror, made.side), mirror),
        { polygons: [], vertices: [], props: [], spawns: [], colliders: [], waypoints: [] })) onClose();
      return;
    }
    const res = mirrorMapElements(snapshot.map, {
      mode,
      axis: mirror,
      swapTeams,
      mirrorUvs,
      targets: useSel
        ? {
            polygons: snapshot.selection.polygons,
            props: snapshot.selection.props,
            spawns: snapshot.selection.spawns,
            colliders: snapshot.selection.colliders,
            waypoints: snapshot.selection.waypoints,
          }
        : null,
    });
    const label: TextKey =
      mode === 'mirror_copy' ? 'mirrored_copy_across_the_axis' : 'flip_across_symmetry_axis';
    const next = mode === 'mirror_copy'
      ? groupCopies(res.nextMap, res.resultIndices, useSel ? wholeGroupsAmong(snapshot.map, snapshot.selection) : snapshot.map.editorGroups ?? [])
      : res.nextMap;
    if (onApplyMirror(label, next, {
      polygons: res.resultIndices.polygons,
      vertices: [],
      props: res.resultIndices.props,
      spawns: res.resultIndices.spawns,
      colliders: res.resultIndices.colliders,
      waypoints: res.resultIndices.waypoints,
    })) onClose();
  };

  const { alone, across, different } = report;
  const flags = alone.spawnpoints.length;
  const lonely = [
    alone.polygons.length && tp(alone.polygons.length, 'polygons_6'),
    alone.props.length && tp(alone.props.length, 'sceneries_5'),
    flags && tp(flags, 'starts_flags_or_kits'),
    alone.colliders.length && tp(alone.colliders.length, 'colliders_4'),
    alone.waypoints.length && tp(alone.waypoints.length, 'bot_points'),
  ].filter(Boolean).join(', ');
  const counts = mapLimitCounts(snapshot.map);
  const roomFor = (most: number, now: number) => Math.max(0, Math.floor((most - now) / 2));
  const isLive = !!live && live.kind === kind && live.x === mirror.x && live.y === mirror.y && live.swapTeams === swapTeams;
  const keep = (side: SymmetrySide) => {
    const made = onMatchHalves(mirror, side, sceneryOnly);
    if (made === 'done') onClose();
    setNoTerrain(made === 'no-terrain');
  };
  const sideNames = kind === 'level' ? [t('keep_the_upper_half'), t('keep_the_lower_half')] : [t('keep_the_left_half'), t('keep_the_right_half')];

  return (
    <div
      {...backdropProps}
      aria-label={t('mirror_and_symmetry')}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleApply}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[92vh] flex flex-col bg-zinc-900 border border-zinc-700/80 rounded-xl shadow-2xl overflow-hidden text-xs text-zinc-200"
      >
        <div className="px-5 py-3.5 bg-zinc-950 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-sm text-zinc-100">
            <FlipHorizontal2 className="w-4 h-4 text-fuchsia-400" />
            <span>{t('mirror_and_symmetry')}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* The axis, for everything below */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-300">{t('mirror_axis')}</span>
              <span className="font-mono text-fuchsia-300">{axisText(mirror)}</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['upright', t('upright_line')],
                  ['level', t('level_line')],
                  ['turn', t('turned_by_180')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={kind === id}
                  onClick={() => setKind(id)}
                  className={`py-1.5 px-2 rounded border text-[11px] cursor-pointer ${
                    kind === id
                      ? 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/50 font-semibold'
                      : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  ['origin', axisText({ kind, x: 0, y: 0 })],
                  ['map_center', t('map_centre')],
                  ['selection_center', t('selection')],
                  ['custom', t('custom_axis')],
                ] as const
              ).map(([id, label]) => {
                const disabled = id === 'selection_center' && !selectionSummary.bounds;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={axisPreset === id}
                    onClick={() => { if (id === 'custom') setCustom(place); setAxisPreset(id); }}
                    className={`py-1.5 px-2 rounded border text-[11px] ${
                      disabled
                        ? 'opacity-40 cursor-not-allowed bg-zinc-950 border-zinc-800'
                        : axisPreset === id
                        ? 'cursor-pointer bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/50 font-semibold'
                        : 'cursor-pointer bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {axisPreset === 'custom' && (
              <div className="flex gap-1.5">
                {(['x', 'y'] as const).filter((key) => kind === 'turn' || key === (kind === 'level' ? 'y' : 'x')).map((key) => (
                  <NumberInput
                    key={key}
                    aria-label={key === 'x' ? t('mirror_axis_x') : t('mirror_axis_y')}
                    value={custom[key]}
                    onChange={(e) => setCustom((now) => ({ ...now, [key]: Number(e.target.value) || 0 }))}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100"
                  />
                ))}
              </div>
            )}
            <label className="flex items-start gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={swapTeams}
                onChange={(e) => setSwapTeams(e.target.checked)}
                className="mt-0.5 rounded border-zinc-700 bg-zinc-900 accent-fuchsia-400"
              />
              <span title={t('swaps_the_alpha_and_bravo_spawns_1_2')}>
                {t('swap_the_teams_alpha_bravo_automatically')}
              </span>
            </label>
          </div>

          {/* Editing both halves */}
          <div className="space-y-2 rounded-lg border border-fuchsia-500/40 bg-fuchsia-500/10 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-fuchsia-100">{t('edit_both_halves')}</span>
              <span className="flex items-center gap-2">
                <span className={live ? 'rounded bg-fuchsia-500/25 px-1.5 py-0.5 font-mono text-[11px] text-fuchsia-100' : 'text-[11px] text-zinc-400'}>
                  {live ? t('on_axis', { axis: axisText(live) }) : t('off_2')}
                </span>
                {live && (
                  <button type="button" onClick={() => { onSetMirror(null); onClose(); }}
                    className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-800 cursor-pointer">
                    {t('turn_off')}
                  </button>
                )}
                {!isLive && (
                  <button type="button" onClick={() => { onSetMirror(mirror); onClose(); }}
                    className="rounded bg-fuchsia-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-fuchsia-500 cursor-pointer">
                    {live ? t('use_this_axis') : t('turn_on')}
                  </button>
                )}
              </span>
            </div>
            <p className="text-[11px] text-zinc-300">
              {t('what_you_draw_move_paint_or_delete')}
            </p>
            {lonely ? (
              <div role="status" className="flex items-start justify-between gap-2 text-[11px] text-amber-200">
                <span>{t('without_a_counterpart_on_the_other_half', { list: lonely })}</span>
                <button type="button"
                  onClick={() => {
                    onSelect({ polygons: alone.polygons, vertices: [], props: alone.props, spawns: alone.spawnpoints, colliders: alone.colliders, waypoints: alone.waypoints });
                    onClose();
                  }}
                  className="shrink-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer">
                  {t('select_them')}
                </button>
              </div>
            ) : (
              <p role="status" className="text-[11px] text-emerald-200">{t('everything_has_its_counterpart')}</p>
            )}
            {different > 0 && (
              <p className="text-[11px] text-zinc-300">
                {tp(different, 'pairs_look_different_on_the_two_halves')}
              </p>
            )}
            {across.length > 0 && (
              <div className="flex items-start justify-between gap-2 text-[11px] text-zinc-300">
                <span>{tp(across.length, 'of_these_polygons_lie_across_the_axis')}</span>
                <button type="button" onClick={() => onCutHalvesApart(mirror)}
                  className="shrink-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer">
                  {t('cut_at_the_axis')}
                </button>
              </div>
            )}
            {(lonely || different > 0) && (
              <div className="space-y-1.5 border-t border-fuchsia-500/25 pt-2">
                <p className="text-[11px] text-zinc-300">
                  {t('or_make_the_halves_the_same_first_one')}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {(['left', 'right'] as const).map((side, i) => (
                    <button key={side} type="button" onClick={() => keep(side)}
                      className={`rounded-lg border border-fuchsia-400/50 bg-zinc-950 px-2 py-1.5 font-semibold text-fuchsia-100 hover:bg-fuchsia-500/20 cursor-pointer ${i ? 'text-right' : 'text-left'}`}>
                      {sideNames[i]}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 cursor-pointer text-[11px] text-zinc-300">
                  <input type="checkbox" checked={sceneryOnly} onChange={(e) => setSceneryOnly(e.target.checked)}
                    className="rounded border-zinc-700 bg-zinc-900 accent-fuchsia-400" />
                  {t('only_the_scenery_terrain_starts')}
                </label>
              </div>
            )}
            <p className="text-[11px] text-zinc-400">
              {t('what_you_add_counts_twice_room_on_each', {
                polygons: roomFor(SOLDAT_MAP_LIMITS.maxPolys, counts.polygonCount), sceneries: roomFor(SOLDAT_MAP_LIMITS.maxProps, counts.propCount) })}
            </p>
            {noTerrain && mode !== 'symmetrize' && (
              <p role="alert" className="text-[11px] text-amber-200">
                {t('there_is_no_terrain_on_the_half_to_keep')}
              </p>
            )}
          </div>

          {/* Scope: 'Make symmetric' always rebuilds the whole map */}
          {mode !== 'symmetrize' && <div className="space-y-1.5">
            <span className="font-semibold text-zinc-300 block">{t('what_to_mirror')}</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!hasSelection}
                aria-pressed={scope === 'selection'}
                onClick={() => setScope('selection')}
                className={`p-2 rounded-lg border text-left transition-colors ${
                  !hasSelection
                    ? 'opacity-40 cursor-not-allowed bg-zinc-950 border-zinc-800'
                    : scope === 'selection'
                    ? 'cursor-pointer bg-fuchsia-500/15 border-fuchsia-400/60 text-fuchsia-100'
                    : 'cursor-pointer bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="font-semibold">{t('current_selection')}</div>
                <div className="text-[11px] text-zinc-400">
                  {t('selected_objects', { count: selectionSummary.totalObjects })}
                </div>
              </button>
              <button
                type="button"
                aria-pressed={scope === 'whole_map'}
                onClick={() => setScope('whole_map')}
                className={`p-2 rounded-lg border text-left cursor-pointer transition-colors ${
                  scope === 'whole_map'
                    ? 'bg-fuchsia-500/15 border-fuchsia-400/60 text-fuchsia-100'
                    : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="font-semibold">{t('entire_map')}</div>
                <div className="text-[11px] text-zinc-400">
                  {t('all_polygons_sceneries_spawns_colliders')}
                </div>
              </button>
            </div>
          </div>}

          {/* Operation mode */}
          <div className="space-y-1.5">
            <span className="font-semibold text-zinc-300 block">{t('mirror_once')}</span>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                aria-pressed={mode === 'mirror_copy'}
                onClick={() => setMode('mirror_copy')}
                className={`p-2 rounded-lg border text-left cursor-pointer transition-colors ${
                  mode === 'mirror_copy'
                    ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-100'
                    : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="font-semibold">{t('duplicate_and_mirror_for_ctf_maps')}</div>
                <div className="text-[11px] text-zinc-400">
                  {t('keep_existing_side_and_create_mirrored')}
                </div>
              </button>
              <button
                type="button"
                aria-pressed={mode === 'flip_in_place'}
                onClick={() => setMode('flip_in_place')}
                className={`p-2 rounded-lg border text-left cursor-pointer transition-colors ${
                  mode === 'flip_in_place'
                    ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-100'
                    : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="font-semibold">{t('flip_in_place')}</div>
                <div className="text-[11px] text-zinc-400">
                  {t('turn_the_chosen_objects_over_across')}
                </div>
              </button>
              <button
                type="button"
                aria-pressed={mode === 'symmetrize'}
                onClick={() => { setMode('symmetrize'); if (axisPreset === 'selection_center' || (axisPreset === 'origin' && !likelyAxis(snapshot.map))) setAxisPreset('map_center'); }}
                className={`p-2 rounded-lg border text-left cursor-pointer transition-colors ${
                  mode === 'symmetrize'
                    ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-100'
                    : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="font-semibold">{t('make_symmetric')}</div>
                <div className="text-[11px] text-zinc-400">
                  {t('keep_one_half_of_the_whole_map')}
                </div>
              </button>
            </div>
            {mode === 'symmetrize' && (
              <label className="flex items-center justify-between gap-2 pt-1">
                <span className="text-zinc-300">{t('half_to_keep')}</span>
                <select
                  aria-label={t('half_to_keep')}
                  value={keptSide}
                  onChange={(e) => setKeptSide(e.target.value as SymmetrySide | 'auto')}
                  className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
                >
                  <option value="auto">{t('auto_the_half_with_more_starts')}</option>
                  <option value="left">{kind === 'level' ? t('above_the_axis') : t('left_of_the_axis')}</option>
                  <option value="right">{kind === 'level' ? t('below_the_axis') : t('right_of_the_axis')}</option>
                </select>
              </label>
            )}
            {noTerrain && mode === 'symmetrize' && (
              <p role="alert" className="text-amber-200">
                {t('there_is_no_terrain_on_the_half_to_keep')}
              </p>
            )}
          </div>

          {mode !== 'symmetrize' && <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={mirrorUvs}
              onChange={(e) => setMirrorUvs(e.target.checked)}
              className="rounded border-zinc-700 bg-zinc-900 accent-fuchsia-400"
            />
            <span className="text-zinc-200">{t('mirror_the_texture_of_the_polygons_too')}</span>
          </label>}
        </div>

        <div className="px-5 py-3 bg-zinc-950 border-t border-zinc-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
          >
            {t('cancel')}
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-white font-semibold cursor-pointer"
          >
            {t('mirror')}
          </button>
        </div>
      </form>
    </div>
  );
};
