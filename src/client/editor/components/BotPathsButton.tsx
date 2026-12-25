import { Loader2, Route } from 'lucide-react';
import { t, tp } from '../../i18n';
import type { BotPathsJob } from '../useBotPaths';

const button = 'flex items-center justify-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100 hover:bg-zinc-800 disabled:opacity-60 cursor-pointer disabled:cursor-default';

/** Lays paths for bots on the whole map. Where points are already there it asks before it replaces them. */
export function BotPathsButton({ paths, points }: { paths: BotPathsJob; points: number }) {
  if (paths.asking) {
    return <div role="alert" className="space-y-1.5 rounded border border-amber-500/35 bg-amber-500/10 p-2 text-[11px] text-amber-100">
      <p>{tp(points, 'The map has {n} bot point. Replace it with new paths?', 'The map has {n} bot points. Replace them with new paths?')}</p>
      <div className="flex gap-1.5">
        <button type="button" className={button} onClick={() => paths.lay(true)}>{t('Replace')}</button>
        <button type="button" className={button} onClick={paths.stop}>{t('Cancel')}</button>
      </div>
    </div>;
  }
  return <div className="space-y-1">
    {paths.laying
      ? <div className="flex items-center gap-2 text-zinc-300"><Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin text-cyan-300"/><span role="status" className="flex-1">{t('Laying paths for bots…')}</span>
        <button type="button" className={button} onClick={paths.stop}>{t('Cancel')}</button></div>
      : <button type="button" className={button + ' w-full'} onClick={() => paths.lay()}><Route className="h-3.5 w-3.5"/>{t('Lay paths for bots')}</button>}
    <p className="text-[11px] leading-snug text-zinc-500">{t('From flag to flag and back, over ways a soldier can run, jump and fly. A rough start that you improve by hand.')}</p>
  </div>;
}
