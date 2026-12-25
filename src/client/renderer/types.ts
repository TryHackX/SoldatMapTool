import type { IfExists, ScreenshotFormat } from '@shared/screenshots';

export interface RenderLayerVisibility {
  showBackground: boolean;
  showPolygons: boolean;
  showSmoothEdges: boolean;
  showSceneryBack: boolean;
  showSceneryMid: boolean;
  showSceneryFront: boolean;
  frontSceneryOpacity: number; // 0..1 (e.g. 1.0 = full classic, 0.35 = X-Ray hiding spots!)

  // Classic vs HD rendering style
  preferClassicBmp: boolean;   // True = classic Soldat 1.6 .bmp textures over HD .png overrides
  pixelatedFilter: boolean;    // True = GL_NEAREST crisp pixel art filter

  // Tactical / Editor Overlays
  showFlags: boolean;
  showSpawns: boolean;
  showBonuses: boolean;
  showColliders: boolean;
  showPolyTypes: boolean;
  showWireframe: boolean;
  showOutline: boolean;
  showWaypoints: boolean;
  showGrid: boolean;
}

export const DEFAULT_RENDER_LAYERS: RenderLayerVisibility = {
  showBackground: true,
  showPolygons: true,
  showSmoothEdges: true,
  showSceneryBack: true,
  showSceneryMid: true,
  showSceneryFront: true,
  frontSceneryOpacity: 1.0,

  preferClassicBmp: false,
  pixelatedFilter: false,

  showFlags: false,
  showSpawns: false,
  showBonuses: false,
  showColliders: false,
  showPolyTypes: false,
  showWireframe: false,
  showOutline: false,
  showWaypoints: false,
  showGrid: false,
};

/** The overlays alone: what the main preview, the comparison of near copies and the ratings preview can switch */
export type OverlayLayers = Pick<RenderLayerVisibility,
  'showFlags' | 'showSpawns' | 'showBonuses' | 'showColliders' | 'showPolyTypes' | 'showWireframe' | 'showOutline' | 'showWaypoints' | 'showGrid'>;

/** A preview in a window starts with the flags and the spawn points, so it is clear at once whose side is where */
export const STAGE_OVERLAYS: OverlayLayers = {
  showFlags: true,
  showSpawns: true,
  showBonuses: false,
  showColliders: false,
  showPolyTypes: false,
  showWireframe: false,
  showOutline: false,
  showWaypoints: false,
  showGrid: false,
};

/** Is anything to be drawn over the picture of the map? */
export const anyOverlay = (layers: OverlayLayers): boolean =>
  (Object.keys(STAGE_OVERLAYS) as Array<keyof OverlayLayers>).some((layer) => layers[layer]);

export interface FullSizeExportSettings {
  scale: number;                      // 1.0 = 100% Full Size View, 0.5 = 50%, 2.0 = 200%
  width?: number;                     // Instead of the scale: the width of the picture in pixels
  boundsMode: 'poly' | 'full';        // 'poly' = polygon bounds, 'full' = polygons + scenery + spawns
  paddingPx: number;                  // World padding around bounds (e.g. 64px)
  format: ScreenshotFormat;
  layers: RenderLayerVisibility;      // Which layers/overlays to bake into the 100% screenshot
  outlineColor?: string;              // One colour for the outline layer; without it that of each polygon type
  includeWatermark: boolean;          // Optional subtle map title & dimensions badge
  subfolderMode: 'none' | 'prefix' | 'mode'; // Optional automatic subfolder organization
  ifExists: IfExists;                 // What to do when a picture of that name is in the folder already
  customFolder?: string;              // Optional custom output directory on disk
}
