import React, { useEffect, useState } from 'react';
import { AlertTriangle, FilePlus2, FolderOpen, Save, Sparkles, Undo2, X } from 'lucide-react';
import type { EditorDraftSummary, EditorVersionList, MapCompactEntry } from '@shared/apiTypes';
import { createEmptyMap } from '@shared/emptyMap';
import { serializePms, soldatCrc32, type PmsMapData } from '@shared/pmsParser';
import { uint8ToBase64 } from '../../utils/binary';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { t } from '../../i18n';
import { defaultMapAiFileName } from '@shared/mapgen/api';
import { cleanBaseName, markMapAiOpened } from '../mapAiClient';
import { mapAiSession } from '../mapAiSession';
import { MenuButton, MenuItem } from '../../components/Menu';
import { jobRequest } from '../../utils/jobRequest';
import { reasonOf } from '../../utils/mapCache';
import { momentOf } from './EarlierSaves';
import { MapAiPanel, type MapAiChoice } from './MapAiPanel';

interface EditorNewMapModalProps {
  open: boolean;
  onClose: () => void;
  availableTextures: string[];
  referenceMap?: MapCompactEntry | null;
  hasUnsavedChanges?: boolean; // the map open in the editor has edits that creating a new one would discard
  onSaveFirst?: () => void; // saves that map; this window stays open meanwhile
  onOpenDraft?: (draft: EditorDraftSummary) => Promise<void>; // a map that was discarded in the last week
  onOpenProject?: () => void; // a project file from the disk instead of a new map
  onCreateMap: (opts: { map: PmsMapData; initialBaseName: string; mapAiMode?: MapAiChoice['mode']; drawing?: string }) => void;
}

const INPUT = 'w-full bg-zinc-950 border border-zinc-700 rounded-md px-2.5 py-1.5 text-zinc-100 focus:border-emerald-500 focus:outline-none';

/** The map the dialog hands to the editor: the header text set and the checksum the game compares. */
export function finishedMap(map: PmsMapData, title: string): PmsMapData {
  const created = { ...map, mapName: title.slice(0, 38) };
  created.crc32 = soldatCrc32(serializePms(created));
  return created;
}

export const EditorNewMapModal: React.FC<EditorNewMapModalProps> = ({
  open,
  onClose,
  availableTextures,
  referenceMap,
  hasUnsavedChanges = false,
  onSaveFirst,
  onOpenDraft,
  onOpenProject,
  onCreateMap,
}) => {
  const backdropProps = useModalDismiss(open, onClose);
  // "Draw on the plan of this map" is about the AI map, also where the Map AI has to be trained first
  const [chosenTab, setTab] = useState<'ai' | 'blank' | undefined>(mapAiSession.controls.basis === 'map' ? 'ai' : undefined);
  const [trained, setTrained] = useState(true);
  const [choice, setChoice] = useState<MapAiChoice | null>(null);
  const [aiName, setAiName] = useState('');
  const [aiNameTyped, setAiNameTyped] = useState(false);
  const [aiTitle, setAiTitle] = useState('Soldat Map Studio AI');
  const [blankName, setBlankName] = useState('dm_newmap');
  const [blankTitle, setBlankTitle] = useState('Soldat Map Studio Map');
  const [texture, setTexture] = useState('default.bmp');
  const [discarded, setDiscarded] = useState<EditorDraftSummary[]>([]);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    // Without the list there is nothing to offer
    if (open && onOpenDraft) jobRequest<EditorVersionList>('/api/editor/versions').then((list) => setDiscarded(list.discarded ?? [])).catch(() => {});
  }, [open]);
  const autoName = choice ? defaultMapAiFileName(choice.mode, choice.seed) : '';
  useEffect(() => {
    if (!aiNameTyped) setAiName(autoName);
  }, [autoName, aiNameTyped]);
  if (!open) return null;

  // Without a trained model the window opens on the map that can be made
  const tab = chosenTab ?? (trained ? 'ai' : 'blank');
  const ai = tab === 'ai';
  const createDisabled = ai && (!choice?.map || choice.busy);
  const baseName = ai ? aiName : blankName;
  const title = ai ? aiTitle : blankTitle;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (createDisabled) return;
    const header = title.trim() || cleanBaseName(baseName, 'dm_newmap');
    if (ai) {
      const created = finishedMap(choice!.map!, header);
      // Remember what the Map AI drew. If the map is later saved with the same terrain and other
      // scenery, the server keeps the pair for a later training. A failed request only loses that pair.
      if (created.props.length) void fetch('/api/editor/scenery-corrections/draft', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pmsBase64: uint8ToBase64(serializePms(created)) }) })
        .catch(() => undefined);
      const { mode, drawing } = choice!;
      if (drawing) markMapAiOpened(drawing);
      onCreateMap({ map: created, initialBaseName: cleanBaseName(baseName, autoName), mapAiMode: mode, drawing });
    } else {
      onCreateMap({ map: createEmptyMap({ title: header, texture: texture.trim() || 'default.bmp' }),
        initialBaseName: cleanBaseName(baseName, 'dm_newmap') });
    }
    onClose();
  };

  return (
    <div
      {...backdropProps} aria-label={t('Create New Soldat Map')}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleSubmit}
        // The browser would also check the hidden fields of the other tab (a width typed for the AI
        // map must not block a blank map). Everything that is sent is checked in code instead.
        noValidate
        // With unsaved edits, creating discards them and their recovery draft: Enter in a field must not do that,
        // only a click on "Discard changes and create"
        onKeyDown={(e) => {
          if (hasUnsavedChanges && e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
        className={'flex w-full flex-col overflow-hidden bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl ' +
          (ai ? 'max-w-[1200px] max-h-[95vh]' : 'max-w-2xl max-h-[92vh]')}
      >
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FilePlus2 className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-zinc-100">{t('Create New Soldat Map')}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label={t('Close')} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('Kind of map')}>
            {([['ai', 'AI map'], ['blank', 'Blank map']] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
                className={'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 ' +
                  (tab === id ? 'bg-cyan-500/15 font-semibold text-cyan-200' : 'text-zinc-300 hover:bg-zinc-800')}>
                {id === 'ai' && <Sparkles size={13} />}{t(label)}
              </button>
            ))}
            {onOpenDraft && discarded.length > 0 && <MenuButton title={t('Maps you discarded in the last week')}
              className="ml-auto flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800" button={<><Undo2 size={13} />{t('Discarded maps')}</>}>
              {discarded.map((draft) => <MenuItem key={draft.draftId} onSelect={() => { setProblem(''); onOpenDraft(draft).then(onClose, (err) => setProblem(reasonOf(err))); }}>
                {draft.baseName} · {t('discarded on {time}', { time: momentOf(draft.discardedAt!) })}</MenuItem>)}
            </MenuButton>}
            {onOpenProject && <button type="button" onClick={() => { onClose(); onOpenProject(); }} title={t('Goes on with a map you saved as a project file (.smaproj)')}
              className={'flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800' + (discarded.length ? '' : ' ml-auto')}>
              <FolderOpen size={13} />{t('Open project file')}
            </button>}
          </div>

          {problem && <p role="alert" className="text-red-200">{problem}</p>}

          {/* Kept mounted on the Blank tab, so a drawing in progress goes on */}
          <div hidden={!ai}>
            <MapAiPanel referenceMap={referenceMap} onChoice={setChoice} onTrained={setTrained} />
          </div>
          {!ai && <p className="text-zinc-400 leading-relaxed">{t('An empty map with the texture you choose. Everything else is drawn in the editor.')}</p>}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 block">
              <span className="font-semibold text-zinc-300">{t('File name (without .pms)')}</span>
              <input
                type="text"
                value={baseName}
                maxLength={32}
                onChange={(e) => {
                  if (ai) {
                    setAiName(e.target.value);
                    // An emptied field goes back to the suggested name
                    setAiNameTyped(e.target.value !== '');
                  } else setBlankName(e.target.value);
                }}
                className={INPUT + ' font-mono'}
              />
            </label>
            {ai ? (
              <label className="space-y-1 block">
                <span className="font-semibold text-zinc-300">{t('Map description in PMS header (<= 38 chars)')}</span>
                <input type="text" value={aiTitle} maxLength={38} onChange={(e) => setAiTitle(e.target.value)} className={INPUT} />
              </label>
            ) : (
              <label className="space-y-1 block">
                <span className="font-semibold text-zinc-300">{t('Main texture (<= 24 chars)')}</span>
                <input type="text" list="sms-newmap-textures" value={texture} maxLength={24}
                  onChange={(e) => setTexture(e.target.value)} className={INPUT + ' font-mono'} />
                <datalist id="sms-newmap-textures">
                  {availableTextures.map((tex) => <option key={tex} value={tex} />)}
                </datalist>
              </label>
            )}
          </div>
          {!ai && (
            <label className="space-y-1 block">
              <span className="font-semibold text-zinc-300">{t('Map description in PMS header (<= 38 chars)')}</span>
              <input type="text" value={blankTitle} maxLength={38} onChange={(e) => setBlankTitle(e.target.value)} className={INPUT} />
            </label>
          )}
        </div>

        {hasUnsavedChanges && (
          <div role="alert" className="mx-5 mb-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-100 text-[11px] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{t('The map open in the editor has unsaved changes. Creating a new map discards them.')}</span>
            {onSaveFirst && (
              <button type="button" onClick={onSaveFirst}
                className="ml-auto flex shrink-0 items-center gap-1.5 rounded-md border border-amber-500/40 px-2.5 py-1 text-xs font-semibold hover:bg-amber-500/15">
                <Save size={13} />{t('Save first')}
              </button>
            )}
          </div>
        )}

        <div className="px-5 py-3 bg-zinc-950/70 border-t border-zinc-800 flex items-center justify-end gap-2">
          {ai && !choice?.map && <span className="mr-auto text-[11px] text-zinc-500">{t('Generate a map and choose it to create it.')}</span>}
          <button type="button" onClick={onClose}
            className="px-3 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer">
            {t('Cancel')}
          </button>
          <button
            type="submit" disabled={createDisabled}
            className={`px-4 py-1.5 rounded-md text-xs font-bold text-white cursor-pointer disabled:cursor-default disabled:opacity-55 ${
              hasUnsavedChanges ? 'bg-red-600 hover:bg-red-500' : 'bg-emerald-600 hover:bg-emerald-500'
            }`}
          >
            {hasUnsavedChanges ? t('Discard changes and create') : t('Create & Open in Editor')}
          </button>
        </div>
      </form>
    </div>
  );
};
