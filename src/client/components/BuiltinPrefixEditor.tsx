import { useState } from 'react';
import { BUILTIN_MODE_GROUPS, type BuiltinPrefixOverrides } from '@shared/prefixUtils';
import { t, tText } from '../i18n';

const GROUPS = BUILTIN_MODE_GROUPS.filter(g => g.defaultPrefixes.length);
const labelOf = (prefix: string) => prefix === '__none__' ? t('(no prefix)') : prefix;

export function BuiltinPrefixEditor({ saved, overrides, onChange }: {
  /** As they were when the window opened: these stand on top, so a click never moves a row away */
  saved: BuiltinPrefixOverrides;
  overrides: BuiltinPrefixOverrides;
  onChange: (value: BuiltinPrefixOverrides) => void;
}) {
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLowerCase();

  function assign(prefix: string, home: string, target: string | null) {
    const next = { ...overrides };
    if (target === home) delete next[prefix];
    else next[prefix] = target;
    onChange(next);
  }

  function row(prefix: string, home: (typeof GROUPS)[number], named = false) {
    const label = labelOf(prefix), assignment = overrides[prefix], changed = Object.hasOwn(overrides, prefix);
    return <div key={prefix} className={`flex items-center gap-2 rounded px-2 py-1 ${changed ? 'bg-amber-500/15' : 'bg-zinc-900/60'}`}>
      <label className="flex min-w-0 flex-1 items-center gap-1.5 font-mono">
        <input type="checkbox" checked={assignment !== null} onChange={e => assign(prefix, home.id, e.target.checked ? home.id : null)}/>
        <span>{label}</span>
        {named && <span className="truncate font-sans text-zinc-400">{tText(home.shortName)}</span>}
        {changed && <span className="ml-auto font-sans text-amber-200">{assignment === null ? t('off') : t('changed')}</span>}
      </label>
      <select aria-label={t('Group for {prefix}', { prefix: label })} value={assignment ?? home.id} disabled={assignment === null}
        className="w-40 min-w-0 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200 disabled:opacity-40"
        onChange={e => assign(prefix, home.id, e.target.value)}>
        {BUILTIN_MODE_GROUPS.map(g => <option key={g.id} value={g.id}>{tText(g.shortName)}</option>)}
      </select>
    </div>;
  }

  const grid = 'grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3';
  const shown = GROUPS.map(group => ({
    group,
    prefixes: group.defaultPrefixes.filter(p => !wanted || [labelOf(p), group.name, tText(group.name)].some(text => text.toLowerCase().includes(wanted))),
  }));
  const onTop = shown.flatMap(({ group, prefixes }) => prefixes.filter(p => Object.hasOwn(saved, p)).map(p => row(p, group, true)));
  return <section className="shrink-0 space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-semibold text-zinc-100">{t('Built-in prefixes')}</h3>
      <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={t('Find a prefix or a mode')}
        className="w-56 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-zinc-100 focus:border-emerald-500 focus:outline-none"/>
      <button type="button" disabled={!Object.keys(overrides).length} onClick={() => onChange({})}
        className="rounded px-2 py-1 text-emerald-300 hover:bg-zinc-800 disabled:text-zinc-600">{t('Restore all built-in prefixes')}</button>
    </div>
    {onTop.length > 0 && <div>
      <h4 className="mb-1 text-amber-200">{t('Changed by you')}</h4>
      <div className={grid}>{onTop}</div>
    </div>}
    {shown.map(({ group, prefixes }) => {
      const rows = prefixes.filter(p => !Object.hasOwn(saved, p));
      return rows.length > 0 && <div key={group.id}>
        <h4 className="mb-1 text-zinc-400">{tText(group.name)}</h4>
        <div className={grid}>{rows.map(p => row(p, group))}</div>
      </div>;
    })}
    {!shown.some(({ prefixes }) => prefixes.length) && <p className="text-zinc-400">{t('No built-in prefix fits.')}</p>}
  </section>;
}
