import { planWallProtection, type WallSettings } from '@shared/wallProtection';
import type { PmsMapData } from '@shared/pmsParser';

self.onmessage = ({data}: MessageEvent<{map:PmsMapData; settings:WallSettings}>) => {
  try { self.postMessage(planWallProtection(data.map,data.settings)); }
  catch (error) { self.postMessage({error:error instanceof Error ? error.message : String(error)}); }
};
