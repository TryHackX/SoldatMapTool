import { render, serve, settle } from './dom';
import type { TestContext } from 'node:test';
import { act, createElement, type ReactNode } from 'react';
import { DEFAULT_RENDER_LAYERS, type RenderLayerVisibility } from '../src/client/renderer/types';
import { useEditorController } from '../src/client/editor/useEditorController';
import { emptySelection } from '../src/client/editor/EditorDocument';
import type { EditorSnapSettings } from '../src/client/editor/types';
import { createPolygonFromPoints } from '../src/shared/pmsCompiler';
import { createEmptyMap } from '../src/shared/emptyMap';
import type { PmsCollider, PmsMapData, PmsPolygon, PmsProp } from '../src/shared/pmsParser';

type Point = { x: number; y: number };
export const triangle = (a: [number, number], b: [number, number], c: [number, number]) =>
  createPolygonFromPoints([a, b, c].map(([x, y]) => ({ x, y })) as [Point, Point, Point]);
/** A scenery picture whose middle is at (x, y). */
export const picture = (x: number, y: number, width: number, height: number, more: Partial<PmsProp> = {}): PmsProp => ({
  index: 0, active: true, style: 1, width, height, x: x - width / 2, y: y - height / 2, rotation: 0, scaleX: 1, scaleY: 1,
  alpha: 255, color: { r: 255, g: 255, b: 255, a: 255 }, level: 1, ...more,
});
export const spawn = (x: number, y: number, team = 0, index = 0) => ({ index, active: true, x, y, team });
export const circle = (x: number, y: number, radius: number): PmsCollider => ({ index: 0, active: true, x, y, radius });
export function mapOf(parts: { polygons?: PmsPolygon[]; props?: PmsProp[]; spawnpoints?: PmsMapData['spawnpoints']; colliders?: PmsCollider[] }): PmsMapData {
  return {
    ...createEmptyMap(), polygons: [], props: [], spawnpoints: [], colliders: [], waypoints: [],
    scenery: [{ index: 1, filename: 'plank.png', date: 0, usedCount: 1 }], ...parts,
  };
}
export const FREE: Partial<EditorSnapSettings> = { snapToGrid: false, snapToVertices: false, snapToEdges: false, smartGuides: false, angleSnap: false };
export const LAYERS: RenderLayerVisibility = { ...DEFAULT_RENDER_LAYERS, showColliders: true, showSpawns: true, showFlags: true, showBonuses: true, showWaypoints: true };

/** The editor on a map, used through the pointer handlers the map view calls and the keys of the page. */
/** `panel` stands beside it on the page. */
export async function openEditor(t: TestContext, map: PmsMapData, zoom = 1, snap: Partial<EditorSnapSettings> = FREE,
  panel: (editor: ReturnType<typeof useEditorController>) => ReactNode = () => null) {
  const server = serve({ '/api/editor/assets': { sceneries: [], textures: [], prefabs: [] } });
  t.after(server.restore);
  let editor!: ReturnType<typeof useEditorController>;
  let layers = LAYERS;
  let draw!: () => Promise<void>;
  const Host = () => {
    editor = useEditorController({ layers, onChangeLayers: next => { layers = next; }, onMetaUpdated: () => {} });
    return editor.snapshot ? panel(editor) : null;
  };
  const page = await render(createElement(Host));
  draw = () => page.rerender(createElement(Host));
  const run = async (work: () => unknown) => {
    const before = layers;
    await act(async () => { await work(); });
    if (layers !== before) await draw();
  };
  await run(() => editor.openMapInEditor({ map }));
  await run(() => editor.setSnap(current => ({ ...current, ...snap })));
  const at = (x: number, y: number, keys: Partial<Record<'shiftKey' | 'altKey' | 'ctrlKey', boolean>> = {}) => ({
    worldX: x, worldY: y, clientX: x * zoom, clientY: y * zoom, button: 0, buttons: 1, shiftKey: false, altKey: false, ctrlKey: false,
    metaKey: false, zoom, ...keys,
  });
  const down = (x: number, y: number, keys?: Parameters<typeof at>[2]) => run(() => { editor.viewportBridge.onPointerDown(at(x, y, keys)); });
  const move = (x: number, y: number, keys?: Parameters<typeof at>[2]) => run(() => editor.viewportBridge.onPointerMove(at(x, y, keys)));
  const up = (x: number, y: number) => run(() => editor.viewportBridge.onPointerUp(at(x, y)));
  await settle();
  return {
    get now() { return editor; },
    get map() { return editor.snapshot!.map; },
    get selection() { return editor.snapshot!.selection; },
    get steps() { return editor.snapshot!.undoStack.length; },
    get said() { return editor.toasts.map(toast => toast.message); },
    get layers() { return layers; },
    act: run, down, move, up,
    show: async (part: Partial<RenderLayerVisibility>) => { layers = { ...layers, ...part }; await draw(); },
    click: async (x: number, y: number, keys?: Parameters<typeof at>[2]) => { await down(x, y, keys); await up(x, y); },
    drag: async (from: [number, number], to: [number, number]) => {
      await down(...from);
      await move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
      await move(...to);
      await up(...to);
    },
    key: (key: string, more: KeyboardEventInit = {}, on: EventTarget = window) =>
      run(() => {
        // Ctrl+V that the page leaves to the browser is followed by what the clipboard holds
        const free = on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
        if (free && key === 'v' && more.ctrlKey) on.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
      }),
    tool: (tool: Parameters<typeof editor.setActiveTool>[0]) => run(() => editor.setActiveTool(tool)),
    select: (part: Partial<ReturnType<typeof emptySelection>>) => run(() => editor.updateSelection({ ...emptySelection(), ...part })),
  };
}
