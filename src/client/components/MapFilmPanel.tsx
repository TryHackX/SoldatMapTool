import { useEffect, useRef, useState } from 'react';
import { Clapperboard, Square } from 'lucide-react';
import { t } from '../i18n';
import { type ExportResultInfo, saveToScreenshots } from '../renderer/FullSizeExporter';
import { filmSize, filmType, recordFilm, type ShownView, walkAlong } from '../renderer/mapFilm';
import { reasonOf } from '../utils/mapCache';
import { Choices, RunError, RunProgress, SavedFile } from './ScreenshotParts';

/** A short film of the map above which the window stands, with its moving scenery and its weather */
export function MapFilmPanel({ view, name, subfolder, customFolder, onRunning }: {
  view: ShownView | null;
  name: string;
  subfolder?: string;
  customFolder?: string;
  onRunning: (running: boolean) => void;
}) {
  const [seconds, setSeconds] = useState(10);
  const [camera, setCamera] = useState<'view' | 'walk'>('view');
  const [time, setTime] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExportResultInfo | null>(null);
  const run = useRef<AbortController | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => () => run.current?.abort(), []);

  const possible = filmType() !== undefined;
  const path = view && (camera === 'view' ? () => view.bounds : walkAlong(view.map, seconds));
  const size = path && filmSize(path(0));

  const make = async () => {
    const { signal } = run.current = new AbortController();
    setError(null);
    setResult(null);
    setTime(0);
    onRunning(true);
    try {
      const { film, width, height } = await recordFilm(view!, {
        seconds, camera: path!, signal, onTime: setTime,
        onCanvas: (canvas) => {
          canvas.className = 'block mx-auto max-w-full max-h-[40vh] rounded-lg border border-zinc-800';
          screen.current?.replaceChildren(canvas);
          screen.current?.scrollIntoView?.({ block: 'nearest' });
        },
      });
      const saved = await saveToScreenshots(film, { fileName: `${name}_${seconds}s.webm`, subfolder, customFolder, ifExists: 'number', signal });
      setResult({ ...saved, width, height });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') setError(reasonOf(err));
    } finally {
      screen.current?.replaceChildren();
      setTime(null);
      onRunning(false);
    }
  };

  return (
    <div className="space-y-3.5">
      <p className="text-zinc-300">{t('a_film_shows_what_a_picture_cannot')}</p>
      <fieldset disabled={time !== null} className="min-w-0 grid grid-cols-[1.6fr_1fr] gap-4">
        <Choices label={t('what_to_film')} value={camera} onChange={setCamera}
          options={[['view', t('the_view_as_it_is_now')], ['walk', t('a_walk_along_the_map')]]} />
        <Choices label={t('length')} value={seconds} onChange={setSeconds}
          options={[5, 10, 20].map((n) => [n, `${n} s`] as const)} />
      </fieldset>
      <div className="bg-zinc-950 border border-zinc-800 rounded-lg px-3.5 py-2">
        {size ? (
          <div className="font-mono text-sm font-bold text-emerald-300">{t('w_h_px_webm_file_of_up_to_about_10_mb', { w: size.width, h: size.height })}</div>
        ) : (
          <div className="text-zinc-300">{t('open_a_map_first_2')}</div>
        )}
        <div className="text-zinc-400">{t('recording_takes_as_long_as_the_film')}</div>
      </div>
      <div ref={screen} />
      {time !== null && <RunProgress value={time / seconds} text={t('recording')} />}
      {error && <RunError>{error}</RunError>}
      {result && <SavedFile result={result} />}
      <div className="flex justify-end gap-2">
        {time !== null && (
          <button type="button" onClick={() => run.current?.abort()}
            className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold flex items-center gap-1.5 cursor-pointer">
            <Square className="w-3.5 h-3.5" />{t('cancel')}
          </button>
        )}
        <button type="button" disabled={!possible || !view || time !== null} onClick={make}
          className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold flex items-center gap-2 cursor-pointer">
          <Clapperboard className="w-4 h-4" />{possible ? t('record_the_film') : t('this_browser_cannot_record_films')}
        </button>
      </div>
    </div>
  );
}
