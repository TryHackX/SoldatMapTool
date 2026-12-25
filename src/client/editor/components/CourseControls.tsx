import { useCallback, useEffect, useRef, useState } from 'react';
import type { CourseSettings } from '@shared/courseGenerator';
import { t, type TextKey } from '../../i18n';
import { MAX_SEED, randomSeed, seedFrom } from './TunnelControls';

export function CourseControls({ value, onChange }: {
  value: CourseSettings; onChange: (settings: CourseSettings) => void;
}) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const controls = [
    ['spacing', 'platform_spacing', 36, 180],
    ['deadly', 'deadly_pits', 0, 100],
    ['hurt', 'hurt_platforms', 0, 100],
    ['bounce', 'bounce_platforms', 0, 100],
  ] as const satisfies ReadonlyArray<readonly [string, TextKey, number, number]>;
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const active = useRef<AbortController | undefined>(undefined);
  const fromLibrary = useCallback(async () => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    try {
      const response = await fetch('/api/editor/climb-profile', { signal: request.signal });
      if (!response.ok) throw new Error();
      const profile = await response.json();
      if (request.signal.aborted) return;
      if (profile.samples) {
        const current = latest.current;
        current.onChange({ ...current.value, deadly: profile.deadly, hurt: profile.hurt, bounce: profile.bounce, profile: profile.geometry });
        setStatus(profile.skipped ? t('unreadable_or_changed_maps_left_out', { n: profile.skipped }) : '');
      } else setStatus(t('no_climb_map_of_the_library_fits'));
    } catch { if (!request.signal.aborted) setStatus(t('the_map_list_is_not_available_try_again')); }
    finally { if (!request.signal.aborted) setBusy(false); }
  }, []);
  useEffect(() => {
    return () => active.current?.abort();
  }, []);
  return <fieldset disabled={busy} className="space-y-2 text-xs text-zinc-300">
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2">{t('seed')}
        <input type="number" min="0" max={MAX_SEED} value={value.seed} className="w-28 rounded border border-zinc-700 bg-zinc-950 p-1"
          onChange={e => onChange({ ...value, seed: seedFrom(e.target.value) })} />
      </label>
      <button type="button" className="text-cyan-300" onClick={() => onChange({ ...value, seed: randomSeed() })}>{t('random_seed')}</button>
    </div>
    {controls.map(([key, label, min, max]) =>
      <label key={key} className="flex items-center gap-2">
        <span className="flex-1">{t(label)}</span>
        <input className="w-1/3 min-w-20 accent-cyan-500" type="range" min={min} max={max} value={value[key]}
          onChange={e => onChange({ ...value, [key]: Number(e.target.value) })} />
        <span className="w-10 text-right font-mono">{value[key] + (key === 'spacing' ? ' u' : '%')}</span>
      </label>)}
    <button type="button" className="text-cyan-300" onClick={() => {
      const cuts = [0, Math.random(), Math.random(), Math.random(), 1].sort((a, b) => a - b).map(n => Math.round(n * 100));
      onChange({ ...value, deadly: cuts[1], hurt: cuts[2] - cuts[1], bounce: cuts[3] - cuts[2] });
    }}>{t('mix_the_surfaces_at_random')}</button><p className="text-zinc-400">{t('more_than_100_together_is_brought_down')}</p>
    <button type="button" className="text-cyan-300" onClick={fromLibrary}>{t('read_your_climb_maps')}</button>
    <div role="status" className="text-zinc-400">{busy ? t('measuring_your_climb_maps') : <>
      {value.profile && t('pairs_pairs_of_ledges_from_maps_maps', {
        pairs: value.profile.pairs, maps: value.profile.measuredMaps, bounce: value.profile.bounceMaps
      })}
      {' '}{status}
    </>}</div>
  </fieldset>;
}
