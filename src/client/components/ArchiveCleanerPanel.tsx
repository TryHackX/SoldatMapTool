import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Download, FolderOpen, LoaderCircle, Trash2 } from 'lucide-react';
import type { ArchiveCleanerJob, ArchiveCleanerStatus, ArchiveCleanerSummary } from '@shared/archiveCleanerTypes';
import type { IndexMetaResponse } from '@shared/apiTypes';
import { locale, t, tp, tText } from '../i18n';
import { fetchIndexMeta, formatBytes, openPathInExplorer, pickSystemFolder } from '../utils/mapCache';
import { jobRequest } from '../utils/jobRequest';

const jobsUrl = '/api/archive-cleaner/jobs';
const button = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-2 font-semibold text-zinc-200 hover:bg-zinc-700 disabled:opacity-40';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40';
const statusLabels: Record<ArchiveCleanerStatus, string> = {
  scanning: 'Analysing archive…',
  ready: 'Analysis ready',
  exporting: 'Writing and checking the clean copy…',
  complete: 'Clean copy created',
  cancelled: 'Archive job cancelled',
  failed: 'Archive job failed',
};

const errorText = (error: unknown) => tText(error instanceof Error ? error.message : String(error));
const formatCount = (n: number) => n.toLocaleString(locale);
/** Codes of the report in words */
const REASONS: Record<string, string> = { 'invalid-image': 'Damaged picture', 'invalid-reference': 'Faulty file name in the map' };
/** Why a map needs a look: its reasons stand in one line, a passed limit as "Polygons 5200 > 5000". */
const reasonText = (reason: string) => reason.split(' · ').map(part => {
  const over = /^(\D+) (\d+) > (\d+)$/.exec(part);
  return over ? t('{label}: {value} (game limit: {limit})', { label: tText(over[1]), value: over[2], limit: over[3] }) : tText(REASONS[part] ?? part);
}).join(' · ');

function ScanSummary({ summary }: { summary: ArchiveCleanerSummary }) {
  const numbers: [string, number][] = [
    ['Maps in the source', summary.maps],
    ['Maps for export', summary.readyMaps],
    ['Maps that are there more than once', summary.duplicateMaps],
    ['Maps requiring review', summary.unresolvedMaps],
    ['Pictures and textures in the source', summary.assets],
    ['Files that are there more than once', summary.duplicateAssets],
    ['Names with conflicting content', summary.renamedAssets],
  ];
  if (summary.leftOutMaps) numbers.push(['Left out: deleted or excluded', summary.leftOutMaps]);
  if (summary.incompleteMaps) numbers.push(['Exported maps with a missing file report',summary.incompleteMaps]);
  if (summary.repairedProps !== undefined) numbers.push(['Sceneries repaired', summary.repairedProps]);
  if (summary.repairedSectorMaps) numbers.push(['Maps with repaired collision sectors', summary.repairedSectorMaps]);
  if (summary.rewrittenReferences !== undefined) numbers.push(['File names corrected in the maps', summary.rewrittenReferences]);
  if (summary.removedUnusedScenery !== undefined) numbers.push(['Unused scenery entries removed', summary.removedUnusedScenery]);
  return <dl className="grid grid-cols-2 gap-x-5 gap-y-3 rounded-lg border border-zinc-800 bg-zinc-950/40 px-4 py-3 sm:grid-cols-4">
    {numbers.map(([label, value]) => <div key={label}>
      <dt className="text-[11px] text-zinc-400">{t(label)}</dt>
      <dd className={'mt-0.5 font-mono text-base font-semibold ' + (
        label === 'Maps for export' ? 'text-emerald-300' : label === 'Maps requiring review' && value ? 'text-amber-300' : 'text-zinc-100'
      )}>{formatCount(value)}</dd>
    </div>)}
  </dl>;
}

export function ArchiveCleanerPanel({ onMetaUpdated }: { onMetaUpdated: (meta: IndexMetaResponse) => void }) {
  const [source, setSource] = useState('');
  const [includeLoose, setIncludeLoose] = useState(true);
  const [includeMissing,setIncludeMissing]=useState(true);
  const [includeInstalledMaps,setIncludeInstalledMaps]=useState(false);
  const [includeRemoved,setIncludeRemoved]=useState(false);
  const [includeArchives, setIncludeArchives] = useState(true);
  const [portableAssetNames, setPortableAssetNames] = useState(true);
  const [shortMapNames,setShortMapNames]=useState(true);
  const [job, setJob] = useState<ArchiveCleanerJob | null>(null);
  const [connected, setConnected] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [librarySource, setLibrarySource] = useState<{ jobId: string; path: string } | null>(null);
  const requestVersion = useRef(0);
  const status = job?.status;
  const working = status === 'scanning' || status === 'exporting';
  const cancelling = !!job?.cancelling;
  const locked = pending || adding || working || !connected;
  const jobUrl = job ? jobsUrl + '/' + encodeURIComponent(job.id) : '';

  /** Shows a job with the choices it was started with */
  function show(next: ArchiveCleanerJob | null) {
    setJob(next);
    if (!next) return;
    setSource(next.source);
    setIncludeMissing(next.includeMissing??true);
    setIncludeInstalledMaps(next.includeInstalledMaps??false);
    setIncludeRemoved(next.includeRemoved??false);
    setIncludeArchives(next.includeArchives);
    setIncludeLoose(next.includeLoose);
    setPortableAssetNames(next.portableAssetNames === true);
    setShortMapNames(next.shortMapNames===true);
  }

  useEffect(() => {
    const controller = new AbortController();
    setConnected(false);
    setConnectionError('');
    void jobRequest<ArchiveCleanerJob | null>(jobsUrl + '/current', { signal: controller.signal }).then(current => {
      if (controller.signal.aborted) return;
      show(current);
      setConnected(true);
    }).catch(e => { if (!controller.signal.aborted) setConnectionError(errorText(e)); });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!working || !connected || pending) return;
    const controller = new AbortController();
    const version = requestVersion.current;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await jobRequest<ArchiveCleanerJob>(jobUrl, { signal: controller.signal });
        if (controller.signal.aborted || version !== requestVersion.current) return;
        setJob(next);
        setConnectionError('');
        if (next.status !== 'scanning' && next.status !== 'exporting') return;
      } catch (e) {
        if (controller.signal.aborted || version !== requestVersion.current) return;
        setConnectionError(errorText(e));
      }
      timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 900);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [jobUrl, working, connected, pending]);

  async function send(url: string, init: RequestInit) {
    requestVersion.current++;
    setPending(true);
    setError('');
    setConnectionError('');
    try {
      show(await jobRequest<ArchiveCleanerJob | null>(url, init));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }

  const postJob = (url: string, body: object = {}) =>
    send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  function startScan(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!locked && source.trim() && (includeLoose || includeArchives)) {
      void postJob(jobsUrl, { source: source.trim(), includeLoose, includeArchives, portableAssetNames,shortMapNames,includeMissing,includeInstalledMaps,includeRemoved });
    }
  }

  async function addToLibrary() {
    if (!job || job.status !== 'complete' || pending || adding) return;
    setAdding(true);
    setError('');
    try {
      const response = await jobRequest<{ sourceId: string; path: string }>(jobUrl + '/library', { method: 'POST' });
      setLibrarySource({ jobId: job.id, path: response.path });
      onMetaUpdated(await fetchIndexMeta());
    } catch (e) { setError(errorText(e)); }
    finally { setAdding(false); }
  }

  const matchesForm = job && source.trim() === job.source && includeLoose === job.includeLoose &&
    includeMissing === !!job.includeMissing && includeInstalledMaps === !!job.includeInstalledMaps && includeRemoved === !!job.includeRemoved &&
    includeArchives === job.includeArchives && portableAssetNames === (job.portableAssetNames === true) && shortMapNames===!!job.shortMapNames;
  const reportReady = status === 'ready' || status === 'complete';
  const issues = job?.summary?.issues ?? 0;
  const phase = job?.progress?.phase;
  const progressTitle = phase === 'resolve' ? 'Finding the files of the maps…' :
    phase === 'repair' ? 'Preparing copies of the maps that fit the pictures…' : status && statusLabels[status];
  const mapCounter = phase === 'export' ? 'Maps written: {n}' :
    phase === 'resolve' || phase === 'repair' ? 'Maps processed in this phase: {n}' : 'Maps found: {n}';

  return <section aria-label={t('Clean archive')} className="space-y-4 text-xs text-zinc-300">
    <p className="max-w-2xl leading-relaxed">{t('Identical files are written only once. Different pictures with the same name get names of their own, and the maps are changed to use them. The checked maps go to a new folder.')} {t('The analysis and the export together need free disk space of about twice the size of all different files.')}</p>
    <form className="space-y-3" onSubmit={startScan}>
      <div className="space-y-1.5">
        <label htmlFor="archive-source" className="font-semibold text-zinc-100">{t('Source archive folder')}</label>
        <div className="flex flex-wrap gap-2">
          <input id="archive-source" type="text" autoComplete="off" spellCheck={false} value={source} disabled={locked}
            onChange={e => setSource(e.target.value)}
            placeholder={t('Full path on this computer')}
            className="min-w-40 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none disabled:opacity-60"/>
          <button type="button" className={button} disabled={locked} onClick={async () => {
            setPending(true);
            try {
              const path = await pickSystemFolder(t('Choose the source archive folder'));
              if (path) setSource(path);
            } catch (e) { setError(errorText(e)); }
            finally { setPending(false); }
          }}><FolderOpen size={15}/>{t('Browse folders')}</button>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeLoose} disabled={locked}
          onChange={e => setIncludeLoose(e.target.checked)}/>{t('Unpacked maps and files')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeArchives} disabled={locked}
          onChange={e => setIncludeArchives(e.target.checked)}/>{t('Compressed packages')}</label>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeInstalledMaps} disabled={locked}
          onChange={e=>setIncludeInstalledMaps(e.target.checked)}/>{t('Merge maps from my Soldat installation')}</label>
        <div className="space-y-1">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeRemoved} disabled={locked}
            aria-describedby="include-removed-help" onChange={e=>setIncludeRemoved(e.target.checked)}/>{t('Also maps you deleted or excluded')}</label>
          <p id="include-removed-help" className="pl-5 text-[11px] text-zinc-400">
            {t('Without this they are left out, also when the backups were emptied. If another copy is still in the library, only the deleted or excluded file itself is left out.')}</p>
        </div>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeMissing} disabled={locked}
          onChange={e=>setIncludeMissing(e.target.checked)}/>{t('Include maps with missing pictures and list what is missing in missing/<map>.txt')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={shortMapNames} disabled={locked}
          onChange={e=>setShortMapNames(e.target.checked)}/>{t('Limit the names of map files to 16 characters before .pms')}</label>
      </div>
      <div className="space-y-1">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={portableAssetNames} disabled={locked}
          aria-describedby="portable-asset-names" onChange={e => setPortableAssetNames(e.target.checked)}/>{t('Add an ending that depends on the content to the names of the pictures')}</label>
        <p id="portable-asset-names" className="pl-5 text-[11px] text-zinc-400">
          {t('Recommended when installing alongside existing maps. Unique names keep local HD textures from replacing archived art.')}</p>
      </div>
      <button type="submit" disabled={locked || !source.trim() || !(includeLoose || includeArchives)} className={button}>
        {t('Analyse archive')}
      </button>
    </form>

    {connectionError && <div role="alert" className="flex flex-wrap items-center gap-3 text-amber-200">
      <span>{t('Could not read the archive job.')} {connectionError}</span>
      <button type="button" onClick={() => setRefresh(n => n + 1)} className={button}>{t('Reconnect')}</button>
    </div>}
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {job && <div className="space-y-3 border-t border-zinc-800 pt-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 role="status" className="flex items-center gap-2 font-semibold text-zinc-100">
            {working && <LoaderCircle size={14} className="animate-spin text-emerald-400"/>}
            {t(progressTitle ?? statusLabels[job.status])}
          </h3>
          <p className="mt-1 break-all font-mono text-[11px] text-zinc-400">{job.source}</p>
        </div>
        {working && <button type="button" onClick={() => void postJob(jobUrl + '/cancel')} disabled={pending || cancelling} className={button}>
          {t(cancelling ? 'Cancelling…' : 'Cancel archive job')}
        </button>}
      </div>
      {working && <div className="space-y-1 text-zinc-400">
        {job.progress?.entries !== undefined && <p>{t(phase === 'export' ? 'Files written: {n}' : 'Files read: {n}', { n: formatCount(job.progress.entries) })}
          {job.progress.maps !== undefined && ' · ' + t(mapCounter, { n: formatCount(job.progress.maps) })}</p>}
        <p>{t('You can close this panel and return to the running job.')}</p>
      </div>}
      {job.error && <p role="alert" className="text-red-300">{tText(job.error)}</p>}
      {job.summary && <ScanSummary summary={job.summary}/>}
      {!!job.skippedInstalled?.length && <div role="alert" className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2.5 text-amber-200">
        <p className="font-semibold">{tp(job.skippedInstalled.length, '{n} map of your Soldat folder could not be read and is not in the clean copy.', '{n} maps of your Soldat folder could not be read and are not in the clean copy.')}</p>
        <p>{t('Close the program that uses these files and analyse again before you replace your maps folder.')}</p>
        <ul className="max-h-40 space-y-1 overflow-auto">{job.skippedInstalled.map(item =>
          <li key={item.path}><code className="break-all text-zinc-300">{item.path.replace('@installed/', '')}</code> · <span className="break-words text-zinc-400">{tText(item.reason)}</span></li>)}</ul>
      </div>}
      {(issues > 0 || !!job.examples?.length) && <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2.5">
        <p className="flex items-center gap-2 font-semibold text-amber-200"><AlertTriangle size={15}/>{t('Look at the problems in the archive')}</p>
        {!!job.summary?.coverageIssues && <p>{t('Unreadable or skipped archive entries: {n}', { n: formatCount(job.summary.coverageIssues) })}</p>}
        <p>{t('The report lists missing files and files in different versions. Check the folders, add the right files to a copy of the archive, then analyse it again.')}</p>
        {!!job.examples?.length && <details><summary className="cursor-pointer text-amber-200">{t('Show examples')}</summary>
          <ul className="mt-2 max-h-40 space-y-2 overflow-auto">{job.examples.map((item, i) =>
            <li key={i}><code className="block break-all text-zinc-300">{item.path}</code><span className="break-words text-zinc-400">{reasonText(item.reason)}</span></li>)}</ul>
        </details>}
      </div>}
      {reportReady && <div className="space-y-2">
        {status === 'ready' && <p className="leading-relaxed">{matchesForm ?
          t(job.includeMissing?'Maps with missing pictures go into maps/, and lists of what is missing into missing/. Damaged PMS files stay in review/.':'Only maps that have all their files go into the clean copy. Each one gets the ending .pms in small letters.') :
          t('The folder or the settings have changed. Analyse again to save the clean copy.')}</p>}
        {status === 'ready' && !!job.summary?.exportBytes && <p className="text-zinc-400">
          {t('The clean copy goes to a new folder in exports/clean-archives and needs {size}. Until you export or discard this analysis, it takes {stored} on the disk.',
            { size: formatBytes(job.summary.exportBytes), stored: formatBytes(job.summary.storedBytes ?? 0) })}</p>}
        {job.outputPath && <p className="break-all font-mono text-emerald-300">{job.outputPath}
          {!!job.summary?.exportBytes && ' · ' + formatBytes(job.summary.exportBytes)}</p>}
        {job.outputMissing && <p className="flex items-center gap-2 text-amber-200"><AlertTriangle size={15}/>
          {t('The exported folder was moved or deleted. Analyse the archive again to write a new copy.')}</p>}
        <div className="flex flex-wrap gap-2">
          {status === 'ready' && <button type="button" disabled={!matchesForm || !job.summary?.readyMaps || pending}
            className={primary} onClick={() => void postJob(jobUrl + '/export')}>{t('Export clean copy')}</button>}
          {status === 'ready' && <button type="button" disabled={pending} className={button} onClick={() => void send(jobUrl, { method: 'DELETE' })}>
            <Trash2 size={14}/>{t('Discard')}</button>}
          {job.outputPath && <button type="button" className={primary} onClick={() => void openPathInExplorer(job.outputPath!)}>
            <FolderOpen size={14}/>{t('Open folder')}</button>}
          {job.outputPath && <a href={jobUrl+'/game.zip'} download className={button}>
            <Download size={14}/>{t('Download game ZIP')}</a>}
          {job.versionsReport && <a href={jobUrl+'/versions.csv'} download className={button}>
            <Download size={14}/>{t('Map versions and dates (CSV)')}</a>}
          {job.outputPath && <button type="button" className={button} disabled={pending || adding} onClick={() => void addToLibrary()}>
            {t(adding ? 'Adding maps to the library…' : 'Add exported maps to the library')}</button>}
          <a href={jobUrl + '/report'} download className={button}><Download size={14}/>{t('Download archive report (JSON)')}</a>
          {!!job.summary?.unresolvedMaps && <a href={jobUrl + '/review.csv'} download className={button}>
            <Download size={14}/>{t('Maps requiring review (CSV)')}</a>}
          {!!job.summary?.leftOutMaps && <a href={jobUrl + '/left-out.csv'} download className={button}>
            <Download size={14}/>{t('Left out maps (CSV)')}</a>}
        </div>
        {librarySource?.jobId === job.id && <p role="status" className="break-words text-emerald-300">
          {t('The maps are in the library now. Filter the map list by source or prefix.')} <code className="break-all">{librarySource.path}</code>
        </p>}
      </div>}
    </div>}
  </section>;
}
