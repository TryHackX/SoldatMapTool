import type { PmsMapData } from '@shared/pmsParser';
import { hasUnsavedChanges, type EditorDocumentSnapshot } from './EditorDocument';

interface DraftState {
  target: WeakRef<PmsMapData> | null | undefined;
  pending?: Promise<void>;
  failedWrites: number;
}

const draftLock = (id: string) => 'soldat-map-studio-draft-' + id;

/** Marks the draft as open in this tab until the returned function is called or the tab is gone. */
export function holdDraft(id: string): () => void {
  let release = () => {};
  const closed = new Promise<void>(resolve => { release = resolve; });
  void navigator.locks?.request(draftLock(id), () => closed).catch(() => {});
  return release;
}

/** The drafts among these that a tab has open. Without locks (a plain network address) none can be told. */
export async function openDrafts(ids: string[]): Promise<Set<string>> {
  const held = new Set((await navigator.locks?.query())?.held?.map(lock => lock.name));
  return new Set(ids.filter(id => held.has(draftLock(id))));
}

/** Writes and removals for one recovery file must reach the server in the same order as edits. */
export class DraftAutosave {
  private readonly drafts = new Map<string, DraftState>();

  /** `onWritten` hears of every write that worked, and of failing ones from the second in a row on: one lost request is no reason to worry. */
  constructor(private readonly onWritten: (id: string, worked: boolean) => void = () => {}) {}

  rememberRecovered(id: string, map: PmsMapData) {
    if (!this.drafts.has(id)) this.drafts.set(id, {target: new WeakRef(map), failedWrites: 0});
  }

  save(id: string, map: PmsMapData, write: () => Promise<void>) {
    return this.schedule(id, map, async () => {
      const state = this.drafts.get(id);
      try {
        await write();
      } catch (error) {
        if (state && ++state.failedWrites > 1) this.onWritten(id, false);
        throw error;
      }
      if (state) state.failedWrites = 0;
      this.onWritten(id, true);
    });
  }

  /** Whether the map lies in its recovery file as it is now */
  holds(id: string, map: PmsMapData) {
    const state = this.drafts.get(id);
    return !!state && !state.pending && state.target?.deref() === map;
  }

  clearIfClean(snapshot: EditorDocumentSnapshot) {
    return hasUnsavedChanges(snapshot) ? Promise.resolve() : this.clear(snapshot.draftId);
  }

  /** With `discard` the server keeps what is thrown away for a week. */
  clear(id: string, discard = false) {
    if (!this.drafts.has(id)) return Promise.resolve();
    return this.schedule(id, null, async () => {
      const response = await fetch('/api/editor/drafts/' + encodeURIComponent(id) + (discard ? '?discard=1' : ''), {method:'DELETE',keepalive:true});
      if (!response.ok) throw new Error('Draft removal failed');
    });
  }

  private schedule(id: string, target: PmsMapData | null, operation: () => Promise<void>) {
    const state: DraftState = this.drafts.get(id) ?? {target: undefined, failedWrites: 0};
    if (target === null ? state.target === null : state.target?.deref() === target) {
      return state.pending ?? Promise.resolve();
    }
    this.drafts.set(id, state);
    state.target = target && new WeakRef(target);
    const pending: Promise<void> = (state.pending ?? Promise.resolve()).then(operation)
      .catch(() => {
        // A lost response can still mean the server applied the request. Retry the current intent.
        if (state.pending === pending) state.target = undefined;
      }).finally(() => {
        if (state.pending !== pending) return;
        state.pending = undefined;
        if (state.target === null) this.drafts.delete(id);
      });
    state.pending = pending;
    return pending;
  }
}
