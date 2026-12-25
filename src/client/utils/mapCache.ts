import {
  ExtraMapSource,
  IndexMetaResponse,
  MapCompactEntry,
  MapIndexEntry,
  MapQueryRequest,
  MapQueryResponse,
  MapUserDataPatch,
  MapUserDataResponse,
  ScanProgressStatus,
} from '@shared/apiTypes';
import { parsePmsFull, PmsMapData } from '@shared/pmsParser';
import { BuiltinPrefixOverrides, CustomPrefixRule } from '@shared/prefixUtils';
import { locale, t, tText } from '../i18n';
import { setMapAssetSource, thumbnailUrls } from '../renderer/mapAssetSource';
import { jobRequest, postJob } from './jobRequest';

const parsedMapLru = new Map<string, PmsMapData>();
const inFlight = new Map<string, Promise<PmsMapData>>();
const MAX_CACHED_MAPS = 25;
let cacheGeneration = 0;

const mapDetailsLru = new Map<string, MapIndexEntry>();
const MAX_CACHED_DETAILS = 60;

export function clearClientMapCaches(): void {
  cacheGeneration++;
  inFlight.clear();
  parsedMapLru.clear();
  thumbnailUrls.clear();
  mapDetailsLru.clear();
}

export async function fetchAndParseMap(mapId: string): Promise<PmsMapData> {
  if (parsedMapLru.has(mapId)) {
    const data = parsedMapLru.get(mapId)!;
    parsedMapLru.delete(mapId);
    parsedMapLru.set(mapId, data);
    return data;
  }

  if (inFlight.has(mapId)) {
    return inFlight.get(mapId)!;
  }

  const generation = cacheGeneration;
  const promise = (async () => {
    const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}/raw`);
    if (!res.ok) {
      throw Object.assign(new Error(t('Could not load the map file {id} ({status})', { id: mapId, status: res.status })), { status: res.status });
    }
    const buf = await res.arrayBuffer();
    const parsed = parsePmsFull(buf);
    setMapAssetSource(parsed,mapId,res.headers.get('X-Soldat-Asset-Scope'));

    if (generation !== cacheGeneration) return parsed;
    if (parsedMapLru.size >= MAX_CACHED_MAPS) {
      const oldestKey = parsedMapLru.keys().next().value;
      if (oldestKey !== undefined) {
        parsedMapLru.delete(oldestKey);
      }
    }
    parsedMapLru.set(mapId, parsed);
    return parsed;
  })();

  inFlight.set(mapId, promise);
  try {
    return await promise;
  } finally {
    if (inFlight.get(mapId) === promise) inFlight.delete(mapId);
  }
}

export async function fetchMapDetails(mapId: string): Promise<MapIndexEntry> {
  if (mapDetailsLru.has(mapId)) {
    const hit = mapDetailsLru.get(mapId)!;
    mapDetailsLru.delete(mapId);
    mapDetailsLru.set(mapId, hit);
    return hit;
  }
  const generation = cacheGeneration;
  const res = await fetch(`/api/maps/${encodeURIComponent(mapId)}/details`);
  if (!res.ok) {
    throw new Error(t('Could not load the details of map {id} ({status})', { id: mapId, status: res.status }));
  }
  const entry: MapIndexEntry = await res.json();
  if (generation !== cacheGeneration) return entry;
  if (mapDetailsLru.size >= MAX_CACHED_DETAILS) {
    const oldest = mapDetailsLru.keys().next().value;
    if (oldest !== undefined) mapDetailsLru.delete(oldest);
  }
  mapDetailsLru.set(mapId, entry);
  return entry;
}

/** The reason of a failure for a sentence of the page. Browsers say only "Failed to fetch" when nothing answers. */
export function reasonOf(err: unknown): string {
  if (err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) return t('the program does not answer. Is its window still open?');
  return tText(err instanceof Error ? err.message : String(err));
}

/** Sets the favourite flag and/or tags of one map; the cached details of that map are updated too */
export async function updateMapUserData(mapId: string, patch: MapUserDataPatch): Promise<MapUserDataResponse> {
  const generation = cacheGeneration;
  const data = await postJob<MapUserDataResponse>(`/api/maps/${encodeURIComponent(mapId)}/user-data`, patch);
  const cached = mapDetailsLru.get(mapId);
  if (cached && generation === cacheGeneration) mapDetailsLru.set(mapId, { ...cached, favorite: data.favorite, tags: data.tags });
  return data;
}

export async function fetchIndexMeta(forceRefresh = false): Promise<IndexMetaResponse> {
  const meta = await jobRequest<IndexMetaResponse>(`/api/index/meta${forceRefresh ? '?refresh=1' : ''}`);
  if (forceRefresh) clearClientMapCaches();
  return meta;
}

export const fetchScanStatus = () => jobRequest<ScanProgressStatus>('/api/scan/status');

export const queryMapsPage = (req: MapQueryRequest, signal?: AbortSignal) =>
  postJob<MapQueryResponse>('/api/maps/query', req, signal);

export async function queryMatchingMapIds(req: MapQueryRequest): Promise<string[]> {
  return (await postJob<{ ids: string[] }>('/api/maps/query-ids', req)).ids;
}

export async function queryMatchingMapCompacts(req: MapQueryRequest): Promise<MapCompactEntry[]> {
  return (await postJob<{ items: MapCompactEntry[] }>('/api/maps/query-compacts', req)).items;
}

export const saveCustomPrefixRules = (customRules: CustomPrefixRule[], builtinPrefixOverrides: BuiltinPrefixOverrides) =>
  postJob<IndexMetaResponse>('/api/prefix-rules', { customRules, builtinPrefixOverrides });

export async function saveAppConfig(
  soldatPath: string,
  extraSources: ExtraMapSource[]
): Promise<IndexMetaResponse> {
  const meta = await postJob<IndexMetaResponse>('/api/config', { soldatPath, extraSources });
  clearClientMapCaches();
  return meta;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  const digits = val >= 100 || i === 0 ? 0 : 1;
  return `${val.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false })} ${units[i]}`;
}

/** Says itself when the folder cannot be opened, so that no caller has to. */
export async function openPathInExplorer(targetPath: string): Promise<void> {
  try {
    await postJob('/api/system/open-path', { path: targetPath });
  } catch (err) {
    window.alert(t('Could not open the folder: {error}', { error: reasonOf(err) }));
  }
}

async function pickSystemPath(url: string, body: unknown): Promise<string | null> {
  try {
    return (await postJob<{ path?: string }>(url, body)).path || null;
  } catch (err) {
    // e.g. Linux without zenity / kdialog: say why nothing opened (the path can still be typed in)
    window.alert(reasonOf(err));
    return null;
  }
}

export function pickSystemFolder(description: string): Promise<string | null> {
  return pickSystemPath('/api/system/pick-folder', { description });
}

export function pickSystemFile(): Promise<string | null> {
  return pickSystemPath('/api/system/pick-file', {});
}
