import { useState, type FormEvent } from 'react';
import { Bookmark, BookmarkPlus, MoreHorizontal, PenLine, Trash2 } from 'lucide-react';
import type { SavedView } from '@shared/savedViews';
import { t } from '../i18n';
import { MenuButton, MenuItem } from './Menu';

export interface SavedViewsProps {
  views: SavedView[];
  /** The view the list shows */
  openViewId?: string;
  /** A name for what the list shows, empty while it shows everything */
  suggestedViewName: string;
  onShowView: (view: SavedView) => void;
  onSaveView: (name: string) => Promise<boolean>;
  onRenameView: (id: string, name: string) => Promise<boolean>;
  onRemoveView: (id: string) => void;
}

function NameField({ start, taken, label, onDone, onCancel }: { start: string; taken: (name: string) => boolean; label: string; onDone: (name: string) => Promise<boolean>; onCancel: () => void }) {
  const [name, setName] = useState(start), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    if (await onDone(name)) onCancel();
    else setBusy(false);
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex items-center gap-1">
      <input autoFocus value={name} maxLength={60} aria-label={t('Name of the view')} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}
        className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-1.5 py-1 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none" />
      <button type="submit" disabled={!name.trim() || busy} className="shrink-0 rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer">
        {taken(name.trim()) ? t('Replace') : label}
      </button>
      <button type="button" onClick={onCancel} className="shrink-0 rounded px-1.5 py-1 text-[11px] text-zinc-400 hover:text-white cursor-pointer">{t('Cancel')}</button>
    </form>
  );
}

/** The views he keeps, each one click away, above the categories */
export function SavedViews({ views, openViewId, suggestedViewName, onShowView, onSaveView, onRenameView, onRemoveView }: SavedViewsProps) {
  const [editing, setEditing] = useState<string>();
  const close = () => setEditing(undefined);
  if (!views.length && !suggestedViewName && editing === undefined) return null;
  return (
    <section aria-label={t('Saved views')} className="space-y-0.5">
      {views.length > 0 && <h3 className="mb-1 flex items-center gap-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500"><Bookmark className="h-3 w-3" /> {t('Saved views')}</h3>}
      <div className="max-h-44 space-y-0.5 overflow-y-auto">
        {views.map((view) => editing === view.id ? (
          <NameField key={view.id} start={view.name} taken={() => false} label={t('Save')} onDone={(name) => onRenameView(view.id, name)} onCancel={close} />
        ) : (
          <div key={view.id} className={`group flex items-center rounded-md border text-xs ${openViewId === view.id ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100' : 'border-transparent text-zinc-200 hover:bg-zinc-800/70'}`}>
            <button type="button" aria-pressed={openViewId === view.id} title={view.name} onClick={() => onShowView(view)} className="min-w-0 flex-1 truncate py-1 pl-2 text-left cursor-pointer">{view.name}</button>
            <MenuButton name={t('More for the view {name}', { name: view.name })} title={t('Rename or remove')} side="right" button={<MoreHorizontal className="h-3.5 w-3.5" />}
              className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-700 hover:text-white cursor-pointer">
              <MenuItem icon={<PenLine className="h-3.5 w-3.5" />} onSelect={() => setEditing(view.id)}>{t('Rename')}</MenuItem>
              <MenuItem icon={<Trash2 className="h-3.5 w-3.5 text-red-400" />} onSelect={() => onRemoveView(view.id)}>{t('Remove')}</MenuItem>
            </MenuButton>
          </div>
        ))}
      </div>
      {editing === '' ? (
        <NameField start={suggestedViewName} taken={(name) => views.some((view) => view.name.toLowerCase() === name.toLowerCase())} label={t('Save')} onDone={onSaveView} onCancel={close} />
      ) : suggestedViewName && !openViewId && (
        <button type="button" onClick={() => setEditing('')} title={t('Keeps the filters, the order and the search under a name')}
          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] text-emerald-300 hover:bg-zinc-800 cursor-pointer">
          <BookmarkPlus className="h-3.5 w-3.5" />{t('Save this view')}
        </button>
      )}
    </section>
  );
}
