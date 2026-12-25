import { useCallback } from 'react';
import type { EditorAssetCatalogResponse } from '@shared/apiTypes';
import { oneOfEachPair } from '@shared/bothHalves';
import { isKnownFile, type MapValidationIssue } from '@shared/mapValidator';
import { computeWorldAlignedUv } from '@shared/pmsCompiler';
import type { PmsPolygon, PmsVertex } from '@shared/pmsParser';
import { sealPolyJunction } from '@shared/polyJunctions';
import type { RgbaColor } from '@shared/soldatConstants';
import { applyDirectionalReliefShading, generateProceduralIsland, generateSurfaceCrust, subdividePolygons } from '@shared/terrainGenerator';
import { t, tp } from '../i18n';
import { deleteSelection, emptySelection, makePolygonsClockwise, repairPolygonNormals } from './EditorDocument';
import { safeRepairs } from './safeRepairs';
import type { EditorPlacementDefaults } from './types';
import type { EditorCore } from './useEditorCore';

function confirmWholeMap(action: string): boolean {
  return window.confirm(
    t('Nothing is selected. Apply "{action}" to every polygon of the map? (Undo can revert it.)', { action })
  );
}

/** What the panels do with polygons: repairs, textures, crust, light and shade, finer triangles and islands */
export function useTerrainCommands({ docRef, notify, unlocked, changeable, commitMutation }: EditorCore, {
  texDims, solidTexture, assetCatalog, placement, getViewCenter, insertGeneratedPolygons,
}: {
  texDims: { w: number; h: number };
  solidTexture: boolean;
  assetCatalog: EditorAssetCatalogResponse | null;
  placement: EditorPlacementDefaults;
  getViewCenter: () => { x: number; y: number } | null;
  insertGeneratedPolygons: (added: PmsPolygon[], label: string) => boolean;
}) {
  // World-aligned UV reset helper for selected polygons
  const resetSelectedPolygonsUvWorldAligned = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    const chosen = changeable({ ...emptySelection(), polygons: st.selection.polygons });
    if (!chosen) return;
    const nextPolygons = [...st.map.polygons];
    for (const pi of chosen.polygons) {
      const poly = nextPolygons[pi];
      if (!poly) continue;
      const nextVerts = poly.vertices.map((v) => {
        const uv = computeWorldAlignedUv(v.x, v.y, texDims.w, texDims.h);
        return { ...v, u: uv.u, v: uv.v };
      }) as [PmsVertex, PmsVertex, PmsVertex];
      // Colour / texture-only edit: keeping `raw` keeps the file's collision normals (see prepareMapForSave)
      nextPolygons[pi] = { ...poly, vertices: nextVerts };
    }
    commitMutation('Align the textures of polygons to the map', { ...st.map, polygons: nextPolygons });
  }, [texDims, changeable, commitMutation]);

  const flipSelectedPolygonsWinding = useCallback(() => {
    const doc = docRef.current;
    if (!doc || !unlocked(['polygons'])) return;
    const st = doc.getSnapshot();
    // Without a selection every counter-clockwise triangle of the map is fixed
    const targets =
      st.selection.polygons.length > 0 ? st.selection.polygons : st.map.polygons.map((_, i) => i);
    const { nextMap, fixed } = makePolygonsClockwise(st.map, targets);
    if (fixed === 0) return notify('info', t('All polygons are clockwise already'));
    if (st.selection.polygons.length === 0 && !confirmWholeMap(t('Make polygons clockwise'))) return;
    if (!commitMutation('Make polygons clockwise', nextMap)) return;
    notify('success', tp(fixed, 'Made {count} polygon clockwise', 'Made {count} polygons clockwise'));
  }, [unlocked, notify, commitMutation]);

  // "Fix" buttons of the validation panel
  const applyValidationFix = useCallback(
    (fix: NonNullable<MapValidationIssue['fix']>) => {
      const doc = docRef.current;
      if (!doc) return;
      const st = doc.getSnapshot();
      const valid = fix.polygons.filter((i) => i >= 0 && i < st.map.polygons.length);
      if (valid.length === 0 || !unlocked(['polygons'])) return;
      if (fix.kind === 'seal_junction') {
        const nextMap = sealPolyJunction(st.map, fix.x, fix.y);
        if (nextMap !== st.map) commitMutation('Seal polygon junction', nextMap);
        return;
      }
      if (fix.kind === 'repair_normals') {
        const { nextMap, fixed } = repairPolygonNormals(st.map, valid);
        if (fixed > 0 && commitMutation('Work out the collision edges again', nextMap)) {
          notify('success', tp(fixed, 'Fixed {count} polygon', 'Fixed {count} polygons'));
        }
        return;
      }
      // Alone: of two polygons lying on each other either may be the counterpart of one that is deleted on the other half
      const nextMap = deleteSelection(st.map, { ...emptySelection(), polygons: valid });
      if (commitMutation('Delete polygons', nextMap, emptySelection(), undefined, { alone: true })) {
        notify('success', tp(valid.length, 'Deleted {count} polygon', 'Deleted {count} polygons'));
      }
    },
    [notify, unlocked, commitMutation]
  );

  /** What "Repair everything safe" would do to the map as it is */
  const findSafeRepairs = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return null;
    const known = new Set(assetCatalog?.sceneries.map((item) => item.name.toLowerCase()));
    return safeRepairs(doc.getSnapshot().map, (file) => known.size > 0 && !isKnownFile(known, file), solidTexture);
  }, [assetCatalog, solidTexture]);

  const repairEverythingSafe = useCallback(() => {
    const doc = docRef.current;
    const found = findSafeRepairs();
    if (!doc || !found) return;
    if (found.map === doc.getSnapshot().map) return notify('info', t('There is nothing to repair here without a trace in the picture.'));
    const { normals, empty, copies, scenery } = found;
    if (normals + empty + copies > 0 && !unlocked(['polygons'])) return;
    // The rows behind a deleted polygon move up, so a selection by row number would point at others
    if (!commitMutation('Repair everything safe', found.map, empty + copies > 0 ? emptySelection() : undefined, undefined, { alone: true })) return;
    const list = [
      normals && tp(normals, '{n} polygon with wrong collision edges', '{n} polygons with wrong collision edges'),
      empty && tp(empty, '{n} polygon without area', '{n} polygons without area'),
      copies && tp(copies, '{n} double polygon', '{n} double polygons'),
      scenery && tp(scenery, '{n} unused entry of a missing picture', '{n} unused entries of missing pictures'),
    ].filter(Boolean).join(', ');
    notify('success', t('Repaired: {list}. Undo with Ctrl+Z.', { list }));
  }, [findSafeRepairs, notify, unlocked, commitMutation]);

  // A crust of grass, snow or ice along the upper edges
  const applySurfaceCrust = useCallback(
    (opts: { thickness: number; topColor: RgbaColor; bottomColor: RgbaColor; polyType: number }) => {
      const doc = docRef.current;
      if (!doc || !unlocked(['polygons'])) return;
      const st = doc.getSnapshot();
      if (st.selection.polygons.length === 0 && !confirmWholeMap(t('Top layer'))) return;
      const targetIndices =
        st.selection.polygons.length > 0
          ? st.selection.polygons
          : st.map.polygons.map((_, i) => i);
      const crust = generateSurfaceCrust(st.map, st.mirror ? oneOfEachPair(st.map, st.mirror, targetIndices) : targetIndices, {
        thickness: opts.thickness,
        topColor: opts.topColor,
        bottomColor: opts.bottomColor,
        crustPolyType: opts.polyType,
        texWidth: texDims.w,
        texHeight: texDims.h,
      });
      insertGeneratedPolygons(crust, 'Add a top layer');
    },
    [texDims, insertGeneratedPolygons, unlocked]
  );

  // Light and shade from one direction on the selected polygons, or on all
  const applyReliefShading = useCallback(
    (opts: { lightAngleDeg: number; contrast: number }) => {
      const doc = docRef.current;
      if (!doc || !unlocked(['polygons'])) return;
      const st = doc.getSnapshot();
      if (st.selection.polygons.length === 0 && !confirmWholeMap(t('3D relief shading'))) return;
      const targetIndices =
        st.selection.polygons.length > 0
          ? st.selection.polygons
          : st.map.polygons.map((_, i) => i);
      if (targetIndices.length === 0) return;
      const nextMap = applyDirectionalReliefShading(st.map, targetIndices, {
        sunAngleDeg: opts.lightAngleDeg,
        contrast: opts.contrast,
      });
      commitMutation('3D shading', nextMap);
    },
    [unlocked, commitMutation]
  );

  // Subdivide selected triangles 1 -> 4 for smooth vertex painting & terrain sculpting
  const handleSubdividePolygons = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const st = doc.getSnapshot();
    const chosen = changeable({ ...emptySelection(), polygons: st.selection.polygons });
    if (!chosen) return;
    const res = subdividePolygons(st.map, chosen.polygons);
    commitMutation('Divide polygons', res.nextMap, { ...emptySelection(), polygons: res.newIndices });
  }, [changeable, commitMutation]);

  // Generate & insert a procedural jagged floating island / rock cluster
  const handleGenerateProceduralIsland = useCallback(
    (opts: {
      width: number;
      height: number;
      segments: number;
      roughness: number;
      seed: number;
      flatTop: boolean;
      addGrassCrust: boolean;
    }) => {
      const doc = docRef.current;
      if (!doc) return;
      const st = doc.getSnapshot();
      const center = getViewCenter();
      const cx = center?.x ?? (st.map.polyBounds.left + st.map.polyBounds.right) * 0.5;
      const cy = center?.y ?? (st.map.polyBounds.top + st.map.polyBounds.bottom) * 0.5;
      const polys = generateProceduralIsland({
        centerX: cx,
        centerY: cy,
        width: opts.width,
        height: opts.height,
        segments: opts.segments,
        roughness: opts.roughness,
        seed: opts.seed,
        flatTop: opts.flatTop,
        polyType: placement.polyType,
        topColor: placement.polyColor,
        bottomColor: {
          r: Math.round(placement.polyColor.r * 0.42),
          g: Math.round(placement.polyColor.g * 0.42),
          b: Math.round(placement.polyColor.b * 0.42),
          a: placement.polyColor.a,
        },
        addGrassCrust: opts.addGrassCrust,
        texWidth: texDims.w,
        texHeight: texDims.h,
      });
      insertGeneratedPolygons(polys, 'Make an island');
    },
    [placement.polyType, placement.polyColor, texDims, insertGeneratedPolygons, getViewCenter]
  );

  return {
    resetSelectedPolygonsUvWorldAligned, flipSelectedPolygonsWinding, applyValidationFix, findSafeRepairs, repairEverythingSafe, applySurfaceCrust, applyReliefShading,
    handleSubdividePolygons, handleGenerateProceduralIsland,
  };
}
