import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { compareKeyAction, type CompareAction, type NearCopyMember } from '@shared/nearCopyTypes';
import type { NewMap } from '@shared/newMaps';
import type { PmsMapData } from '@shared/pmsParser';
import { locale, t } from '../i18n';
import { fetchAndParseMap, reasonOf } from '../utils/mapCache';
import { similarToNew } from '../utils/newMaps';
import { useModalDismiss } from '../utils/useModalDismiss';
import { MapStage } from './MapStage';
import { button, CompareWindow, usePairComparison } from './NearCopyCompare';
import { CompareNotice } from './SelectedMapsCompare';

interface Found { id: string; map?: NearCopyMember; copies: NearCopyMember[]; data?: PmsMapData; problem?: string }

/**
 * The maps of a pack one after another: each beside the map of the library it is most like, or alone and large when the library
 * has none like it. He decides here whether it is added; nothing is written yet.
 */
export function NewMapCompare({ pack, maps, open, onOpen, chosen, onChoose, onClose }: {
  /** The id of the pack */
  pack: string;
  maps: NewMap[];
  /** The id of the map on screen */
  open: string;
  onOpen: (id: string) => void;
  chosen: ReadonlySet<string>;
  onChoose: (id: string, on: boolean) => void;
  onClose: () => void;
}) {
  const at = Math.max(0, maps.findIndex(({ id }) => id === open)), row = maps[at];
  const [found, setFound] = useState<Found>();
  const [other, setOther] = useState('');
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller, { id } = row;
    const show = (one: Omit<Found, 'id'>) => { if (!signal.aborted) { setFound({ id, ...one }); setOther(one.copies[0]?.id ?? ''); } };
    (row.like ? similarToNew(pack, id, signal).then(({ members: [map, ...copies] }) => show({ map, copies })) : fetchAndParseMap(id).then((data) => show({ data, copies: [] })))
      .catch((err) => show({ copies: [], problem: reasonOf(err) }));
    return () => controller.abort();
  }, [pack, row.id]);
  const loading = found?.id !== row.id, copy = found?.copies.find(({ id }) => id === other), map = found?.map, result = usePairComparison(copy, map), on = chosen.has(row.id);

  const go = (to: number) => { if (to >= 0 && to < maps.length) onOpen(maps[to].id); };
  function act(action: CompareAction) {
    if (action === 'previous' || action === 'next') go(at + (action === 'next' ? 1 : -1));
    else if (!loading && (action === 'left' || action === 'right')) {
      onChoose(row.id, action === 'right');
      go(at + 1);
    }
  }
  const onKey = (key: string, repeat: boolean) => {
    const action = compareKeyAction(key, repeat, !loading);
    if (action) act(action);
    return !!action || !!compareKeyAction(key, false, true);
  };
  const place = <>
    <button type="button" className={button} disabled={at <= 0} aria-label={t('Previous map')} title={t('Previous map')} onClick={() => go(at - 1)}><ChevronLeft size={16}/></button>
    <span className="tabular-nums">{t('Map {i} of {n}', { i: (at + 1).toLocaleString(locale), n: maps.length.toLocaleString(locale) })}</span>
    <button type="button" className={button} disabled={at + 1 >= maps.length} aria-label={t('Next map')} title={t('Next map')} onClick={() => go(at + 1)}><ChevronRight size={16}/></button>
    <span role="status" className={'flex items-center gap-1 ' + (on ? 'text-emerald-300' : 'text-zinc-400')}>{on ? <Check size={14}/> : <X size={14}/>}{on ? t('will be added') : t('will not be added')}</span>
  </>;
  const actions = <div className="flex flex-wrap content-start items-center justify-end gap-2">
    <button type="button" className={button} disabled={loading} aria-keyshortcuts="ArrowLeft" onClick={() => act('left')}><ArrowLeft size={15}/>{t('Do not add it')}</button>
    <button type="button" className={button + ' border-emerald-500/40 text-emerald-200'} disabled={loading} aria-keyshortcuts="ArrowRight" onClick={() => act('right')}>{t('Add it')}<ArrowRight size={15}/></button>
    <button type="button" className={button} disabled={at <= 0} aria-label={t('Previous map')} title={t('Previous map')} aria-keyshortcuts="ArrowUp" onClick={() => act('previous')}><ArrowUp size={15}/></button>
    <button type="button" className={button} disabled={at + 1 >= maps.length} aria-keyshortcuts="ArrowDown" onClick={() => act('next')}><ArrowDown size={15}/>{t('Next')}</button>
  </div>;
  const label = t('Look at a new map');
  if (!found) return <CompareNotice label={label} onClose={onClose}/>;
  if (map && copy) return <CompareWindow label={label} left={copy} right={map} members={found.copies} fixed="right" onPick={(_side, id) => setOther(id)} result={result} place={place} actions={actions}
    onKey={onKey} onClose={onClose} hint={t('On the left a map of your library, on the right the new one. → adds the new map, ← leaves it out. Nothing is written before you close this and press “Add”.')}/>;
  if (!found.data) return <CompareNotice label={label} onClose={onClose} onKey={onKey} problem={found.problem ?? t('No preview')}>{place}{actions}</CompareNotice>;
  return <SingleMap label={label} name={maps.find(({ id }) => id === found.id)?.name ?? row.name} data={found.data} place={place} actions={actions} onKey={onKey} onClose={onClose}/>;
}

/** One map as large as the window */
function SingleMap({ label, name, data, place, actions, onKey, onClose }: {
  label: string; name: string; data: PmsMapData; place: React.ReactNode; actions: React.ReactNode;
  onKey: (key: string, repeat: boolean) => boolean; onClose: () => void;
}) {
  const backdrop = useModalDismiss(true, onClose);
  // The keys belong to the window and not to its first button
  useEffect(() => backdrop.ref.current?.focus({ preventScroll: true }), []);
  return <div {...backdrop} aria-label={label} onKeyDown={(e) => { if (onKey(e.key, e.repeat)) e.preventDefault(); }}
    className="fixed inset-0 z-[60] flex flex-col gap-2 bg-black/90 p-3 text-xs text-zinc-200">
    <div className="flex flex-wrap items-center gap-2">
      {place}
      <b className="min-w-0 truncate text-sm text-zinc-100">{name}</b>
      <span className="text-zinc-400">{t('Your library has no map like it.')}</span>
      <button type="button" className={button + ' ml-auto'} onClick={onClose}><X size={15}/>{t('Close')}</button>
    </div>
    <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-zinc-700"><MapStage map={data}/></div>
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-zinc-400">{t('→ adds the map, ← leaves it out, ↑ ↓ go through the maps.')}</span>{actions}</div>
  </div>;
}
