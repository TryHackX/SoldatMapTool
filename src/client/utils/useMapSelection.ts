import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IndexMetaResponse } from '@shared/apiTypes';
import { queryMatchingMapIds } from './mapCache';
import { withoutRemovedMaps } from './mapManagement';

const STORE = 'soldat-map-studio.pack.v1';
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x) => typeof x === 'string') : []);

function remembered(legacy: unknown): string[] {
  try {
    const raw = window.localStorage.getItem(STORE);
    if (raw) return strings(JSON.parse(raw));
  } catch {
    // Storage blocked or damaged
  }
  return strings(legacy);
}

export const withMaps = (selection: Set<string>, ids: string[]): Set<string> =>
  ids.every((id) => selection.has(id)) ? selection : new Set([...selection, ...ids]);

/** True when the library was read as a whole. A folder that is missing for a moment must not cost the ticks of its maps. */
export const libraryComplete = (meta: IndexMetaResponse | null): boolean =>
  !!meta && !meta.scanStatus.scanning && meta.validSoldatDir && meta.totalMaps > 0 && !meta.scanStatus.unavailableSources?.length;

/** The ticked maps. They are remembered over a restart, and maps that left the library leave the selection too. */
export function useMapSelection(legacy: unknown, meta: IndexMetaResponse | null) {
  const [ids, setIds] = useState<Set<string>>(() => new Set(remembered(legacy)));
  const list = useMemo(() => [...ids], [ids]);
  const latest = useRef(list);
  latest.current = list;

  // The selection can hold tens of thousands of maps: written a moment after the last change
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        window.localStorage.setItem(STORE, JSON.stringify(list));
      } catch {
        // Storage full or unavailable
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [list]);

  const drop = useCallback((gone: Iterable<string>) => setIds((prev) => withoutRemovedMaps(prev, gone)), []);
  const complete = libraryComplete(meta);
  useEffect(() => {
    const asked = latest.current;
    if (!complete || !asked.length) return;
    let live = true;
    queryMatchingMapIds({ statusFilter: 'in_pack', packMapIds: asked })
      .then((found) => {
        const there = new Set(found);
        if (live) drop(asked.filter((id) => !there.has(id)));
      })
      .catch(() => { /* Asked again after the next change of the library */ });
    return () => { live = false; };
  }, [complete, meta?.index, drop]);

  return {
    ids,
    list,
    toggle: useCallback((id: string) => setIds((prev) => (prev.has(id) ? withoutRemovedMaps(prev, [id]) : withMaps(prev, [id]))), []),
    add: useCallback((more: string[]) => setIds((prev) => withMaps(prev, more)), []),
    drop,
    /** A renamed map stays ticked */
    rename: useCallback((from: string, to: string) => setIds((prev) => (prev.has(from) ? withMaps(withoutRemovedMaps(prev, [from]), [to]) : prev)), []),
    clear: useCallback(() => setIds(new Set()), []),
  };
}
