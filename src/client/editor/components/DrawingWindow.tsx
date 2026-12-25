import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Maximize, Pipette, RotateCcw, RotateCw, X } from 'lucide-react';
import { t } from '../../i18n';
import { openPicture, resized } from '../../utils/pictureFile';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { hexToRgbOr, rgbToHex } from '../colorTools';
import { drawnPart, findPaper, firstThreshold, hasClearGround, isGrey, looksDark, partOf, turned, withoutPaper, type Part, type Pixels, type Rgb } from '../drawingCleanup';

/** A drawing is worked on with at most so many pixels a side */
const MOST_PIXELS = 2048;
/** Seen on dark ground, on snow, on grass and before the sky */
const SEEN_EVERYWHERE = { r: 255, g: 0, b: 200, a: 255 };
const VIEW = { width: 440, height: 360 };
/** A drag that is shorter, in the view, is a click */
const SHORTEST_FRAME = 8;

function pixelsOf(picture: CanvasImageSource, width: number, height: number): Pixels {
  const scale = Math.min(1, MOST_PIXELS / Math.max(width, height)), w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  return { data: resized(picture, width, height, w, h)!.getImageData(0, 0, w, h).data, width: w, height: h };
}

function canvasOf({ data, width }: Pixels, part: Part): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = part.width;
  canvas.height = part.height;
  canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width), -part.left, -part.top, part.left, part.top, part.width, part.height);
  return canvas;
}

/** The size and place of a picture that fills the view as far as it can */
const fitted = (width: number, height: number) => {
  const k = Math.min(VIEW.width / width, VIEW.height / height);
  return { k, x: (VIEW.width - width * k) / 2, y: (VIEW.height - height * k) / 2 };
};

function show(view: HTMLCanvasElement | null, picture: HTMLCanvasElement | undefined, chequered: boolean) {
  const ctx = view?.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, VIEW.width, VIEW.height);
  if (!picture) return;
  const { k, x, y } = fitted(picture.width, picture.height);
  if (chequered) for (let row = 0; row * 12 < VIEW.height; row++) for (let column = 0; column * 12 < VIEW.width; column++) {
    ctx.fillStyle = (row + column) % 2 ? '#6f6f78' : '#7c7c86';
    ctx.fillRect(column * 12, row * 12, 12, 12);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture, x, y, picture.width * k, picture.height * k);
}

/** Makes a picture of his own ready: takes the paper away, turns it and cuts it to what is drawn. */
export function DrawingWindow({ picture, name, action, onUse, onClose }: {
  picture: Blob | HTMLCanvasElement;
  name: string;
  /** What the main button does with it */
  action: string;
  onUse: (made: HTMLCanvasElement) => void;
  onClose: () => void;
}) {
  const backdrop = useModalDismiss(true, onClose);
  const [source, setSource] = useState<Pixels>();
  /** The whole picture, after a part was cut out of it */
  const [uncut, setUncut] = useState<Pixels>();
  const [frame, setFrame] = useState<{ fromX: number; fromY: number; x: number; y: number }>();
  const framed = useRef(false);
  const [failed, setFailed] = useState(false);
  const [clean, setClean] = useState(true);
  const [light, setLight] = useState(false);
  const [paper, setPaper] = useState<Rgb>();
  const [typed, setTyped] = useState<number>();
  const [oneColour, setOneColour] = useState<boolean>();
  const [colour, setColour] = useState(SEEN_EVERYWHERE);
  const [cut, setCut] = useState(true);
  const before = useRef<HTMLCanvasElement>(null), after = useRef<HTMLCanvasElement>(null);

  /** Begins anew with this picture: another part of a photo has another paper and light. */
  const workOn = (read: Pixels) => { setSource(read); setLight(looksDark(read)); setPaper(undefined); setTyped(undefined); };
  useEffect(() => {
    let live = true;
    setFailed(false);
    const begin = (read: Pixels) => {
      if (!live) return;
      setUncut(undefined);
      setClean(!hasClearGround(read));
      setOneColour(undefined);
      workOn(read);
    };
    if (picture instanceof HTMLCanvasElement) begin(pixelsOf(picture, picture.width, picture.height));
    else openPicture(picture).then((image) => begin(pixelsOf(image, image.naturalWidth, image.naturalHeight)), () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [picture]);

  const found = useMemo(() => (source && clean ? findPaper(source, light, paper) : undefined), [source, clean, light, paper]);
  const first = useMemo(() => found && firstThreshold(found, source!.width), [source, found]);
  // A slider goes on moving while the picture of its last step is still made
  const threshold = useDeferredValue(typed) ?? first ?? 0, seenColour = useDeferredValue(colour);
  const grey = useMemo(() => !!source && !!found && isGrey(source, found, first!), [source, found, first]);
  const inOne = clean && (oneColour ?? grey), lines = inOne ? seenColour : undefined;
  const left = useMemo(() => source && (found ? withoutPaper(source, found, threshold, lines && [lines.r, lines.g, lines.b]) : source), [source, found, threshold, lines]);
  const made = useMemo(() => left && canvasOf(left, cut ? drawnPart(left) : { left: 0, top: 0, width: left.width, height: left.height }), [left, cut]);
  useEffect(() => show(before.current, source && canvasOf(source, { left: 0, top: 0, width: source.width, height: source.height }), false), [source]);
  useEffect(() => show(after.current, made, true), [made]);

  /** Where the pointer is in the view */
  const pointer = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - box.left) * VIEW.width / box.width, y: (e.clientY - box.top) * VIEW.height / box.height };
  };
  /** Keeps only what is in the frame he drew, such as the sheet without the table around it. */
  const cutToFrame = () => {
    setFrame(undefined);
    if (!source || !frame || Math.min(Math.abs(frame.x - frame.fromX), Math.abs(frame.y - frame.fromY)) < SHORTEST_FRAME) return;
    framed.current = true;
    const { k, x, y } = fitted(source.width, source.height);
    const [[left, right], [top, bottom]] = [[frame.fromX, frame.x, x, source.width], [frame.fromY, frame.y, y, source.height]].map(([a, b, start, size]) =>
      [Math.min(a, b), Math.max(a, b)].map((at) => Math.max(0, Math.min(size, Math.round((at - start) / k)))));
    if (right - left < 2 || bottom - top < 2) return;
    setUncut(uncut ?? source);
    workOn(partOf(source, { left, top, width: right - left, height: bottom - top }));
  };
  /** The colour under the pointer, over some pixels because paper has a grain */
  const choosePaper = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!source || framed.current) return;
    const { k, x, y } = fitted(source.width, source.height), at = pointer(e), px = Math.floor((at.x - x) / k), py = Math.floor((at.y - y) / k);
    if (px < 0 || py < 0 || px >= source.width || py >= source.height) return;
    const sums = [0, 0, 0];
    let count = 0;
    for (let v = Math.max(0, py - 4); v <= Math.min(source.height - 1, py + 4); v++) for (let u = Math.max(0, px - 4); u <= Math.min(source.width - 1, px + 4); u++, count++) {
      for (let c = 0; c < 3; c++) sums[c] += source.data[(v * source.width + u) * 4 + c];
    }
    setPaper(sums.map((sum) => Math.round(sum / count)) as unknown as Rgb);
    setClean(true); setTyped(undefined);
  };
  const turn = (times: number) => {
    const turnedAll = (now: Pixels | undefined) => { for (let i = 0; now && i < times; i++) now = turned(now); return now; };
    setSource(turnedAll);
    setUncut(turnedAll);
  };
  const shownPaper = found?.color.map((c) => (light ? 255 - c : c));

  const button = 'flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 hover:bg-zinc-800 disabled:cursor-default disabled:opacity-40';
  const row = 'flex cursor-pointer items-center gap-2';
  return (
    <div {...backdrop} aria-label={t('prepare_the_drawing')} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="flex max-h-[94vh] w-full max-w-[1000px] flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 text-xs text-zinc-300 shadow-2xl">
        <header className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <ImagePlus size={16} className="text-cyan-300" />
          <h2 className="text-sm font-bold text-zinc-100">{t('prepare_the_drawing')}</h2>
          <span className="truncate font-mono text-[11px] text-zinc-500">{name}</span>
          <button type="button" onClick={onClose} aria-label={t('close')} className="ml-auto cursor-pointer text-zinc-400 hover:text-zinc-100"><X size={16} /></button>
        </header>
        <div className="space-y-3 overflow-y-auto p-4">
          {failed ? <p role="alert" className="text-amber-200">{t('this_file_could_not_be_opened')}</p> : <>
            <div className="grid gap-3 sm:grid-cols-2">
              <figure className="space-y-1">
                <figcaption className="text-zinc-400">{t('your_picture_drag_a_frame_around')}</figcaption>
                <div className="relative overflow-hidden rounded-lg border border-zinc-800">
                  <canvas ref={before} {...VIEW} role="img" aria-label={t('your_picture')} onClick={choosePaper} className="block w-full cursor-crosshair touch-none bg-zinc-950"
                    onPointerDown={(e) => { framed.current = false; if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); const { x, y } = pointer(e); setFrame({ fromX: x, fromY: y, x, y }); }}
                    onPointerMove={(e) => { if (frame) setFrame({ ...frame, ...pointer(e) }); }} onPointerUp={cutToFrame} onPointerCancel={() => setFrame(undefined)} />
                  {frame && <div className="pointer-events-none absolute border-2 border-dashed border-cyan-300 bg-cyan-300/10" style={{
                    left: `${Math.min(frame.x, frame.fromX) / VIEW.width * 100}%`, top: `${Math.min(frame.y, frame.fromY) / VIEW.height * 100}%`,
                    width: `${Math.abs(frame.x - frame.fromX) / VIEW.width * 100}%`, height: `${Math.abs(frame.y - frame.fromY) / VIEW.height * 100}%` }} />}
                </div>
              </figure>
              <figure className="space-y-1">
                <figcaption className="text-zinc-400">{t('what_stays_of_it')}</figcaption>
                <canvas ref={after} {...VIEW} role="img" aria-label={t('what_stays_of_it')} className="block w-full rounded-lg border border-zinc-800 bg-zinc-950" />
              </figure>
            </div>
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              <div className="space-y-2">
                <label className={row}><input type="checkbox" checked={clean} onChange={(e) => setClean(e.target.checked)} className="accent-cyan-400" />{t('remove_the_paper')}</label>
                <label className="block">{t('how_much_to_remove')}
                  <input type="range" min={5} max={200} disabled={!clean} value={typed ?? first ?? 0} onChange={(e) => setTyped(Number(e.target.value))} className="block w-full accent-cyan-400 disabled:opacity-40" /></label>
                <label className={row}><input type="checkbox" disabled={!clean} checked={light} onChange={(e) => { setLight(e.target.checked); setTyped(undefined); }} className="accent-cyan-400" />{t('light_lines_on_dark_paper')}</label>
                <div className="flex min-h-7 items-center gap-2">
                  <Pipette size={13} className="text-zinc-500" />{t('colour_of_the_paper')}
                  {shownPaper && <span className="h-5 w-8 rounded border border-zinc-600" style={{ backgroundColor: `rgb(${shownPaper.join(' ')})` }} />}
                  {paper ? <button type="button" className="cursor-pointer text-cyan-300 hover:text-cyan-200" onClick={() => { setPaper(undefined); setTyped(undefined); }}>{t('recognise_it_by_itself')}</button>
                    : <span className="text-zinc-500">{found && t('recognised')}</span>}
                </div>
              </div>
              <div className="space-y-2">
                <div role="radiogroup" aria-label={t('colour_of_the_lines')} className="space-y-2">
                  <label className={row}><input type="radio" name="line-colour" disabled={!clean} checked={!inOne} onChange={() => setOneColour(false)} className="accent-cyan-400" />{t('keep_the_colours_of_the_drawing')}</label>
                  <div className="flex items-center gap-2">
                    <label className={row}><input type="radio" name="line-colour" disabled={!clean} checked={inOne} onChange={() => setOneColour(true)} className="accent-cyan-400" />{t('all_lines_in_one_colour_to_be_seen')}</label>
                    {inOne && <input type="color" aria-label={t('colour_of_the_lines')} value={rgbToHex(colour)} onChange={(e) => setColour(hexToRgbOr(e.target.value, colour))} className="h-6 w-8 cursor-pointer rounded bg-transparent" />}
                  </div>
                </div>
                <label className={row}><input type="checkbox" checked={cut} onChange={(e) => setCut(e.target.checked)} className="accent-cyan-400" />{t('cut_away_the_empty_edges')}</label>
                <div className="flex gap-2">
                  <button type="button" className={button} disabled={!source} onClick={() => turn(3)}><RotateCcw size={13} />{t('turn_left')}</button>
                  <button type="button" className={button} disabled={!source} onClick={() => turn(1)}><RotateCw size={13} />{t('turn_right')}</button>
                  {uncut && <button type="button" className={button} onClick={() => { setUncut(undefined); workOn(uncut); }}><Maximize size={13} />{t('the_whole_photo_again')}</button>}
                </div>
              </div>
            </div>
          </>}
        </div>
        <footer className="flex justify-end gap-2 border-t border-zinc-800 bg-zinc-950/70 px-4 py-2.5">
          <button type="button" className={button} onClick={onClose}>{t('cancel')}</button>
          <button type="button" disabled={!made} onClick={() => { if (made) { onUse(made); onClose(); } }}
            className="cursor-pointer rounded-md bg-emerald-600 px-3.5 py-1.5 font-bold text-white hover:bg-emerald-500 disabled:cursor-default disabled:opacity-40">{action}</button>
        </footer>
      </div>
    </div>
  );
}
