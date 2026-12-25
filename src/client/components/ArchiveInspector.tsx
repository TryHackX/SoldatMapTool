import React, { useRef, useState } from 'react';
import { FolderInput } from 'lucide-react';
import { IndexMetaResponse } from '@shared/apiTypes';
import { t, tp, tr } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { formatBytes, openPathInExplorer, pickSystemFile } from '../utils/mapCache';

interface InspectedArchive {
  archivePath: string;
  fileName: string;
  totalFiles: number;
  /** Every .pms in the archive; `maps` holds only those that could be previewed */
  mapFiles: number;
  maps: Array<{ name: string; title: string; polygons: number; props: number; texture: string }>;
  files: Array<{ path: string; size: number }>;
}

interface Extracted {
  outputPath: string;
  skippedNames: string[];
  replaced: number;
  backupDir: string | null;
}

/** Shows what a .zip or .smap map pack holds, and adds its maps to the library as a new source */
export const ArchiveInspector: React.FC<{
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onBusy: (busy: boolean) => void;
}> = ({ onMetaUpdated, onBusy }) => {
  const [archiveInputPath, setArchiveInputPath] = useState('');
  const [inspectedArchive, setInspectedArchive] = useState<InspectedArchive | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [analysing, setAnalysing] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extracted, setExtracted] = useState<Extracted | null>(null);
  // Extract acts on the analysed archive, so that result must always belong to the path in the field: typing,
  // choosing a file or a new analysis drops it, and only the answer to the latest analysis is shown.
  const inspectGeneration = useRef(0);

  const changeArchivePath = (value: string) => {
    inspectGeneration.current++;
    setArchiveInputPath(value);
    setInspectedArchive(null);
    setInspectError(null);
    setAnalysing(false);
  };
  const handleInspectArchive = async (targetPath: string) => {
    const generation = ++inspectGeneration.current;
    setInspectedArchive(null);
    setInspectError(null);
    setExtracted(null);
    setAnalysing(true);
    try {
      const data = await postJob<InspectedArchive>('/api/packs/inspect-archive', { archivePath: targetPath });
      if (generation === inspectGeneration.current) setInspectedArchive(data);
    } catch (err) {
      if (generation === inspectGeneration.current) setInspectError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === inspectGeneration.current) setAnalysing(false);
    }
  };

  const handleExtractAndMount = async () => {
    if (!inspectedArchive) return;
    setExtracting(true);
    onBusy(true);
    setInspectError(null);
    try {
      const data = await postJob<Extracted & { meta: IndexMetaResponse }>('/api/packs/extract-archive', { archivePath: inspectedArchive.archivePath });
      setExtracted(data);
      onMetaUpdated(data.meta);
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtracting(false);
      onBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={archiveInputPath}
          disabled={extracting}
          onChange={(e) => changeArchivePath(e.target.value)}
          placeholder={t('Path to a .zip or .smap file on disk...')}
          aria-label={t('Path to a .zip or .smap file on disk...')}
          className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded-md px-3 py-2 text-xs font-mono text-zinc-200 focus:outline-none focus:border-violet-500"
        />
        <button
          type="button"
          disabled={extracting}
          onClick={async () => {
            const chosen = await pickSystemFile();
            if (chosen) {
              changeArchivePath(chosen);
              handleInspectArchive(chosen);
            }
          }}
          className="px-3 py-2 rounded-md bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs text-zinc-100 font-medium cursor-pointer"
        >
          {t('Choose a .zip / .smap file...')}
        </button>
        <button
          type="button"
          onClick={() => handleInspectArchive(archiveInputPath)}
          disabled={!archiveInputPath.trim() || analysing || extracting}
          className="px-4 py-2 rounded-md bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
        >
          {analysing ? t('Analyzing...') : t('Analyze')}
        </button>
      </div>

      {inspectError && (
        <div className="bg-red-950/80 border border-red-700 rounded-lg px-4 py-2.5 text-xs text-red-200">
          {inspectError}
        </div>
      )}

      {extracted && (
        <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-lg p-3 flex items-center justify-between gap-3 text-xs text-emerald-200">
          <div className="min-w-0 space-y-1 break-words">
            <p>
              {tr('Extracted and added to the map browser: {path}', {
                path: <code className="font-mono">{extracted.outputPath}</code>,
              })}
            </p>
            {extracted.backupDir && (
              <p>
                {tp(extracted.replaced, '{n} file had other content here. Your version is in {path}',
                  '{n} files had other content here. Your versions are in {path}', { path: extracted.backupDir })}
              </p>
            )}
            {extracted.skippedNames.length > 0 && (
              <p className="text-amber-200">
                {tp(extracted.skippedNames.length, '{n} file left out, this system cannot use its name: {names}',
                  '{n} files left out, this system cannot use their names: {names}', {
                    names: extracted.skippedNames.slice(0, 20).join(', ') + (extracted.skippedNames.length > 20 ? '…' : ''),
                  })}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => openPathInExplorer(extracted.outputPath)}
            className="shrink-0 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
          >
            {t('Open folder')}
          </button>
        </div>
      )}

      {inspectedArchive && (
        <>
          <div className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2.5">
            <div className="text-xs text-zinc-300">
              {tr('Archive: {name}', {
                name: <strong className="font-mono text-zinc-100">{inspectedArchive.fileName}</strong>,
              })}{' '}
              • <strong>{inspectedArchive.mapFiles}</strong> {tp(inspectedArchive.mapFiles, 'map', 'maps')} •{' '}
              <strong>{inspectedArchive.totalFiles}</strong>{' '}
              {tp(inspectedArchive.totalFiles, 'file in total', 'files in total')}
            </div>
            <button
              type="button"
              disabled={extracting}
              onClick={handleExtractAndMount}
              className="px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <FolderInput className="w-4 h-4" />
              {extracting ? t('Extracting...') : t('Extract and add to the browser')}
            </button>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div className="bg-zinc-950 border border-zinc-800 rounded-lg flex flex-col overflow-hidden max-h-64">
              <div className="px-3 py-2 bg-zinc-900/60 border-b border-zinc-800 text-xs font-semibold text-zinc-200">
                {t('Maps in the archive ({count})', { count: inspectedArchive.mapFiles })}
                {inspectedArchive.mapFiles > inspectedArchive.maps.length && (
                  <span className="ml-2 font-normal text-zinc-400">
                    {t('{shown} of them previewed below', { shown: inspectedArchive.maps.length })}
                  </span>
                )}
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60 p-2">
                {inspectedArchive.maps.map((m) => (
                  <div key={m.name} className="py-2 px-2 text-xs">
                    <div className="font-mono font-bold text-emerald-300">{m.name}</div>
                    <div className="text-[11px] text-zinc-400">
                      {m.title} • {tp(m.polygons, '{n} polygon', '{n} polygons')} • {tp(m.props, '{n} scenery', '{n} sceneries')} •{' '}
                      {t('texture: {name}', { name: m.texture })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-zinc-950 border border-zinc-800 rounded-lg flex flex-col overflow-hidden max-h-64">
              <div className="px-3 py-2 bg-zinc-900/60 border-b border-zinc-800 text-xs font-semibold text-zinc-200">
                {t('All files ({count})', { count: inspectedArchive.totalFiles })}
                {inspectedArchive.totalFiles > inspectedArchive.files.length && (
                  <span className="ml-2 font-normal text-zinc-400">
                    {t('the first {shown} listed below', { shown: inspectedArchive.files.length })}
                  </span>
                )}
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-zinc-900 font-mono text-[11px] p-2">
                {inspectedArchive.files.map((f, i) => (
                  <div key={i} className="py-1 px-2 flex justify-between text-zinc-300">
                    <span className="truncate pr-2">{f.path}</span>
                    <span className="text-zinc-500 shrink-0">{formatBytes(f.size)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
