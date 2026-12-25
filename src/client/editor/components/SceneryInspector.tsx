import { ArrowDown,ArrowDownToLine,ArrowUp,ArrowUpToLine,RotateCcw } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { finishDrawing } from '@shared/mapgen/drawingCheck';
import type { PmsProp } from '@shared/pmsParser';
import { t } from '../../i18n';
import { loadSoldatAssetImage } from '../../renderer/assetLoader';
import { mapAssetSource } from '../../renderer/mapAssetSource';
import { emptySelection } from '../EditorDocument';
import { propDegrees, replacePropsScenery, setPropsAlpha, setPropsLevel, setPropSize, setPropsRotation } from '../sceneryOps';
import { sampleStamp } from '../sceneryStamp';
import { NeverUsePicture } from '../../components/NeverUsePicture';
import { assembleMapAiDrawing, checkMapAiDrawing, decodeMapAiPms } from '../mapAiClient';
import { NumberInput,CommitTextInput } from './EditorFields';
import { PanelCard } from './EditorPanelCard';
import { SceneryColorTools,SceneryGradientTools,SceneryMirrorTools,SceneryScaleTools,SceneryVariationTools } from './EditorSceneryTools';
import type { EditorRightDockProps } from './EditorRightDock';

type Props = Pick<EditorRightDockProps,'snapshot'|'onPropDrawOrder'|'onCommitMutation'|'placement'|'onChangePlacement'|'preferClassicBmp'>;
export function SceneryInspector({snapshot,onPropDrawOrder,onCommitMutation,placement,onChangePlacement,preferClassicBmp}:Props) {
  const {map,selection}=snapshot;
  const selectedProps=selection.props.map(i=>map.props[i]).filter(Boolean);
  const mixed=(value:(p:PmsProp)=>unknown)=>selectedProps.some(p=>value(p)!==value(selectedProps[0]));
  const mixedOpacity=mixed(p=>p.alpha);
  const current=useRef<typeof snapshot | null>(snapshot);
  useLayoutEffect(()=>{current.current=snapshot; return ()=>{current.current=null;};},[snapshot]);
  const picture=selectedProps.length&&!mixed(p=>map.scenery[p.style-1]?.filename)?map.scenery[selectedProps[0].style-1]?.filename:undefined;
  const {drawing}=snapshot;
  /** The map of the drawing as it is made now, as one step of the editor. Over an overlay he builds his own. */
  const remake=drawing&&!map.editorOverlay?async()=>{
    const {pmsBase64,detail}=await assembleMapAiDrawing(drawing);
    const made=finishDrawing(decodeMapAiPms(pmsBase64),await checkMapAiDrawing({id:drawing,detail}),map.waypoints.length>0);
    if(current.current!==snapshot)return t('the_map_was_changed_meanwhile_press');
    onCommitMutation('make_the_map_again',{...made,mapName:map.mapName},emptySelection(),undefined,{alone:true});
  }:undefined;
  return <>
    {selectedProps.length > 0 && (
      <PanelCard title={t('sceneries_3', { count: selectedProps.length })}>
        {/* Draw Order */}
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            onClick={() => onPropDrawOrder('front')}
            title={t('bring_to_front')}
            className="py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
          >
            <ArrowUpToLine className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onPropDrawOrder('forward')}
            title={t('step_forward')}
            className="py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onPropDrawOrder('backward')}
            title={t('step_backward')}
            className="py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onPropDrawOrder('back')}
            title={t('send_to_back')}
            className="py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
          >
            <ArrowDownToLine className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Scenery File */}
        <label className="space-y-1 block">
          <span className="text-zinc-400 text-[11px]">{t('image_file')}</span>
          <CommitTextInput
            list="sms-editor-sceneries"
            value={map.scenery[selectedProps[0].style - 1]?.filename ?? ''}
            mixed={mixed((p) => map.scenery[p.style - 1]?.filename)}
            onChange={(e) => onCommitMutation('change_scenery_image', replacePropsScenery(map, selection.props, e.target.value))}
            className="w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
          />
        </label>
        {picture && <NeverUsePicture file={picture} onRemake={remake} />}

        {/* Layer Level 0 / 1 / 2 */}
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              [0, t('back_0')],
              [1, t('middle_1')],
              [2, t('front_2')],
            ] as const
          ).map(([lvl, lbl]) => (
            <button
              key={lvl}
              type="button"
              onClick={() => onCommitMutation('change_scenery_layer', setPropsLevel(map, selection.props, lvl))}
              className={`py-1 rounded text-[11px] border cursor-pointer ${
                selectedProps.every((p) => p.level === lvl)
                  ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                  : 'bg-zinc-900 text-zinc-400 border-zinc-800'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* Stretched World Dimensions (Single or Multi Prop) */}
        {selectedProps.length === 1 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-zinc-400">
              <span>{t('stretched_size_w_h_u')}</span>
              <span className="font-mono text-zinc-500">
                {selectedProps[0].width}×{selectedProps[0].height} px
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <NumberInput
                min={2}
                step={1}
                title={t('width_2')}
                value={Math.max(
                  1,
                  Math.round(Math.abs(selectedProps[0].width * selectedProps[0].scaleX))
                )}
                onChange={(e) => onCommitMutation('stretch_scenery', setPropSize(map, selection.props[0], 'width', Number(e.target.value) || 2), undefined, 'prop_stretch_w')}
                className="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
              />
              <span className="text-zinc-500">×</span>
              <NumberInput
                min={2}
                step={1}
                title={t('height_2')}
                value={Math.max(
                  1,
                  Math.round(Math.abs(selectedProps[0].height * selectedProps[0].scaleY))
                )}
                onChange={(e) => onCommitMutation('stretch_scenery', setPropSize(map, selection.props[0], 'height', Number(e.target.value) || 2), undefined, 'prop_stretch_h')}
                className="flex-1 min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100"
              />
            </div>
          </div>
        )}

        <SceneryScaleTools map={map} indices={selection.props} onCommit={onCommitMutation} />

        {/* Rotation & Opacity Sliders */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-zinc-400 w-14 shrink-0">
              {t('rotation_2')}
            </span>
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              aria-label={t('rotation_2')}
              value={Math.round(propDegrees(selectedProps[0].rotation))}
              onChange={(e) => onCommitMutation('set_scenery_rotation', setPropsRotation(map, selection.props, Number(e.target.value) || 0), undefined, 'prop_rot')}
              className="flex-1 accent-cyan-400"
            />
            <NumberInput
              step={1}
              aria-label={t('rotation_2')}
              value={propDegrees(selectedProps[0].rotation)}
              mixed={mixed((p) => propDegrees(p.rotation))}
              onChange={(e) => onCommitMutation('set_scenery_rotation', setPropsRotation(map, selection.props, Number(e.target.value) || 0))}
              className="w-16 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-100"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] text-zinc-400 w-14 shrink-0">
              {mixedOpacity ? t('opacity') : t('opacity_pct', {
                pct: Math.round((selectedProps[0].alpha / 255) * 100),
              })}
            </span>
            <input
              type="range"
              min={0}
              max={255}
              aria-label={t('opacity')}
              value={selectedProps[0].alpha}
              onChange={(e) => onCommitMutation('set_scenery_opacity', setPropsAlpha(map, selection.props, Number(e.target.value)), undefined, 'prop_alpha')}
              className="flex-1 accent-cyan-400"
            />
            <NumberInput
              min={0}
              max={255}
              aria-label={t('opacity')}
              value={selectedProps[0].alpha}
              mixed={mixedOpacity}
              onChange={(e) => onCommitMutation('set_scenery_opacity', setPropsAlpha(map, selection.props, Number(e.target.value)))}
              className="w-16 bg-zinc-900 border border-zinc-700 rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-100"
            />
          </div>
        </div>

          <button
            type="button"
            onClick={async () => {
              const nextProps = [...map.props];
              let changed = false;
              for (const idx of selection.props) {
                const p = nextProps[idx];
                const scName = map.scenery[p?.style - 1]?.filename;
                if (!p || !scName) continue;
                const img = await loadSoldatAssetImage(
                  'scenery-gfx',
                  scName,
                  true,
                  preferClassicBmp,
                  false,
                  mapAssetSource(map)
                );
                if (img && img.width > 0 && img.height > 0 && (img.width !== p.width || img.height !== p.height)) {
                  const { raw: _raw, ...rest } = p;
                  nextProps[idx] = { ...rest, width: img.width, height: img.height };
                  changed = true;
                }
              }
              if (changed && current.current===snapshot) {
                onCommitMutation('reset_scenery_image_size', { ...map, props: nextProps });
              }
            }}
            title={t('give_the_scenery_the_width_and_height')}
            className="w-full py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t('reset_image_size')}
          </button>

        {/* Colorize & Atmosphere Presets */}
        <div className="pt-2 border-t border-zinc-800/80 space-y-1.5">
          <SceneryColorTools map={map} indices={selection.props} onCommit={onCommitMutation} />
          <SceneryGradientTools map={map} indices={selection.props} onCommit={onCommitMutation} />
          <SceneryVariationTools map={map} selection={selection} onCommit={onCommitMutation} />
          <SceneryMirrorTools map={map} indices={selection.props} onCommit={onCommitMutation} />

          <button
            type="button"
            onClick={() => onChangePlacement(sampleStamp(placement, map, selectedProps[0]))}
            className="w-full py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] font-medium cursor-pointer"
          >
            {t('copy_the_style_to_the_scenery_stamp')}
          </button>
        </div>
      </PanelCard>
    )}

  </>;
}
