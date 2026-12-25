/** The batch repair of the 1.7.1 scenery sizes, sent in portions so the page shows progress and can stop it. */
import type { BatchScanFixItem, BatchScanFixResponse, FixBatchResponse, FixMapRequest } from '@shared/apiTypes';
import { t } from '../i18n';
import { inPortions, postJob } from './jobRequest';

type Target = Pick<FixMapRequest, 'maxBaseLength' | 'destination' | 'customOutputFolder'>;
type Progress = (done: number, total: number) => void;

export interface SizeScan extends BatchScanFixResponse {
  checked: number;
  total: number; // more than `checked` when the scan was stopped
}

export interface SizeRepair extends FixBatchResponse {
  done: number;
  total: number;
  cancelled: boolean;
}

export async function scanSizes(mapIds: string[], target: Target, onProgress: Progress, signal: AbortSignal): Promise<SizeScan> {
  // An earlier repair is left out unless it is the only map asked for
  const skipResults = mapIds.length > 1;
  const { answers, done } = await inPortions(mapIds, 100,
    (portion) => postJob<BatchScanFixResponse>('/api/workshop/fix-batch-scan', { ...target, mapIds: portion, skipResults }, signal), onProgress, signal);
  return {
    items: answers.flatMap((a) => a.items),
    skippedResults: answers.reduce((sum, a) => sum + a.skippedResults, 0),
    unreadable: answers.reduce((sum, a) => sum + a.unreadable, 0),
    checked: done,
    total: mapIds.length,
  };
}

/** Maps whose shortened name another map before them already takes (e.g. "..._v2" / "..._v3"), with the name of that map */
export function takenNames(items: BatchScanFixItem[]): Map<string, string> {
  const owners = new Map<string, string>(), taken = new Map<string, string>();
  for (const item of items) {
    const name = item.derivedBaseName.toLowerCase(), owner = owners.get(name);
    if (owner) taken.set(item.mapId, owner);
    else owners.set(name, item.baseName);
  }
  return taken;
}

export async function repairSizes(
  items: BatchScanFixItem[],
  request: Target & Pick<FixMapRequest, 'removeUnusedScenery' | 'overwriteExisting'>,
  onProgress: Progress,
  stop: AbortSignal
): Promise<SizeRepair> {
  const taken = takenNames(items);
  const result: SizeRepair = {
    fixedMapIds: [], totalFixedProps: 0, madeSolid: 0, skippedExistingCount: 0, stoppedEarly: false, cancelled: false, outputDir: null, done: 0, total: items.length,
    failed: [...taken].map(([mapId, name]) => ({ mapId, error: t('Left out: it would get the same name as {name}', { name }) })),
  };
  const broken = new AbortController();
  await inPortions(items.filter((i) => !taken.has(i.mapId)).map((i) => i.mapId), 25, async (mapIds) => {
    // Never aborted on the way: a portion that was sent is written, and its result has to be known
    const answer = await postJob<FixBatchResponse>('/api/workshop/fix-batch-apply', { ...request, mapIds }).catch((e): FixBatchResponse => ({
      fixedMapIds: [], totalFixedProps: 0, madeSolid: 0, skippedExistingCount: 0, stoppedEarly: true, outputDir: null,
      failed: [{ mapId: mapIds[0], error: e instanceof Error ? e.message : String(e) }],
    }));
    result.fixedMapIds.push(...answer.fixedMapIds);
    result.totalFixedProps += answer.totalFixedProps;
    result.madeSolid += answer.madeSolid;
    result.skippedExistingCount += answer.skippedExistingCount;
    result.failed.push(...answer.failed);
    result.outputDir = answer.outputDir ?? result.outputDir;
    if (answer.stoppedEarly) {
      result.stoppedEarly = true;
      broken.abort();
    }
  }, onProgress, AbortSignal.any([stop, broken.signal]));
  // A map that was saved without its records is in both lists
  const fixed = new Set(result.fixedMapIds);
  result.done = fixed.size + result.skippedExistingCount + result.failed.filter((f) => !fixed.has(f.mapId)).length;
  result.cancelled = !result.stoppedEarly && result.done < result.total;
  return result;
}
