import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { OwnWorkNotice as Notice } from '@shared/apiTypes';
import { t } from '../i18n';
import { jobRequest } from '../utils/jobRequest';

/** Said above the library as soon as the program opens: a file of the owner that was damaged, or copies of his work that fail. */
export function OwnWorkNotice({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [notice, setNotice] = useState<Notice>();
  useEffect(() => { jobRequest<Notice>('/api/own-work/notice').then(setNotice, () => { /* The library says when the server does not answer. */ }); }, []);
  if (!notice || (!notice.copy && !notice.broken.length)) return null;
  return (
    <div role="alert" className="bg-amber-950/90 border-b border-amber-700/60 px-4 py-2 text-xs text-amber-100 flex items-center justify-between gap-3">
      <div className="space-y-1 break-words min-w-0">
        {notice.broken.map(({ file, keptAs }) => <p key={keptAs}>
          {t('{file} was damaged, so the program goes on without it. The damaged file is kept as {path}. In Settings you can put a copy of your work back.', { file, path: keptAs })}</p>)}
        {notice.copy && <p>{notice.copy.place === 'here'
          ? t('Your ratings and settings are not being copied: {reason}', { reason: notice.copy.message })
          : t('For more than three days there is no second copy of your ratings and settings: {reason}', { reason: notice.copy.message })}</p>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button type="button" onClick={onOpenSettings} className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer">{t('Open Settings')}</button>
        <button type="button" onClick={() => setNotice(undefined)} aria-label={t('Close')} title={t('Close')} className="text-amber-200 hover:text-white cursor-pointer"><X className="w-4 h-4" /></button>
      </div>
    </div>
  );
}
