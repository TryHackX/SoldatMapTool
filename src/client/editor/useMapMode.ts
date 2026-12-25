import { useEffect, useMemo, useState } from 'react';
import { MAP_AI_MODES, MAP_AI_PREFIX, type MapAiMode, type MapAiModelInfo } from '@shared/mapgen/api';
import { probableMode } from './choiceHistory';
import type { EditorDocumentSnapshot } from './EditorDocument';
import { defaultMapAiMode, fetchSourceFacts, mapAiModeChoices } from './mapAiClient';

/** The mode a map says it is for by what it was drawn as, its tunnels and its name */
export function modeOfDocument(doc: EditorDocumentSnapshot): MapAiMode {
  if (doc.mapAiMode) return doc.mapAiMode;
  const guess = probableMode(doc), name = doc.currentBaseName.toLowerCase();
  if (guess !== 'ctf' && guess !== 'other') return guess;
  // ctf_ls_ is for snipers, although it begins like a CTF map
  const fits = MAP_AI_MODES.filter((mode) => MAP_AI_PREFIX[mode] && name.startsWith(MAP_AI_PREFIX[mode]));
  return fits.sort((a, b) => MAP_AI_PREFIX[b].length - MAP_AI_PREFIX[a].length)[0] ?? guess;
}

/** The mode in which the Map AI works on the open map: the category of the map, or what the map itself says, until
 * another one is chosen. `open`: somebody wants to know. */
export function useMapMode(doc: EditorDocumentSnapshot | null, model: MapAiModelInfo | undefined, open: boolean) {
  const draftId = doc?.draftId, mapId = doc?.openedMapId ?? doc?.sourceMapId;
  const [chosen, setChosen] = useState<{ draftId?: string; mode: MapAiMode }>();
  const [known, setKnown] = useState<{ mapId: string; mode: MapAiMode }>();
  useEffect(() => {
    if (!open || !mapId) return;
    const request = new AbortController();
    fetchSourceFacts([mapId], false, request.signal)
      .then(([facts]) => { if (facts && !request.signal.aborted) setKnown(facts); }).catch(() => undefined);
    return () => request.abort();
  }, [open, mapId]);
  const choices = useMemo(() => mapAiModeChoices(model), [model]);
  const wanted = chosen?.draftId === draftId ? chosen?.mode
    : doc?.mapAiMode ?? (known && known.mapId === mapId && known.mode !== 'other' ? known.mode : doc ? modeOfDocument(doc) : undefined);
  const mode = choices.some((c) => c.mode === wanted) ? wanted! : defaultMapAiMode(choices);
  return { mode, choices, choose: (next: MapAiMode) => setChosen({ draftId, mode: next }) };
}
