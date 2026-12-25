import { DEFAULT_TUNNEL, type TunnelPoint, type TunnelSettings } from '../../src/shared/climbTunnel';
import { sketchExample, tunnelKnots } from '../../src/client/editor/tunnelBlueprint';

export const TESTED_TUNNELS = {
  spiral: { name: 'ctf_kz_spirala_240', seed: 240, palette: 'amethyst' },
  winding: { name: 'ctf_kz_serpentyna_1617', seed: 1617, palette: 'glacier' },
  hills: { name: 'ctf_kz_pagorki_1729', seed: 1729, palette: 'moss' },
  caldera: { name: 'ctf_kz_kaldera_197', seed: 197, palette: 'ember' },
} as const;

export type TestedTunnel = keyof typeof TESTED_TUNNELS;

export function spiralPath(width: number): TunnelPoint[] {
  return tunnelKnots(Array.from({ length: 111 }, (_, i) => {
    const u = i / 110, angle = u * Math.PI * 4.3, radius = width * (6.7 - 5.4 * u);
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
  }));
}

/** Reproducible starting maps. An imported library profile would change their geometry. */
export function loadTestedTunnel(key: TestedTunnel) {
  const example = TESTED_TUNNELS[key];
  const settings: TunnelSettings = {
    ...DEFAULT_TUNNEL,
    seed: example.seed,
    palette: example.palette,
    profileSource: 'builtin',
    length: 'long',
    direction: 'winding',
    clearance: 118,
    roughness: 60,
  };
  if (key === 'caldera') {
    // Two asymmetric shafts, a narrow saddle and an ice gallery. Each bend stays editable.
    const path = [
      [-540,300],[-420,270],[-260,322],[-60,312],[95,198],[260,254],[425,200],[488,102],[489,10],
      [433,-40],[290,-60],[106,0],[-60,-24],[-100,-107],[-210,-152],[-327,-99],[-438,-143],
      [-499,-252],[-480,-340],[-377,-398],[-230,-327],[-100,-316],[50,-396],[220,-340],[354,-396],[534,-370],
    ].map(([x,y]) => ({x,y}));
    const cave: TunnelSettings = {
      ...settings, rockStyle:'karst', chamberLayout:'varied', decorationBudget:130, clearance:112,
      roughness:67, deadly:7, hurt:6, bounce:18,
    };
    return {settings:cave, path, name:example.name, method:'draw' as const};
  }
  if (key !== 'hills') {
    Object.assign(settings, {
      difficulty: 'relaxed', clearance: 96, roughness: key === 'spiral' ? 30 : 24,
      spikes: false, lowCeilings: false, ice: false, deadly: 0, hurt: 0, bounce: 0,
    });
  }
  const path = key === 'winding' ? [] : key === 'spiral' ? spiralPath(settings.clearance) : sketchExample({ x: 0, y: 0 }, settings.clearance);
  return { settings, path, name: example.name, method: key === 'winding' ? 'auto' as const : 'draw' as const };
}
