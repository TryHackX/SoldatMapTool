/** Makes ticked maps ready for a game server: the server repairs copies and packs them, the page merges layers when asked to. */
import type { OptimizeMapOptions } from '@shared/apiTypes';
import type { ServerMap, ServerMapsRequest, ServerPack } from '@shared/serverMaps';
import { t } from '../i18n';
import { executeSceneryOptimization, fetchOptimizePlan, resolveSupersample } from '../renderer/SceneryLayerBaker';
import { jobRequest, postJob } from './jobRequest';
import { fetchAndParseMap } from './mapCache';

const PORTION = 20;

export interface ServerPackResult {
  run: string;
  maps: ServerMap[];
  /** None when every map was left out */
  pack?: ServerPack;
}

export interface ServerPackProgress {
  step: 'start' | 'maps' | 'pack';
  done: number;
  total: number;
  /** The map whose layers are being merged */
  merging?: string;
}

export const endServerPack = (run: string) => jobRequest(`/api/server-maps/${run}`, { method: 'DELETE' }).catch(() => undefined);

/** Merges the layers of one map into a folder of the run. Answers why that was not possible, or nothing. */
async function mergeLayers(id: string, folder: string, signal: AbortSignal): Promise<{ merged?: true; notMerged?: string }> {
  const options: OptimizeMapOptions = {
    mergeBack: true, mergeMid: true, mergeFront: true, supersample: 2, maxTilePx: 2048, preserveGiantProps: true, giantPropThresholdPx: 1600,
    skipIsolatedSingleProps: true, removeUnusedScenery: true, preferClassicBmp: false, maxBaseLength: 24, destination: 'custom', customOutputFolder: folder, fixFirst: true,
  };
  try {
    const plan = await fetchOptimizePlan(id, options, signal);
    if (plan.mergedFrom) return { notMerged: t('they are merged already') };
    if (!plan.groups.length) return {};
    await executeSceneryOptimization(id, await fetchAndParseMap(id), { ...options, supersample: resolveSupersample('auto', plan) }, undefined, signal, undefined, { skipRescan: true });
    return { merged: true };
  } catch (err) {
    signal.throwIfAborted();
    return { notMerged: err instanceof Error ? err.message : String(err) };
  }
}

/** Throws after a stop or a failure, and then nothing of the run is left */
export async function makeServerPack(
  maps: ReadonlyArray<{ id: string; name: string }>, { packName, merge }: { packName: string; merge: boolean },
  onProgress: (progress: ServerPackProgress) => void, signal: AbortSignal
): Promise<ServerPackResult> {
  const total = maps.length;
  onProgress({ step: 'start', done: 0, total });
  const { id: run, folder } = await postJob<{ id: string; folder: string }>('/api/server-maps', {}, signal);
  try {
    const lines: ServerMap[] = [];
    // Merged one at a time, because the graphics card and the server work in turns
    const size = merge ? 1 : PORTION;
    for (let done = 0; done < total; done += size) {
      const portion = maps.slice(done, done + size);
      onProgress({ step: 'maps', done, total, merging: merge ? portion[0].name : undefined });
      const wanted: ServerMapsRequest['maps'] = [];
      for (const { id } of portion) {
        const { merged, notMerged } = merge ? await mergeLayers(id, `${folder}/merged/${done}`, signal) : {};
        wanted.push({ id, merged: merged && String(done), notMerged });
      }
      lines.push(...await postJob<ServerMap[]>(`/api/server-maps/${run}/prepare`, { maps: wanted } satisfies ServerMapsRequest, signal));
    }
    if (lines.every(line => line.state === 'left-out')) return { run, maps: lines };
    onProgress({ step: 'pack', done: total, total });
    return { run, maps: lines, pack: await postJob<ServerPack>(`/api/server-maps/${run}/pack`, { packName }, signal) };
  } catch (err) {
    await endServerPack(run);
    throw err;
  }
}
