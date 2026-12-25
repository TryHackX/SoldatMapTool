import { smoothFloors, type FloorsToSmooth } from '@shared/stuckPlaces';

self.onmessage = ({ data }: MessageEvent<FloorsToSmooth>) => self.postMessage(smoothFloors(data));
