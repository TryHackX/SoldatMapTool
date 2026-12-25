import { useRef, useState, type ReactNode } from 'react';
import { FolderOpen, Search } from 'lucide-react';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { MissingSceneryReport, MissingSceneryRequest } from '@shared/missingScenery';
import { t } from '../i18n';
import { inPortions, postJob } from '../utils/jobRequest';
import { openPathInExplorer } from '../utils/mapCache';

const button = 'inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-40';
const pageSize = 20;

interface MissingResult {
  report: MissingSceneryReport;
  total: number;
  saved: boolean;
  maxLength: number;
  /** What was checked: one map, or the map list as it was then */
  map: MapCompactEntry | null;
  list: () => Promise<MapCompactEntry[]>;
}

/** The last report with its ticks, owned by the Workshop so it outlives this tab and a closed window. */
export function useMissingDraft() {
  const [result, setResult] = useState<MissingResult | null>(null);
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState('');
  return { result, setResult, selected, setSelected, page, setPage, query, setQuery };
}

export function MissingSceneryPanel({ current, batchCount, batchLabel, resolve, busy, setBusy, maxLength, draft, settings }: {
  current: MapCompactEntry | null;
  batchCount: number;
  batchLabel: string;
  resolve: () => Promise<MapCompactEntry[]>;
  busy: boolean;
  setBusy: (value: boolean) => void;
  maxLength: number;
  draft: ReturnType<typeof useMissingDraft>;
  settings?: ReactNode;
}) {
  const { result, setResult, selected, setSelected, page, setPage, query, setQuery } = draft;
  // The names of the copies belong to the length limit they were checked with
  const shown = result?.maxLength === maxLength ? result : null;
  const report = shown?.report, saved = Boolean(shown?.saved);
  const earlier = shown && (shown.map ? shown.map.id !== current?.id : shown.list !== resolve);
  const [confirmed, setConfirmed] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const scan = useRef<AbortController | null>(null);
  const rows = report?.rows ?? [];
  const available = rows.filter(row => row.filename);
  const selection = available.filter(row => selected.has(row.id));
  const allLost = selection.filter(row => row.activeProps > 0 && !row.remainingActiveProps).length;
  const texturesLeft = selection.filter(row => row.missingTexture).length;
  const term = query.trim().toLowerCase();
  const matches = term ? rows.filter(row => row.name.toLowerCase().includes(term) ||
    row.missingTexture?.toLowerCase().includes(term) || row.missing.some(file => file.name.toLowerCase().includes(term))) : rows;
  const withScenery = matches.filter(row => row.filename && !row.missingTexture && row.remainingActiveProps > 0);
  const pages = Math.ceil(matches.length / pageSize);

  function choose(ids: Set<string>) {
    setSelected(ids);
    setConfirmed(false);
  }

  async function run(action: 'current' | 'batch' | 'export') {
    const exporting = action === 'export';
    if (busy || (exporting && (!confirmed || !selection.length))) return;
    setBusy(true);
    setError('');
    setConfirmed(false);
    if (!exporting) {
      scan.current = new AbortController();
      setResult(null);
      setSelected(new Set());
    }
    try {
      const entries = action === 'batch' ? await resolve() : current ? [current] : [];
      const maps = exporting ? selection.map(({ id, review }) => ({ id, review })) : entries.map(({ id }) => ({ id }));
      if (!maps.length) throw Error(t('No map selected'));
      const ask = (part: typeof maps) => postJob<MissingSceneryReport>('/api/workshop/missing-scenery/' + (exporting ? 'export' : 'scan'),
        { maps: part, maxLength, confirm: exporting } satisfies MissingSceneryRequest, scan.current?.signal);
      const map = action === 'current' ? current : null;
      if (exporting) {
        setResult({ ...shown!, report: await ask(maps), total: maps.length, saved: true });
      } else {
        const { answers, done } = await inPortions(maps, 500, ask,
          (n, total) => setProgress(t('Checked {done} of {total}', { done: n, total })), scan.current!.signal);
        const found: MissingSceneryReport = { checked: done, rows: answers.flatMap(part => part.rows), errors: answers.flatMap(part => part.errors), folder: null };
        setResult({ report: found, total: maps.length, saved: false, maxLength, map, list: resolve });
        choose(new Set(map ? found.rows.filter(row => row.filename).map(row => row.id) : []));
      }
      setPage(0);
      setQuery('');
    } catch (e) {
      if (!scan.current?.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      scan.current = null;
      setProgress('');
      setBusy(false);
    }
  }

  return <section className="min-h-0 overflow-y-auto p-5 space-y-3 text-xs text-zinc-200">
    <div className="space-y-1">
      <h3 className="text-sm font-bold">{t('Remove missing scenery from PMS copies')}</h3>
      <p className="text-zinc-400">{t('The program looks in the game folder, the downloads and the sources that are on. Sceneries of the game, files with other letter case and PNG replacements are kept.')}</p>
      <p>{t('Only the copies lose the listed entries and their objects. Original maps and images stay intact. Textures are reported separately.')}</p>
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy || !current} onClick={() => run('current')}>
        <Search size={14}/>{current ? t('Check {name}', { name: current.fileName }) : t('No map selected')}
      </button>
      <button type="button" className={button} disabled={busy || !batchCount} onClick={() => run('batch')}>
        <Search size={14}/>{t('Check map list ({n})', { n: batchCount })} · {batchLabel}
      </button>
    </div>
    {busy && <div role="status" className="flex items-center gap-2 text-amber-300">
      {scan.current ? progress || t('Scanning maps...') : t('Rechecking files and saving copies…')}
      {scan.current && <button type="button" className={button} onClick={() => scan.current?.abort()}>{t('Stop')}</button>}
    </div>}
    {settings}
    {result && !shown && <p role="status" className="text-amber-300">{t('The name length limit changed. Check the maps again to see the new names.')}</p>}
    {error && <p role="alert" className="break-all text-rose-300">{error}</p>}
    {report && <>
      {earlier && <p className="text-amber-300">{shown.map
        ? t('This result is for {name}, not for the map that is open now.', { name: shown.map.fileName })
        : t('This result is for an earlier map list. Check the list again to see the present one.')}</p>}
      {!saved && report.checked < shown.total && <p className="text-amber-300">
        {t('Stopped after {done} of {total} maps.', { done: report.checked, total: shown.total })}</p>}
      <div role="status" className="flex flex-wrap items-center justify-between gap-2">
        <strong className={saved ? 'text-emerald-300' : 'text-zinc-200'}>
          {saved ? t('Copies saved · {n}', { n: rows.length }) :
            t('Checked · {total}   Missing scenery · {count}   Missing textures · {textures}', {
              total: report.checked, count: available.length, textures: rows.filter(row => row.missingTexture).length,
            })}
        </strong>
      </div>
      {report.errors.length > 0 && <details open={report.errors.length < 4} className="text-rose-300">
        <summary className="cursor-pointer">{t('Skipped maps ({n})', { n: report.errors.length })}</summary>
        <pre className="mt-1 whitespace-pre-wrap break-all max-h-32 overflow-auto">{report.errors.map(e => e.id + ' — ' + e.error).join('\n')}</pre>
      </details>}
      {report.folder && <div className="space-y-1">
        <button type="button" className={button + ' break-all text-left'} onClick={() => openPathInExplorer(report.folder!)}>
          <FolderOpen size={15}/>{t('Open the folder with the results')} · {report.folder}
        </button>
        {report.reportError && <p role="alert" className="text-rose-300">{t('Could not save report.json')} · {report.reportError}</p>}
        <p>{t('Only PMS files were copied. Add the other files to your server pack and test the copies in the game before you change the map list of the server.')}</p>
      </div>}
      {rows.length > 1 && <div className="flex flex-wrap items-center gap-2">
        <input type="search" value={query} disabled={busy}
          aria-label={t('Find a map or missing file')} placeholder={t('Find a map or missing file')}
          className="min-w-[14rem] max-w-full flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2"
          onChange={event => { setQuery(event.target.value); setPage(0); setConfirmed(false); }}/>
        {term && <span>{matches.length} / {rows.length}</span>}
        {!saved && available.length > 0 && <>
          {withScenery.length > 0 && withScenery.length < matches.filter(row => row.filename).length &&
            <button type="button" className={button} disabled={busy}
              onClick={() => choose(new Set(withScenery.map(row => row.id)))}>
              {t('Select copies with texture and active scenery ({n})', { n: withScenery.length })}
            </button>}
          <button type="button" className={button} disabled={busy || !matches.some(row => row.filename)}
            onClick={() => choose(new Set(matches.filter(row => row.filename).map(row => row.id)))}>
            {term ? t('Select matching maps only') : t('Select all')}
          </button>
          <button type="button" className={button} disabled={busy || !selection.length} onClick={() => choose(new Set())}>{t('Deselect all')}</button>
        </>}
      </div>}
      {matches.length > 0 && <div key={page + '/' + term} className="max-h-[34vh] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-950/60 divide-y divide-zinc-800">
        {matches.slice(page * pageSize, (page + 1) * pageSize).map(row => <div key={row.id} className="p-3 space-y-1.5 break-words">
          <label className="flex items-center flex-wrap gap-2">
            {!saved && row.filename && <input type="checkbox" className="accent-amber-500" checked={selected.has(row.id)} disabled={busy}
              onChange={event => {
                const next = new Set(selected);
                if (event.target.checked) next.add(row.id);
                else next.delete(row.id);
                choose(next);
              }}/>}
            <strong className="break-all">{row.name}</strong>
            {row.filename && <span className="font-mono text-amber-300">→ {row.filename}</span>}
            <span className="text-zinc-400">{row.source}</span>
          </label>
          {row.filename && <>
            <p>{t('Objects removed · {count}   Active · {active}   Active objects left · {left}', {
              count: row.removedProps, active: row.activeProps, left: row.remainingActiveProps,
            })}</p>
            {row.activeProps > 0 && !row.remainingActiveProps && <p className="font-semibold text-amber-300">{t('The copy will have no visible scenery.')}</p>}
            {row.madeSolid && <p>{t('Nothing was solid: players fell through the whole map. The copy has solid ground.')}</p>}
            {!row.activeProps && <p className="text-zinc-400">{t('No active objects use these files.')}</p>}
            <div className="flex flex-wrap gap-1">{row.missing.map(file => <span key={file.name} className="rounded bg-zinc-800 px-2 py-1 font-mono break-all">
              {file.name} × {file.activeProps}
            </span>)}</div>
          </>}
          {row.missingTexture && <p className="text-orange-300">{t('Missing texture left unchanged · {name}', { name: row.missingTexture })}</p>}
        </div>)}
      </div>}
      {pages > 1 && <nav className="flex items-center gap-3">
        <button type="button" className={button} disabled={page === 0} onClick={() => setPage(page - 1)}>{t('Previous page')}</button>
        {page + 1} / {pages}
        <button type="button" className={button} disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{t('Next page')}</button>
      </nav>}
      {!saved && available.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3">
        {(allLost > 0 || texturesLeft > 0) && <p role="status" className="w-full rounded-md bg-amber-500/10 px-3 py-2 text-amber-300">
          {t('Selected copies with no active scenery left · {empty}   Still missing a texture · {textures}', {
            empty: allLost, textures: texturesLeft,
          })}
        </p>}
        {term && selection.length > matches.filter(row => selected.has(row.id)).length && <p className="w-full text-amber-300">
          {t('The selection includes maps hidden by the search.')}
        </p>}
        <label className="flex items-center gap-2">
          <input type="checkbox" className="accent-amber-500" checked={confirmed} disabled={busy || !selection.length} onChange={e => setConfirmed(e.target.checked)}/>
          {t('Remove the listed entries from the selected copies. Objects removed · {n}', { n: selection.reduce((sum, row) => sum + row.removedProps, 0) })}
        </label>
        <button type="button" className="rounded-md bg-amber-500 px-4 py-2 font-bold text-zinc-950 hover:bg-amber-400 disabled:opacity-40"
          disabled={busy || !confirmed || !selection.length} onClick={() => run('export')}>{t('Export *_m.pms copies ({n})', { n: selection.length })}</button>
        <p className="w-full text-zinc-400">{t('The PMS files and report.json go to a new folder in exports/missing-scenery.')}</p>
      </div>}
    </>}
  </section>;
}
