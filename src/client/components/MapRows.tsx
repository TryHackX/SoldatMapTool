import { memo } from 'react';
import { AlertTriangle, Ban, Check, Copy } from 'lucide-react';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { QualityHint } from '@shared/trainingLabels';
import { t, tp, tText } from '../i18n';
import { formatBytes } from '../utils/mapCache';
import { useMapThumbnail } from '../utils/useMapThumbnail';
import { QualityBadge } from './QualityBadge';
import { StarPicker } from './StarPicker';

export const LIST_ROW_HEIGHT = 46;
export const GRID_ROW_HEIGHT = 172;

interface MapRowProps {
  map: MapCompactEntry;
  index: number;
  isActive: boolean;
  ticked: boolean;
  estimate?: QualityHint;
  onSelect: (index: number, map: MapCompactEntry) => void;
  onTick: (index: number, map: MapCompactEntry, shiftKey: boolean) => void;
  /** A click on the stars. It does not open the map. */
  onRate: (map: MapCompactEntry, rating: number) => void;
  /** The right button on the row */
  onMenu: (index: number, map: MapCompactEntry, at: { x: number; y: number }) => void;
}

const openMenu = ({ index, map, onMenu }: MapRowProps) => (e: React.MouseEvent) => {
  e.preventDefault();
  onMenu(index, map, { x: e.clientX, y: e.clientY });
};

const size = (map: MapCompactEntry) => `${Math.round(map.polyWidth)}×${Math.round(map.polyHeight)}`;

function TickBox({ map, index, ticked, onTick, className, children }: Pick<MapRowProps, 'map' | 'index' | 'ticked' | 'onTick'> & { className: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onTick(index, map, e.shiftKey);
      }}
      aria-pressed={ticked}
      title={ticked ? t('Deselect (Shift+click = range)') : t('Select (Shift+click = range)')}
      className={className}
    >
      {children}
    </button>
  );
}

/** Why a map without the searched word in its name stands in the list */
function FoundIn({ map }: { map: MapCompactEntry }) {
  if (!map.foundIn) return null;
  const { kind, name } = map.foundIn;
  const text = kind === 'scenery' ? t('scenery: {name}', { name }) : t('texture: {name}', { name });
  return <span className="min-w-0 truncate text-zinc-400" title={text}>{text}</span>;
}

/** The AI's estimate above the owner's stars, as in the ratings window */
function Ratings({ map, estimate, onRate, className }: Pick<MapRowProps, 'map' | 'estimate' | 'onRate'> & { className: string }) {
  return (
    <span className={className} onClick={(e) => e.stopPropagation()}>
      <span className="min-h-3.5 leading-3.5">
        {map.excluded ? <span className="text-[10px] text-rose-300" title={t('Excluded from training')}>{t('excluded')}</span>
          : <QualityBadge hint={estimate} rated={!!map.rating} narrow />}
      </span>
      <StarPicker value={map.rating ?? 0} size={12} tight label={t('Rating of {name}', { name: map.baseName })} onPick={(rating) => onRate(map, rating)} />
    </span>
  );
}

export const MapListRow = memo(function MapListRow(props: MapRowProps) {
  const { map, index, isActive, ticked, estimate, onSelect, onTick, onRate } = props;
  return (
    <div
      onClick={() => onSelect(index, map)}
      onContextMenu={openMenu(props)}
      className={`group h-[42px] flex items-center justify-between gap-1.5 px-2 rounded-md cursor-pointer transition-colors ${
        isActive
          ? 'bg-emerald-500/15 border border-emerald-500/45 text-emerald-100'
          : 'hover:bg-zinc-800/70 border border-transparent text-zinc-200'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <TickBox map={map} index={index} ticked={ticked} onTick={onTick}
          className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border transition-colors cursor-pointer ${
            ticked
              ? 'bg-violet-600 border-violet-500 text-white'
              : 'border-zinc-700 bg-zinc-950/60 text-transparent group-hover:border-zinc-500'
          }`}>
          <Check className="w-3 h-3" />
        </TickBox>

        <span className="w-2 h-2 rounded-full shrink-0" title={tText(map.modeGroupName)} style={{ backgroundColor: map.badgeColor }} />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-medium truncate" title={map.baseName}>{map.baseName}</span>
            {map.missingAssetsCount > 0 && (
              <span title={t('Missing files: {n}', { n: map.missingAssetsCount })} className="shrink-0">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              </span>
            )}
            {map.duplicateCount > 1 && (
              <span
                title={tp(map.duplicateCount, 'The library has {n} exact copy of this map',
                  'The library has {n} exact copies of this map')}
                className="text-orange-400 shrink-0"
              >
                <Copy className="w-3 h-3" />
              </span>
            )}
            {(map.limitViolationCount > 0 || map.parseWarningCount > 0) && (
              <span
                title={
                  map.limitViolationCount > 0
                    ? t("The map is over the limits of the game (e.g. more than 500 sceneries), so Soldat won't load it")
                    : t('The PMS file is partially damaged')
                }
                className="text-red-400 shrink-0"
              >
                <Ban className="w-3 h-3" />
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 overflow-hidden whitespace-nowrap text-[10px] text-zinc-500 font-mono">
            {map.foundIn ? <FoundIn map={map} /> : <>
              {map.isVanillaMap ? (
                <span className="text-sky-300">{t('From the game')}</span>
              ) : map.customAssetsCount > 0 ? (
                <span title={t('Custom files to pack: {n}', { n: map.customAssetsCount })} className="text-emerald-300">+{map.customAssetsCount}</span>
              ) : null}
              <span>{size(map)}</span>
              <span>•</span>
              <span title={tp(map.polygonCount, '{n} polygon', '{n} polygons')}>{map.polygonCount}p</span>
              <span>•</span>
              <span>{formatBytes(map.fileSize)}</span>
            </>}
          </div>
        </div>
      </div>
      <Ratings map={map} estimate={estimate} onRate={onRate} className="flex shrink-0 flex-col items-end" />
    </div>
  );
});

export const MapGridCard = memo(function MapGridCard(props: MapRowProps) {
  const { map, index, isActive, ticked, estimate, onSelect, onTick, onRate } = props;
  const { url: thumbUrl, failed: thumbFailed } = useMapThumbnail(map.id, map.crc32, map.hasThumbnail);

  return (
    <div
      onClick={() => onSelect(index, map)}
      onContextMenu={openMenu(props)}
      className={`group relative rounded-lg border overflow-hidden cursor-pointer transition-colors h-[164px] flex flex-col ${
        isActive
          ? 'border-emerald-500 ring-1 ring-emerald-500/50 bg-zinc-800/90'
          : 'border-zinc-800/90 bg-zinc-900/70 hover:border-zinc-700 hover:bg-zinc-800/60'
      }`}
    >
      {/* Thumbnail preview */}
      <div
        className="h-24 w-full relative overflow-hidden flex items-center justify-center shrink-0"
        style={{
          background: `linear-gradient(180deg, rgb(${map.bgColorTop.r},${map.bgColorTop.g},${map.bgColorTop.b}) 0%, rgb(${map.bgColorBtm.r},${map.bgColorBtm.g},${map.bgColorBtm.b}) 100%)`,
        }}
      >
        {thumbUrl ? (
          <img src={thumbUrl} alt={map.baseName} className="w-full h-full object-cover" decoding="async" />
        ) : (
          <span className="text-[10px] font-mono text-white/60 bg-black/40 px-2 py-0.5 rounded">
            {thumbFailed ? t('No preview') : t('Drawing...')}
          </span>
        )}

        <TickBox map={map} index={index} ticked={ticked} onTick={onTick}
          className={`absolute top-1.5 right-1.5 w-6 h-6 rounded-md flex items-center justify-center transition-all cursor-pointer ${
            ticked
              ? 'bg-violet-600 text-white shadow-md'
              : 'bg-zinc-950/75 text-zinc-300 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-violet-600 hover:text-white'
          }`}>
          <Check className="w-3.5 h-3.5" />
        </TickBox>

        {map.missingAssetsCount > 0 && (
          <span
            title={t('Missing pictures: {n}', { n: map.missingAssetsCount })}
            className="absolute top-1.5 left-1.5 bg-amber-500/90 text-zinc-950 px-1.5 py-0.5 rounded text-[10px] font-bold flex items-center gap-0.5"
          >
            <AlertTriangle className="w-3 h-3" />
            {map.missingAssetsCount}
          </span>
        )}

        <span className="absolute bottom-1 right-1.5 bg-black/70 text-zinc-200 font-mono text-[9px] px-1.5 py-0.5 rounded">
          {size(map)}
        </span>
      </div>

      {/* Info footer */}
      <div className="px-2 py-1.5 flex-1 flex flex-col justify-between">
        <div className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: map.badgeColor }} />
          <span className="font-mono text-xs font-medium text-zinc-100 truncate" title={map.baseName}>{map.baseName}</span>
        </div>
        <Ratings map={map} estimate={estimate} onRate={onRate} className="flex flex-wrap items-center justify-between" />
        <div className="flex items-center justify-between gap-1 text-[10px] text-zinc-400">
          {map.foundIn ? <FoundIn map={map} /> : <>
            {map.isVanillaMap ? (
              <span className="text-sky-400">{t('From the game')}</span>
            ) : (
              <span className="truncate text-emerald-400">{t('Custom ({n})', { n: map.customAssetsCount })}</span>
            )}
            <span title={tp(map.polygonCount, '{n} polygon', '{n} polygons')} className="font-mono shrink-0">{map.polygonCount}p</span>
          </>}
        </div>
      </div>
    </div>
  );
});
