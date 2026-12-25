import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';

/** `ref` of a box that appears at the end of a long window: it must not come up below the visible part. */
export const intoView = (box: HTMLElement | null) => { box?.scrollIntoView?.({ block: 'nearest' }); };

/** The result of a finished run: green only when something was done and nothing failed or was left undone. */
export function ResultBox({ done, failed, stopped = false, title, children }: {
  done: number; failed: number; stopped?: boolean; title: ReactNode; children?: ReactNode;
}) {
  const [tone, box, text] =
    failed > 0 && !done ? ['failed', 'bg-red-950/70 border-red-700', 'text-red-200'] :
    failed > 0 || stopped || !done ? ['partly', 'bg-amber-950/50 border-amber-500/40', 'text-amber-200'] :
    ['done', 'bg-emerald-950/60 border-emerald-500/40', 'text-emerald-200'];
  const Icon = tone === 'done' ? CheckCircle2 : AlertTriangle;
  return (
    <div ref={intoView} role="status" className={'rounded-lg border p-3 space-y-1.5 ' + box}>
      <div className={'flex items-center gap-2 font-semibold ' + text}><Icon className="w-5 h-5 shrink-0" /><span className="min-w-0">{title}</span></div>
      {children}
    </div>
  );
}
