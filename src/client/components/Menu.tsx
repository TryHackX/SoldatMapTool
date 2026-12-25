import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';

const CloseMenu = createContext<(refocus: boolean) => void>(() => {});

const LIST = 'fixed z-[170] min-w-48 max-w-80 max-h-[calc(100vh-1rem)] overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 py-1 text-xs shadow-2xl select-none focus:outline-none';

/** The entries of this list, without those of the lists that open beside it */
const entriesOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)')].filter((item) => item.closest('[role=menu]') === list);
const focusFirst = (list: HTMLElement) =>
  (list.querySelector<HTMLElement>('[role=menuitemradio][aria-checked="true"]') ?? list.querySelector<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? list).focus({ preventScroll: true });

/** Puts the list there, or as near as the window has room for it */
function placeList(list: HTMLElement, left: number, top: number) {
  list.style.left = `${Math.max(8, Math.min(left, window.innerWidth - list.offsetWidth - 8))}px`;
  list.style.top = `${Math.max(8, Math.min(top, window.innerHeight - list.offsetHeight - 8))}px`;
}

/** Arrows, Home and End go through the entries; false for any other key */
function walkEntries(e: KeyboardEvent, list: HTMLElement): boolean {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return false;
  e.preventDefault();
  const items = entriesOf(list);
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? at + 1 : at < 0 ? items.length - 1 : at - 1;
  const item = items[(next + items.length) % items.length];
  item?.focus();
  item?.scrollIntoView?.({ block: 'nearest' });
  return true;
}

/** The list in the page body, so a panel that scrolls or clips does not cut it off */
function MenuList({ name, place, opener, onClose, children }: {
  name?: string;
  place: (list: HTMLElement) => void;
  /** A press on it is no press beside the list */
  opener?: RefObject<HTMLElement | null>;
  onClose: (refocus: boolean) => void;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    place(list.current!);
    focusFirst(list.current!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!list.current?.contains(target) && !opener?.current?.contains(target)) close.current(false);
    };
    const shut = () => close.current(false);
    document.addEventListener('mousedown', outside, true);
    window.addEventListener('resize', shut);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      window.removeEventListener('resize', shut);
    };
  }, [opener]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab') onClose(true);
    else if (e.key === 'Escape') { e.preventDefault(); onClose(true); }
    // They belong to the lists beside an entry: on one without a list they must not move what is selected behind it
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.preventDefault();
    else if (!walkEntries(e, list.current!) && e.key !== 'Enter' && e.key !== ' ') {
      // The key of a tool or a command does its own work, and the list is no longer needed
      if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) onClose(false);
      return;
    }
    // The window behind would move, draw or deselect with the same key
    e.stopPropagation();
  };

  return createPortal(
    <div ref={list} role="menu" aria-label={name} tabIndex={-1} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()} className={LIST}>
      <CloseMenu.Provider value={onClose}>{children}</CloseMenu.Provider>
    </div>, document.body);
}

/** A button that opens a list */
export function MenuButton({ name, title, className, button, side = 'below', children }: {
  /** Said by a screen reader when the button shows only an icon */
  name?: string;
  title?: string;
  className: string;
  button: ReactNode;
  side?: 'below' | 'right';
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    if (refocus) opener.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  const place = (list: HTMLElement) => {
    const from = opener.current!.getBoundingClientRect();
    if (side === 'right') placeList(list, from.right + 6, from.top);
    else placeList(list, from.left, from.bottom + 4 + list.offsetHeight > window.innerHeight ? from.top - 4 - list.offsetHeight : from.bottom + 4);
  };

  return <>
    <button ref={opener} type="button" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={name} title={title} className={className}>
      {button}
    </button>
    {open && <MenuList name={name ?? title} opener={opener} place={place} onClose={close}>{children}</MenuList>}
  </>;
}

/** The list that opens at the pointer after a click with the right button */
export function PointerMenu({ x, y, name, onClose, children }: { x: number; y: number; name: string; onClose: () => void; children: ReactNode }) {
  const [before] = useState(() => document.activeElement);
  const shut = useRef(onClose);
  shut.current = onClose;
  // What lies under the list moves with the wheel, and the list would no longer stand beside it
  useEffect(() => {
    const onWheel = (e: WheelEvent) => { if (!(e.target instanceof Element && e.target.closest('[role=menu]'))) shut.current(); };
    window.addEventListener('wheel', onWheel, true);
    return () => window.removeEventListener('wheel', onWheel, true);
  }, []);
  const place = (list: HTMLElement) => placeList(list,
    x + list.offsetWidth + 8 > window.innerWidth ? x - list.offsetWidth : x, y + list.offsetHeight + 8 > window.innerHeight ? y - list.offsetHeight : y);
  return (
    <MenuList name={name} place={place} onClose={(refocus) => {
      if (refocus && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
      onClose();
    }}>{children}</MenuList>
  );
}

/** So long the pointer may leave the entry on its way into the list beside it */
const LEAVE_MS = 250;

/** An entry with a list of its own beside it. It opens under the pointer, with a click, Enter or the right arrow; the left arrow closes it. */
export function SubMenu({ icon, label, children }: { icon?: ReactNode; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const entry = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null);
  const byKey = useRef(false), leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  useLayoutEffect(() => {
    const box = list.current;
    if (!open || !box || !entry.current) return;
    const place = () => {
      const from = entry.current!.getBoundingClientRect(), { offsetWidth } = box;
      placeList(box, from.right + offsetWidth > window.innerWidth ? from.left - offsetWidth : from.right, from.top - 5);
    };
    place();
    if (byKey.current) focusFirst(box);
    byKey.current = false;
    // Entries that are looked up come later, and the longer list must not end below the window
    const grown = new ResizeObserver(place);
    grown.observe(box);
    return () => grown.disconnect();
  }, [open]);
  const enter = () => {
    byKey.current = true;
    if (open) focusFirst(list.current!);
    else setOpen(true);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const inside = list.current?.contains(e.target as Node);
    if (!inside && e.key === 'ArrowRight') enter();
    else if (inside && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
      entry.current?.focus({ preventScroll: true });
      setOpen(false);
    } else if (!inside || !walkEntries(e, list.current!)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div onKeyDown={onKeyDown} onMouseEnter={() => { clearTimeout(leaving.current); setOpen(true); }}
      onMouseLeave={() => { leaving.current = setTimeout(() => setOpen(false), LEAVE_MS); }}>
      <button ref={entry} type="button" tabIndex={-1} role="menuitem" aria-haspopup="menu" aria-expanded={open} onClick={enter}
        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-800 focus:bg-zinc-800 focus:outline-none cursor-pointer ${open ? 'bg-zinc-800' : ''}`}>
        {icon}
        <span className="flex-1">{label}</span>
        <ChevronRight className="h-3.5 w-3.5 text-zinc-500" />
      </button>
      {open && <div ref={list} role="menu" aria-label={label} tabIndex={-1} className={LIST}>{children}</div>}
    </div>
  );
}

/** An entry of the list. With `checked` it is a switch and leaves the list open; with `radio` as well it is one of several choices. */
export function MenuItem({ icon, keys, checked, radio, disabled, title, onSelect, children }: {
  icon?: ReactNode;
  keys?: string;
  checked?: boolean;
  radio?: boolean;
  disabled?: boolean;
  title?: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  const close = useContext(CloseMenu);
  return (
    <button type="button" tabIndex={-1} disabled={disabled} title={title} role={checked === undefined ? 'menuitem' : radio ? 'menuitemradio' : 'menuitemcheckbox'} aria-checked={checked}
      onClick={(e) => {
        onSelect();
        // After the mouse the keyboard belongs to the page again, after Enter to the button that opened the list
        if (checked === undefined || radio) close(e.detail === 0);
      }}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-800 focus:bg-zinc-800 focus:outline-none cursor-pointer disabled:cursor-default disabled:text-zinc-500 disabled:hover:bg-transparent">
      {checked !== undefined && <Check className={`w-3.5 h-3.5 shrink-0 text-cyan-300 ${checked ? '' : 'invisible'}`} />}
      {icon}
      <span className="flex-1">{children}</span>
      {keys && <kbd className="font-mono text-[10px] text-zinc-400">{keys}</kbd>}
    </button>
  );
}

/** Entries that belong together, under a line and a heading of their own */
export function MenuGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="mt-1 border-t border-zinc-800 pt-1 first:mt-0 first:border-t-0 first:pt-0">
      <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">{title}</div>
      {children}
    </div>
  );
}
