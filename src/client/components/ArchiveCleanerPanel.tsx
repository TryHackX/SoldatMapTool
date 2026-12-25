import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Download, FolderOpen, LoaderCircle, Trash2 } from 'lucide-react';
import type { ArchiveCleanerJob, ArchiveCleanerStatus, ArchiveCleanerSummary } from '@shared/archiveCleanerTypes';
import type { IndexMetaResponse } from '@shared/apiTypes';
import { locale, t, tp, tText, type TextKey } from '../i18n';
import { fetchIndexMeta, formatBytes, openPathInExplorer, pickSystemFolder } from '../utils/mapCache';
import { jobRequest } from '../utils/jobRequest';

const jobsUrl = '/api/archive-cleaner/jobs';
const button = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-2 font-semibold text-zinc-200 hover:bg-zinc-700 disabled:opacity-40';
const primary = 'inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40';
const statusLabels: Record<ArchiveCleanerStatus, TextKey> = {
  scanning: 'analysing_archive',
  ready: 'analysis_ready',
  exporting: 'writing_and_checking_the_clean_copy',
  complete: 'clean_copy_created',
  cancelled: 'archive_job_cancelled',
  failed: 'archive_job_failed',
};

const errorText = (error: unknown) => tText(error instanceof Error ? error.message : String(error));
const formatCount = (n: number) => n.toLocaleString(locale);
/** Codes of the report in words */
const REASONS: Record<string, TextKey> = { 'invalid-image': 'damaged_picture', 'invalid-reference': 'faulty_file_name_in_the_map' };
/** Why a map needs a look: its reasons stand in one line, a passed limit as "Polygons 5200 > 5000". */
const reasonText = (reason: string) => reason.split(' · ').map(part => {
  const over = /^(\D+) (\d+) > (\d+)$/.exec(part);
  return over ? t('label_value_game_limit_limit', { label: tText(over[1]), value: over[2], limit: over[3] }) : (part in REASONS ? t(REASONS[part]) : tText(part));
}).join(' · ');

function ScanSummary({ summary }: { summary: ArchiveCleanerSummary }) {
  const numbers: [TextKey, number][] = [
    ['maps_in_the_source', summary.maps],
    ['maps_for_export', summary.readyMaps],
    ['maps_that_are_there_more_than_once', summary.duplicateMaps],
    ['maps_requiring_review', summary.unresolvedMaps],
    ['pictures_and_textures_in_the_source', summary.assets],
    ['files_that_are_there_more_than_once', summary.duplicateAssets],
    ['names_with_conflicting_content', summary.renamedAssets],
  ];
  if (summary.leftOutMaps) numbers.push(['left_out_deleted_or_excluded', summary.leftOutMaps]);
  if (summary.incompleteMaps) numbers.push(['exported_maps_with_a_missing_file_report',summary.incompleteMaps]);
  if (summary.repairedProps !== undefined) numbers.push(['sceneries_repaired', summary.repairedProps]);
  if (summary.repairedSectorMaps) numbers.push(['maps_with_repaired_collision_sectors', summary.repairedSectorMaps]);
  if (summary.rewrittenReferences !== undefined) numbers.push(['file_names_corrected_in_the_maps', summary.rewrittenReferences]);
  if (summary.removedUnusedScenery !== undefined) numbers.push(['unused_scenery_entries_removed', summary.removedUnusedScenery]);
  return <dl className="grid grid-cols-2 gap-x-5 gap-y-3 rounded-lg border border-zinc-800 bg-zinc-950/40 px-4 py-3 sm:grid-cols-4">
    {numbers.map(([label, value]) => <div key={label}>
      <dt className="text-[11px] text-zinc-400">{t(label)}</dt>
      <dd className={'mt-0.5 font-mono text-base font-semibold ' + (
        label === 'maps_for_export' ? 'text-emerald-300' : label === 'maps_requiring_review' && value ? 'text-amber-300' : 'text-zinc-100'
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
  const progressTitle: TextKey | undefined = phase === 'resolve' ? 'finding_the_files_of_the_maps' :
    phase === 'repair' ? 'preparing_copies_of_the_maps_that_fit' : status ? statusLabels[status] : undefined;
  const mapCounter: TextKey = phase === 'export' ? 'maps_written' :
    phase === 'resolve' || phase === 'repair' ? 'maps_processed_in_this_phase' : 'maps_found_2';

  return <section aria-label={t('clean_archive')} className="space-y-4 text-xs text-zinc-300">
    <p className="max-w-2xl leading-relaxed">{t('identical_files_are_written_only_once')} {t('the_analysis_and_the_export_together')}</p>
    <form className="space-y-3" onSubmit={startScan}>
      <div className="space-y-1.5">
        <label htmlFor="archive-source" className="font-semibold text-zinc-100">{t('source_archive_folder')}</label>
        <div className="flex flex-wrap gap-2">
          <input id="archive-source" type="text" autoComplete="off" spellCheck={false} value={source} disabled={locked}
            onChange={e => setSource(e.target.value)}
            placeholder={t('full_path_on_this_computer')}
            className="min-w-40 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none disabled:opacity-60"/>
          <button type="button" className={button} disabled={locked} onClick={async () => {
            setPending(true);
            try {
              const path = await pickSystemFolder(t('choose_the_source_archive_folder'));
              if (path) setSource(path);
            } catch (e) { setError(errorText(e)); }
            finally { setPending(false); }
          }}><FolderOpen size={15}/>{t('browse_folders')}</button>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeLoose} disabled={locked}
          onChange={e => setIncludeLoose(e.target.checked)}/>{t('unpacked_maps_and_files')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeArchives} disabled={locked}
          onChange={e => setIncludeArchives(e.target.checked)}/>{t('compressed_packages')}</label>
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeInstalledMaps} disabled={locked}
          onChange={e=>setIncludeInstalledMaps(e.target.checked)}/>{t('merge_maps_from_my_soldat_installation')}</label>
        <div className="space-y-1">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeRemoved} disabled={locked}
            aria-describedby="include-removed-help" onChange={e=>setIncludeRemoved(e.target.checked)}/>{t('also_maps_you_deleted_or_excluded')}</label>
          <p id="include-removed-help" className="pl-5 text-[11px] text-zinc-400">
            {t('without_this_they_are_left_out_also_when')}</p>
        </div>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={includeMissing} disabled={locked}
          onChange={e=>setIncludeMissing(e.target.checked)}/>{t('include_maps_with_missing_pictures')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={shortMapNames} disabled={locked}
          onChange={e=>setShortMapNames(e.target.checked)}/>{t('limit_the_names_of_map_files_to_16')}</label>
      </div>
      <div className="space-y-1">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={portableAssetNames} disabled={locked}
          aria-describedby="portable-asset-names" onChange={e => setPortableAssetNames(e.target.checked)}/>{t('add_an_ending_that_depends')}</label>
        <p id="portable-asset-names" className="pl-5 text-[11px] text-zinc-400">
          {t('recommended_when_installing_alongside')}</p>
      </div>
      <button type="submit" disabled={locked || !source.trim() || !(includeLoose || includeArchives)} className={button}>
        {t('analyse_archive')}
      </button>
    </form>

    {connectionError && <div role="alert" className="flex flex-wrap items-center gap-3 text-amber-200">
      <span>{t('could_not_read_the_archive_job')} {connectionError}</span>
      <button type="button" onClick={() => setRefresh(n => n + 1)} className={button}>{t('reconnect')}</button>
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
          {t(cancelling ? 'cancelling' : 'cancel_archive_job')}
        </button>}
      </div>
      {working && <div className="space-y-1 text-zinc-400">
        {job.progress?.entries !== undefined && <p>{t(phase === 'export' ? 'files_written' : 'files_read', { n: formatCount(job.progress.entries) })}
          {job.progress.maps !== undefined && ' · ' + t(mapCounter, { n: formatCount(job.progress.maps) })}</p>}
        <p>{t('you_can_close_this_panel_and_return')}</p>
      </div>}
      {job.error && <p role="alert" className="text-red-300">{tText(job.error)}</p>}
      {job.summary && <ScanSummary summary={job.summary}/>}
      {!!job.skippedInstalled?.length && <div role="alert" className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2.5 text-amber-200">
        <p className="font-semibold">{tp(job.skippedInstalled.length, 'maps_of_your_soldat_folder_could_not')}</p>
        <p>{t('close_the_program_that_uses_these_files')}</p>
        <ul className="max-h-40 space-y-1 overflow-auto">{job.skippedInstalled.map(item =>
          <li key={item.path}><code className="break-all text-zinc-300">{item.path.replace('@installed/', '')}</code> · <span className="break-words text-zinc-400">{tText(item.reason)}</span></li>)}</ul>
      </div>}
      {(issues > 0 || !!job.examples?.length) && <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2.5">
        <p className="flex items-center gap-2 font-semibold text-amber-200"><AlertTriangle size={15}/>{t('look_at_the_problems_in_the_archive')}</p>
        {!!job.summary?.coverageIssues && <p>{t('unreadable_or_skipped_archive_entries', { n: formatCount(job.summary.coverageIssues) })}</p>}
        <p>{t('the_report_lists_missing_files_and_files')}</p>
        {!!job.examples?.length && <details><summary className="cursor-pointer text-amber-200">{t('show_examples')}</summary>
          <ul className="mt-2 max-h-40 space-y-2 overflow-auto">{job.examples.map((item, i) =>
            <li key={i}><code className="block break-all text-zinc-300">{item.path}</code><span className="break-words text-zinc-400">{reasonText(item.reason)}</span></li>)}</ul>
        </details>}
      </div>}
      {reportReady && <div className="space-y-2">
        {status === 'ready' && <p className="leading-relaxed">{matchesForm ?
          t(job.includeMissing?'maps_with_missing_pictures_go_into_maps':'only_maps_that_have_all_their_files_go') :
          t('the_folder_or_the_settings_have_changed')}</p>}
        {status === 'ready' && !!job.summary?.exportBytes && <p className="text-zinc-400">
          {t('the_clean_copy_goes_to_a_new_folder',
            { size: formatBytes(job.summary.exportBytes), stored: formatBytes(job.summary.storedBytes ?? 0) })}</p>}
        {job.outputPath && <p className="break-all font-mono text-emerald-300">{job.outputPath}
          {!!job.summary?.exportBytes && ' · ' + formatBytes(job.summary.exportBytes)}</p>}
        {job.outputMissing && <p className="flex items-center gap-2 text-amber-200"><AlertTriangle size={15}/>
          {t('the_exported_folder_was_moved_or_deleted_2')}</p>}
        <div className="flex flex-wrap gap-2">
          {status === 'ready' && <button type="button" disabled={!matchesForm || !job.summary?.readyMaps || pending}
            className={primary} onClick={() => void postJob(jobUrl + '/export')}>{t('export_clean_copy')}</button>}
          {status === 'ready' && <button type="button" disabled={pending} className={button} onClick={() => void send(jobUrl, { method: 'DELETE' })}>
            <Trash2 size={14}/>{t('discard')}</button>}
          {job.outputPath && <button type="button" className={primary} onClick={() => void openPathInExplorer(job.outputPath!)}>
            <FolderOpen size={14}/>{t('open_folder')}</button>}
          {job.outputPath && <a href={jobUrl+'/game.zip'} download className={button}>
            <Download size={14}/>{t('download_game_zip')}</a>}
          {job.versionsReport && <a href={jobUrl+'/versions.csv'} download className={button}>
            <Download size={14}/>{t('map_versions_and_dates_csv')}</a>}
          {job.outputPath && <button type="button" className={button} disabled={pending || adding} onClick={() => void addToLibrary()}>
            {t(adding ? 'adding_maps_to_the_library' : 'add_exported_maps_to_the_library')}</button>}
          <a href={jobUrl + '/report'} download className={button}><Download size={14}/>{t('download_archive_report_json')}</a>
          {!!job.summary?.unresolvedMaps && <a href={jobUrl + '/review.csv'} download className={button}>
            <Download size={14}/>{t('maps_requiring_review_csv')}</a>}
          {!!job.summary?.leftOutMaps && <a href={jobUrl + '/left-out.csv'} download className={button}>
            <Download size={14}/>{t('left_out_maps_csv')}</a>}
        </div>
        {librarySource?.jobId === job.id && <p role="status" className="break-words text-emerald-300">
          {t('the_maps_are_in_the_library_now_filter')} <code className="break-all">{librarySource.path}</code>
        </p>}
      </div>}
    </div>}
  </section>;
}
