import { t } from '../i18n';

/** Asked before a window closes, or the page loads again, with changes nobody saved. */
export function UnsavedQuestion({ discard = t('Close without saving'), onDiscard, onKeep }: { discard?: string; onDiscard: () => void; onKeep: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-200">
      <span>{t('Your changes are not saved.')}</span>
      <button type="button" onClick={onDiscard} className="px-2 py-1 rounded bg-amber-700 hover:bg-amber-600 text-white font-semibold cursor-pointer">
        {discard}
      </button>
      <button type="button" autoFocus onClick={onKeep} className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
        {t('Go back')}
      </button>
    </div>
  );
}
