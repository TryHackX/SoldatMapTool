import type { EditorAssetItem } from '@shared/apiTypes';
import type { PmsMapData } from '@shared/pmsParser';
import { t } from '../../i18n';
import { hexToRgb, rgbToHex } from '../colorTools';
import { memoIgnoringCallbacks } from '../memoIgnoringCallbacks';
import { CommitTextInput, EditorColorInput, NumberInput } from './EditorFields';
import { FoldSection, PanelCard } from './EditorPanelCard';
import type { EditorRightDockProps } from './EditorRightDock';
import { SceneryHazeTools } from './EditorSceneryTools';

/** What belongs to the whole map: shown while nothing is selected, and not drawn again at every step of the playtest */
export const MapSettingsPanel = memoIgnoringCallbacks(({ map, textures, onUpdateHeader, onCommitMutation }: Pick<EditorRightDockProps, 'onUpdateHeader' | 'onCommitMutation'> & {
  map: PmsMapData;
  textures?: EditorAssetItem[];
}) => {
  return (
    <div className="space-y-3">
      <PanelCard title={t('Map settings')}>
        <label className="space-y-1 block">
          <div className="flex justify-between text-[11px]">
            <span className="text-zinc-400">{t('Map description')}</span>
            <span className="font-mono text-zinc-500">{map.mapName.length}/38</span>
          </div>
          <CommitTextInput
            maxLength={38}
            value={map.mapName}
            onChange={(e) => onUpdateHeader({ mapName: e.target.value })}
            className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-zinc-100"
          />
        </label>

        <label className="space-y-1 block">
          <div className="flex justify-between text-[11px]">
            <span className="text-zinc-400">{t('Main texture')}</span>
            <span className="font-mono text-zinc-500">{map.texture.length}/24</span>
          </div>
          <CommitTextInput
            maxLength={24}
            list="sms-editor-textures"
            value={map.texture}
            onChange={(e) => onUpdateHeader({ texture: e.target.value })}
            className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
          />
          <datalist id="sms-editor-textures">
            {(textures ?? []).map((tx) => (
              <option key={tx.name} value={tx.name} />
            ))}
          </datalist>
        </label>

        {/* Background Gradient */}
        <div className="space-y-1.5">
          <span className="text-zinc-400 text-[11px] block">{t('Sky background gradient')}</span>
          <div className="flex items-center gap-2">
            <label className="flex-1 flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded p-1.5">
              <EditorColorInput
                value={rgbToHex(map.bgColorTop)}
                onChange={(e) =>
                  onUpdateHeader({ bgColorTop: hexToRgb(e.target.value, 255) }, 'header_sky_top')
                }
                className="w-6 h-6 rounded bg-transparent cursor-pointer"
              />
              <span className="text-[11px] text-zinc-300">{t('Top')}</span>
            </label>
            <button
              type="button"
              onClick={() =>
                onUpdateHeader({ bgColorTop: map.bgColorBtm, bgColorBtm: map.bgColorTop })
              }
              title={t('Swap the top and bottom colours')}
              className="px-2 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
            >
              ⇄
            </button>
            <label className="flex-1 flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded p-1.5">
              <EditorColorInput
                value={rgbToHex(map.bgColorBtm)}
                onChange={(e) =>
                  onUpdateHeader({ bgColorBtm: hexToRgb(e.target.value, 255) }, 'header_sky_bottom')
                }
                className="w-6 h-6 rounded bg-transparent cursor-pointer"
              />
              <span className="text-[11px] text-zinc-300">{t('Bottom')}</span>
            </label>
          </div>
        </div>

        {/* Jet Fuel */}
        <div className="space-y-1.5">
          <div className="flex justify-between text-[11px]">
            <span className="text-zinc-400">{t('Jetpack fuel')}</span>
            <span className="font-mono text-emerald-300">
              {t('{jet} ({ticks} ticks)', { jet: map.startJet, ticks: map.startJetGame })}
            </span>
          </div>
          <NumberInput
            min={0}
            max={10000}
            aria-label={t('Jetpack fuel')}
            value={map.startJet}
            onChange={(e) => onUpdateHeader({ startJet: Number(e.target.value) }, 'header_jet')}
            className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
          />
          <div className="flex flex-wrap gap-1">
            {[
              [0, t('None')],
              [50, t('Low')],
              [100, t('Standard')],
              [200, t('High')],
              [800, t('Max')],
            ].map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => onUpdateHeader({ startJet: Number(val) })}
                className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-300 cursor-pointer"
              >
                {lbl} ({val})
              </button>
            ))}
          </div>
        </div>

        {/* Kits & Weather & Steps */}
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 block">
            <span className="text-zinc-400 text-[11px]">{t('Grenade packs (0–12)')}</span>
            <NumberInput
              min={0}
              max={12}
              value={map.grenadePacks}
              onChange={(e) => onUpdateHeader({ grenadePacks: Number(e.target.value) })}
              className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-zinc-400 text-[11px]">{t('Medikit packs (0–12)')}</span>
            <NumberInput
              min={0}
              max={12}
              value={map.medikits}
              onChange={(e) => onUpdateHeader({ medikits: Number(e.target.value) })}
              className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-zinc-400 text-[11px]">{t('Weather')}</span>
            <select
              value={map.weather}
              onChange={(e) => onUpdateHeader({ weather: Number(e.target.value) })}
              className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
            >
              <option value={0}>0: {t('No weather')}</option>
              <option value={1}>1: {t('Rain')}</option>
              <option value={2}>2: {t('Sandstorm')}</option>
              <option value={3}>3: {t('Snow')}</option>
            </select>
          </label>
          <label className="space-y-1 block">
            <span className="text-zinc-400 text-[11px]">{t('Footsteps')}</span>
            <select
              value={map.steps}
              onChange={(e) => onUpdateHeader({ steps: Number(e.target.value) })}
              className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-100"
            >
              <option value={0}>0: {t('Hard ground')}</option>
              <option value={1}>1: {t('Soft ground')}</option>
              <option value={2}>2: {t('No footsteps')}</option>
            </select>
          </label>
        </div>
      </PanelCard>
      <FoldSection card title={t('Atmosphere')}>
        <SceneryHazeTools map={map} onCommit={onCommitMutation} />
      </FoldSection>
    </div>
  );
});
