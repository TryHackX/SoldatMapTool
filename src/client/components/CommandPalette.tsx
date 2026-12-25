import { useEffect, useMemo, useRef, useState } from 'react';
import { Command, Search, X } from 'lucide-react';
import { t } from '../i18n';
import { findCommands, rememberCommand, type PaletteCommand } from '../utils/commandSearch';
import { useModalDismiss } from '../utils/useModalDismiss';

/** One field for everything the program can do: type a part of the name, Enter does the first one. */
export function CommandPalette({ open, onClose, commands, placeholder, findMaps }: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
  placeholder: string;
  /** Maps with this in their name, shown below the commands */
  findMaps?: (name: string) => Promise<PaletteCommand[]>;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [maps, setMaps] = useState<{ query: string; found: PaletteCommand[] }>();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backdropProps = useModalDismiss(open, onClose);

  useEffect(() => {
    if (open) {
      setQuery('');
      setMaps(undefined);
      setActiveIndex(0);
      inputRef.current?.focus();
    }
  }, [open]);

  const name = query.trim(), find = useRef(findMaps);
  find.current = findMaps;
  useEffect(() => {
    if (!open || !find.current || name.length < 2) { setMaps(undefined); return; }
    let gone = false;
    const timer = setTimeout(() => {
      find.current!(name).then((found) => { if (!gone) setMaps({ query: name, found }); }, () => { /* The commands are there without the maps. */ });
    }, 150);
    return () => { gone = true; clearTimeout(timer); };
  }, [open, name]);

  const filtered = useMemo(() => (open ? [...findCommands(commands, query), ...(maps?.query === name ? maps.found : [])] : []), [open, commands, query, maps, name]);

  useEffect(() => {
    setActiveIndex(0);
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query]);

  if (!open) return null;

  const executeItem = (item: PaletteCommand | undefined) => {
    if (!item || item.missing) return;
    rememberCommand(item.id);
    item.run();
    onClose();
  };
  const walk = (step: number) => {
    if (filtered.length === 0) return;
    const next = (activeIndex + step + filtered.length) % filtered.length;
    setActiveIndex(next);
    listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    inputRef.current?.focus();
  };

  return (
    <div
      {...backdropProps}
      aria-label={t('Command palette')}
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-start justify-center pt-20 p-4"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          // The window behind would open the palette again with the same key press
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          walk(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Enter' && e.target === inputRef.current) {
          e.preventDefault();
          executeItem(filtered[activeIndex]);
        }
      }}
    >
      <div
        className="w-full max-w-xl bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl overflow-hidden text-xs text-zinc-200"
      >
        <div className="px-3.5 py-2.5 bg-zinc-950 border-b border-zinc-800 flex items-center gap-2.5">
          <Command className="w-4 h-4 text-cyan-400 shrink-0" />
          <Search className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={t('Close')}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={listRef} className="max-h-80 overflow-y-auto divide-y divide-zinc-800/50">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-zinc-500">
              {t('Nothing with these words.')}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                // Not on entering: scrolling with the arrow keys also moves rows under a resting pointer
                onMouseMove={() => setActiveIndex(idx)}
                onFocus={() => setActiveIndex(idx)}
                onClick={() => executeItem(item)}
                aria-disabled={!!item.missing}
                className={`w-full px-4 py-2 flex items-center justify-between gap-3 text-left ${item.missing ? 'cursor-default' : 'cursor-pointer'} ${
                  idx === activeIndex ? 'bg-cyan-500/15 text-cyan-100' : 'text-zinc-200 hover:bg-zinc-800/60'
                }`}
              >
                <div className={`flex items-center gap-2 min-w-0 ${item.missing ? 'opacity-45' : ''}`}>
                  <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 shrink-0">
                    {item.category}
                  </span>
                  <span className="truncate font-medium">{item.label}</span>
                </div>
                {item.missing && <span className="ml-auto shrink-0 text-[11px] text-amber-200">{item.missing}</span>}
                {item.shortcut && (
                  <kbd className="px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-700 font-mono text-[10px] text-zinc-300 shrink-0">
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
