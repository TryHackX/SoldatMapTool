import React from 'react';
import { Eye, EyeOff, Group, Lock, LogIn, LogOut, Ungroup, Unlock } from 'lucide-react';
import { GROUP_NAME_LENGTH, groupById, groupFormedBy, type ObjectGroup } from '@shared/objectGroups';
import { t } from '../../i18n';
import { countSelectedObjects, type EditorDocumentSnapshot } from '../EditorDocument';
import type { EditorGroups } from '../useGroups';
import { CommitTextInput } from './EditorFields';
import { PanelCard } from './EditorPanelCard';

/** The eye and the lock of a group, as the layers have them */
export const GroupSwitches: React.FC<{ group: ObjectGroup; onClose: EditorGroups['close'] }> = ({ group: { id, name, hidden, locked }, onClose }) => {
  const eye = hidden ? t('Show the group') : t('Hide the group. Only here: the game still shows it.');
  const lock = locked ? t('Unlock the group') : t('Lock the group: nothing in it can be selected or changed on the map');
  return <>
    <button type="button" onClick={() => onClose(id, { hidden: !hidden })} aria-pressed={!hidden} aria-label={`${name}: ${eye}`} title={eye}
      className={`p-1 rounded shrink-0 cursor-pointer ${hidden ? 'text-zinc-600 hover:text-zinc-300' : 'text-emerald-400 hover:bg-zinc-800'}`}>
      {hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
    </button>
    <button type="button" onClick={() => onClose(id, { locked: !locked })} aria-pressed={!!locked} aria-label={`${name}: ${lock}`} title={lock}
      className={`p-1 rounded shrink-0 cursor-pointer ${locked ? 'text-amber-400 bg-amber-500/15' : 'text-zinc-600 hover:text-zinc-300'}`}>
      {locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
    </button>
  </>;
};

const button = 'flex-1 py-1 px-2 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center justify-center gap-1.5 cursor-pointer';

/** In the Inspector: the group that is selected or open, or the offer to make one of what is selected */
export const GroupCard: React.FC<{ snapshot: EditorDocumentSnapshot; groups: EditorGroups }> = ({ snapshot, groups }) => {
  const { map, selection, openGroup } = snapshot;
  const open = groupById(map, openGroup), group = open ?? groupFormedBy(map, selection);
  if (!group) {
    return countSelectedObjects(selection) < 2 ? null : (
      <button type="button" onClick={groups.join} title={t('Then one click takes all of them, and they can be hidden and locked together')} className={button + ' w-full py-1.5 text-xs'}>
        <Group className="w-3.5 h-3.5 text-amber-300" />{t('Make a group')} <span className="text-zinc-500 font-mono text-[10px]">Ctrl+G</span>
      </button>
    );
  }
  return (
    <PanelCard title={open ? t('Inside the group') : t('Group')}>
      <div className="flex items-center gap-1">
        <CommitTextInput key={group.id} value={group.name} maxLength={GROUP_NAME_LENGTH} aria-label={t('Name of the group')} onChange={(e) => groups.rename(group.id, e.target.value)}
          className="w-full min-w-0 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-zinc-100 focus:border-cyan-500 focus:outline-none" />
        <GroupSwitches group={group} onClose={groups.close} />
      </div>
      {open && <p className="text-[11px] text-amber-200/90 leading-snug">{t('A click takes one object of the group, and what you add belongs to it.')}</p>}
      <div className="flex gap-1.5 text-xs">
        {open
          ? <button type="button" onClick={groups.leave} title={`${t('Leave the group')} (Esc)`} className={button}><LogOut className="w-3.5 h-3.5" />{t('Leave the group')}</button>
          : <button type="button" onClick={() => groups.enter(group.id)} title={t('A double click on the map does the same')} className={button}><LogIn className="w-3.5 h-3.5" />{t('Go inside')}</button>}
        {!open && <button type="button" onClick={groups.takeApart} title={`${t('The objects stay on the map, each for itself')} (Ctrl+Shift+G)`} className={button}><Ungroup className="w-3.5 h-3.5" />{t('Take apart')}</button>}
      </div>
    </PanelCard>
  );
};
