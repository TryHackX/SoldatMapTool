export type ListPosition = {
  offset: number;
  state: 'all' | 'rated' | 'unrated';
  search: string;
  skipped: string[];
  resumeId?: string;
  view: 'rows' | 'preview' | 'queue';
};

export type SavedListInfo = {
  id: string;
  name: string;
  version: number;
  updatedAt: number;
  lines: number;
  position: ListPosition;
};

export type SavedRatingList = SavedListInfo & { list: string };
