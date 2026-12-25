import type { EditorDraftPayload, EditorSaveResponse, EditorVersion } from '@shared/apiTypes';
import { readMapOverlay, type MapOverlay } from '@shared/mapOverlay';
import { parsePmsFull, type PmsMapData } from '@shared/pmsParser';
import { restoreAssetOrigin, shareAssetSource } from '../renderer/mapAssetSource';
import { base64ToUint8 } from '../utils/binary';
import { jobRequest, postJob } from '../utils/jobRequest';
import { decodeDraftMap } from './projectFile';

/** What the editor opens after a draft was restored */
export interface RecoveredDraft extends Pick<EditorDraftPayload, 'sourceMapId' | 'openedMapId' | 'sourceBaseName' | 'mapAiMode' | 'drawing' | 'draftId'> {
  map: PmsMapData;
  initialBaseName: string;
  projectFile: boolean;
}

const address = (id: string, end: string) => `/api/editor/versions/${encodeURIComponent(id)}/${end}`;

async function readMap(url: string): Promise<PmsMapData> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `HTTP ${response.status}`);
  return parsePmsFull(new Uint8Array(await response.arrayBuffer()));
}

/** An earlier save, with the pictures the open map uses */
export async function readVersion({ id }: EditorVersion, open: PmsMapData): Promise<PmsMapData> {
  const map = await readMap(address(id, 'map'));
  shareAssetSource(open, map);
  return map;
}

export async function readDiscarded(draftId: string, sourceMapId: string | null): Promise<PmsMapData> {
  const map = await readMap(address(draftId, 'map?draft=1'));
  await restoreAssetOrigin(map, sourceMapId);
  return map;
}

/** What lay over a library map when it was saved here as it is now */
export async function keptOverlay(mapId: string): Promise<MapOverlay | undefined> {
  try { return readMapOverlay(await jobRequest(`/api/editor/overlay?mapId=${encodeURIComponent(mapId)}`)); } catch { return undefined; }
}

export const putBackVersion = ({ id }: EditorVersion, documentId: string) => postJob<EditorSaveResponse>(address(id, 'put-back'), { documentId });

/**
 * Claiming moves the draft to an id only this tab uses: another tab restoring it too is refused instead of sharing (and
 * later deleting or overwriting) the same recovery file. `onClaimed` hears of the new id before the map is read.
 */
export async function claimDraft(draftId: string, signal?: AbortSignal, onClaimed?: (draftId: string) => void): Promise<RecoveredDraft> {
  const payload = await jobRequest<EditorDraftPayload>(`/api/editor/drafts/${encodeURIComponent(draftId)}/claim`, { method: 'POST', signal });
  signal?.throwIfAborted();
  if (!payload.draftId) throw new Error('No draft');
  onClaimed?.(payload.draftId);
  const map = decodeDraftMap(base64ToUint8(payload.pmsBase64), payload);
  await restoreAssetOrigin(map, payload.assetMapId ?? payload.sourceMapId, signal);
  const { sourceMapId, openedMapId, sourceBaseName, mapAiMode, drawing } = payload;
  return { map, sourceMapId, openedMapId, sourceBaseName, mapAiMode, drawing, initialBaseName: payload.baseName, draftId: payload.draftId, projectFile: payload.projectFile === true };
}
