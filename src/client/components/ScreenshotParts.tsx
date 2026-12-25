import { useState } from 'react';
import { Copy, Download, FolderOpen } from 'lucide-react';
import { t } from '../i18n';
import type { ExportResultInfo } from '../renderer/FullSizeExporter';
import { copyPicture, type CopiedPicture } from '../utils/copyPicture';
import { formatBytes, openPathInExplorer, reasonOf } from '../utils/mapCache';
import { intoView, ResultBox } from './ResultBox';

/** Buttons of which one is chosen; none is pressed when the value stands in another group. */
export function Choices<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: string | number; options: ReadonlyArray<readonly [T, string]>; onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label}>
      <div className="font-medium text-zinc-300 mb-1.5">{label}</div>
      <div className="flex gap-1.5">
        {options.map(([option, name]) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            onClick={() => onChange(option)}
            className={`flex-1 py-1.5 px-2 rounded border font-semibold transition-colors cursor-pointer ${
              value === option
                ? 'bg-emerald-500/20 border-emerald-500 text-emerald-200'
                : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

export const FolderButton = ({ path }: { path: string }) => (
  <button
    type="button"
    onClick={() => openPathInExplorer(path)}
    className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 flex items-center gap-1 cursor-pointer"
  >
    <FolderOpen className="w-3.5 h-3.5" /> {t('show_folder')}
  </button>
);

/** How far the work is, from 0 to 1 */
export const RunProgress = ({ value, text }: { value: number; text: string }) => (
  <div ref={intoView} className="space-y-1.5">
    <div className="flex justify-between text-[11px] text-zinc-300">
      <span className="truncate pr-2">{text}</span>
      <span className="font-mono shrink-0">{Math.round(value * 100)}%</span>
    </div>
    <div className="w-full h-2 bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
      <div
        className="h-full bg-emerald-500 transition-all duration-150"
        style={{ width: `${Math.round(value * 100)}%` }}
      />
    </div>
  </div>
);

export const RunError = ({ children }: { children: string }) => (
  <div role="alert" className="bg-red-950/80 border border-red-700 rounded-lg px-3 py-2 text-red-200">{children}</div>
);

/** A finished picture or film: where it lies and what can be done with it. `draw` gives the picture for the clipboard. */
export function SavedFile({ result, draw, note }: {
  result: ExportResultInfo;
  draw?: () => Promise<CopiedPicture>;
  note?: string;
}) {
  const [copy, setCopy] = useState<{ busy?: true; said?: string; failed?: true }>({});
  const onCopy = async () => {
    setCopy({ busy: true });
    try {
      setCopy({ said: await copyPicture(draw!()) });
    } catch (err) {
      setCopy({ said: reasonOf(err), failed: true });
    }
  };
  return (
    <ResultBox
      done={1}
      failed={0}
      stopped={Boolean(note)}
      title={`${result.fileName} (${result.width} × ${result.height} px • ${formatBytes(result.sizeBytes)})`}
    >
      <div className="text-[11px] font-mono text-zinc-400 truncate">{result.outputPath}</div>
      {note && <div className="text-amber-100">{note}</div>}
      <div className="flex gap-1.5">
        {draw && (
          <button type="button" disabled={copy.busy} onClick={onCopy}
            className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold flex items-center gap-1 cursor-pointer">
            <Copy className="w-3.5 h-3.5" /> {t('copy_the_picture')}
          </button>
        )}
        <FolderButton path={result.outputPath} />
        {result.downloadUrl && (
          <a
            href={result.downloadUrl}
            download={result.fileName}
            className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" /> {t('download')}
          </a>
        )}
      </div>
      {copy.said && <div role="status" className={copy.failed ? 'text-red-200' : 'text-emerald-200'}>{copy.said}</div>}
    </ResultBox>
  );
}
