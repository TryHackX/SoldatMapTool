import type { TunnelTrialRequest, TunnelTrialResult } from '../tunnelTrial';
import { locale, t } from '../../i18n';
import { startJob } from '../workerJob';

/** A run starts by itself when nothing has changed for this many milliseconds. */
export const RUN_DELAY = 400;

const seconds = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function describeSectionTrial(trial: TunnelTrialResult, section: number) {
  if (trial.reached) return t('Pilot passed section {section} with a run-up in {s} s.', {section, s:seconds.format(trial.ticks / 60)});
  if (trial.reason === 'no-run-up') return t('The pilot could not start safely on the approach.');
  if (trial.reason === 'invalid-route') return t('The pilot could not follow this route axis.');
  return trial.reason === 'budget'
    ? t('Section {section} unconfirmed. The simulation ran out of search steps.', {section})
    : t('Section {section} unconfirmed. The pilot stopped before the exit.', {section});
}

export function describeTrial(trial: TunnelTrialResult, sketchEnds = false) {
  if (trial.reached) {
    const s = seconds.format(trial.ticks / 60);
    return sketchEnds ? t('Pilot reached the end of the sketch in {s} s.', { s }) : t('Pilot reached the flag in {s} s.', { s });
  }
  if (trial.reason === 'missing-spawn' || trial.reason === 'missing-flag') return t('The pilot needs a start and a finish.');
  if (trial.reason === 'invalid-route') return t('The pilot could not follow this route axis.');
  const n = Math.round(trial.progress * 100);
  return trial.reason === 'budget'
    ? t('Simulation limit reached after {n}% of the route.', { n })
    : t('Pilot stopped at {n}% of the route.', { n });
}

export function startTrial(request: TunnelTrialRequest, complete: (result: TunnelTrialResult, worker: Worker) => void, fail: (worker: Worker) => void) {
  return startJob<TunnelTrialResult>(new Worker(new URL('../tunnelTrial.worker.ts', import.meta.url), { type: 'module' }), request, (result, worker) => {
    worker.terminate();
    complete(result, worker);
  }, fail);
}
