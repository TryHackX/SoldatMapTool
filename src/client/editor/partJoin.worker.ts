import { joinPart, type JoinJob } from './partJoin';

self.onmessage = ({ data }: MessageEvent<JoinJob>) => self.postMessage(joinPart(data));
