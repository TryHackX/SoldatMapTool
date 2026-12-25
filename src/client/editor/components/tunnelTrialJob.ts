import type { TunnelTrialRequest, TunnelTrialResult } from '../tunnelTrial';
import { locale, t } from '../../i18n';
import { startJob } from '../workerJob';

/** A run starts by itself when nothing has changed for this many milliseconds. */
export const RUN_DELAY = 400;

const seconds = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function describeSectionTrial(trial: TunnelTrialResult, section: number) {
  if (trial.reached) return t('pilot_passed_section_section_with_a_run', {section, s:seconds.format(trial.ticks / 60)});
  if (trial.reason === 'no-run-up') return t('the_pilot_could_not_start_safely');
  if (trial.reason === 'invalid-route') return t('the_pilot_could_not_follow_this_route');
  return trial.reason === 'budget'
    ? t('section_section_unconfirmed_the_pilot', {section})
    : t('section_section_unconfirmed_the_pilot_2', {section});
}

export function describeTrial(trial: TunnelTrialResult, sketchEnds = false) {
  if (trial.reached) {
    const s = seconds.format(trial.ticks / 60);
    return sketchEnds ? t('pilot_reached_the_end_of_the_sketch_in_s', { s }) : t('pilot_reached_the_flag_in_s_s', { s });
  }
  if (trial.reason === 'missing-spawn' || trial.reason === 'missing-flag') return t('the_pilot_needs_a_start_and_a_finish');
  if (trial.reason === 'invalid-route') return t('the_pilot_could_not_follow_this_route');
  const n = Math.round(trial.progress * 100);
  return trial.reason === 'budget'
    ? t('the_pilot_ran_out_of_attempts_after', { n })
    : t('pilot_stopped_at_of_the_route', { n });
}

export function startTrial(request: TunnelTrialRequest, complete: (result: TunnelTrialResult, worker: Worker) => void, fail: (worker: Worker) => void) {
  return startJob<TunnelTrialResult>(new Worker(new URL('../tunnelTrial.worker.ts', import.meta.url), { type: 'module' }), request, (result, worker) => {
    worker.terminate();
    complete(result, worker);
  }, fail);
}
