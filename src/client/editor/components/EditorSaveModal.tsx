import React, { useEffect, useState } from 'react';
import {
  EditorSaveCheckResponse,
  EditorSaveDestination,
  EditorSaveResponse,
} from '@shared/apiTypes';
import { fileNameFrom, mapFileNameProblem, mapFileStem } from '@shared/mapFileName';
import { makeEditedMapName } from '@shared/pmsParser';
import { AlertTriangle, Boxes, CheckCircle2, FolderOpen, Save, ShieldCheck, X } from 'lucide-react';
import { t } from '../../i18n';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { openPathInExplorer } from '../../utils/mapCache';
import { carriedText } from '../../utils/carriedRecords';
import { EditorDocumentSnapshot, hasTunnelDraft } from '../EditorDocument';

interface EditorSaveModalProps {
  open: boolean;
  leaveAfterSave: boolean;
  onClose: (saved: boolean) => void;
  snapshot: EditorDocumentSnapshot;
  onSave: (opts: {
    baseName: string;
    destination: EditorSaveDestination;
    customOutputFolder?: string;
    confirmOverwrite?: boolean;
  }) => Promise<EditorSaveResponse>;
}

/** What the server resolves a save target from: a check or an overwrite approval holds only for these exact inputs. */
export function saveTargetKey(baseName: string, destination: EditorSaveDestination, customFolder: string): string {
  return JSON.stringify([baseName.trim(), destination, destination === 'custom' ? customFolder.trim() : '']);
}

/**
 * The existence check and the overwrite tick both belong to one target. After the name or folder changes, the old
 * check is not shown and the old tick authorizes nothing: the server then refuses an existing file (409) instead.
 */
export function overwriteDecision(
  check: { key: string; data: EditorSaveCheckResponse } | null,
  approvedKey: string | null,
  key: string
): { current: EditorSaveCheckResponse | null; needsConfirm: boolean; confirmOverwrite: boolean } {
  const current = check?.key === key ? check.data : null;
  const needsConfirm = Boolean(current?.exists);
  return { current, needsConfirm, confirmOverwrite: needsConfirm && approvedKey === key };
}

function whatIsThere(check: EditorSaveCheckResponse): string {
  if (check.isOwnSave) return t('You saved this file from this editor before. Saving replaces it.');
  if (check.isSameAsSource) return t('This is the map you opened. Saving replaces it.');
  return check.existingMapTitle
    ? t('A map with this name is already there. Its title: {title}', { title: check.existingMapTitle })
    : t('A map with this name is already there.');
}

export const EditorSaveModal: React.FC<EditorSaveModalProps> = ({
  open,
  leaveAfterSave,
  onClose,
  snapshot,
  onSave,
}) => {
  const [baseName, setBaseName] = useState(snapshot.currentBaseName);
  const [destination, setDestination] = useState<EditorSaveDestination>('soldat_maps');
  const [customFolder, setCustomFolder] = useState('');
  const [check, setCheck] = useState<{ key: string; data: EditorSaveCheckResponse } | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [failedSaves, setFailedSaves] = useState(0);
  const [approvedKey, setApprovedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedResult, setSavedResult] = useState<EditorSaveResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setBaseName(snapshot.currentBaseName);
    setCheck(null);
    setApprovedKey(null);
    setSaveError(null);
    setSavedResult(null);
    // Only when the dialog opens: saving renames the document, and that must not wipe the result panel
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => onClose(savedResult !== null);
  const backdropProps = useModalDismiss(open, close, saving);
  const stem = mapFileStem(baseName);
  const { openedMapId, draftId } = snapshot;

  // Live check whether target file exists so overwrite is ALWAYS explicit and backed up. A save that failed asks
  // again: another program may have put a file there meanwhile.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const key = saveTargetKey(baseName, destination, customFolder);
    setCheckError(null);
    const timer = window.setTimeout(async () => {
      if (mapFileNameProblem(stem, true) || (destination === 'custom' && !customFolder.trim())) {
        setCheck(null);
        return;
      }
      try {
        const res = await fetch('/api/editor/save-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseName: baseName.trim(),
            destination,
            customOutputFolder: customFolder.trim() || undefined,
            sourceMapId: openedMapId,
            documentId: draftId,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (!cancelled) setCheck({ key, data: data as EditorSaveCheckResponse });
      } catch (err) {
        if (!cancelled) setCheckError(err instanceof Error ? err.message : String(err));
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, baseName, stem, destination, customFolder, openedMapId, draftId, failedSaves]);

  if (!open) return null;

  const targetKey = saveTargetKey(baseName, destination, customFolder);
  const { current: checkResult, needsConfirm: needsOverwriteConfirm, confirmOverwrite } =
    overwriteDecision(check, approvedKey, targetKey);
  const nameProblem = mapFileNameProblem(stem, checkResult ? checkResult.exists : true);
  const editedName = snapshot.sourceBaseName && makeEditedMapName(snapshot.sourceBaseName, 24);
  const suggestions = [
    ...(editedName ? [[editedName, t('Use the name {name}', { name: editedName })]] : []),
    ...(snapshot.sourceBaseName ? [[snapshot.sourceBaseName, t('Original ({name})', { name: snapshot.sourceBaseName })]] : []),
  ].filter(([name]) => name !== stem);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savedResult) return close();
    if (saving || nameProblem || (needsOverwriteConfirm && !confirmOverwrite)) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await onSave({
        baseName: baseName.trim(),
        destination,
        customOutputFolder: destination === 'custom' ? customFolder.trim() : undefined,
        confirmOverwrite,
      });
      setSavedResult(res);
      // A rating that could not follow the map is told first; closing the window then leaves as well
      if (leaveAfterSave && !res.records?.error) onClose(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      setFailedSaves((count) => count + 1);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      {...backdropProps}
      aria-label={t('Save map (.pms)')}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Save className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-zinc-100">{t('Save map (.pms)')}</h2>
          </div>
          <button
            type="button"
            onClick={close}
            disabled={saving}
            aria-label={t('Close')}
            className="text-zinc-400 hover:text-zinc-100 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {hasTunnelDraft(snapshot.map) && !savedResult && (
            <p className="flex items-start gap-2 bg-amber-500/15 border border-amber-500/40 rounded-lg p-3 text-amber-100">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              {t('The drawn tunnel is not part of the map yet. Insert it first.')}
            </p>
          )}
          {!!snapshot.map.editorGroups?.length && (
            <p className="flex items-start gap-2 bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 text-zinc-300">
              <Boxes className="w-4 h-4 text-amber-300 shrink-0" />
              {t('The groups stay in the project: a .pms has no place for them. All their objects are in the map, also those of hidden groups.')}
            </p>
          )}
          {/* File Name + Safe _e Suggestion */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="editor-save-name" className="font-semibold text-zinc-300">
                {t('Name of the map (without .pms)')}
              </label>
              <div className="flex items-center gap-1.5 text-[11px]">
                {suggestions.map(([name, label], i) => (
                  <React.Fragment key={name}>
                    {i > 0 && <span className="text-zinc-600">•</span>}
                    <button
                      type="button"
                      onClick={() => setBaseName(name)}
                      className={`${name === editedName ? 'text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'} hover:underline cursor-pointer`}
                    >
                      {label}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            </div>
            <input
              type="text"
              value={baseName}
              onChange={(e) => setBaseName(e.target.value)}
              id="editor-save-name"
              spellCheck={false}
              aria-invalid={!!nameProblem}
              required
              autoFocus
              className="w-full bg-zinc-950 border border-zinc-700 rounded-md px-3 py-2 font-mono text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
            />
            {nameProblem && baseName && !savedResult && <p role="alert" className="text-amber-300">{t(nameProblem[0], nameProblem[1])}</p>}
            {stem.length > 16 && !savedResult && <p className="text-zinc-500">
              {t('Older server tools show only 16 characters of the map name.')}
              {' '}<button type="button" className="underline" onClick={() => {
                const ascii = fileNameFrom(stem);
                setBaseName(snapshot.sourceBaseName ? makeEditedMapName(ascii, 16) : ascii.slice(0, 16).replace(/_+$/, ''));
              }}>{t('Suggest a short filename')}</button>
            </p>}
          </div>

          {/* Destination Selector */}
          <div className="space-y-1.5">
            <span className="block font-semibold text-zinc-300">{t('Destination folder')}</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['soldat_maps', t('Soldat maps/'), t('In the game and on the map list at once')],
                  ['exports_editor', t('exports/edited_maps/'), t('Exports folder of the program')],
                  ['custom', t('Custom folder'), t('Any folder on the disk')],
                ] as const
              ).map(([id, title, desc]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={destination === id}
                  onClick={() => setDestination(id)}
                  className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                    destination === id
                      ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-100'
                      : 'bg-zinc-950/70 border-zinc-800 hover:border-zinc-700 text-zinc-300'
                  }`}
                >
                  <div className="font-semibold">{title}</div>
                  <div className="text-[10px] text-zinc-400 mt-0.5">{desc}</div>
                </button>
              ))}
            </div>
          </div>

          {destination === 'custom' && (
            <label className="space-y-1 block">
              <span className="font-semibold text-zinc-300">{t('Path of your own folder')}</span>
              <input
                type="text"
                value={customFolder}
                onChange={(e) => setCustomFolder(e.target.value)}
                placeholder="C:\SoldatMaps\MyMaps"
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-md px-2.5 py-1.5 font-mono text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </label>
          )}

          {/* Target Path Preview & Safety Guarantees */}
          {checkResult && (
            <div className="bg-zinc-950/80 border border-zinc-800 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">{t('Target file:')}</span>
                <span className="font-mono text-[11px] text-zinc-200 truncate" title={checkResult.outputPath}>
                  {checkResult.outputPath}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-300/90">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {t(
                    'The limits of the game are checked before the map is written.'
                  )}
                </span>
              </div>
            </div>
          )}

          {/* Explicit Overwrite Confirmation + Automatic Backup Guarantee */}
          {needsOverwriteConfirm && !savedResult && (
            <div className="bg-amber-500/15 border border-amber-500/40 rounded-lg p-3 space-y-2 text-amber-100">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    {checkResult && whatIsThere(checkResult)}
                  </div>
                  <div className="text-[11px] text-amber-200/90">
                    {t('A copy of the file as it is now goes to data/backups first.')}
                  </div>
                </div>
              </div>
              <label className="flex items-center gap-2 pt-1 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmOverwrite}
                  onChange={(e) => setApprovedKey(e.target.checked ? targetKey : null)}
                  className="rounded border-amber-500/60 bg-zinc-950"
                />
                <span>{t('Replace {name}.pms (with a backup)', { name: checkResult?.baseName ?? '' })}</span>
              </label>
            </div>
          )}

          {(saveError ?? checkError) && !savedResult && (
            <div role="alert" className="bg-red-500/15 border border-red-500/40 rounded-lg p-3 text-red-200">
              {saveError ?? checkError}
            </div>
          )}

          {savedResult && (
            <div className="bg-emerald-500/15 border border-emerald-500/40 rounded-lg p-3 space-y-1.5 text-emerald-100">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  {t('Saved {name}.pms', { name: savedResult.baseName })}
                </span>
                <button
                  type="button"
                  onClick={() => openPathInExplorer(savedResult.outputPath)}
                  className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  <FolderOpen className="w-3 h-3" />
                  {t('Show in folder')}
                </button>
              </div>
              {savedResult.records && (
                <div className={savedResult.records.error ? 'text-amber-200' : undefined}>{carriedText(savedResult.records)}</div>
              )}
              {savedResult.correctionsFull && (
                <div className="text-amber-200">{t('Map saved. The Map AI cannot learn from your changes to its scenery: the place for such corrections is full.')}</div>
              )}
              {savedResult.backupDir && (
                <div className="text-[11px] text-emerald-200/80 font-mono truncate">
                  {t('Backup saved in: {dir}', { dir: savedResult.backupDir })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3 bg-zinc-950/70 border-t border-zinc-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={close}
            disabled={saving}
            className="px-3 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer disabled:opacity-40"
          >
            {savedResult ? t('Close') : t('Cancel')}
          </button>
          {!savedResult && (
            <button
              type="submit"
              disabled={saving || !!nameProblem || (needsOverwriteConfirm && !confirmOverwrite)}
              className="px-4 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-bold text-white cursor-pointer"
            >
              {saving ? t('Saving...') : needsOverwriteConfirm ? t('Make a backup and replace the .pms') : leaveAfterSave ? t('Save and leave') : t('Save .pms')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
