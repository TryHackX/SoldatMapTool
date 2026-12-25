import { useCallback, useEffect, useRef, useState } from 'react';
import type { MapCompactEntry, MapQueryRequest } from '@shared/apiTypes';
import { MapPages } from './mapPages';

/** The list of maps for these filters. `revision` changes with everything that can change the maps, their order or their stars. */
export function useMapList({ query, revision, ready, activeMapId, onOpen, onOutdated, onRows }: {
  query: MapQueryRequest;
  revision: string;
  ready: boolean;
  activeMapId: string | null;
  onOpen: (id: string) => void;
  onOutdated: () => void;
  onRows: (items: MapCompactEntry[]) => void;
}) {
  const [, redraw] = useState(0);
  const listener = useRef({ onOpen, onOutdated, onRows });
  listener.current = { onOpen, onOutdated, onRows };
  const [pages] = useState(() => new MapPages({
    changed: () => redraw((n) => n + 1),
    outdated: () => listener.current.onOutdated(),
    rows: (items) => listener.current.onRows(items),
    open: (id) => listener.current.onOpen(id),
  }));
  // The next map after a deletion, or one opened from another window, is not known to the list yet
  if (pages.activeId !== activeMapId) {
    pages.activeId = activeMapId;
    pages.activeIndex = pages.placeOf(activeMapId);
  }

  const [wanted, setWanted] = useState(0);
  const shown = useRef(0);
  useEffect(() => {
    if (!ready) return;
    void pages.read(query, shown.current !== wanted);
    shown.current = wanted;
  }, [pages, query, revision, ready, wanted]);
  useEffect(() => () => pages.stop(), [pages]);

  /** Opens a map from outside the list and scrolls the list to it */
  const show = useCallback((id: string) => {
    listener.current.onOpen(id);
    if (!pages.show(id)) setWanted((n) => n + 1);
  }, [pages]);
  return { pages, show };
}
