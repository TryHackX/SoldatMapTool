import { drawReach, type ReachRequest } from './reachPicture';

self.onmessage = ({ data }: MessageEvent<ReachRequest>) => {
  const picture = drawReach(data);
  self.postMessage(picture, { transfer: [picture.cells.buffer] });
};
