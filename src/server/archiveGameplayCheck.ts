import { inEnglish } from '../shared/i18n';
import { COLLIDER_FLOAT_OFFSETS, POLYGON_COLLISION_OFFSETS, SOLDAT_MAP_LIMITS, type PmsSummaryData } from '../shared/pmsParser';

const transformFields = ['x', 'y', 'rotation', 'scaleX', 'scaleY'] as const;
const { maxWaypoints } = SOLDAT_MAP_LIMITS;
const maxConnections = 20;

/** Read the original records. The editor parser omits nonpositive targets and cannot expose an invalid declared count. */
export function checkArchiveGameplay(bytes: Uint8Array, map: PmsSummaryData) {
  const issues: string[] = [];
  const invalidWaypointTargets: number[] = [];
  const offsets = map.gameplayOffsets;
  if (!offsets) throw new Error('Archive gameplay checks require PMS record offsets');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const brokenRows = (first: number, size: number, count: number, fields: readonly number[], used: (record: number) => boolean) => {
    const rows: string[] = [];
    for (let row = 0; row < count; row++) {
      const record = first + row * size;
      if (used(record) && fields.some(field => !Number.isFinite(view.getFloat32(record + field, true)))) rows.push(`#${row + 1}`);
    }
    return rows;
  };
  const polygons = brokenRows(92, 121, map.polygonCount, POLYGON_COLLISION_OFFSETS, () => true);
  if (polygons.length) issues.push(inEnglish('polygons_with_faulty_corners', { n: polygons.length, list: polygons.slice(0, 3).join(', ') }));
  const colliders = brokenRows(offsets.colliders, 16, map.colliderCount, COLLIDER_FLOAT_OFFSETS, record => view.getUint8(record) !== 0);
  if (colliders.length) issues.push(inEnglish('colliders_with_a_faulty_place_or_size', { n: colliders.length, list: colliders.slice(0, 3).join(', ') }));

  // MapFile.IsPropActive and MapGraphics use only active placements on layers 0..2 with a valid style.
  const transformExamples: string[] = [];
  let invalidProps = 0;
  for (let row = 0; row < map.propCount; row++) {
    const record = offsets.props + row * 44;
    if (!view.getUint8(record) || view.getUint8(record + 40) > 2) continue;
    const style = view.getUint16(record + 2, true);
    if (style === 0 || style > map.scenery.length) continue;
    for (let field = 0; field < transformFields.length; field++) {
      const value = view.getFloat32(record + 12 + 4 * field, true);
      if (Number.isFinite(value)) continue;
      invalidProps++;
      if (transformExamples.length < 3) transformExamples.push(`#${row + 1} ${transformFields[field]}=${value}`);
      break;
    }
  }
  if (invalidProps) issues.push(inEnglish('sceneries_with_a_faulty_place_turn', { n: invalidProps, list: transformExamples.join(', ') }));

  if (map.waypointCount > maxWaypoints) {
    issues.push(`Bot waypoints ${map.waypointCount} > ${maxWaypoints}`);
  } else {
    const countExamples: string[] = [];
    let invalidCounts = 0;
    for (let row = 0; row < map.waypointCount; row++) {
      const record = offsets.waypoints + row * 112;
      if (!view.getUint8(record)) continue;
      if (Math.abs(view.getInt32(record + 8, true)) >= 2_000_000
        || Math.abs(view.getInt32(record + 12, true)) >= 2_000_000) continue; // Disabled by PolyMap.LoadData.
      const count = view.getInt32(record + 28, true);
      if (count < 0 || count > maxConnections) {
        invalidCounts++;
        if (countExamples.length < 3) countExamples.push(`#${row + 1}=${count}`);
        continue;
      }
      // AI chooses a physical 1-based slot and skips zero. The stored waypoint id is not used for lookup.
      for (let slot = 0; slot < count; slot++) {
        const at = record + 32 + slot * 4;
        const target = view.getInt32(at, true);
        if (target < 0 || target > map.waypointCount) invalidWaypointTargets.push(at);
      }
    }
    if (invalidCounts) issues.push(inEnglish('bot_waypoints_with_a_wrong_number', { n: invalidCounts, list: countExamples.join(', ') }));
  }
  return { issues, invalidWaypointTargets };
}

/** Apply offsets collected from this exact immutable input before any table changes. Preserve choice weights and padding. */
export function clearInvalidWaypointTargets(source: Buffer, offsets: readonly number[]): Buffer {
  if (!offsets.length) return source;
  const output = Buffer.from(source);
  for (const offset of offsets) output.writeInt32LE(0, offset);
  return output;
}
