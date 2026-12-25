import { useCallback, useMemo } from 'react';
import type { PmsMapData } from '@shared/pmsParser';
import { tunnelGateAt, tunnelSectionGates, tunnelTrialRoute } from '@shared/tunnelProject';
import type { EditorOverlayRenderState } from './EditorOverlayPainter';
import { draftOffset } from './tunnelBlueprint';
import type { TunnelWorkspace } from './useTunnelWorkspace';

type Point = { x: number; y: number };

/** What the tunnel tool draws over the map; `held` is the line, or the one knot, that is being dragged. Undefined for other tools. */
export function useTunnelOverlay(active: boolean, map: PmsMapData | undefined, workspace: TunnelWorkspace, held: Point[] | null) {
  const { project, knotIndex, point, preview, sectionIndices, comparing, variant, widthOffset, method, path, draft, shownRun, stop } = workspace;

  const comparesTerrain = widthOffset !== (project?.sections[knotIndex - 1]?.widthOffset ?? 0) || !!variant;
  const gates = useMemo(() => {
    if (!comparing || !project) return undefined;
    const { entry, exit } = tunnelSectionGates(project, knotIndex);
    const { centerline } = tunnelTrialRoute(project);
    return [tunnelGateAt(centerline, entry), tunnelGateAt(centerline, exit)];
  }, [comparing, project, knotIndex]);
  const originalTriangles = useMemo(
    () => (comparesTerrain && preview?.ok && map ? preview.changedIndices.map((i) => map.polygons[i]) : undefined),
    [comparesTerrain, preview, map]
  );
  const triangles = useMemo(() => {
    if (!active || !project || !map) return [];
    return preview?.ok ? preview.changedIndices.map((i) => preview.map.polygons[i]) : sectionIndices.map((i) => map.polygons[i]);
  }, [active, project, preview, sectionIndices, map]);

  const overlay = useCallback((bounds: { left: number; right: number; top: number; bottom: number }): Partial<EditorOverlayRenderState> => {
    const found = method === 'auto' && draft?.validation.ok ? draft : undefined;
    return {
      tunnelSection: project && point ? {
        knots: project.knots, index: knotIndex, handle: held?.[0] ?? point, triangles, originalTriangles,
        preview: !!preview?.ok, invalid: preview?.ok === false, gates,
      } : undefined,
      tunnelRun: shownRun && !held ? { trial: shownRun, stop } : undefined,
      laserPoints: project ? null : held ?? found?.centerline ?? path,
      laserOffset: found && !held ? draftOffset(found, { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 }) : undefined,
      laserPreview: held ? [] : draft?.polygons ?? [],
    };
  }, [project, knotIndex, point, preview, triangles, originalTriangles, gates, method, path, draft, shownRun, stop, held]);
  return active ? overlay : undefined;
}
