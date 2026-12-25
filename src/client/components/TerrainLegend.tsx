import { memo } from 'react';
import type { PmsPolygon } from '@shared/pmsParser';
import { POLY_TYPES } from '@shared/soldatConstants';
import { polyTypeName, t } from '../i18n';

/** `counts` is off where the legend stands for two maps at once: their faces would be added up. */
export const TerrainLegend = memo(function TerrainLegend({polygons, counts = true}: {polygons: readonly PmsPolygon[]; counts?: boolean}) {
  const faces = new Map<number, number>();
  for (const {polyType} of polygons) if (POLY_TYPES[polyType]?.isSpecial) faces.set(polyType, (faces.get(polyType) ?? 0) + 1);
  if (!faces.size) return null;
  return <ul aria-label={t('Polygon types on the map')}
    className="absolute bottom-2 left-2 flex max-h-[20%] max-w-[90%] flex-wrap gap-x-3 gap-y-1 overflow-y-auto rounded-md bg-zinc-950/85 px-2 py-1 text-[11px] text-zinc-100">
    {[...faces].sort((a, b) => b[1] - a[1]).map(([id, count]) => <li className="flex items-center gap-1" key={id}>
      <span className="size-2.5 rounded-sm" style={{backgroundColor: POLY_TYPES[id].color}}/>
      {polyTypeName(POLY_TYPES[id])}{counts && <> <span className="text-zinc-400">{count}</span></>}
    </li>)}
  </ul>;
});
