import type { RgbaColor } from '@shared/soldatConstants';
import type { TextKey } from '../i18n';

/** What the terrain effects begin with: the fields of the Inspector and the commands of the palette */
export const CRUST_PRESETS: Record<
  'grass' | 'snow' | 'ice' | 'dirt',
  { label: TextKey; topColor: RgbaColor; bottomColor: RgbaColor; polyType: number }
> = {
  grass: {
    label: 'grass',
    topColor: { r: 92, g: 196, b: 84, a: 255 },
    bottomColor: { r: 44, g: 98, b: 46, a: 255 },
    polyType: 0,
  },
  snow: {
    label: 'snow_2',
    topColor: { r: 245, g: 250, b: 255, a: 255 },
    bottomColor: { r: 168, g: 192, b: 218, a: 255 },
    polyType: 0,
  },
  ice: {
    label: 'ice',
    topColor: { r: 165, g: 235, b: 255, a: 255 },
    bottomColor: { r: 82, g: 158, b: 212, a: 255 },
    polyType: 4,
  },
  dirt: {
    label: 'dirt',
    topColor: { r: 168, g: 124, b: 82, a: 255 },
    bottomColor: { r: 92, g: 64, b: 42, a: 255 },
    polyType: 0,
  },
};

export const CRUST_THICKNESS = 10;
export const RELIEF = { lightAngleDeg: -55, contrast: 0.38 };
export const ISLAND = { width: 220, height: 120, segments: 14, roughness: 0.35, flatTop: true, addGrassCrust: true };
