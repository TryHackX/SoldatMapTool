import { ChevronDown, Eye, EyeOff, ImagePlus, Lock, LockOpen, Shapes, Sparkles, Trash2, Undo2 } from 'lucide-react';
import type { MapOverlay } from '@shared/mapOverlay';
import { MenuButton, MenuItem } from '../../components/Menu';
import { t, type TextKey } from '../../i18n';
import { choosePicture } from '../../utils/pictureFile';
import { NumberInput } from './EditorFields';

export interface OverlayPanelProps {
  overlay?: MapOverlay;
  overlayShown: boolean;
  onShowOverlay: (shown: boolean) => void;
  /** With a `transactionId` the steps of a slider are one step to undo */
  onChangeOverlay: (patch: Partial<MapOverlay>, transactionId?: string) => void;
  onOverlayHome: () => void;
  onRemoveOverlay: () => void;
  onChooseDrawing: (file: File) => void;
  onOpenImageTrace: () => void;
  onDrawOverlay: () => void;
}

const ICON = 'h-3.5 w-3.5 shrink-0';

/** The section "Overlay" of the left panel: where one comes from, and how the one that is there is seen. */
export function OverlayPanel({ overlay, overlayShown: shown, onShowOverlay, onChangeOverlay, onOverlayHome, onRemoveOverlay, onChooseDrawing, onOpenImageTrace, onDrawOverlay }: OverlayPanelProps) {
  const icon = 'cursor-pointer rounded p-1 text-zinc-300 hover:bg-zinc-800';
  return (
    <section aria-label={t('overlay')} className="space-y-2 pt-1">
      <h3 className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">{t('overlay')}</h3>
      {overlay ? (
        <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5 text-[11px] text-zinc-300">
          <div className="flex items-center gap-1">
            <span className="mr-auto truncate font-mono text-cyan-200" title={overlay.name}>{overlay.name}</span>
            <button type="button" className={icon} aria-pressed={shown} aria-label={shown ? t('hide_the_overlay') : t('show_the_overlay')} title={(shown ? t('hide_the_overlay') : t('show_the_overlay')) + ' (F2)'}
              onClick={() => onShowOverlay(!shown)}>{shown ? <Eye className={ICON + ' text-cyan-300'} /> : <EyeOff className={ICON + ' text-zinc-500'} />}</button>
            <button type="button" className={icon} aria-pressed={overlay.locked} aria-label={overlay.locked ? t('unlock_the_overlay') : t('lock_the_overlay')}
              title={overlay.locked ? t('locked_clicks_go_through_it_to_the_map') : t('lock_it_so_that_clicks_go_through')}
              onClick={() => onChangeOverlay({ locked: !overlay.locked })}>{overlay.locked ? <Lock className={ICON + ' text-amber-300'} /> : <LockOpen className={ICON} />}</button>
            <button type="button" className={icon + ' hover:text-red-300'} aria-label={t('remove_the_overlay')} title={t('remove_the_overlay')} onClick={onRemoveOverlay}><Trash2 className={ICON} /></button>
          </div>
          <label className="block space-y-0.5">
            <span className="flex justify-between text-[10px] text-zinc-400">{t('how_strong_it_is')}<span className="font-mono text-zinc-200">{Math.round(overlay.opacity * 100)}%</span></span>
            <input type="range" min={5} max={100} value={Math.round(overlay.opacity * 100)} className="w-full accent-cyan-400"
              onChange={(e) => onChangeOverlay({ opacity: Number(e.target.value) / 100 }, 'overlay_opacity')} />
          </label>
          <div role="group" aria-label={t('where_it_lies')} className="grid grid-cols-2 gap-1">
            {([[false, 'over_the_map'], [true, 'behind_the_map']] satisfies [boolean, TextKey][]).map(([behind, name]) => (
              <button key={name} type="button" aria-pressed={overlay.behind === behind} onClick={() => onChangeOverlay({ behind })}
                className={'cursor-pointer rounded px-1.5 py-1 ' + (overlay.behind === behind ? 'bg-cyan-500/15 font-semibold text-cyan-200 ring-1 ring-cyan-500/40' : 'bg-zinc-900 hover:bg-zinc-800')}>{t(name)}</button>
            ))}
          </div>
          <label className="flex cursor-pointer items-center gap-2" title={t('for_the_tools_that_draw_polygons')}>
            <input type="checkbox" checked={overlay.snap} onChange={(e) => onChangeOverlay({ snap: e.target.checked })} className="accent-cyan-400" />
            {overlay.outline ? t('corners_jump_to_the_outline') : t('corners_jump_to_its_lines')}</label>
          {!overlay.locked && <>
            <p className="text-[10px] leading-snug text-zinc-400">{t('with_the_select_tool_drag_it_to_move')}</p>
            <div className="grid grid-cols-5 gap-1">
              {([['X', 'X', 'x'], ['Y', 'Y', 'y'], ['W', t('width_2'), 'width'], ['H', t('height_2'), 'height'], ['°', t('angle'), 'angle']] as const).map(([sign, name, side]) => (
                <label key={side} className="block space-y-0.5" title={name}>
                  <span className="block text-[10px] text-zinc-500">{sign}</span>
                  <NumberInput aria-label={name} {...(side === 'width' || side === 'height' ? { min: 8 } : {})} value={Math.round(overlay[side])} onChange={(e) => onChangeOverlay({ [side]: Number(e.target.value) })}
                    className="w-full rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 font-mono text-[11px] text-zinc-100" />
                </label>
              ))}
            </div>
            <button type="button" className="flex cursor-pointer items-center gap-1.5 text-zinc-300 hover:text-white" onClick={onOverlayHome}><Undo2 className={ICON} />{t('back_to_its_first_place_and_size')}</button>
          </>}
          <p className="text-[10px] leading-snug text-zinc-500">{t('it_is_not_in_the_pms_file_so_the_game')}</p>
        </div>
      ) : <p className="text-[10px] leading-snug text-zinc-500">{t('a_see_through_picture_to_build_after')}</p>}
      <MenuButton className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-left text-[11px] text-zinc-300 hover:border-zinc-600 hover:bg-zinc-900"
        button={<><ImagePlus className={ICON + ' text-cyan-300'} />{overlay ? t('another_overlay') : t('lay_an_overlay')}<ChevronDown className={ICON + ' ml-auto'} /></>}>
        <MenuItem icon={<ImagePlus className={ICON} />} title={t('a_scan_a_photo_of_a_sheet_of_paper')} onSelect={() => choosePicture(onChooseDrawing)}>{t('my_own_drawing_or_a_photo_of_it')}</MenuItem>
        <MenuItem icon={<Sparkles className={ICON} />} onSelect={onDrawOverlay}>{t('a_drawing_of_the_map_ai')}</MenuItem>
        <MenuItem icon={<Shapes className={ICON} />} onSelect={onOpenImageTrace}>{t('turn_a_picture_into_polygons')}</MenuItem>
      </MenuButton>
    </section>
  );
}
