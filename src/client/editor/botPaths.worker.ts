import { layBotPaths } from '@shared/botPaths';
import type { SoldierMap } from '@shared/soldierMotion';

self.onmessage = ({ data }: MessageEvent<SoldierMap>) => self.postMessage(layBotPaths(data)?.waypoints ?? []);
