import { POLY_TYPES } from '@shared/soldatConstants';
import { polyTypeName, t } from '../../i18n';
import type { EditorBrushSettings } from '../types';

/** The types as a palette for the brush */
export function PolygonTypeBrushPanel({ brush, onChangeBrush }: { brush: EditorBrushSettings; onChangeBrush: (next: EditorBrushSettings) => void }) {
  return <>
    <div role="radiogroup" aria-label={t('Polygon type')} className="grid max-h-72 grid-cols-2 gap-0.5 overflow-y-auto">
      {Object.values(POLY_TYPES).map((meta) => {
        const name = polyTypeName(meta), chosen = brush.polyType === meta.id;
        return (
          <button key={meta.id} type="button" role="radio" aria-checked={chosen} title={name} onClick={() => onChangeBrush({ ...brush, polyType: meta.id })}
            className={`flex min-w-0 items-center gap-1.5 rounded border px-1.5 py-1 text-left text-[11px] cursor-pointer ${chosen ? 'border-cyan-500/50 bg-cyan-500/20 text-cyan-100' : 'border-transparent text-zinc-300 hover:bg-zinc-800'}`}>
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} />
            <span className="truncate">{name}</span>
          </button>
        );
      })}
    </div>
    <label className="flex items-center justify-between gap-2">
      <span className="text-zinc-400 text-[11px]">{t('Brush radius: {r} u', { r: brush.typeRadius })}</span>
      <input type="range" min={2} max={256} value={brush.typeRadius} onChange={(e) => onChangeBrush({ ...brush, typeRadius: Number(e.target.value) })} className="w-28 accent-cyan-400" />
    </label>
    <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
      <input type="checkbox" checked={brush.affectSelectedOnly} onChange={(e) => onChangeBrush({ ...brush, affectSelectedOnly: e.target.checked })} className="rounded border-zinc-700 bg-zinc-900 accent-cyan-400" />
      <span>{t('Paint selected polygons only')}</span>
    </label>
    <p className="text-[11px] leading-snug text-zinc-400">
      {t('Drag over the polygons that should get this type. A stroke that begins on the ground leaves the background behind it alone. Alt+click takes the type under the pointer.')}
    </p>
  </>;
}
