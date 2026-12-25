import type { IndexMetaResponse } from '@shared/apiTypes';
import { SAME_MAP, type NearCopyMember } from '@shared/nearCopyTypes';
import { PACK_FILE, type AddedPack, type NewMap, type NewMapsAdded, type NewMapsReading } from '@shared/newMaps';
import { jobRequest, postJob } from './jobRequest';

const ROUTE = '/api/library/new-maps';
export type AddedMaps = NewMapsAdded & { meta: IndexMetaResponse };

export const isPackFile = (file: Pick<File, 'name'>) => PACK_FILE.test(file.name);

/** The library has a map that is all but the same: such a map is not chosen in advance */
export const isCopyOfOwn = ({ like }: NewMap) => !!like && like.score >= SAME_MAP;

/** Sends the files of a pack and begins to read them. `onSending` says which one is on its way. */
export async function sendPack(files: readonly File[], onSending: (name: string, i: number) => void, signal: AbortSignal): Promise<NewMapsReading> {
  const { id } = await postJob<NewMapsReading>(ROUTE, {}, signal);
  try {
    for (const [i, file] of files.entries()) {
      onSending(file.name, i);
      await jobRequest(`${ROUTE}/${id}/file?name=${encodeURIComponent(file.name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal });
    }
    return await postJob<NewMapsReading>(`${ROUTE}/${id}/read`, {}, signal);
  } catch (err) {
    void endPack(id);
    throw err;
  }
}

/** The packs that can still be taken back */
export const packsOfLate = (signal: AbortSignal) => jobRequest<AddedPack[]>(ROUTE + '/lately', { signal });
export const packState = (id: string, signal?: AbortSignal) => jobRequest<NewMapsReading>(`${ROUTE}/${id}`, { signal });
export const addMaps = (id: string, maps: string[]) => postJob<AddedMaps>(`${ROUTE}/${id}/add`, { maps });
/** Nobody waits for it: a pack that is left over goes with the next one */
export const endPack = (id: string) => jobRequest(`${ROUTE}/${id}`, { method: 'DELETE' }).catch(() => undefined);

/** A map of the pack, and after it the maps of the library most like it */
export const similarToNew = (pack: string, map: string, signal: AbortSignal) =>
  jobRequest<{ members: NearCopyMember[] }>(`${ROUTE}/${pack}/similar?map=${encodeURIComponent(map)}`, { signal });
