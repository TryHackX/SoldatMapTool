import { validDrawingId } from '@shared/mapgen/api';
import { restoreGroups, storedGroups } from '@shared/objectGroups';
import { parsePmsFull, serializePms, soldatCrc32, type PmsMapData } from '@shared/pmsParser';
import { readStudioProjectData, type StudioProjectData } from '@shared/studioProjectData';
import { t } from '../i18n';
import { mapAssetOriginId, rememberAssetOrigin, restoreAssetOrigin } from '../renderer/mapAssetSource';

// Four magic bytes, then four little-endian uint32s: version, JSON size, PMS size, checksum of both payloads.
const MAGIC = 0x50534d53;
const VERSION = 1;
const HEADER_SIZE = 20;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const utf8 = new TextEncoder();

export interface OpenedStudioProject {
  baseName: string;
  map: PmsMapData;
  /** The drawing of the Map AI it was made from. */
  drawing?: string;
}

function validBaseName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 255 &&
    !/[<>:"/\\|?*\u0000-\u001f]/u.test(value) && value !== '.' && value !== '..';
}

function checkSize(total: number, manifestSize: number) {
  if (total > MAX_FILE_BYTES || manifestSize > MAX_MANIFEST_BYTES) {
    throw new Error(t('the_project_file_is_too_large'));
  }
}

function projectMetadata(source: Parameters<typeof readStudioProjectData>[0]) {
  const data = readStudioProjectData(source);
  if (!data) throw new Error(t('the_tunnel_stored_in_this_project'));
  return data;
}

/** What the open map holds beside the .pms, the same in a project file and in a recovery draft. `map` is the one that is
 * written: the groups name the places of their objects in it. */
export function projectDataOf(map: PmsMapData): StudioProjectData {
  return { tunnels: map.editorTunnels, sketch: map.editorSketch, groups: storedGroups(map), overlay: map.editorOverlay, assetMapId: mapAssetOriginId(map) };
}

function attachProjectMetadata(map:PmsMapData, data:StudioProjectData) {
  if (data.tunnels?.length) map.editorTunnels = data.tunnels;
  if (data.sketch) map.editorSketch = data.sketch;
  if (data.overlay) map.editorOverlay = data.overlay;
  if (data.assetMapId) rememberAssetOrigin(map,data.assetMapId);
  return restoreGroups(map, data.groups);
}

export function decodeDraftMap(bytes:Uint8Array, draft:StudioProjectData) {
  const data = projectMetadata(draft);
  return attachProjectMetadata(parsePmsFull(bytes),data);
}

export function encodeProjectFile(
  baseName: string,
  preparedMap: PmsMapData,
  drawing?: string,
): Uint8Array<ArrayBuffer> {
  if (!validBaseName(baseName)) throw new Error(t('the_project_needs_a_valid_map_file_name'));
  const data = projectMetadata({ ...projectDataOf(preparedMap), tunnels: preparedMap.editorTunnels ?? [] });
  const manifest = utf8.encode(JSON.stringify({ baseName, ...data, drawing }));
  const pms = serializePms(preparedMap);
  const length = HEADER_SIZE + manifest.length + pms.length;
  checkSize(length, manifest.length);
  const bytes = new Uint8Array(length);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, MAGIC, true);
  header.setUint32(4, VERSION, true);
  header.setUint32(8, manifest.length, true);
  header.setUint32(12, pms.length, true);
  bytes.set(manifest, HEADER_SIZE);
  bytes.set(pms, HEADER_SIZE + manifest.length);
  header.setUint32(16, soldatCrc32(bytes.subarray(HEADER_SIZE)), true);
  return bytes;
}

export function decodeProjectFile(bytes: Uint8Array): OpenedStudioProject {
  if (bytes.length < HEADER_SIZE) throw new Error(t('choose_a_soldat_map_studio_project'));
  const header = new DataView(bytes.buffer, bytes.byteOffset, HEADER_SIZE);
  if (header.getUint32(0, true) !== MAGIC) throw new Error(t('choose_a_soldat_map_studio_project'));
  if (header.getUint32(4, true) !== VERSION) throw new Error(t('this_version_of_the_program_cannot_open'));
  const manifestSize = header.getUint32(8, true);
  const pmsSize = header.getUint32(12, true);
  checkSize(bytes.length, manifestSize);
  if (!manifestSize || !pmsSize || bytes.length !== HEADER_SIZE + manifestSize + pmsSize ||
      header.getUint32(16, true) !== soldatCrc32(bytes.subarray(HEADER_SIZE))) {
    throw new Error(t('the_project_is_incomplete_or_damaged'));
  }
  let manifest: unknown;
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(HEADER_SIZE, HEADER_SIZE + manifestSize));
    manifest = JSON.parse(json);
  } catch {
    throw new Error(t('the_project_is_incomplete_or_damaged'));
  }
  if (!manifest || typeof manifest !== 'object' || !('baseName' in manifest) || !validBaseName(manifest.baseName)) {
    throw new Error(t('the_project_needs_a_valid_map_file_name'));
  }
  const data = projectMetadata(manifest as Record<string, unknown>);
  let map: PmsMapData;
  try {
    // PMS records keep raw byte views. Keep only their backing bytes for the life of the open map.
    const pms = new Uint8Array(bytes.subarray(HEADER_SIZE + manifestSize));
    map = parsePmsFull(pms);
    if (map.parseWarnings.length) throw new Error();
  } catch {
    throw new Error(t('the_map_stored_inside_the_project'));
  }
  const { drawing } = manifest as { drawing?: unknown };
  return { baseName: manifest.baseName, map: attachProjectMetadata(map,data), ...(validDrawingId(drawing) ? { drawing } : {}) };
}

export async function readProjectFile(file: File): Promise<OpenedStudioProject> {
  checkSize(file.size, 0);
  const project=decodeProjectFile(new Uint8Array(await file.arrayBuffer()));
  await restoreAssetOrigin(project.map,mapAssetOriginId(project.map));
  return project;
}

interface ProjectSaveHandle {
  name: string;
  getFile(): Promise<{ lastModified: number }>;
  createWritable(): Promise<{
    write(data: Blob): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

type SavePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<ProjectSaveHandle>;

/** The file a project was written to, and the time the disk gave it then. */
export interface WrittenProject {
  handle: ProjectSaveHandle;
  baseName: string;
  modified: number;
}

const savePicker = () => (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
/** Without the save window a project is only downloaded, and nobody can tell whether it arrived. */
export const canWriteProjects = () => !!savePicker();

const modifiedTime = (handle: ProjectSaveHandle) => handle.getFile().then(file => file.lastModified, () => NaN);

/** Writes the project again to the file `last` names. Without one, or when that file changed or is gone, a window asks where. */
export async function downloadProjectFile(
  baseName: string,
  preparedMap: PmsMapData,
  last?: WrittenProject | null,
  drawing?: string,
): Promise<WrittenProject | 'download-started' | false> {
  const content = (name: string) => new Blob([encodeProjectFile(name, preparedMap, drawing)], { type: 'application/octet-stream' });
  const write = async (handle: ProjectSaveHandle, writable: Awaited<ReturnType<ProjectSaveHandle['createWritable']>>, name: string, data: Blob) => {
    try {
      await writable.write(data);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
    return { handle, baseName: name, modified: await modifiedTime(handle) };
  };
  // Encoded before the window opens: a map that cannot be stored must not leave an empty file behind
  const blob = content(baseName);
  if (last && await modifiedTime(last.handle) === last.modified) {
    const writable = await last.handle.createWritable().catch(() => null);
    if (writable) return write(last.handle, writable, baseName, blob);
  }
  const fileName = baseName + '.smaproj';
  const picker = savePicker();
  if (!picker) return downloadBlob(blob, fileName);
  let handle: ProjectSaveHandle;
  try {
    handle = await picker.call(window, {
      suggestedName: fileName,
      types: [{ description: 'Soldat Map Studio', accept: { 'application/octet-stream': ['.smaproj'] } }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return false;
    // Embedded browsers can expose the API while disabling pickers for this origin.
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    return downloadBlob(blob, fileName);
  }
  const typed = handle.name.replace(/\.smaproj$/i, '');
  const chosen = validBaseName(typed) ? typed : baseName;
  const data = chosen === baseName ? blob : content(chosen);
  return write(handle, await handle.createWritable(), chosen, data);
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // Browser downloads do not acknowledge the user's final Save/Cancel decision.
  return 'download-started' as const;
}
