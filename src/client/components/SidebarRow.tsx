import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Filter, FilterX, ListChecks, ListPlus } from 'lucide-react';
import { locale, t } from '../i18n';
import { MenuGroup, MenuItem, PointerMenu } from './Menu';

/** A category: a click filters the list, Ctrl adds it to the others. The button that selects its maps takes no room until the row is pointed at. */
export function SidebarRow({ active, name, title, count, alone, small = false, onToggle, onSelectAll, more, children }: {
  active: boolean;
  /** Only one category filters the list */
  alone: boolean;
  /** The whole name, also when the row shows a shorter one */
  name: string;
  title?: string;
  count: number;
  small?: boolean;
  onToggle: (multi: boolean) => void;
  onSelectAll: () => void;
  /** Further entries for the list of the right button */
  more?: ReactNode;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const select = t('Select all maps of {name} ({n})', { name, n: count.toLocaleString(locale) });
  // The row holds buttons of its own, so it cannot be a <button> itself
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onToggle(e.ctrlKey || e.metaKey);
  };
  return <>
    <div role="button" tabIndex={0} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }} aria-pressed={active} title={title ?? name}
      onClick={(e) => onToggle(e.ctrlKey || e.metaKey)} onKeyDown={onKeyDown}
      className={`group flex items-center justify-between gap-1 rounded-md border px-1.5 cursor-pointer transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500/70 ${
        small ? 'py-1 text-[11px]' : 'py-1.5 text-xs'
      } ${active ? 'bg-emerald-500/15 text-emerald-100 border-emerald-500/40' : 'text-zinc-200 hover:bg-zinc-800/70 border-transparent'}`}>
      <div className="flex min-w-0 items-center gap-1.5">{children}</div>
      <div className="flex shrink-0 items-center gap-1">
        <button type="button" onClick={(e) => { e.stopPropagation(); onSelectAll(); }} aria-label={select} title={select}
          className="hidden group-hover:inline-flex group-focus-visible:inline-flex focus:inline-flex rounded bg-violet-500/20 p-1 text-violet-200 hover:bg-violet-500/40 cursor-pointer">
          <ListChecks className="h-3 w-3" />
        </button>
        <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">{count.toLocaleString(locale)}</span>
      </div>
    </div>
    {menu && (
      <PointerMenu key={menu.x + '/' + menu.y} {...menu} name={name} onClose={() => setMenu(undefined)}>
        <MenuGroup title={name}>
          <MenuItem icon={<Filter className="h-3.5 w-3.5" />} disabled={active && alone} onSelect={() => onToggle(false)}>{t('Show only these maps')}</MenuItem>
          <MenuItem icon={active ? <FilterX className="h-3.5 w-3.5" /> : <ListPlus className="h-3.5 w-3.5" />} onSelect={() => onToggle(true)}>
            {active ? t('Leave these maps out again') : t('Show these maps too')}
          </MenuItem>
          <MenuItem icon={<ListChecks className="h-3.5 w-3.5 text-violet-300" />} title={select} onSelect={onSelectAll}>{t('Select all these maps')}</MenuItem>
          {more}
        </MenuGroup>
      </PointerMenu>
    )}
  </>;
}
