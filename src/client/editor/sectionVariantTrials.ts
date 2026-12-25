import type { SectionVariantEvent, SectionVariantRequest } from './sectionVariantComparison';
import { startJob } from './workerJob';
export type { SectionVariantEvent, SectionVariantReport, SectionVariantRequest } from './sectionVariantComparison';

export function startSectionVariantTrials(request: SectionVariantRequest, onEvent: (event: SectionVariantEvent) => void,
  onError: () => void): Worker {
  return startJob<SectionVariantEvent>(new Worker(new URL('./sectionVariantTrials.worker.ts',import.meta.url),{type:'module'}), request, (event, worker) => {
    if (event.kind === 'done') worker.terminate();
    onEvent(event);
  }, onError);
}
