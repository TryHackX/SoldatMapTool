import { useEffect, useState } from 'react';
import type { IndexMetaResponse, MapQueryRequest } from '@shared/apiTypes';
import { cleanView, viewName, type SavedView } from '@shared/savedViews';
import { t } from '../i18n';
import { jobRequest, postJob } from './jobRequest';
import { reasonOf } from './mapCache';
import type { useLibraryFilters } from './useLibraryFilters';

type Sort = Required<Pick<MapQueryRequest, 'sortField' | 'sortDir'>>;
type Views = { views: SavedView[] };
const ROUTE = '/api/library/views';

/** The views of the library he keeps under a name: filters, order and search text */
export function useSavedViews({ filters, sort, setSort, meta, say }: {
  filters: ReturnType<typeof useLibraryFilters>;
  sort: Sort;
  setSort: (sort: Sort) => void;
  meta: IndexMetaResponse | null;
  /** Tells him something in a sentence */
  say: (text: string) => void;
}) {
  const [views, setViews] = useState<SavedView[]>([]);
  useEffect(() => { jobRequest<Views>(ROUTE).then((answer) => setViews(answer.views)).catch(() => { /* Asked for again with the next change */ }); }, []);

  const change = async (request: Promise<Views>) => {
    try {
      setViews((await request).views);
      return true;
    } catch (err) {
      say(t('The saved views could not be changed: {reason}', { reason: reasonOf(err) }));
      return false;
    }
  };
  // Two views are the same when they show the same, however they came about
  const shows = (view: object) => JSON.stringify({ ...cleanView({ ...view, name: '-', names: undefined }, '-') });
  const now = shows({ filters: filters.remembered, ...sort });

  return {
    views,
    /** The view the list shows */
    open: views.find((view) => shows(view) === now)?.id,
    /** A name for what the list shows, empty while it shows everything */
    suggested: viewName(filters.active.map(({ label }) => label).join(' · ') || filters.searchQuery),
    show: (view: SavedView) => {
      const gone = filters.openView(view);
      setSort({ sortField: view.sortField, sortDir: view.sortDir });
      if (gone.length) say(t('“{view}” is open without what is no longer there: {names}.', { view: view.name, names: gone.join(', ') }));
    },
    save: (name: string) => {
      const { selectedModeGroupIds, selectedSourceIds } = filters;
      const names = [...(meta?.modeGroups ?? []).filter(({ id }) => selectedModeGroupIds.includes(id)).map(({ id, name }) => [id, name]),
        ...(meta?.sources ?? []).filter(({ id }) => selectedSourceIds.includes(id)).map(({ id, label }) => [id, label])];
      return change(postJob<Views>(ROUTE, { name, filters: filters.remembered, ...sort, names: Object.fromEntries(names) }));
    },
    rename: (id: string, name: string) => change(postJob<Views>(`${ROUTE}/${encodeURIComponent(id)}`, { name })),
    remove: (id: string) => change(jobRequest<Views>(`${ROUTE}/${encodeURIComponent(id)}`, { method: 'DELETE' })),
  };
}
