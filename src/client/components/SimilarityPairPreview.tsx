import { useEffect, useState } from 'react';
import { SquareSplitHorizontal } from 'lucide-react';
import type { MapIndexEntry } from '@shared/apiTypes';
import { isDraftName, type LibraryPair, type SimilarityCriterion } from '@shared/librarySimilarity';
import { speaker, t, tText, type TextKey } from '../i18n';
import { fetchMapDetails } from '../utils/mapCache';
import { useMapThumbnail } from '../utils/useMapThumbnail';

function DraftMark() {
  return <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">{t('draft_name')}</span>;
}

function MapPreview({ id, name, crc, hasThumb, onOpenMap }: { id: string; name: string; crc: number; hasThumb: boolean; onOpenMap: (id: string) => void }) {
  const [map, setMap] = useState<MapIndexEntry | null>(null);
  const [failed, setFailed] = useState(false);
  const thumb = useMapThumbnail(id, crc, hasThumb);
  useEffect(() => {
    let active = true;
    fetchMapDetails(id).then(m => { if (active) setMap(m); }).catch(() => {});
    return () => { active = false; };
  }, [id]);
  return <figure className="min-w-0 space-y-1.5">
    <figcaption className="flex flex-wrap items-center gap-1.5 text-zinc-100">
      <button type="button" className="break-all text-left font-semibold text-emerald-200 hover:underline"
        title={t('open_in_the_map_list')} onClick={() => onOpenMap(id)}>{name}</button>
      {isDraftName(name, speaker().language.marks) && <DraftMark/>}
    </figcaption>
    <div className="grid aspect-video place-items-center overflow-hidden rounded bg-zinc-950 text-xs text-zinc-500">
      {thumb.url && !failed ?
        <img src={thumb.url} onError={() => setFailed(true)} alt={name} className="h-full w-full object-contain"/> :
        t(thumb.failed || failed ? 'preview_unavailable' : 'loading_preview')}
    </div>
    {map && <div className="text-[11px] text-zinc-400"><p className="break-all">{tText(map.sourceLabel)} · {map.texture}</p>
      <p>{t('polygons_polys_scenery_objects_props', { polys: map.polygonCount, props: map.activePropCount })}</p></div>}
  </figure>;
}

function SceneryImage({ name, mapId, large = false }: { name: string; mapId: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  const url = '/api/assets?' + new URLSearchParams({ category: 'scenery-gfx', mapId, name, convert: 'png', colorkey: '1' });
  return <figure className="min-w-0 space-y-1.5">
    <div className={'grid place-items-center rounded bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:14px_14px] ' + (large ? 'h-44' : 'h-20')}>
      {failed ? <span className="text-[11px]">{t('preview_unavailable')}</span> :
        <img src={url} loading="lazy" onError={() => setFailed(true)} className={'max-w-full object-contain ' + (large ? 'max-h-44' : 'max-h-20')} alt={name}/>}
    </div>
    <figcaption className="break-all font-mono text-[11px]">{name} {isDraftName(name, speaker().language.marks) && <DraftMark/>}</figcaption>
  </figure>;
}

export function SimilarityPairPreview({ pair, labels, onOpenMap, onCompare }: {
  pair: LibraryPair; labels: Record<SimilarityCriterion, TextKey>; onOpenMap: (id: string) => void; onCompare: (ids: [string, string]) => void;
}) {
  const reasons = pair.reasons.map(k => t(labels[k]));
  const assets = pair.kind === 'scenery' && pair.sceneries[0];
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2 text-zinc-300"><p><strong className="mr-2 text-base text-emerald-300">{pair.score}/100</strong>{reasons.join(' · ')}</p>
      {!assets && <button type="button" onClick={() => onCompare([pair.leftId, pair.rightId])} className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-700">
        <SquareSplitHorizontal size={14} className="text-sky-300"/>{t('compare_these_two')}</button>}
    </div>
    {assets ? <div className="grid grid-cols-2 gap-3">
      {([{ name: assets.left, owner:pair.leftName, id:pair.leftId }, { name:assets.right, owner:pair.rightName, id:pair.rightId }]).map((side, i) =>
        <div className="min-w-0 space-y-2" key={i}>
          <SceneryImage name={side.name} mapId={side.id} large/>
          <button type="button" title={t('open_in_the_map_list')} className="break-all text-left text-emerald-200 hover:underline"
            onClick={() => onOpenMap(side.id)}>{t('source_map_name', { name: side.owner })}</button>
          {isDraftName(side.owner, speaker().language.marks) && <DraftMark/>}
        </div>)}
    </div> : <div className="grid grid-cols-2 gap-3">
      <MapPreview key={pair.leftId} id={pair.leftId} name={pair.leftName} crc={pair.leftCrc} hasThumb={pair.leftHasThumbnail} onOpenMap={onOpenMap}/>
      <MapPreview key={pair.rightId} id={pair.rightId} name={pair.rightName} crc={pair.rightCrc} hasThumb={pair.rightHasThumbnail} onOpenMap={onOpenMap}/>
    </div>}
    {!assets && pair.sceneries.length > 0 && <div className="space-y-2 border-t border-zinc-800 pt-2">
      <h4 className="font-semibold text-zinc-200">{t('scenery_pairs')}</h4>
      <div className="max-h-56 space-y-3 overflow-auto">
        {pair.sceneries.map((p, index) => <div key={p.left + '/' + p.right + '/' + index} className="grid grid-cols-2 gap-3">
          <SceneryImage name={p.left} mapId={pair.leftId}/><SceneryImage name={p.right} mapId={pair.rightId}/>
        </div>)}
      </div>
    </div>}
  </div>;
}
