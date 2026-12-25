import { useEffect, useState } from 'react';
import { FolderSync } from 'lucide-react';
import { t } from '../i18n';
import { jobRequest } from '../utils/jobRequest';
import { reasonOf } from '../utils/mapCache';

/** Settings: whether new files in the map folders show up by themselves. Works at once. */
export function WatchFolders() {
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    jobRequest<{ on: boolean }>('/api/watch-folders').then((now) => setOn(now.on)).catch((err) => setError(reasonOf(err)));
  }, []);
  const change = async (next: boolean) => {
    setBusy(true);
    setError('');
    try {
      setOn((await jobRequest<{ on: boolean }>('/api/watch-folders', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: next }) })).on);
    } catch (err) {
      setError(reasonOf(err));
    } finally {
      setBusy(false);
    }
  };
  return <div className="pt-3 border-t border-zinc-800">
    <div className="flex items-center gap-1.5 font-semibold text-zinc-200 mb-1.5"><FolderSync className="w-4 h-4 text-emerald-400"/>{t('New files')}</div>
    <label className="flex items-start gap-2 text-zinc-300 cursor-pointer">
      <input type="checkbox" checked={!!on} disabled={on === undefined || busy} onChange={(e) => void change(e.target.checked)} className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-emerald-500"/>
      <span>
        <span className="font-medium text-zinc-200">{t('Notice new maps and sceneries by itself')}</span>
        <span className="block text-[11px] text-zinc-400">{t('What you copy into the game folder or into your map folders shows up within half a minute. When this is off, press Refresh at the top.')}</span>
      </span>
    </label>
    {error && <p className="mt-1 text-red-300" role="alert">{error}</p>}
  </div>;
}
