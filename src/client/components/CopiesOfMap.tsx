import { useEffect, useState } from 'react';
import { ArrowRight, Columns2 } from 'lucide-react';
import type { CopyOfMap } from '@shared/nearCopyTypes';
import { locale, t } from '../i18n';
import { recordText } from '../utils/carriedRecords';
import { jobRequest } from '../utils/jobRequest';

/** Looked up once the owner has stayed on a map this long: he walks through the list faster than that */
const REST_MS = 300;

/** Files with the same content that the search has not named come first */
export const withIdentical = (copies: CopyOfMap[], identical: string[]): CopyOfMap[] =>
  [...identical.filter((id) => !copies.some((copy) => copy.id === id)).map((id) => ({ id, name: id, score: 1 })), ...copies];

export const readCopies = (mapId: string, signal: AbortSignal) =>
  jobRequest<{ copies: CopyOfMap[] }>('/api/library/near-copies/of?id=' + encodeURIComponent(mapId), { signal });

/** The copies and versions of one map. Files with the same content are known at once, the others come from the server. */
export function CopiesOfMap({ mapId, identical, revision, onCompare, onOpen }: {
  mapId: string; identical: string[];
  /** Changes with the library and with the ratings */
  revision: string | number;
  onCompare: (id: string) => void; onOpen: (id: string) => void;
}) {
  const [found, setFound] = useState<{ of: string; copies?: CopyOfMap[]; problem?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      readCopies(mapId, controller.signal)
        .then(({ copies }) => setFound({ of: mapId, copies }))
        .catch((e) => { if (!controller.signal.aborted) setFound({ of: mapId, problem: e instanceof Error ? e.message : String(e) }); });
    }, REST_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [mapId, revision]);
  const { copies, problem } = found?.of === mapId ? found : {} as { copies?: CopyOfMap[]; problem?: string };
  const rows = withIdentical(copies ?? [], identical);
  return <section aria-label={t('Copies of this map')} className="space-y-1 rounded-md border border-zinc-800 bg-zinc-950/60 p-2 text-[11px]">
    <h3 className="font-semibold text-zinc-300">{t('Copies of this map')}{rows.length > 0 && <span className="ml-1 font-normal tabular-nums text-zinc-400">({rows.length})</span>}</h3>
    {rows.length > 0 && <ul className="max-h-40 divide-y divide-zinc-800/70 overflow-y-auto">{rows.map(({ id, name, score, record }) => <li key={id} className="flex items-center gap-1">
      <button type="button" onClick={() => onCompare(id)} title={t('Compare {name} with this map', { name })} aria-label={t('Compare {name} with this map', { name })}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left hover:bg-zinc-800 cursor-pointer">
        <Columns2 className="h-3.5 w-3.5 shrink-0 text-sky-300"/>
        <span className="min-w-0 flex-1"><span className="block truncate font-mono text-zinc-100">{name}</span>
          {record && <span className={'block truncate ' + (record.excluded ? 'text-rose-200' : 'text-amber-100')}>{recordText(record)}</span>}</span>
        <span className="shrink-0 tabular-nums text-zinc-400">{identical.includes(id) ? t('identical') : Math.floor(score * 100).toLocaleString(locale) + '%'}</span>
      </button>
      <button type="button" onClick={() => onOpen(id)} title={t('Show {name} in the library', { name })} aria-label={t('Show {name} in the library', { name })}
        className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"><ArrowRight className="h-3.5 w-3.5"/></button>
    </li>)}</ul>}
    {problem ? <p role="alert" className="text-amber-200">{problem}</p>
      : !copies ? <p role="status" className="text-zinc-500">{t('Looking for copies…')}</p>
      : !rows.length && <p className="text-zinc-500">{t('No copies in the library.')}</p>}
  </section>;
}
