import { X } from 'lucide-react';
import type { PmsWaypoint } from '@shared/pmsParser';
import { SPAWN_TYPES,WAYPOINT_ACTION_NAMES } from '@shared/soldatConstants';
import { spawnTypeName, t, type TextKey } from '../../i18n';
import { toggleWaypointConnection, type StepName } from '../EditorDocument';
import { PanelCard } from './EditorPanelCard';
import { NumberInput } from './EditorFields';
import type { EditorRightDockProps } from './EditorRightDock';

type Props=Pick<EditorRightDockProps,'snapshot'|'onCommitMutation'|'onFocusBounds'>;
/** The list with these rows changed; a changed row no longer has the bytes of its file record */
function edited<T extends { raw?: Uint8Array }>(list: readonly T[], rows: readonly number[], patch: Partial<T>): T[] {
  return list.map((row, i) => {
    if (!rows.includes(i)) return row;
    const { raw: _raw, ...rest } = row;
    return { ...rest, ...patch } as T;
  });
}

export function EntityInspector({snapshot,onCommitMutation,onFocusBounds}:Props) {
  const {map,selection}=snapshot;
  const selectedSpawns = selection.spawns.map((i) => map.spawnpoints[i]).filter(Boolean);
  const selectedColliders = selection.colliders.map((i) => map.colliders[i]).filter(Boolean);
  const mixedDiameter = selectedColliders.some((c) => Math.round(c.radius) !== Math.round(selectedColliders[0].radius));
  const selectedWaypoints = selection.waypoints.map((i) => map.waypoints[i]).filter(Boolean);
  const editWaypoints = (label: StepName, patch: Partial<PmsWaypoint>) =>
    onCommitMutation(label, { ...map, waypoints: edited(map.waypoints, selection.waypoints, patch) });
  return <>
    {selectedSpawns.length > 0 && (
      <PanelCard title={t('spawn_points_2', { count: selectedSpawns.length })}>
        <label className="space-y-1 block">
          <span className="text-zinc-400 text-[11px]">{t('spawn_or_item_type_0_16')}</span>
          <select
            value={selectedSpawns.every((o) => o.team === selectedSpawns[0].team) ? selectedSpawns[0].team : ''}
            onChange={(e) => onCommitMutation('change_spawn_type', { ...map, spawnpoints: edited(map.spawnpoints, selection.spawns, { team: Number(e.target.value) }) })}
            className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
          >
            {!selectedSpawns.every((o) => o.team === selectedSpawns[0].team) && (
              <option value="" disabled>
                {t('mixed_3')}
              </option>
            )}
            {selectedSpawns.every((o) => o.team === selectedSpawns[0].team) && !SPAWN_TYPES[selectedSpawns[0].team] && (
              <option value={selectedSpawns[0].team}>{t('type_3', { n: selectedSpawns[0].team })}</option>
            )}
            {Object.values(SPAWN_TYPES).map((sp) => (
              <option key={sp.team} value={sp.team}>
                {sp.team}: {spawnTypeName(sp)}
              </option>
            ))}
          </select>
        </label>
      </PanelCard>
    )}

    {selectedColliders.length > 0 && (
      <PanelCard title={t('colliders_3', { count: selectedColliders.length })}>
        <label className="flex items-center justify-between gap-2">
          <span className="text-zinc-400 text-[11px]">{t('diameter_radius_in_the_pms')}</span>
          <NumberInput
            min={2}
            max={2000}
            value={Math.round(selectedColliders[0].radius)}
            mixed={mixedDiameter}
            onChange={(e) => onCommitMutation('resize_collider', { ...map, colliders: edited(map.colliders, selection.colliders, { radius: Math.max(2, Number(e.target.value)) }) })}
            className="w-24 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
          />
        </label>
        {!mixedDiameter && (
          <div className="bg-zinc-900/70 rounded p-2 text-[10px] font-mono text-zinc-400">
            {t('bullet_collision_radius_d_1_7')}{' '}
            <span className="text-amber-300">
              {(selectedColliders[0].radius / 1.7).toFixed(1)} u
            </span>
          </div>
        )}
      </PanelCard>
    )}

    {selectedWaypoints.length > 0 && (
      <PanelCard title={t('bot_waypoints_2', { count: selectedWaypoints.length })}>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-0.5 block">
            <span className="text-[10px] text-zinc-400">{t('bot_path')}</span>
            <select
              value={selectedWaypoints.every((o) => o.pathNum === selectedWaypoints[0].pathNum) ? selectedWaypoints[0].pathNum : ''}
              onChange={(e) => editWaypoints('change_waypoint_path', { pathNum: Number(e.target.value) })}
              className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
            >
              {!selectedWaypoints.every((o) => o.pathNum === selectedWaypoints[0].pathNum) && (
                <option value="" disabled>
                  {t('mixed_3')}
                </option>
              )}
              <option value={1}>{t('path_1_alpha')}</option>
              <option value={2}>{t('path_2_bravo')}</option>
            </select>
          </label>
          <label className="space-y-0.5 block">
            <span className="text-[10px] text-zinc-400">{t('special_action')}</span>
            <select
              value={selectedWaypoints.every((o) => o.action === selectedWaypoints[0].action) ? selectedWaypoints[0].action : ''}
              onChange={(e) => editWaypoints('change_waypoint_action', { action: Number(e.target.value) })}
              className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
            >
              {!selectedWaypoints.every((o) => o.action === selectedWaypoints[0].action) && (
                <option value="" disabled>
                  {t('mixed_3')}
                </option>
              )}
              {Object.entries(WAYPOINT_ACTION_NAMES).map(([id, name]) => (
                <option key={id} value={Number(id)}>
                  {id}: {t(name)}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Movement Flags */}
        <div className="grid grid-cols-3 gap-1.5 pt-1">
          {(
            [
              ['left', t('left'), 'set_waypoint_left'],
              ['right', t('right'), 'set_waypoint_right'],
              ['up', t('jump_up'), 'set_waypoint_up'],
              ['down', t('crouch'), 'set_waypoint_down'],
              ['jetpack', t('jetpack'), 'set_waypoint_jetpack'],
            ] as const satisfies ReadonlyArray<readonly [string, string, TextKey]>
          ).map(([flag, label, step]) => (
            <label
              key={flag}
              className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer"
            >
              <input
                type="checkbox"
                // Checked only when every selected waypoint has the flag; partly set shows the mixed state
                checked={selectedWaypoints.every((w) => Boolean(w[flag]))}
                ref={(el) => {
                  if (el) el.indeterminate = selectedWaypoints.some((w) => Boolean(w[flag])) && !selectedWaypoints.every((w) => Boolean(w[flag]));
                }}
                onChange={(e) => editWaypoints(step, { [flag]: e.target.checked })}
                className="rounded border-zinc-700 bg-zinc-900 accent-cyan-400"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        {/* Outgoing Connections */}
        {selectedWaypoints.length === 1 && (
          <div className="pt-1.5 border-t border-zinc-800/80 space-y-1">
            <div className="text-[10px] text-zinc-400">
              {t('links_20_shift_click_with_the_waypoint', {
                count: selectedWaypoints[0].connections.length,
              })}
            </div>
            <div className="flex flex-wrap gap-1">
              {selectedWaypoints[0].connections.map((connOneBased) => (
                <span
                  key={connOneBased}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-[10px] text-amber-200"
                >
                  <button
                    type="button"
                    onClick={() => {
                      const targetWp = map.waypoints[connOneBased - 1];
                      if (targetWp) {
                        onFocusBounds({
                          left: targetWp.x - 60,
                          right: targetWp.x + 60,
                          top: targetWp.y - 60,
                          bottom: targetWp.y + 60,
                        });
                      }
                    }}
                    className="hover:underline cursor-pointer"
                  >
                    → #{connOneBased}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextMap = toggleWaypointConnection(
                        map,
                        selection.waypoints[0],
                        connOneBased - 1,
                        false
                      );
                      onCommitMutation('disconnect_waypoint', nextMap);
                    }}
                    className="text-zinc-500 hover:text-red-300 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
      </PanelCard>
    )}

  </>;
}
