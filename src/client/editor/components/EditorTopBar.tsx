import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Command,
  FilePlus2,
  FolderOpen,
  FolderDown,
  FlipHorizontal2,
  Loader2,
  PanelsLeftRight,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react';
import { MenuButton, MenuItem } from '../../components/Menu';
import { locale, t, tp } from '../../i18n';
import { useModalDismiss } from '../../utils/useModalDismiss';
import { EditorDocumentSnapshot, isEditableProject } from '../EditorDocument';
import { canWriteProjects } from '../projectFile';

interface EditorTopBarProps {
  snapshot: EditorDocumentSnapshot;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  validationErrors: number;
  validationWarnings: number;
  validationPending: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onOpenNewMap: () => void;
  onOpenProject: () => void;
  onSaveProject: (asNew?: boolean) => void;
  hasProjectFile: boolean; // written once in this session: Save project writes there again without the window
  onOpenSave: () => void;
  onOpenSymmetry: () => void;
  /** What is edited on one half is done on the other too */
  bothHalvesOn?: boolean;
  onOpenValidation: () => void;
  onOpenCommandPalette: () => void;
  onExitEditor: (force: boolean) => void;
  onSaveAndLeave: () => void;
  panelsHidden: boolean;
  onTogglePanels: () => void;
  hasSaveTarget: boolean; // saved once in this session: Save writes there again without the dialog
  onQuickSave: () => void;
  lastAutosaveAt: number | null;
  autosaveFailed: boolean;
}

export const EditorTopBar: React.FC<EditorTopBarProps> = ({
  snapshot,
  isDirty,
  canUndo,
  canRedo,
  validationErrors,
  validationWarnings,
  validationPending,
  onUndo,
  onRedo,
  onOpenNewMap,
  onOpenProject,
  onSaveProject,
  hasProjectFile,
  onOpenSave,
  onOpenSymmetry,
  bothHalvesOn,
  onOpenValidation,
  onOpenCommandPalette,
  onExitEditor,
  onSaveAndLeave,
  panelsHidden,
  onTogglePanels,
  hasSaveTarget,
  onQuickSave,
  lastAutosaveAt,
  autosaveFailed,
}) => {
  const editableProject = isEditableProject(snapshot);
  const projectHint = t('save_the_map_with_its_groups_tunnel_path');
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const discardBackdrop = useModalDismiss(confirmDiscardOpen, () => setConfirmDiscardOpen(false));

  const handleBackClick = () => {
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onExitEditor(true);
    }
  };

  return (
    <>
      <div className="min-h-11 shrink-0 bg-zinc-900/95 border-b border-zinc-800 px-3 py-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 select-none">
        {/* Left: Back to Browser & Active Map Identity */}
        <div className="flex flex-1 items-center gap-2.5 min-w-72 overflow-hidden">
          <button
            type="button"
            onClick={handleBackClick}
            title={t('leave_the_editor_and_go_back_to_the_map')}
            className="px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-zinc-400" />
            <span>{t('leave')}</span>
          </button>

          <div className="h-4 w-px bg-zinc-800 shrink-0" />

          <div className="flex items-center gap-2 min-w-0">
            <span className="hidden 2xl:inline text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 shrink-0">
              {t('map_editor')}
            </span>
            <span className="font-mono text-sm font-bold text-zinc-100 truncate" title={snapshot.currentBaseName}>
              {snapshot.currentBaseName}.{snapshot.projectFile ? 'smaproj' : 'pms'}
            </span>
            {isDirty && (
              <span
                title={
                  autosaveFailed ? t('the_recovery_draft_cannot_be_written')
                  : lastAutosaveAt
                    ? t('unsaved_changes_a_recovery_draft', {
                        time: new Date(lastAutosaveAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }),
                      })
                    : t('map_has_unsaved_changes_draft')
                }
                className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold shrink-0 ${autosaveFailed
                  ? 'bg-red-500/25 border-red-500/60 text-red-200'
                  : 'bg-amber-500/20 border-amber-500/40 text-amber-200'}`}
              >
                {autosaveFailed ? t('unsaved_no_recovery_draft') : t('unsaved')}
              </span>
            )}
            {snapshot.map.mapName && (
              <span className="hidden min-[1860px]:inline text-xs text-zinc-400 truncate max-w-64">
                — {snapshot.map.mapName}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <MenuButton
            className="px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 flex items-center gap-1 cursor-pointer"
            button={<>{t('file')}<ChevronDown className="w-3.5 h-3.5 text-zinc-400" /></>}
          >
            <MenuItem icon={<FilePlus2 className="w-3.5 h-3.5 text-emerald-400" />} title={t('create_an_ai_map_or_a_blank_map')} onSelect={onOpenNewMap}>{t('new_map')}</MenuItem>
            <MenuItem icon={<FolderOpen className="w-3.5 h-3.5 text-zinc-400" />} onSelect={onOpenProject}>{t('open_project_file')}</MenuItem>
            {!editableProject && <MenuItem icon={<FolderDown className="w-3.5 h-3.5 text-zinc-400" />} onSelect={() => onSaveProject()}
              title={hasProjectFile ? t('save_again_to_name_smaproj', { name: snapshot.currentBaseName }) : projectHint}>{t('save_project')}</MenuItem>}
            {hasProjectFile && <MenuItem icon={<FolderDown className="w-3.5 h-3.5 text-zinc-400" />} onSelect={() => onSaveProject(true)}>{t('save_project_as')}</MenuItem>}
            <MenuItem icon={<Save className="w-3.5 h-3.5 text-zinc-400" />} keys="Ctrl+Shift+S" onSelect={onOpenSave}>
              {editableProject ? t('export_the_map_for_soldat_pms') : t('save_pms_as')}
            </MenuItem>
          </MenuButton>
          {editableProject ? (
            <button type="button" onClick={() => onSaveProject()}
              title={(hasProjectFile ? t('save_again_to_name_smaproj', { name: snapshot.currentBaseName }) : projectHint) + ' (Ctrl+S)'}
              className="px-3 py-1.5 rounded-md bg-cyan-900 border border-cyan-700 text-cyan-100 hover:bg-cyan-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
              <Save className="w-3.5 h-3.5" />
              {t('save_project')}
            </button>
          ) : (
            <button type="button" onClick={hasSaveTarget ? onQuickSave : onOpenSave}
              title={hasSaveTarget ? t('save_again_to_name_pms_ctrl_s', { name: snapshot.currentBaseName }) : `${t('save_map_pms')} (Ctrl+S)`}
              className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-950/50 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
              <Save className="w-3.5 h-3.5" />
              {t('save_pms')}
            </button>
          )}
          <div className="flex items-center bg-zinc-950/80 border border-zinc-800 rounded-md p-0.5">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title={`${t('undo')} (Ctrl+Z)`}
              className="px-2 py-1 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-35 flex items-center gap-1 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">{t('undo')}</span>
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title={`${t('redo')} (Ctrl+Y / Ctrl+Shift+Z)`}
              className="px-2 py-1 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-35 flex items-center gap-1 cursor-pointer"
            >
              <Redo2 className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">{t('redo')}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenSymmetry}
            title={bothHalvesOn
              ? t('both_halves_are_edited_what_you_do')
              : t('mirror_and_symmetry_the_selection')}
            className={bothHalvesOn
              ? 'px-2.5 py-1.5 rounded-md bg-fuchsia-500/20 hover:bg-fuchsia-500/30 border border-fuchsia-400/60 text-xs font-semibold text-fuchsia-100 flex items-center gap-1.5 cursor-pointer whitespace-nowrap'
              : 'px-2.5 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 flex items-center gap-1.5 cursor-pointer'}
          >
            <FlipHorizontal2 className={'w-3.5 h-3.5 ' + (bothHalvesOn ? 'text-fuchsia-300' : 'text-cyan-400')} />
            {bothHalvesOn
              ? <span>{t('both_halves')}</span>
              : <span className="hidden 2xl:inline">{t('mirror_and_symmetry')}</span>}
          </button>

          <button
            type="button"
            onClick={onTogglePanels}
            aria-pressed={panelsHidden}
            title={panelsHidden ? t('show_the_side_panels_f4') : t('hide_the_side_panels_for_a_bigger_map_f4')}
            className={`p-1.5 rounded-md border text-xs cursor-pointer ${
              panelsHidden
                ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                : 'bg-zinc-950 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
            }`}
          >
            <PanelsLeftRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={`${t('command_palette')} (Ctrl+K)`}
            className="px-2.5 py-1.5 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 flex items-center gap-1.5 cursor-pointer"
          >
            <Command className="w-3.5 h-3.5 text-zinc-400" />
            <span className="hidden 2xl:inline">{t('commands')}</span>
            <kbd className="hidden xl:inline font-mono text-[10px] px-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-400">
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onOpenValidation}
            title={validationPending ? t('checking_the_map') : t('open_the_check_of_the_map')}
            className={`px-2.5 py-1.5 rounded-md border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
              validationErrors > 0
                ? 'bg-red-500/15 hover:bg-red-500/25 border-red-500/40 text-red-200'
                : validationWarnings > 0
                ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-200'
                : validationPending
                ? 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-300'
                : 'bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/30 text-emerald-200'
            }`}
          >
            {validationPending ? (
              <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            ) : validationErrors > 0 || validationWarnings > 0 ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden lg:inline">
              {validationErrors > 0
                ? tp(validationErrors, 'errors')
                : validationWarnings > 0
                ? tp(validationWarnings, 'warnings')
                : validationPending
                ? t('checking')
                : t('valid')}
            </span>
          </button>
        </div>
      </div>

      {/* Unsaved Changes Exit Guard Modal */}
      {confirmDiscardOpen && (
        <div
          {...discardBackdrop} aria-label={t('unsaved_changes_in_map')}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-zinc-100">{t('unsaved_changes_in_map')}</h3>
                <p className="text-xs text-zinc-400 mt-1">
                  {t(
                    'do_you_want_to_save_your_map_before'
                  )}{' '}
                  {t('discarded_changes_wait_a_week')}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                className="px-3 py-1.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer"
              >
                {t('keep_editing')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onExitEditor(true);
                }}
                className="px-3 py-1.5 rounded-md bg-red-600/25 hover:bg-red-600/40 border border-red-500/40 text-xs font-semibold text-red-200 cursor-pointer"
              >
                {t('discard_changes')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onSaveAndLeave();
                }}
                title={editableProject ? projectHint : t('save_map_pms')}
                className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer"
              >
                {editableProject && !canWriteProjects() ? t('save_project') : t('save_and_leave')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
