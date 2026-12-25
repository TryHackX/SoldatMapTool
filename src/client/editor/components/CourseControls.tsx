import { useCallback, useEffect, useRef, useState } from 'react';
import type { CourseSettings } from '@shared/courseGenerator';
import { t } from '../../i18n';
import { MAX_SEED, randomSeed, seedFrom } from './TunnelControls';

export function CourseControls({ value, onChange }: {
  value: CourseSettings; onChange: (settings: CourseSettings) => void;
}) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const controls = [
    ['spacing', 'Platform spacing', 36, 180],
    ['deadly', 'Deadly pits', 0, 100],
    ['hurt', 'Hurt platforms', 0, 100],
    ['bounce', 'Bounce platforms', 0, 100],
  ] as const;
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
        setStatus(profile.skipped ? t('Unreadable or changed maps left out: {n}', { n: profile.skipped }) : '');
      } else setStatus(t('No climb map of the library fits.'));
    } catch { if (!request.signal.aborted) setStatus(t('The map list is not available. Try again when the maps have been read.')); }
    finally { if (!request.signal.aborted) setBusy(false); }
  }, []);
  useEffect(() => {
    return () => active.current?.abort();
  }, []);
  return <fieldset disabled={busy} className="space-y-2 text-xs text-zinc-300">
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2">{t('Seed')}
        <input type="number" min="0" max={MAX_SEED} value={value.seed} className="w-28 rounded border border-zinc-700 bg-zinc-950 p-1"
          onChange={e => onChange({ ...value, seed: seedFrom(e.target.value) })} />
      </label>
      <button type="button" className="text-cyan-300" onClick={() => onChange({ ...value, seed: randomSeed() })}>{t('Random seed')}</button>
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
    }}>{t('Mix the surfaces at random')}</button><p className="text-zinc-400">{t('More than 100% together is brought down evenly. The start and the end are safe.')}</p>
    <button type="button" className="text-cyan-300" onClick={fromLibrary}>{t('Read your climb maps')}</button>
    <div role="status" className="text-zinc-400">{busy ? t('Measuring your climb maps…') : <>
      {value.profile && t('{pairs} pairs of ledges from {maps} maps. Bounces measured on {bounce} maps.', {
        pairs: value.profile.pairs, maps: value.profile.measuredMaps, bounce: value.profile.bounceMaps
      })}
      {' '}{status}
    </>}</div>
  </fieldset>;
}
