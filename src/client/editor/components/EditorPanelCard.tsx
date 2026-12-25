import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

const FOLDS_KEY = 'soldat-map-studio.editor.folds.v1';

function rememberedFolds(): Record<string, boolean> {
  try {
    const saved = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}');
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

export const PanelCard: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="bg-zinc-950/75 border border-zinc-800/90 rounded-lg p-2.5 space-y-2.5">
    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">{title}</div>
    {children}
  </div>
);

/** A part that opens with a click and stays as it was left. As a card it stands alone, otherwise inside another card.
 * `needed` shows it as long as something in it waits for an answer. */
export const FoldSection: React.FC<{ title: string; icon?: React.ReactNode; card?: boolean; needed?: boolean; children: React.ReactNode }> = ({ title, icon, card, needed, children }) => {
  const [open, setOpen] = useState(() => rememberedFolds()[title] === true);
  const shown = open || needed === true;
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(FOLDS_KEY, JSON.stringify({ ...rememberedFolds(), [title]: !open }));
    } catch {
      // Without storage the part is closed again next time
    }
  };
  return (
    <div className={card ? 'bg-zinc-950/75 border border-zinc-800/90 rounded-lg p-2.5 space-y-2.5' : 'pt-2 border-t border-zinc-800/80 space-y-1.5'}>
      <button type="button" onClick={toggle} aria-expanded={shown}
        className={`w-full flex items-center gap-1.5 text-zinc-300 hover:text-zinc-100 cursor-pointer ${card ? 'text-[10px] font-semibold uppercase tracking-wider' : 'text-[11px] font-medium'}`}>
        {shown ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        {icon}
        <span>{title}</span>
      </button>
      {shown && children}
    </div>
  );
};
