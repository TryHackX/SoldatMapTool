import { useEffect, useMemo, useState } from 'react';
import { MapValidationIssue, validateMapDocument } from '@shared/mapValidator';
import { PmsMapData } from '@shared/pmsParser';

const NO_ISSUES: MapValidationIssue[] = [];

/**
 * Runs the map validator only after the map stopped changing for `delayMs`: a drag changes the map every frame,
 * and validating a 5000-polygon map on each of them would cost the whole frame budget. Selection-only changes
 * keep the same map object, so they never trigger it. While a check is due, the last result of the same document
 * stays, marked as `pending`: its row numbers may no longer fit the map, so nothing may be opened or repaired by them.
 */
export function useDeferredValidation(
  map: PmsMapData | null,
  options: {
    knownTexturesLower: ReadonlySet<string> | null;
    knownSceneriesLower: ReadonlySet<string> | null;
    mapBaseName: string | null;
    climb: boolean;
    includeHints: boolean;
    documentId: string | undefined;
  },
  delayMs = 350
): { issues: MapValidationIssue[]; pending: boolean } {
  const { knownTexturesLower, knownSceneriesLower, mapBaseName, climb, includeHints, documentId } = options;
  const request = useMemo(() => ({map, knownTexturesLower, knownSceneriesLower, mapBaseName, climb, includeHints, documentId}),
    [map, knownTexturesLower, knownSceneriesLower, mapBaseName, climb, includeHints, documentId]);
  const [checked, setChecked] = useState<{ request: typeof request; issues: MapValidationIssue[] } | null>(null);
  useEffect(() => {
    if (!request.map) { setChecked(null); return; }
    const target = request.map;
    const timer = window.setTimeout(() => {
      setChecked({ request, issues: validateMapDocument(target, request) });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [request, delayMs]);
  const kept = map && checked?.request.documentId === documentId ? checked : null;
  return { issues: kept?.issues ?? NO_ISSUES, pending: Boolean(map && kept?.request !== request) };
}
