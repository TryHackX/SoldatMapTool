type Place = { x: number; y: number } | null;

/** Where the pointer is on the map. Kept outside React's state, because most tools draw nothing when it only moves. */
export type CursorStore = ReturnType<typeof createCursorStore>;

export function createCursorStore() {
  let place: Place = null;
  const listeners = new Set<() => void>();
  return {
    get: () => place,
    set(next: Place) {
      if (next?.x === place?.x && next?.y === place?.y) return;
      place = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
