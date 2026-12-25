import type { ReactNode } from 'react';

/** A filter of the library that is on or off */
export function FilterCheck({ checked, onChange, title, icon, children }: { checked: boolean; onChange: (on: boolean) => void; title?: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <label title={title} className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer hover:text-zinc-100">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-0" />
      {icon}
      {children}
    </label>
  );
}
