import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditorSaveDestination, EditorSaveResponse, EditorVersion, IndexMetaResponse } from '@shared/apiTypes';
import { pmsWriteIssues } from '@shared/mapValidator';
import { prepareMapForSave } from '@shared/pmsCompiler';
import { isDamagedSection, serializePms, type PmsMapData } from '@shared/pmsParser';
import { t } from '../i18n';
import { uint8ToBase64 } from '../utils/binary';
import { carriedText } from '../utils/carriedRecords';
import { DraftAutosave, holdDraft } from './draftAutosave';
import { emptySelection, hasUnsavedChanges, isEditableProject, type EditorDocument } from './EditorDocument';
import { keyTarget } from './editorKeys';
import { issueText } from './issueText';
import { putBackVersion, readVersion } from './keptMaps';
import { downloadProjectFile, projectDataOf, type WrittenProject } from './projectFile';
import type { EditorToolId } from './types';
import type { EditorCore } from './useEditorCore';

/** Everything that keeps the owner's work: the save window, Ctrl+S, project files, recovery drafts and leaving the editor. */
export function useEditorSaving({ docRef, snapshot, setSnapshot, notify }: EditorCore, {
  sectionModified, sectionHasPreview, cancelSection, setActiveTool, closed, onMetaUpdated, onSavedToLibrary,
}: {
  /** A tunnel section is changed but not applied: it is on no map yet */
  sectionModified: boolean;
  sectionHasPreview: boolean;
  cancelSection: () => void;
  setActiveTool: (tool: EditorToolId) => void;
  /** Clears what is drawn over the map, after the editor was left */
  closed: () => void;
  onMetaUpdated: (meta: IndexMetaResponse) => void;
  onSavedToLibrary?: (newMapId: string) => void;
}) {
  const isOpen = snapshot !== null;
  const [saveWindow, setSaveWindow] = useState<'save' | 'leave' | null>(null); // 'leave': the editor closes once the map is saved
  const savingRef = useRef(false);
  const [lastAutosaveAt, setLastAutosaveAt] = useState<number | null>(null);
  const [autosaveFailed, setAutosaveFailed] = useState(false);
  const [draftAutosave] = useState(() => new DraftAutosave((id, worked) => {
    if (docRef.current?.getSnapshot().draftId === id) setAutosaveFailed(!worked && docRef.current.isDirty());
  }));
  const projectFileRef = useRef<WrittenProject | null>(null);
  // Where the last successful save went: Ctrl+S then saves there again without the dialog
  const lastSaveTargetRef = useRef<{
    baseName: string;
    destination: EditorSaveDestination;
    customOutputFolder?: string;
    expectedCrc32: number; // what this document wrote there: anything else on disk is not ours to replace
  } | null>(null);
  const [saves, setSaves] = useState(0); // counts what was written or thrown away, so that the list of earlier saves is read again
  useEffect(() => {
    if (autosaveFailed) notify('error', t('The recovery draft cannot be written. Save the map now.'));
  }, [autosaveFailed, notify]);

  // Warn before closing browser tab with unsaved changes
  useEffect(() => {
    if (!isOpen) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (docRef.current?.isDirty() || sectionModified) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isOpen, sectionModified]);

  // Returning to the saved revision invalidates the previous recovery file immediately.
  useEffect(() => {
    if (!snapshot) return;
    void draftAutosave.clearIfClean(snapshot);
    if (!hasUnsavedChanges(snapshot)) {
      setLastAutosaveAt(null);
      setAutosaveFailed(false);
    }
  }, [snapshot?.draftId, snapshot?.map, snapshot?.savedMap, snapshot?.neverSaved, draftAutosave]);

  // Another tab must not delete or open the draft of a map that is being edited here
  const draftId = snapshot?.draftId;
  useEffect(() => (draftId ? holdDraft(draftId) : undefined), [draftId]);

  const writeDraft = useCallback(async (doc: EditorDocument) => {
    const snapState = doc.getSnapshot();
    const geometryDirty = doc.isGeometryDirty(), sceneryDirty = doc.isSceneryDirty();
    await draftAutosave.save(snapState.draftId, snapState.map, async () => {
      const prepared = prepareMapForSave(snapState.map, {
        geometryDirty, sceneryDirty,
      });
      const pmsBase64 = uint8ToBase64(serializePms(prepared));
      const response = await fetch(`/api/editor/drafts/${encodeURIComponent(snapState.draftId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceMapId: snapState.sourceMapId,
          openedMapId: snapState.openedMapId,
          sourceBaseName: snapState.sourceBaseName,
          mapAiMode: snapState.mapAiMode,
          drawing: snapState.drawing,
          baseName: snapState.currentBaseName,
          pmsBase64,
          ...projectDataOf(prepared),
          projectFile: snapState.projectFile,
        }),
      });
      if (!response.ok) throw new Error('Draft autosave failed');
      if (docRef.current === doc && doc.getSnapshot().map === snapState.map) setLastAutosaveAt(Date.now());
    });
    return draftAutosave.holds(snapState.draftId, snapState.map);
  }, [draftAutosave]);

  // Periodic background draft autosave to data/editor-drafts/ (never into Soldat maps/)
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => {
      const doc = docRef.current;
      if (!doc || savingRef.current) return;
      if (doc.isDirty()) void writeDraft(doc);
      else void draftAutosave.clear(doc.getSnapshot().draftId);
    }, 20000);
    return () => window.clearInterval(timer);
  }, [isOpen, draftAutosave, writeDraft]);

  /** Writes the draft now, before the page loads again; true when it is on the disk */
  const keepDraft = async (): Promise<boolean> => !docRef.current?.isDirty() || writeDraft(docRef.current);

  /** A map was opened: nothing is saved or drafted yet, except for a recovered draft, which lies on the disk already. */
  const opened = useCallback((map: PmsMapData, recoveredDraft?: string) => {
    if (recoveredDraft) draftAutosave.rememberRecovered(recoveredDraft, map);
    setLastAutosaveAt(null);
    setAutosaveFailed(false);
    lastSaveTargetRef.current = null;
    projectFileRef.current = null;
  }, [draftAutosave]);

  const closeEditor = useCallback((force = false): boolean => {
    const doc = docRef.current;
    if (!force && (doc?.isDirty() || sectionModified)) {
      return false; // Caller shows confirmation
    }
    if (doc) {
      const { draftId } = doc.getSnapshot();
      // What is thrown away waits a week as it is now, not as it was at the last draft
      if (doc.isDirty()) void writeDraft(doc).then(() => draftAutosave.clear(draftId, true)).then(() => setSaves((n) => n + 1));
      else void draftAutosave.clear(draftId);
    }
    docRef.current = null;
    setSnapshot(null);
    setSaveWindow(null);
    closed();
    return true;
  }, [draftAutosave,writeDraft,sectionModified,closed]);

  const projectSaving = useRef(false);
  /** True when the project is on the disk. It goes to the file it was saved to before, unless `asNew` asks for another. */
  const saveProject = useCallback(async (asNew = false): Promise<boolean> => {
    const doc = docRef.current;
    if (!doc || projectSaving.current) return false;
    if (sectionHasPreview) {
      setActiveTool('climb_tunnel');
      notify('info',t('Apply or cancel the section preview before saving the project.'));
      return false;
    }
    const st = doc.getSnapshot();
    projectSaving.current = true;
    try {
      const prepared = prepareMapForSave(st.map,{geometryDirty:doc.isGeometryDirty(),sceneryDirty:doc.isSceneryDirty()});
      const result = await downloadProjectFile(st.currentBaseName,prepared,asNew ? null : projectFileRef.current);
      if (!result || docRef.current!==doc) return false;
      if (result==='download-started') {
        notify('info',t('Project download started. The recovery copy stays available.'));
        return false;
      }
      projectFileRef.current = result;
      setSnapshot(doc.markSaved(prepared,result.baseName,null,st.map,'project'));
      notify('success',t('Saved the project {name}.smaproj',{name:result.baseName}));
      return true;
    } catch (error) {
      notify('error',t('Could not save the project: {error}',{error:error instanceof Error ? error.message : String(error)}));
      return false;
    } finally {
      projectSaving.current=false;
    }
  },[sectionHasPreview,setActiveTool,notify]);

  // Save map via server safe-save endpoint
  const saveMapToDisk = useCallback(
    async (opts: {
      baseName: string;
      destination: EditorSaveDestination;
      customOutputFolder?: string;
      confirmOverwrite?: boolean;
      expectedCrc32?: number;
    }): Promise<EditorSaveResponse> => {
      const doc = docRef.current;
      if (!doc) throw new Error(t('No map is open in the editor.'));
      // One save at a time: a quick save finishing after a Save as would point the document back to the old file
      if (savingRef.current) throw new Error(t('Wait for the current save to finish.'));
      if (sectionHasPreview) throw new Error(t('Apply or cancel the section preview before saving the map.'));
      const st = doc.getSnapshot();
      // Nothing may change on its way to disk without the owner knowing: text the format cannot store, positions the
      // game cannot use or unusable untouched rows stop the save; a table of the opened file that could not be read
      // is only dropped once the owner agrees
      const writeIssues = pmsWriteIssues(st.map);
      const blocking = writeIssues.filter((issue) => issue.id !== 'damaged_source_section');
      if (blocking.length) {
        throw new Error(t('The map cannot be saved as it is: {problems} See Checks for details.', {
          problems: blocking.slice(0, 3).map(issueText).join(' '),
        }));
      }
      const damaged = writeIssues.filter((issue) => issue.id === 'damaged_source_section');
      if (damaged.length && !window.confirm([
        ...damaged.map(issueText),
        t('Save anyway? The original file is not changed unless you replace it.'),
      ].join('\n\n'))) {
        throw new Error(t('Saving was cancelled.'));
      }
      const preparedRaw = prepareMapForSave(st.map, {
        geometryDirty: doc.isGeometryDirty(),
        sceneryDirty: doc.isSceneryDirty(),
      });
      // Agreed once: the saved map no longer has the unreadable table, so later saves do not ask again
      const prepared = damaged.length
        ? { ...preparedRaw, parseWarnings: preparedRaw.parseWarnings.filter((w) => !isDamagedSection(w)) }
        : preparedRaw;
      const bytes = serializePms(prepared);
      const pmsBase64 = uint8ToBase64(bytes);

      savingRef.current = true;
      try {
      const res = await fetch('/api/editor/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseName: opts.baseName,
          destination: opts.destination,
          customOutputFolder: opts.customOutputFolder,
          sourceMapId: st.sourceMapId,
          confirmOverwrite: Boolean(opts.confirmOverwrite),
          documentId: st.draftId,
          drawing: st.drawing,
          expectedCrc32: opts.expectedCrc32,
          pmsBase64,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        const err = new Error(payload?.error || `HTTP ${res.status}`) as Error & { status?: number };
        err.status = res.status;
        throw err;
      }
      const saveResult = payload as EditorSaveResponse;
      setSaves((n) => n + 1);
      if (docRef.current === doc) {
        lastSaveTargetRef.current = {
          baseName: saveResult.baseName,
          destination: opts.destination,
          customOutputFolder: opts.customOutputFolder,
          expectedCrc32: saveResult.crc32,
        };
      }
      if (docRef.current === doc) {
        setSnapshot(doc.markSaved(prepared, saveResult.baseName, saveResult.newMapId, st.map));
        void draftAutosave.clearIfClean(doc.getSnapshot());
      }
      if (saveResult.meta) onMetaUpdated(saveResult.meta);
      if (saveResult.newMapId && onSavedToLibrary) onSavedToLibrary(saveResult.newMapId);
      return saveResult;
      } finally {
        savingRef.current = false;
      }
    },
    [onMetaUpdated, onSavedToLibrary, draftAutosave, sectionHasPreview]
  );

  // Ctrl+S after the first save: same file, same folder, no dialog (that file is this document's own output)
  const quickSave = useCallback(async (then: 'save' | 'leave' = 'save'): Promise<boolean> => {
    const target = lastSaveTargetRef.current;
    if (!target || savingRef.current) return false;
    try {
      const res = await saveMapToDisk({ ...target, confirmOverwrite: true });
      if (res.records?.error) notify('error', carriedText(res.records));
      else if (res.correctionsFull) notify('info', t('Map saved. The Map AI cannot learn from your changes to its scenery: the place for such corrections is full.'));
      else notify('success', t('Saved {name}.pms', { name: res.baseName }));
      return !res.records?.error;
    } catch (err) {
      notify('error', t('Could not save the map: {error}', { error: err instanceof Error ? err.message : String(err) }));
      // The file is no longer what this document wrote: the dialog makes the owner choose a name or confirm
      if ((err as { status?: number }).status === 409) setSaveWindow(then);
      return false;
    }
  }, [saveMapToDisk, notify]);

  /** Another state of the map takes the place of the open one as a step that can be undone. */
  const replaceMap = useCallback((doc: EditorDocument, label: string, map: PmsMapData) => {
    cancelSection();
    doc.setMirror(null);
    return doc.commit({ label, nextMap: map, nextSelection: emptySelection() });
  }, [cancelSection]);

  /** Opens an earlier save as unsaved work. */
  const openVersion = useCallback(async (version: EditorVersion) => {
    const doc = docRef.current;
    if (!doc) return;
    try {
      const map = await readVersion(version, doc.getSnapshot().map);
      if (docRef.current !== doc) return;
      setSnapshot(replaceMap(doc, 'Open an earlier save', map));
      notify('success', t('The earlier save is open. Nothing is written yet, and Undo brings your map back.'));
    } catch (err) {
      notify('error', t('Could not open the earlier save: {error}', { error: err instanceof Error ? err.message : String(err) }));
    }
  }, [replaceMap, notify]);

  /** Writes an earlier save into its file again. The editor shows it when that is the file it works on. */
  const putBack = useCallback(async (version: EditorVersion) => {
    const doc = docRef.current;
    if (!doc) return;
    if (savingRef.current) { notify('info', t('Wait for the current save to finish.')); return; }
    savingRef.current = true;
    try {
      const { draftId, map: open } = doc.getSnapshot(), map = await readVersion(version, open);
      const saved = await putBackVersion(version, draftId);
      setSaves((n) => n + 1);
      const st = doc.getSnapshot();
      if (docRef.current === doc && version.own && !isEditableProject(st)) {
        // The map counts as saved from here on, so nobody asks about these changes when the editor is left
        if (doc.isDirty()) {
          await writeDraft(doc);
          await draftAutosave.clear(draftId, true);
          setSaves((n) => n + 1);
        }
        const { map: now } = replaceMap(doc, 'Put back an earlier save', map);
        if (lastSaveTargetRef.current) lastSaveTargetRef.current.expectedCrc32 = saved.crc32;
        setSnapshot(doc.markSaved(now, st.currentBaseName, saved.newMapId, now));
      }
      if (saved.meta) onMetaUpdated(saved.meta);
      if (saved.newMapId && version.own) onSavedToLibrary?.(saved.newMapId);
      if (saved.records?.error) notify('error', carriedText(saved.records));
      else notify('success', t('{name} is again as you saved it then. The state from before is in the list too.', { name: saved.fileName }));
    } catch (err) {
      notify('error', t('Could not put the earlier save back: {error}', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      savingRef.current = false;
    }
  }, [replaceMap, writeDraft, draftAutosave, notify, onMetaUpdated, onSavedToLibrary]);

  const target = lastSaveTargetRef.current;
  /** Asks for the earlier saves of the file this map is saved to, and of the library map it was opened from */
  const versionsQuery = new URLSearchParams(Object.entries({
    baseName: target?.baseName, destination: target?.destination, folder: target?.customOutputFolder,
    mapId: snapshot?.sourceMapId, openedMapId: snapshot?.openedMapId,
  }).flatMap(([key, value]) => (value ? [[key, value]] : []))).toString();

  /** Saves the way Ctrl+S does and closes the editor. A save that failed or was cancelled keeps it open. */
  const saveAndLeave = async () => {
    const doc = docRef.current;
    if (!doc) return;
    const project = isEditableProject(doc.getSnapshot());
    if (!project && !lastSaveTargetRef.current) setSaveWindow('leave');
    else if (await (project ? saveProject() : quickSave('leave')) && docRef.current === doc) closeEditor();
  };

  const closeSaveWindow = (saved: boolean) => {
    setSaveWindow(null);
    if (saved && saveWindow === 'leave') closeEditor();
  };

  const saveByKey = (asNew: boolean) => {
    // A field still being typed into applies its value first (it does so on blur)
    if (document.activeElement instanceof HTMLElement && keyTarget(document.activeElement) === 'text') document.activeElement.blur();
    const current = docRef.current?.getSnapshot();
    if (!asNew && current && isEditableProject(current)) {
      void saveProject();
    } else if (asNew || !lastSaveTargetRef.current) {
      setSaveWindow('save');
    } else if (!savingRef.current) {
      void quickSave();
    } else {
      notify('info', t('Wait for the current save to finish.'));
    }
  };

  return {
    saveWindow, setSaveWindow, closeSaveWindow, opened, closeEditor, saveProject, saveMapToDisk, quickSave, saveAndLeave, saveByKey, keepDraft,
    lastAutosaveAt, autosaveFailed, openVersion, putBack, versionsQuery, saves,
    hasProjectFile: projectFileRef.current !== null,
    hasSaveTarget: lastSaveTargetRef.current !== null,
  };
}
