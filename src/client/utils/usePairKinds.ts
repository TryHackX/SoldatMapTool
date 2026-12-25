import { useEffect, useMemo, useRef, useState } from 'react';
import type { NearCopyGroup, PairKind } from '@shared/nearCopyTypes';
import { postJob } from './jobRequest';
import { pairKey, pairsOf, type PairKinds } from './pairFilter';

/** So many pairs are asked for at once; the server answers those it manages in a short time */
const MOST = 300;

/**
 * Has every pair of the groups compared, one portion after another, for as long as the page is open. The server keeps what it
 * finds out, so this takes minutes only for pairs that were never compared. `left`: so many are still to come.
 */
export function usePairKinds(groups: readonly NearCopyGroup[] | undefined): { kinds: PairKinds; left: number } {
  const [kinds, setKinds] = useState<PairKinds>(new Map());
  const [broken, setBroken] = useState(false);
  const waiting = useMemo(() => (groups ?? []).flatMap((group) => pairsOf(group, true)).filter(([left, right]) => !kinds.has(pairKey(left, right))), [groups, kinds]);
  const running = useRef(false), gone = useRef(new AbortController());
  useEffect(() => { gone.current = new AbortController(); return () => gone.current.abort(); }, []);
  useEffect(() => setBroken(false), [groups]);
  useEffect(() => {
    if (running.current || broken || !waiting.length) return;
    const asked = waiting.slice(0, MOST), { signal } = gone.current;
    running.current = true;
    postJob<{ kinds: Array<PairKind | null> }>('/api/library/near-copies/kinds', { pairs: asked.map((pair) => pair.map(({ id }) => id)) }, signal).then(({ kinds: found }) => {
      running.current = false;
      if (!signal.aborted) setKinds((now) => new Map([...now, ...found.map((kind, i): [string, PairKind | null] => [pairKey(...asked[i]), kind])]));
    }).catch(() => {
      // The filters then count what is known; the next search tries again
      running.current = false;
      if (!signal.aborted) setBroken(true);
    });
  });
  return { kinds, left: broken ? 0 : waiting.length };
}
