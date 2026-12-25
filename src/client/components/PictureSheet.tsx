import { useEffect, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, LayoutGrid, X } from 'lucide-react';
import { SHEET_MOST } from '@shared/trainingLabels';
import { locale, t } from '../i18n';
import { wordOfKey } from '../utils/ownWords';
import { useModalDismiss } from '../utils/useModalDismiss';
import { button } from './TrainingMapReview';

const WANTED = 24, NARROWEST = 240, GAP = 8, EDGE = 12, FOOT = 30, BARS = 48 + 32;

/** How the pictures stand in a window of this size: about 24 of them, or as many as fit with 240 px each */
export function sheetLayout(width: number, height: number): { columns: number; size: number } {
  const across = width - 2 * EDGE, down = height - BARS - 2 * EDGE;
  let best = { columns: 1, size: 1 };
  for (let columns = 1; columns === 1 || (across + GAP) / columns >= NARROWEST + GAP; columns++) {
    const picture = (across - GAP * (columns - 1)) / columns, rows = Math.max(1, Math.floor((down + GAP) / (picture * .6 + FOOT + GAP)));
    const size = columns * Math.min(rows, Math.floor(SHEET_MOST / columns));
    if (size && Math.abs(size - WANTED) < Math.abs(best.size - WANTED)) best = { columns, size };
  }
  return best;
}

/** One picture of the sheet with what stands on it and below it */
export interface SheetTile { name: string; picture: ReactNode; over?: ReactNode; foot: ReactNode }

/** Many pictures at once over the whole window, to give stars or to throw out at a glance. What is on them and what his word does comes from outside. */
export function PictureSheet<T>({ title = t('Sheet of pictures'), hint, items, tile, following, first, total, chosen, columns, size, choose, open, resized, close, say, onUndo, head, nothing, below, actions, question, notice, frozen }: {
  title?: string;
  /** Which keys do what */
  hint: string;
  /** What lies on this sheet in its places: undefined while one is on its way, null when it is in the bin */
  items: (T | null | undefined)[];
  tile: (item: T) => SheetTile;
  /** The pictures of the next sheet, which are fetched ahead */
  following?: ReactNode;
  first: number;
  /** Undefined until the order is there */
  total?: number;
  /** The place of the chosen picture in the whole order */
  chosen: number;
  columns: number;
  size: number;
  choose: (place: number) => void;
  /** Shows one large */
  open: (place: number) => void;
  resized: (layout: { columns: number; size: number }) => void;
  close: () => void;
  /** His word from the keyboard; answers false for a key that means nothing here */
  say: (item: T, word: { rating: number } | 'exclude' | 'delete') => boolean | void;
  onUndo: () => void;
  /** More for the bar on top */
  head?: ReactNode;
  /** Shown where there are no pictures */
  nothing: string;
  /** Stands under the pictures */
  below?: ReactNode;
  /** The right side of the bar at the bottom */
  actions?: ReactNode;
  question?: ReactNode;
  notice: string;
  /** Nothing can be judged now */
  frozen?: boolean;
}) {
  const backdrop = useModalDismiss(true, close), root = backdrop.ref;
  // The keys belong to the pictures, not to the first button
  useEffect(() => root.current?.focus({ preventScroll: true }), [root]);
  useEffect(() => {
    const measure = () => resized(sheetLayout(window.innerWidth, window.innerHeight));
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [resized]);
  const count = total ?? 0, last = first + items.length;
  const page = (step: -1 | 1) => { if (step < 0 ? first > 0 : last < count) choose(Math.max(0, Math.min(count - 1, chosen + step * size))); };

  return <div {...backdrop} aria-label={title} className="fixed inset-0 z-[85] flex flex-col bg-zinc-900 text-xs text-zinc-200"
    onClick={(e) => {
      // After a click with the mouse the keys go on choosing pictures
      if (e.detail > 0 && e.target instanceof Element && e.target.closest('button,label')) root.current?.focus({ preventScroll: true });
    }}
    onKeyDown={(e) => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key, to = k === 'ArrowRight' ? chosen + 1 : k === 'ArrowLeft' ? chosen - 1 : k === 'ArrowDown' ? chosen + columns : k === 'ArrowUp' ? chosen - columns
        : k === 'Home' ? 0 : k === 'End' ? count - 1 : undefined;
      const item = items[chosen - first], word = wordOfKey(e.nativeEvent) ?? (k === 'Delete' ? 'delete' : undefined);
      if (to !== undefined) { if (to >= 0 && to < count) choose(to); }
      else if (k === 'PageDown' || k === 'PageUp') page(k === 'PageDown' ? 1 : -1);
      else if (e.repeat) return;
      else if (k === 'Backspace') onUndo();
      // On a button or a tick box Space is meant for that
      else if (k === ' ' && e.target === e.currentTarget) { if (item) open(chosen); }
      else if (!word) return;
      else if (item && !frozen && say(item, word) === false) return;
      e.preventDefault();
    }}>
    <header className="flex h-12 shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap border-b border-zinc-700 px-3">
      <LayoutGrid size={18} className="shrink-0 text-cyan-300"/>
      <h3 className="text-sm font-bold text-white">{title}</h3>
      <button type="button" className={button} aria-label={t('Previous page')} title={t('Previous page') + ' (Page Up)'} disabled={first <= 0} onClick={() => page(-1)}><ChevronLeft size={16}/></button>
      <span className="tabular-nums">{count ? first + 1 : 0}–{last} / {count.toLocaleString(locale)}</span>
      <button type="button" className={button} aria-label={t('Next page')} title={t('Next page') + ' (Page Down)'} disabled={last >= count} onClick={() => page(1)}><ChevronRight size={16}/></button>
      {head}
      <span className="min-w-0 flex-1 truncate text-right text-[11px] text-zinc-400">{hint}</span>
      <button type="button" className={button} aria-label={t('Close')} title={t('Close') + ' (Esc)'} onClick={close}><X size={17}/></button>
    </header>
    {/* Before the pictures that are seen: of those not drawn yet the ones asked for last come first */}
    <div hidden aria-hidden>{following}</div>
    <div className="min-h-0 flex-1 overflow-auto" style={{ padding: EDGE }}>
      {!count && !frozen && <p className="p-6 text-center text-zinc-400">{total === undefined ? t('Loading…') : nothing}</p>}
      <div className="grid" style={{ gap: GAP, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {items.map((item, i) => {
          const place = first + i, shown = item && tile(item);
          return <div key={place} role="group" aria-label={shown?.name} aria-current={place === chosen || undefined} onPointerMove={() => { if (place !== chosen) choose(place); }}
            className={'overflow-hidden rounded-lg border bg-zinc-950 ' + (place === chosen ? 'border-cyan-300 ring-2 ring-cyan-300' : 'border-zinc-700')}>
            <div className="relative flex w-full items-center justify-center overflow-hidden" style={{ aspectRatio: '5 / 3' }}>
              {shown ? <button type="button" tabIndex={-1} aria-label={t('Enlarge {name} without leaving the list', { name: shown.name })} className="flex h-full w-full items-center justify-center"
                onClick={(e) => { if (e.detail === 1) choose(place); else open(place); }}>{shown.picture}</button>
                : <span className="text-zinc-500">{item === null ? t('In the bin') : '…'}</span>}
              {shown && <>
                <span className="pointer-events-none absolute left-0 top-0 max-w-full truncate rounded-br bg-black/75 px-1.5 py-0.5 font-semibold text-zinc-100" title={shown.name}>{shown.name}</span>
                {shown.over}
              </>}
            </div>
            <fieldset disabled={!item || frozen} className="flex min-w-0 items-center gap-1 px-1.5" style={{ height: FOOT }}>{shown?.foot}</fieldset>
          </div>;
        })}
      </div>
      {below}
    </div>
    {question && <div className="shrink-0 px-3 py-1">{question}</div>}
    <footer className="flex h-8 shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-t border-zinc-800 px-3">
      <span role="status" className="min-w-0 truncate text-cyan-200">{notice}</span>
      <span className="ml-auto flex items-center gap-3">{actions}</span>
    </footer>
  </div>;
}
