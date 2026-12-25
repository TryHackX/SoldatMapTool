import { type Dispatch, type SetStateAction } from 'react';
import { LibraryStyleControls } from './LibraryStyleControls';
import { TUNNEL_PALETTES, type TunnelSettings } from '@shared/climbTunnel';
import { t } from '../../i18n';
import { TunnelChamberControls } from './TunnelChamberControls';

type Setter = Dispatch<SetStateAction<TunnelSettings>>;
type Choice<T extends string> = readonly [T, string];

export function TunnelChoices<T extends string>({ label, value, choices, onChange }: {
  label: string; value: T; choices: readonly Choice<T>[]; onChange: (key: T) => void;
}) {
  return <fieldset className="space-y-1.5"><legend className="text-xs font-medium text-zinc-300">{label}</legend>
    <div className="flex flex-wrap gap-1">{choices.map(([key, name]) =>
      <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}
        className={'rounded-md border px-2.5 py-1.5 text-xs transition-colors ' + (key === value
          ? 'border-cyan-400/60 bg-cyan-950 text-cyan-200' : 'border-zinc-700 bg-zinc-900 text-zinc-400 hover:text-zinc-100')}>
        {t(name)}
      </button>)}</div>
  </fieldset>;
}

const features = [
  ['ramps', 'Takeoff ramps'], ['spikes', 'Floor spikes'], ['lowCeilings', 'Low ceilings'],
  ['drops', 'Drop-offs'], ['ice', 'Ice sections'], ['deadlyWalls', 'Deadly walls'], ['floatingHazards', 'Suspended hazards'],
] as const;
const surfaces = [['deadly', 'Deadly terrain'], ['hurt', 'Terrain that hurts'], ['bounce', 'Bounce surfaces']] as const;

export const MAX_SEED = 2147483647;
export const randomSeed = () => Math.floor(Math.random() * MAX_SEED);
/** What is typed into a seed field, as a number the generators take */
export const seedFrom = (text: string) => Math.min(MAX_SEED, Math.max(0, Math.floor(Number(text))));

type SliderKey = 'clearance' | 'roughness' | 'deadly' | 'hurt' | 'bounce';
function SettingSlider({ settings, setSettings, name, label, min, max, unit }: {
  settings: TunnelSettings; setSettings: Setter; name: SliderKey; label: string; min: number; max: number; unit: string;
}) {
  return <label className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1 text-xs text-zinc-300">
    <span>{t(label)}</span><span className="font-mono text-zinc-400">{settings[name]}{unit}</span>
    <input className="col-span-2 w-full accent-cyan-400" aria-label={t(label)} type="range" min={min} max={max} value={settings[name]}
      onChange={e => { const value = Number(e.currentTarget.value); setSettings(old => ({ ...old, [name]: value })); }} />
  </label>;
}

export function TunnelControls({ settings, setSettings }: { settings: TunnelSettings; setSettings: Setter }) {
  return <>
    <TunnelChoices label={t('Climb difficulty')} choices={[['relaxed', 'Relaxed'], ['race', 'Time trial'], ['expert', 'Expert']]} value={settings.difficulty}
      onChange={difficulty => setSettings(old => ({ ...old, difficulty }))} />
    <fieldset className="space-y-2"><legend className="text-xs font-medium text-zinc-300">{t('Rock palette')}</legend>
      <div className="flex flex-wrap items-center gap-2">{(Object.keys(TUNNEL_PALETTES) as (keyof typeof TUNNEL_PALETTES)[]).map(key => {
        const p = TUNNEL_PALETTES[key];
        const css = (c: typeof p.rim) => `rgb(${c.r} ${c.g} ${c.b})`;
        return <button type="button" key={key} title={t(p.label)} aria-label={t(p.label)} aria-pressed={settings.palette === key}
          onClick={() => setSettings(old => ({ ...old, palette: key }))}
          className={'h-7 w-9 rounded-md border ' + (key === settings.palette ? 'border-white ring-2 ring-cyan-500 ring-offset-2 ring-offset-zinc-900' : 'border-white/15')}
          style={{ background: `linear-gradient(135deg,${css(p.skyTop)} 37%,${css(p.rock)} 38% 71%,${css(p.rim)} 72%)` }} />;
      })}</div></fieldset>
    <SettingSlider settings={settings} setSettings={setSettings} name="clearance" label="Tunnel width" min={80} max={220} unit=" u" />
  </>;
}

/** The settings that are changed now and then; the window keeps them under More. */
export function TunnelDetails({ settings, setSettings, drawn }: { settings: TunnelSettings; setSettings: Setter; drawn: boolean }) {
  function set<K extends keyof TunnelSettings>(key: K, value: TunnelSettings[K]) {
    setSettings(prev => ({ ...prev, [key]: value }));
  }
  return <div className="space-y-4">
    {!drawn && <>
      <TunnelChoices label={t('Route length')} choices={[['short', 'Short'], ['medium', 'Medium'], ['long', 'Long']]} value={settings.length}
        onChange={v => set('length', v)} />
      <TunnelChoices label={t('Route direction')} choices={[['winding', 'Winding'], ['up', 'Uphill'], ['down', 'Downhill'], ['across', 'Across']]} value={settings.direction} onChange={v => set('direction', v)} />
    </>}
    <div className="space-y-1.5">
      <TunnelChoices label={t('Rock formation')} choices={[['classic', 'Classic walls'], ['karst', 'Natural cave']]}
        value={settings.rockStyle ?? 'classic'} onChange={v => set('rockStyle', v)} />
      {settings.rockStyle === 'karst' && <p className="text-[11px] leading-relaxed text-zinc-400">
        {t('Rock roughness shapes the vaults. Markings add mineral veins around the route.')}
      </p>}
    </div>
    <SettingSlider settings={settings} setSettings={setSettings} name="roughness" label="Rock roughness" min={0} max={100} unit="%" />
    <TunnelChamberControls settings={settings} setSettings={setSettings} />
    <fieldset className="space-y-1.5"><legend className="font-medium text-zinc-300">{t('Terrain features')}</legend>
      <div className="grid grid-cols-2 gap-1.5">{features.map(([key, label]) => <label key={key}
        className="flex items-center gap-2 rounded-md border border-zinc-800 px-2 py-1.5 text-[11px] text-zinc-300">
        <input type="checkbox" checked={settings[key]} onChange={e => set(key, e.target.checked)} className="accent-cyan-400" />{t(label)}
      </label>)}</div></fieldset>
    <details className="rounded border border-zinc-800 px-2 py-2"><summary className="cursor-pointer text-zinc-300">{t('Surface densities')}</summary>
      <div className="mt-3 space-y-2">{surfaces.map(([key, label]) =>
        <SettingSlider key={key} settings={settings} setSettings={setSettings} name={key} label={label} min={0} max={100} unit="%" />)}</div>
    </details>
    <label className="flex items-center gap-2 text-zinc-300">{t('Seed')} <input type="number" min="0" max={MAX_SEED} value={settings.seed}
      className="w-28 rounded border border-zinc-700 bg-zinc-950 p-1.5 font-mono" onChange={e => set('seed', seedFrom(e.target.value))} /></label>
    <LibraryStyleControls settings={settings} setSettings={setSettings} />
  </div>;
}
