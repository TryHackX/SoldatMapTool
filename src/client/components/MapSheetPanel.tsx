import { useEffect, useRef, useState } from 'react';
import { LayoutGrid, Square } from 'lucide-react';
import type { MapCompactEntry } from '@shared/apiTypes';
import type { ScreenshotFormat } from '@shared/screenshots';
import { locale, t, tp } from '../i18n';
import { canvasToBlob, type ExportResultInfo, saveToScreenshots } from '../renderer/FullSizeExporter';
import { drawMapSheet, MOST_ON_SHEET, sheetLayout } from '../renderer/mapSheet';
import type { CopiedPicture } from '../utils/copyPicture';
import { fetchAndParseMap, reasonOf } from '../utils/mapCache';
import { Choices, RunError, RunProgress, SavedFile } from './ScreenshotParts';
import { starNumber } from './StarPicker';

/** Many maps on one picture, with their names */
export function MapSheetPanel({ maps, format, onFormat, customFolder, onRunning }: {
  /** Nothing while they are still looked up */
  maps: MapCompactEntry[] | null;
  format: ScreenshotFormat;
  onFormat: (format: ScreenshotFormat) => void;
  customFolder?: string;
  onRunning: (running: boolean) => void;
}) {
  const [withStars, setWithStars] = useState(false);
  const [progress, setProgress] = useState<{ value: number; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ result: ExportResultInfo; draw: () => Promise<CopiedPicture>; failed: string[] } | null>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);

  const count = maps?.length ?? 0, tooMany = count > MOST_ON_SHEET;
  const plan = count > 0 && !tooMany ? sheetLayout(count) : null;

  const make = async () => {
    const { signal } = run.current = new AbortController();
    setError(null);
    setMade(null);
    setProgress({ value: 0, text: '' });
    onRunning(true);
    try {
      const { canvas, failed } = await drawMapSheet(maps!, {
        load: fetchAndParseMap,
        note: withStars ? (i) => (maps![i].rating ? `★ ${starNumber(maps![i].rating!)}` : '') : undefined,
        signal,
        onMap: (i) => setProgress({ value: i / count, text: t('Drawing map {n} of {total}: {map}', { n: i + 1, total: count, map: maps![i].baseName }) }),
      });
      if (failed.length === count) throw new Error(t('None of these maps could be drawn.'));
      const file = await canvasToBlob(canvas, `image/${format}`, 0.92);
      const saved = await saveToScreenshots(file, {
        fileName: `sheet_${count}_maps.${format === 'jpeg' ? 'jpg' : format}`, customFolder, ifExists: 'number', signal,
      });
      const { width, height } = canvas;
      setMade({ result: { ...saved, width, height }, failed,
        draw: async () => ({ picture: await canvasToBlob(canvas, 'image/png'), width, height, smaller: false }) });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') setError(reasonOf(err));
    } finally {
      setProgress(null);
      onRunning(false);
    }
  };

  return (
    <div className="space-y-3.5">
      <p className="text-zinc-300">{t('The ticked maps side by side on one picture, with their names. When none is ticked, all maps the list shows.')}</p>
      <fieldset disabled={progress !== null} className="min-w-0 grid grid-cols-2 gap-4 items-end">
        <Choices label={t('File format')} value={format} onChange={onFormat} options={[['png', 'PNG'], ['jpeg', 'JPG']]} />
        <label className="flex items-center gap-2 pb-1.5 text-zinc-300 cursor-pointer">
          <input type="checkbox" checked={withStars} onChange={(e) => setWithStars(e.target.checked)} className="rounded border-zinc-700 bg-zinc-900" />
          {t('Show my stars beside the names')}
        </label>
      </fieldset>
      <div className="bg-zinc-950 border border-zinc-800 rounded-lg px-3.5 py-2">
        {tooMany ? (
          <div className="text-amber-200">
            {tp(count, '{n} map is too many for one sheet. Tick up to {most} on the list.',
              '{n} maps are too many for one sheet. Tick up to {most} on the list.', { n: count.toLocaleString(locale), most: MOST_ON_SHEET })}
          </div>
        ) : plan ? (
          <div className="font-mono text-sm font-bold text-emerald-300">
            {tp(count, '{n} map, {w} × {h} px', '{n} maps, {w} × {h} px', { n: count, w: plan.width, h: plan.height })}
          </div>
        ) : (
          <div className="text-zinc-300">{maps ? t('Tick some maps on the list first.') : t('Counting…')}</div>
        )}
      </div>
      {progress && <RunProgress {...progress} />}
      {error && <RunError>{error}</RunError>}
      {made && <SavedFile result={made.result} draw={made.draw}
        note={made.failed.length ? tp(made.failed.length, '{n} map could not be drawn and left an empty place: {names}.',
          '{n} maps could not be drawn and left empty places: {names}.', { n: made.failed.length, names: made.failed.slice(0, 5).join(', ') + (made.failed.length > 5 ? '…' : '') }) : undefined} />}
      <div className="flex justify-end gap-2">
        {progress && (
          <button type="button" onClick={() => run.current?.abort()}
            className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold flex items-center gap-1.5 cursor-pointer">
            <Square className="w-3.5 h-3.5" />{t('Cancel')}
          </button>
        )}
        <button type="button" disabled={!plan || progress !== null} onClick={make}
          className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold flex items-center gap-2 cursor-pointer">
          <LayoutGrid className="w-4 h-4" />{t('Make the sheet')}
        </button>
      </div>
    </div>
  );
}
