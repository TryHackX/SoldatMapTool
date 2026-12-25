import { useEffect, useState, type RefObject } from 'react';
import { getAssetCacheEpoch } from '../renderer/assetLoader';
import { WeatherFrame } from '../renderer/weatherFrame';
import { loadWeatherTexture, type WeatherKind } from '../renderer/weatherTexture';
import { useInView, useLessMotion } from '../utils/sceneryMotion';

export function useWeatherFrame(kind: WeatherKind | null): WeatherFrame | null {
  const epoch = getAssetCacheEpoch();
  const [loaded, setLoaded] = useState<{ epoch: number; frame: WeatherFrame } | null>(null);
  useEffect(() => {
    if (!kind) {
      setLoaded(null);
      return;
    }
    let cancelled = false;
    loadWeatherTexture(kind)
      .then(pixels => {
        if (!cancelled) setLoaded({ epoch, frame: new WeatherFrame(kind, pixels) });
      })
      .catch(error => console.warn('[Weather] Could not load the particle texture:', error));
    return () => { cancelled = true; };
  }, [kind, epoch]);
  return loaded?.epoch === epoch && loaded.frame.kind === kind ? loaded.frame : null;
}

// Keep visibility listeners independent of camera/editor updates. A still frame
// respects reduced motion and can be toggled off using the same toolbar button.
export function useWeatherMotion(active: boolean, target: RefObject<HTMLCanvasElement | null>) {
  const still = useLessMotion();
  return useInView(active && !still, target);
}
