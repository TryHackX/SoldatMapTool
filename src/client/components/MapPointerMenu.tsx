import { useEffect, useState } from 'react';
import { Copy, FilePenLine, FolderOpen, ListChecks, SquareSplitHorizontal, Trash2, Wrench } from 'lucide-react';
import type { MapCompactEntry } from '@shared/apiTypes';
import { MOST_SELECTED, type CopyOfMap } from '@shared/nearCopyTypes';
import { locale, t, tp } from '../i18n';
import { fetchMapDetails, openPathInExplorer, reasonOf } from '../utils/mapCache';
import { readCopies, withIdentical } from './CopiesOfMap';
import { MenuGroup, MenuItem, PointerMenu, SubMenu } from './Menu';

const ICON = 'h-3.5 w-3.5 shrink-0';

/** The copies are looked up when their list opens */
function CopyEntries({ mapId, onCompare }: { mapId: string; onCompare: (id: string) => void }) {
  const [copies, setCopies] = useState<CopyOfMap[]>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const request = new AbortController();
    Promise.all([readCopies(mapId, request.signal), fetchMapDetails(mapId)])
      .then(([found, { duplicateMapIds }]) => { if (!request.signal.aborted) setCopies(withIdentical(found.copies, duplicateMapIds ?? [])); })
      .catch((err) => { if (!request.signal.aborted) setProblem(reasonOf(err)); });
    return () => request.abort();
  }, [mapId]);
  if (!copies?.length) return (
    <p role="status" className="px-3 py-1.5 text-zinc-400">{problem || (copies ? t('No copies in the library.') : t('Looking for copies…'))}</p>
  );
  return copies.map(({ id, name, score }) => (
    <MenuItem key={id} icon={<SquareSplitHorizontal className={ICON + ' text-sky-300'} />} keys={Math.floor(score * 100).toLocaleString(locale) + '%'}
      title={t('Compare {name} with this map', { name })} onSelect={() => onCompare(id)}>
      <span className="font-mono break-all">{name}</span>
    </MenuItem>
  ));
}

/** What can be done with a map of the list, after a click with the right button. The same actions as the buttons of the details and of the selection. */
export function MapPointerMenu({ map, x, y, ticked, selectedCount, onTick, onRename, onDelete, onRepair, onCompareWith, onCompareSelected, onDeleteSelected, onClose }: {
  map: MapCompactEntry;
  x: number;
  y: number;
  ticked: boolean;
  /** How many maps are ticked in all */
  selectedCount: number;
  onTick: () => void;
  /** Only while managing map files is switched on in the settings, as all that deletes */
  onRename?: () => void;
  onDelete?: () => void;
  onRepair: () => void;
  onCompareWith: (id: string) => void;
  onCompareSelected: () => void;
  onDeleteSelected?: () => void;
  onClose: () => void;
}) {
  const showFolder = () => { fetchMapDetails(map.id).then(({ fullPath }) => openPathInExplorer(fullPath)).catch((err) => window.alert(t('Could not open the folder: {error}', { error: reasonOf(err) }))); };
  return (
    <PointerMenu x={x} y={y} name={map.baseName} onClose={onClose}>
      <MenuGroup title={map.baseName}>
        <MenuItem icon={<ListChecks className={ICON + ' text-violet-300'} />} onSelect={onTick}>{ticked ? t('Deselect') : t('Select')}</MenuItem>
        <SubMenu icon={<Copy className={ICON} />} label={t('Copies of this map')}><CopyEntries mapId={map.id} onCompare={onCompareWith} /></SubMenu>
        <MenuItem icon={<Wrench className={ICON + ' text-amber-400'} />} onSelect={onRepair}>{t('Repair and optimize')}</MenuItem>
        <MenuItem icon={<FolderOpen className={ICON} />} onSelect={showFolder}>{t('Show in folder')}</MenuItem>
        {onRename && <MenuItem icon={<FilePenLine className={ICON + ' text-cyan-300'} />} keys="F2" onSelect={onRename}>{t('Rename')}</MenuItem>}
        {onDelete && <MenuItem icon={<Trash2 className={ICON + ' text-red-400'} />} keys="Del" onSelect={onDelete}>{t('Delete')}</MenuItem>}
      </MenuGroup>
      {ticked && selectedCount > 1 && (
        <MenuGroup title={tp(selectedCount, '{n} selected map', '{n} selected maps', { n: selectedCount.toLocaleString(locale) })}>
          <MenuItem icon={<SquareSplitHorizontal className={ICON} />} disabled={selectedCount > MOST_SELECTED} onSelect={onCompareSelected}>{t('Compare')}</MenuItem>
          {onDeleteSelected && <MenuItem icon={<Trash2 className={ICON + ' text-red-400'} />} onSelect={onDeleteSelected}>{t('Delete')}</MenuItem>}
        </MenuGroup>
      )}
    </PointerMenu>
  );
}
