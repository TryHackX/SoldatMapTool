import type { RgbaColor } from '@shared/soldatConstants';

/** What the terrain effects begin with: the fields of the Inspector and the commands of the palette */
export const CRUST_PRESETS: Record<
  'grass' | 'snow' | 'ice' | 'dirt',
  { labelEn: string; topColor: RgbaColor; bottomColor: RgbaColor; polyType: number }
> = {
  grass: {
    labelEn: 'Grass',
    topColor: { r: 92, g: 196, b: 84, a: 255 },
    bottomColor: { r: 44, g: 98, b: 46, a: 255 },
    polyType: 0,
  },
  snow: {
    labelEn: 'Snow',
    topColor: { r: 245, g: 250, b: 255, a: 255 },
    bottomColor: { r: 168, g: 192, b: 218, a: 255 },
    polyType: 0,
  },
  ice: {
    labelEn: 'Ice',
    topColor: { r: 165, g: 235, b: 255, a: 255 },
    bottomColor: { r: 82, g: 158, b: 212, a: 255 },
    polyType: 4,
  },
  dirt: {
    labelEn: 'Dirt',
    topColor: { r: 168, g: 124, b: 82, a: 255 },
    bottomColor: { r: 92, g: 64, b: 42, a: 255 },
    polyType: 0,
  },
};

export const CRUST_THICKNESS = 10;
export const RELIEF = { lightAngleDeg: -55, contrast: 0.38 };
export const ISLAND = { width: 220, height: 120, segments: 14, roughness: 0.35, flatTop: true, addGrassCrust: true };
