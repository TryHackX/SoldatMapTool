import { useEffect, useState } from 'react';
import { FilePenLine, Loader2, Trash2, X } from 'lucide-react';
import type { LibraryMoveResult, MapCompactEntry, MapIndexEntry, OwnedMap } from '@shared/apiTypes';
import { mapFileNameProblem, mapFileStem } from '@shared/mapFileName';
import { locale, t, tp, tr, tText } from '../i18n';
import { recordText } from '../utils/carriedRecords';
import { queryMatchingMapCompacts } from '../utils/mapCache';
import { fetchRecords } from '../utils/mapManagement';
import { useModalDismiss } from '../utils/useModalDismiss';

/** The owner's word on the maps that are about to go. The dialog opens without it when it cannot be read. */
function useRecords(ids: string[]): Map<string, OwnedMap> {
  const [records, setRecords] = useState<Map<string, OwnedMap>>(new Map());
  const wanted = ids.join('|');
  useEffect(() => {
    if (!ids.length) return;
    let live = true;
    fetchRecords(ids).then((found) => { if (live) setRecords(new Map(found.map((record) => [record.id, record]))); }).catch(() => undefined);
    return () => { live = false; };
  }, [wanted]);
  return records;
}

const recordsStay = () => t('This stays stored and applies again when the map comes back.');

export type MapManageAction = { kind: 'rename' | 'delete'; map: MapIndexEntry };

/** Rename / delete dialogs for one map file (Settings → Map management) */
export function MapManageDialog({ action, onClose, onRename, onDelete }: {
  action: MapManageAction;
  onClose: () => void;
  onRename: (map: MapIndexEntry, name: string) => Promise<void>;
  onDelete: (map: MapIndexEntry) => Promise<void>;
}) {
  const { kind, map } = action;
  const [name, setName] = useState(map.baseName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const backdrop = useModalDismiss(true, onClose, busy);
  const stem = mapFileStem(name);
  const problem = kind === 'rename' ? mapFileNameProblem(stem) : null;
  const unchanged = kind === 'rename' && stem === map.baseName;
  const record = useRecords(kind === 'delete' ? [map.id] : []).get(map.id);
  const folder = map.fullPath.slice(0, Math.max(0, map.fullPath.length - map.fileName.length - 1));

  async function confirm() {
    if (busy || problem || unchanged) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === 'rename') await onRename(map, stem);
      else await onDelete(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div {...backdrop} aria-label={kind === 'rename' ? t('Rename map file') : t('Delete map?')} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <form
        className="w-full max-w-md space-y-3 rounded-xl border border-zinc-700 bg-zinc-900 p-4 text-xs text-zinc-300 shadow-2xl"
        onSubmit={(e) => { e.preventDefault(); void confirm(); }}
      >
        <div className="flex items-center gap-2">
          {kind === 'rename'
            ? <FilePenLine className="h-4 w-4 shrink-0 text-cyan-300" />
            : <Trash2 className="h-4 w-4 shrink-0 text-red-400" />}
          <h2 className="flex-1 text-sm font-bold text-zinc-100">
            {kind === 'rename' ? t('Rename map file') : t('Delete map?')}
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label={t('Close')}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="break-all font-mono text-[11px] text-zinc-400" title={map.fullPath}>{map.fullPath}</p>

        {kind === 'rename' ? (
          <>
            <label className="block space-y-1">
              <span className="font-semibold text-zinc-200">{t('New name')}</span>
              <div className="flex items-center rounded-md border border-zinc-700 bg-zinc-950 focus-within:border-cyan-500/70">
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => { setName(e.target.value); setError(null); }}
                  onFocus={(e) => e.currentTarget.select()}
                  disabled={busy}
                  spellCheck={false}
                  aria-invalid={!!problem && !unchanged}
                  className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-zinc-100 focus:outline-none"
                />
                <span className="pr-2 font-mono text-zinc-500">{map.fileName.slice(map.baseName.length) || '.pms'}</span>
              </div>
            </label>
            {problem && !unchanged && <p className="text-amber-300" role="alert">{t(problem[0], problem[1])}</p>}
            <p className="text-[11px] text-zinc-500">
              {t('Only the .pms file is renamed, in the same folder. Favourites, tags and training ratings move with it; server map lists (mapslist.txt) are not changed.')}
            </p>
          </>
        ) : (
          <>
            <p>
              {tr('{name} moves to the backup folder {folder}. “Undo” brings it back at once, and later you find it in Collection clean-up → More → Deleted maps.', {
                name: <strong className="font-mono text-zinc-100">{map.fileName}</strong>,
                folder: <span className="font-mono text-zinc-200">data\backups\deleted-maps-…</span>,
              })}
            </p>
            {record && <p className="text-amber-300">
              {record.rating || record.category ? t('You judged this map: {records}.', { records: recordText(record) }) : t('You excluded this map from training.')}{' '}
              {recordsStay()}
            </p>}
            {map.isVanillaMap && <p className="text-amber-300">{t('This is one of the maps that come with Soldat.')}</p>}
            <p className="text-[11px] text-zinc-500">{t('Folder: {path}', { path: folder })}</p>
          </>
        )}

        {error && <p className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-red-200" role="alert">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} disabled={busy}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40">
            {t('Cancel')}
          </button>
          <button
            type="submit"
            autoFocus={kind === 'delete'}
            disabled={busy || !!problem || unchanged}
            className={'flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold text-white disabled:opacity-40 ' +
              (kind === 'rename' ? 'bg-cyan-700 hover:bg-cyan-600' : 'bg-red-700 hover:bg-red-600')}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {kind === 'rename' ? (busy ? t('Renaming…') : t('Rename')) : busy ? t('Deleting…') : t('Delete')}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Names shown in the list of a bulk delete; the rest are counted. */
const LISTED = 500;

/** Deletes the selected maps (the pack selection) in one go, after showing which files go (Map management) */
export function MapBulkDeleteDialog({ ids, onClose, onDelete }: {
  ids: string[];
  onClose: () => void;
  /** Moves the files to the backup folder; the dialog stays open only to report files that could not be moved. */
  onDelete: (maps: MapCompactEntry[], selected: string[]) => Promise<LibraryMoveResult>;
}) {
  const [maps, setMaps] = useState<MapCompactEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LibraryMoveResult | null>(null);
  const backdrop = useModalDismiss(true, onClose, busy);
  useEffect(() => {
    let live = true;
    queryMatchingMapCompacts({ statusFilter: 'in_pack', packMapIds: ids, sortField: 'name' })
      .then((items) => { if (live) setMaps(items); })
      .catch((err) => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [ids]);
  const records = useRecords(ids);
  const judged = maps?.filter((m) => records.get(m.id)?.rating || records.get(m.id)?.category).length ?? 0;
  const excluded = maps?.filter((m) => records.get(m.id)?.excluded).length ?? 0;
  // His own work on top: the most stars, then a category, then an exclusion
  const weight = (m: MapCompactEntry) => { const r = records.get(m.id); return r ? (r.rating ?? 0) * 4 + (r.category ? 2 : 0) + (r.excluded ? 1 : 0) : 0; };
  const listed = maps && [...maps].sort((a, b) => weight(b) - weight(a));
  const vanilla = maps?.filter((m) => m.isVanillaMap).length ?? 0;
  const missing = maps ? ids.length - maps.length : 0;
  const count = (n: number) => n.toLocaleString(locale);

  async function confirm() {
    if (busy || !maps?.length || result) return;
    setBusy(true);
    setError(null);
    try {
      const res = await onDelete(maps, ids);
      if (res.failed.length) setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div {...backdrop} aria-label={t('Delete the selected maps ({count})?', { count: count(maps?.length ?? ids.length) })} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <form
        className="w-full max-w-lg space-y-3 rounded-xl border border-zinc-700 bg-zinc-900 p-4 text-xs text-zinc-300 shadow-2xl"
        onSubmit={(e) => { e.preventDefault(); void confirm(); }}
      >
        <div className="flex items-center gap-2">
          <Trash2 className="h-4 w-4 shrink-0 text-red-400" />
          <h2 className="flex-1 text-sm font-bold text-zinc-100">
            {t('Delete the selected maps ({count})?', { count: count(maps?.length ?? ids.length) })}
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label={t('Close')}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40">
            <X className="h-4 w-4" />
          </button>
        </div>

        {result ? (
          <>
            <p>{t('Moved {moved} of {count} maps. These could not be moved:', { moved: count(result.moved), count: count(maps?.length ?? 0) })}</p>
            <ul className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-red-200">
              {result.failed.map((f, i) => <li key={i} className="break-all">{f.name}: {f.error}</li>)}
            </ul>
          </>
        ) : (
          <>
            <p>
              {tr('These files move to the backup folder {folder}. “Undo” brings them back at once, and later you find them in Collection clean-up → More → Deleted maps.', {
                folder: <span className="font-mono text-zinc-200">data\backups\deleted-maps-…</span>,
              })}
            </p>
            {maps === null && !error && (
              <p className="flex items-center gap-1.5 text-zinc-400"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('Loading the list…')}</p>
            )}
            {listed && listed.length > 0 && (
              <ul className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px]">
                {listed.slice(0, LISTED).map((m) => (
                  <li key={m.id} className="flex gap-2" title={tText(m.sourceLabel)}>
                    <span className="min-w-0 flex-1 truncate text-zinc-100">{m.fileName}</span>
                    {records.has(m.id) && <span className="shrink-0 text-amber-200">{recordText(records.get(m.id)!)}</span>}
                    <span className="shrink-0 text-zinc-500">{tText(m.modeGroupName)}</span>
                  </li>
                ))}
                {listed.length > LISTED && <li className="text-zinc-500">{t('…and {count} more', { count: count(listed.length - LISTED) })}</li>}
              </ul>
            )}
            {judged + excluded > 0 && <p className="text-amber-300">
              {judged > 0 && tp(judged, '{n} of these maps has your stars or category.', '{n} of these maps have your stars or category.', { n: count(judged) }) + ' '}
              {excluded > 0 && tp(excluded, '{n} of these maps is excluded from training.', '{n} of these maps are excluded from training.', { n: count(excluded) }) + ' '}
              {recordsStay()}
            </p>}
            {vanilla > 0 && <p className="text-amber-300">{t('Maps that come with Soldat: {count}.', { count: count(vanilla) })}</p>}
            {missing > 0 && (
              <p className="text-[11px] text-zinc-500">
                {t('No longer in the library, so only removed from the selection: {count}.', { count: count(missing) })}
              </p>
            )}
          </>
        )}

        {error && <p className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1.5 text-red-200" role="alert">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} disabled={busy}
            className="rounded-md border border-zinc-700 px-3 py-1.5 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40">
            {result ? t('Close') : t('Cancel')}
          </button>
          {!result && (
            <button
              type="submit"
              disabled={busy || !maps?.length}
              className="flex items-center gap-1.5 rounded-md bg-red-700 px-3 py-1.5 font-semibold text-white hover:bg-red-600 disabled:opacity-40"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? t('Deleting…') : t('Delete all ({count})', { count: count(maps?.length ?? 0) })}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
