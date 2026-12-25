/**
 * The map-source filter after a finished scan. A removed folder leaves its ID selected (and persisted), which would
 * hide every map, and with a single source left the sidebar has no buttons to clear it, so the filter is dropped.
 * Returns the same array when nothing changes, so the library query keeps its identity.
 */
export function validSourceSelection(selected: string[], sources: Array<{ id: string }>): string[] {
  if (selected.length === 0) return selected;
  const known = new Set(sources.map((s) => s.id));
  const kept = sources.length > 1 ? selected.filter((id) => known.has(id)) : [];
  return kept.length === selected.length ? selected : kept;
}
