import { useEffect, useRef, useState } from 'react';
import type { TunnelPoint, TunnelResult, TunnelSettings } from '@shared/climbTunnel';
import type { PmsMapData } from '@shared/pmsParser';
import { createDraftTrialMap } from './tunnelBlueprint';
import type { TunnelTrialResult } from './tunnelTrial';
import type { TunnelVariantProgress, TunnelVariantRequest, TunnelVariantResult } from './tunnelVariant';
import { RUN_DELAY, startTrial } from './components/tunnelTrialJob';
import { startJob } from './workerJob';

interface Draft {
  draft: TunnelResult;
  /** The settings this draft was built with. */
  settings: TunnelSettings;
  path?: TunnelPoint[];
  /** The open map, when the tunnel is drawn on it. */
  context?: PmsMapData;
  markers: boolean;
}

/** Runs the soldier through a tunnel that is not on the map yet, by itself once the draft has rested. */
export function useDraftRun(input: Draft | null) {
  const job = useRef<Worker | null>(null);
  const accepted = useRef<{ seed: number; trial: TunnelTrialResult } | null>(null);
  const [trial, setTrial] = useState<TunnelTrialResult | null>(null);
  const [phase, setPhase] = useState<'idle' | 'busy' | 'searching' | 'error' | 'limit'>('idle');
  const [attempt, setAttempt] = useState(0);
  const [variant, setVariant] = useState<TunnelVariantResult | null>(null);
  const end = (next: typeof phase) => {
    job.current?.terminate();
    job.current = null;
    setPhase(next);
  };

  function run() {
    if (!input) return;
    end('busy');
    setTrial(null);
    setVariant(null);
    try {
      const { draft, settings, context, markers } = input;
      const map = createDraftTrialMap(draft, settings, context, markers);
      if (!map) { end('limit'); return; }
      job.current = startTrial({ map, centerline: draft.centerline, footholds: draft.footholds }, (result, worker) => {
        if (job.current !== worker) return;
        setTrial(result);
        end('idle');
      }, worker => { if (job.current === worker) end('error'); });
    } catch { end('error'); }
  }

  useEffect(() => {
    setTrial(null);
    setVariant(null);
    setPhase('idle');
    if (!input?.draft.validation.ok) return;
    if (accepted.current?.seed === input.settings.seed) {
      setTrial(accepted.current.trial);
      accepted.current = null;
      return;
    }
    setPhase('busy');
    const timer = setTimeout(run, RUN_DELAY);
    return () => {
      clearTimeout(timer);
      job.current?.terminate();
      job.current = null;
    };
  }, [input]);

  function findVariant() {
    if (!input) return;
    end('searching');
    setVariant(null);
    setAttempt(0);
    try {
      const { settings, path, context, markers } = input;
      const request: TunnelVariantRequest = { kind: 'find-variant', settings, path, contextMap: context, markers };
      job.current = startJob<TunnelVariantProgress | TunnelVariantResult>(new Worker(new URL('./tunnelTrial.worker.ts', import.meta.url), { type: 'module' }), request, (answer, worker) => {
        if (job.current !== worker) return;
        if (answer.kind === 'variant-progress') { setAttempt(answer.attempted); return; }
        setVariant(answer);
        end('idle');
      }, worker => { if (job.current === worker) end('error'); });
    } catch { end('error'); }
  }

  /** The found version was already run: its draft takes over that result. Returns its seed. */
  function acceptVariant() {
    if (!variant?.trial || variant.seed === undefined) return;
    accepted.current = { seed: variant.seed, trial: variant.trial };
    return variant.seed;
  }
  return { trial, phase, attempt, variant, run, cancel: () => end('idle'), findVariant, acceptVariant };
}
