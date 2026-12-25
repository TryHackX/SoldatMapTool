import { useCallback, useMemo, useRef, useState } from 'react';
import type { DecorateAmount, Decorated, DecorateRequest } from '@shared/mapgen/api';
import { imagePoint } from '@shared/mirrorAxis';
import type { PmsMapData } from '@shared/pmsParser';
import { terrainKey } from '@shared/terrainKey';
import { t } from '../i18n';
import { postJob } from '../utils/jobRequest';
import { DECORATED } from './choiceHistory';
import {
  decorated, linesOf, makesBothHalves, outlinesOf, pieceAt, piecesIn, putOnMap, setPicture, takenOf, toggleLine, togglePiece,
  type Proposal, type ProposalLine,
} from './decoration';
import { emptySelection } from './EditorDocument';
import { layersOf, showLayer } from './layerLocks';
import { pmsBase64, randomMapAiSeed } from './mapAiClient';
import type { EditorCore } from './useEditorCore';
import { useMapAiJob } from './useMapAiJob';
import { useMapMode } from './useMapMode';

/** "Decorate the map": scenery, colliders and kits of the Map AI lie over the map until they are taken or thrown out.
 * `visible`: the panel with them is chosen, only then they are shown. */
export function useDecoration(core: EditorCore, visible: boolean) {
  const { docRef, snapshot, layers } = core;
  // The answer comes a minute later, when layers and panels may be others
  const latest = useRef({ core, visible });
  latest.current = { core, visible };
  const [open, setOpen] = useState(false);
  const job = useMapAiJob(open);
  const { run, stop, setError } = job;
  const { mode, choices, choose } = useMapMode(snapshot, job.status?.model, open);
  const [amount, setAmount] = useState<DecorateAmount>('normal');
  const [seed, setSeed] = useState(randomMapAiSeed);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [at, setAt] = useState(0);
  const proposal = open ? proposals[at] : undefined, mirror = snapshot?.mirror ?? null;
  const change = useCallback((edit: (p: Proposal) => Proposal) => setProposals((list) => list.map((p, i) => (i === at ? edit(p) : p))), [at]);

  const begin = useCallback(() => setOpen(true), []);
  /** Closes the panel. What was proposed for this map is there again when it is opened. */
  const close = useCallback(() => setOpen(false), []);
  const drop = useCallback(() => {
    stop();
    setOpen(false);
    setProposals([]);
    setAt(0);
  }, [stop]);

  const propose = useCallback(async () => {
    const doc = docRef.current;
    if (!doc || !mode) return;
    const { map, mirror } = doc.getSnapshot();
    const made = await run((next, signal) => postJob<Decorated>('/api/editor/map-ai/decorate', {
      requestId: next(), mode, seed, amount, pmsBase64: pmsBase64(map),
      ...(mirror ? { mirror: { kind: mirror.kind, x: mirror.x, y: mirror.y } } : {}),
    } satisfies DecorateRequest, signal));
    if (!made) return;
    setSeed((now) => (now === seed ? randomMapAiSeed() : now));
    if (!piecesIn(made.bundle)) {
      setError(t('Nothing fits on this map now. Beside scenery that is there the Map AI leaves room. Try a larger amount or another mode.'));
      return;
    }
    const { core: { layers, onChangeLayers, notify }, visible } = latest.current;
    const shown = layersOf(made.bundle).reduce(showLayer, layers);
    if (shown !== layers) onChangeLayers(shown);
    setProposals((list) => [...list, { ...made, seed, mirror, terrain: terrainKey(map), out: new Set<string>() }]);
    setAt(proposals.length);
    if (!visible) notify('info', t('The Map AI has a proposal for the scenery. It lies in the Scenery assistant.'));
  }, [mode, seed, amount, proposals.length, run, setError]);

  const take = useCallback(() => {
    const doc = docRef.current;
    if (!doc || !proposal) return;
    const { core } = latest.current, bundle = takenOf(proposal);
    if (!piecesIn(bundle) || !core.openLayers(layersOf(bundle))) return;
    // What is added while a group is open would join it
    if (doc.getSnapshot().openGroup !== null) core.setSnapshot(doc.setOpenGroup(null, emptySelection()));
    const now = doc.getSnapshot(), { nextMap, nextSelection } = putOnMap(now.map, bundle);
    if (!core.commitMutation(DECORATED, nextMap, nextSelection, undefined, { alone: !makesBothHalves(proposal, now.mirror) })) return;
    core.notify('success', t('What you took is on the map and selected. Ctrl+Z takes it back.'));
    drop();
  }, [proposal, drop]);

  const shown = visible ? proposal : undefined;
  const preview = useCallback((map: PmsMapData) => (shown ? decorated(map, shown, mirror) : map), [shown, mirror]);
  type Press = { worldX: number; worldY: number; zoom: number; altKey?: boolean };
  /** The piece of the proposal a click on the map means. With Alt it means a collider. */
  const pieceUnder = useCallback(({ worldX, worldY, zoom, altKey = false }: Press) => {
    const map = docRef.current?.getSnapshot().map, point = { x: worldX, y: worldY };
    if (!shown || !map) return undefined;
    return pieceAt(shown, map, point, zoom, layers, altKey)
      ?? (makesBothHalves(shown, mirror) ? pieceAt(shown, map, imagePoint(mirror!, point), zoom, layers, altKey) : undefined);
  }, [shown, mirror, layers]);
  /** Takes the piece that is clicked out or brings it back; false when none is there. */
  const press = useCallback((at: Press): boolean => {
    const piece = pieceUnder(at);
    if (piece) change((p) => togglePiece(p, piece));
    return !!piece;
  }, [pieceUnder, change]);

  const outlines = useMemo(() => (shown ? outlinesOf(shown, mirror) : null), [shown, mirror]);
  const lines = useMemo(() => (proposal ? linesOf(proposal) : []), [proposal]);
  const count = useMemo(() => (proposal ? piecesIn(takenOf(proposal)) : 0), [proposal]);
  return {
    open, begin, close, drop, job, mode, choices, choose, amount, setAmount, seed, setSeed, propose, take, preview, press, pieceUnder, outlines,
    proposal, lines, count, at, proposals: proposals.length, step: (by: number) => setAt((now) => now + by),
    toggle: (line: ProposalLine) => change((p) => toggleLine(p, line)),
    /** A picture that is never to be used again, or may be used after all, in all proposals */
    setPicture: (file: string, wanted: boolean) => setProposals((list) => list.map((p) => setPicture(p, file, wanted))),
  };
}
export type Decoration = ReturnType<typeof useDecoration>;
