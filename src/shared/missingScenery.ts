export interface MissingSceneryRequest {
  maps: Array<{ id: string; review?: string }>;
  maxLength: number;
  confirm?: boolean;
}

export interface MissingSceneryRow {
  id: string;
  source: string;
  name: string;
  filename: string | null;
  review: string;
  missing: Array<{ name: string; definitions: number; activeProps: number }>;
  activeProps: number;
  removedProps: number;
  remainingActiveProps: number;
  missingTexture: string | null;
  /** The map was saved without its collision grid; the copy has one */
  madeSolid: boolean;
}

export interface MissingSceneryReport {
  checked: number;
  rows: MissingSceneryRow[];
  errors: Array<{ id: string; error: string }>;
  folder: string | null;
  reportError?: string;
}
