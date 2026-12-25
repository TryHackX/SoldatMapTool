import { Check, Layers2, SlidersHorizontal, X } from 'lucide-react';
import { locale, t, tp, type TextKey } from '../../i18n';
import { rgbToHex, hexToRgbOr } from '../colorTools';
import type { PlacedPictureTool } from '../usePlacedPicture';

/** Steps of the slider for the number of polygons: few matter singly, of many only the size of the number */
const MOST = [20, 40, 60, 100, 150, 200, 300, 400, 600, 800, 1200, 2000, 3000, 4000];
/** The slider for detail goes from coarse on the left to fine on the right */
export const FINEST = 0.5, COARSEST = 6;
export const TOO_MANY: TextKey = 'this_picture_has_too_many_small_spots';

/** The settings that matter for the picture on the map, over the map. */
export function PictureBar({ tool, onMore }: { tool: PlacedPictureTool; onMore: () => void }) {
  const { picture, settings, traced, change, putIn, pin, drop } = tool;
  if (!picture) return null;
  const count = traced?.polygons.length ?? 0, step = MOST.findIndex((n) => n >= settings.most);
  return (
    <section data-map-ui aria-label={t('image_to_polygons')}
      // A slider that was just moved has no use for Enter
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); putIn(); } }}
      className="absolute top-3 left-1/2 z-10 max-w-[calc(100%-1.5rem)] -translate-x-1/2 space-y-1.5 rounded-lg border border-zinc-700 bg-zinc-900/95 p-2.5 text-xs text-zinc-200 shadow-xl cursor-default">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <label className="flex items-center gap-1.5">{t('detail')}
          <input type="range" min={FINEST} max={COARSEST} step={0.1} value={FINEST + COARSEST - settings.coarseness} className="w-24 accent-emerald-500"
            onChange={(e) => change({ coarseness: FINEST + COARSEST - Number(e.target.value) })} /></label>
        <label className="flex items-center gap-1.5">{t('polygons_at_most')}
          <input type="range" min={0} max={MOST.length - 1} value={step < 0 ? MOST.length - 1 : step} aria-valuetext={String(settings.most)} className="w-24 accent-emerald-500"
            onChange={(e) => change({ most: MOST[Number(e.target.value)] })} />
          <span className="w-9 font-mono">{settings.most.toLocaleString(locale)}</span></label>
        <label className="flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={settings.pictureColors} onChange={(e) => change({ pictureColors: e.target.checked })} className="accent-emerald-500" />{t('colours_of_the_picture')}</label>
        {!settings.pictureColors && <input type="color" aria-label={t('colour')} title={t('colour')} value={rgbToHex(settings.color)} className="h-6 w-7 cursor-pointer rounded bg-transparent"
          onChange={(e) => change({ color: hexToRgbOr(e.target.value, settings.color) })} />}
        <span role="status" className="font-semibold text-emerald-300">{count ? tp(count, 'polygons_6', { n: count.toLocaleString(locale) }) : t(traced?.tooMany ? TOO_MANY : 'nothing_to_see_at_this_threshold')}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-auto pr-3 text-[11px] text-zinc-400">{picture.set ? t('drag_a_corner_for_the_size_with_shift') : t('click_to_set_the_picture_down_alt_wheel')}</span>
        <button type="button" onClick={onMore} className="flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800"><SlidersHorizontal size={13} />{t('more_settings')}</button>
        <button type="button" onClick={pin} title={t('keeps_the_picture_as_an_overlay_to_draw')} className="flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800"><Layers2 size={13} />{t('keep_as_an_overlay')}</button>
        <button type="button" onClick={drop} title={t('takes_the_picture_away_escape')} className="flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800"><X size={13} />{t('drop')}</button>
        <button type="button" disabled={!count} onClick={putIn} title={t('puts_the_polygons_on_the_map_enter')} className="flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"><Check size={13} />{t('put_in')}</button>
      </div>
    </section>
  );
}
