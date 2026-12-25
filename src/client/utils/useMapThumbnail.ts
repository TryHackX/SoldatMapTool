import { useEffect, useState } from 'react';
import { drawThumbnail, generateAndCacheThumbnail } from '../renderer/FullSizeExporter';
import type { PmsMapData } from '@shared/pmsParser';
import { fetchAndParseMap } from './mapCache';
import { thumbnailUrl, thumbnailUrls as resolvedUrls } from '../renderer/mapAssetSource';

interface ThumbJob {
  isCancelled: () => boolean;
  run: () => Promise<void>;
}

// The last card asked for is drawn first and the oldest are dropped, so fast scrolling draws what is on the screen
const MAX_PENDING_JOBS = 28;
const thumbStack: ThumbJob[] = [];
// Jobs pushed out of the full stack. A card that is still mounted (e.g. a big screen showing more than
// MAX_PENDING_JOBS cards) gets its job back once the stack drains, instead of waiting forever.
let deferredJobs: ThumbJob[] = [];
let running = false;

function enqueueJob(job: ThumbJob) {
  if (thumbStack.length >= MAX_PENDING_JOBS) {
    const dropped = thumbStack.shift(); // Oldest (most likely off-screen) job
    if (dropped && !dropped.isCancelled()) deferredJobs.push(dropped);
    if (deferredJobs.length > 512) deferredJobs = deferredJobs.filter((j) => !j.isCancelled());
  }
  thumbStack.push(job);
}

async function drainStack() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      if (thumbStack.length === 0) {
        const revived = deferredJobs.filter((j) => !j.isCancelled());
        deferredJobs = [];
        if (revived.length === 0) break;
        for (const j of revived) enqueueJob(j);
      }
      // Pop most recently visible card (LIFO)
      const job = thumbStack.pop();
      if (!job || job.isCancelled()) continue;
      try {
        await job.run();
      } catch {
        // A single broken map must not stop the queue; its card keeps the placeholder
      }
      // Yield frame so UI scrolling stays locked at 60 FPS
      await new Promise((r) => setTimeout(r, 14));
    }
  } finally {
    running = false;
  }
}

export interface MapThumbnailState {
  url: string | null;
  failed: boolean;
}

export function useMapThumbnail(
  mapId: string,
  crc32: number,
  /** Undefined when only the server knows: it is asked before a picture is drawn */
  hasThumbnailOnDisk?: boolean
): MapThumbnailState {
  const unsignedCrc = crc32 >>> 0;
  const serverUrl = thumbnailUrl(unsignedCrc,mapId);

  const [url, setUrl] = useState<string | null>(() => {
    if (hasThumbnailOnDisk) return serverUrl;
    return resolvedUrls.get(serverUrl) ?? null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);

    if (hasThumbnailOnDisk) {
      resolvedUrls.set(serverUrl, serverUrl);
      setUrl(serverUrl);
      return;
    }

    const cached = resolvedUrls.get(serverUrl);
    if (cached) {
      setUrl(cached);
      return;
    }

    setUrl(null);
    let cancelled = false;
    let temporaryUrl: string | null = null;

    const job: ThumbJob = {
      isCancelled: () => cancelled,
      run: async () => {
        if (cancelled) return;
        const already = resolvedUrls.get(serverUrl);
        if (already) {
          if (!cancelled) setUrl(already);
          return;
        }
        try {
          if (hasThumbnailOnDisk === undefined && (await fetch(serverUrl)).ok) {
            resolvedUrls.set(serverUrl, serverUrl);
            if (!cancelled) setUrl(serverUrl);
            return;
          }
          const parsed = await fetchAndParseMap(mapId);
          if (cancelled) return;
          const generatedUrl = await generateAndCacheThumbnail(parsed, unsignedCrc, mapId);
          if (generatedUrl) {
            if (generatedUrl.startsWith('blob:')) {
              if (cancelled) { URL.revokeObjectURL(generatedUrl); return; }
              temporaryUrl = generatedUrl;
            } else resolvedUrls.set(serverUrl, generatedUrl);
            if (!cancelled) setUrl(generatedUrl);
          } else if (!cancelled) {
            setFailed(true);
          }
        } catch (err) {
          if (!cancelled) setFailed(true);
          throw err;
        }
      },
    };

    enqueueJob(job);
    drainStack();

    return () => {
      cancelled = true;
      if (temporaryUrl) URL.revokeObjectURL(temporaryUrl);
    };
  }, [mapId, unsignedCrc, hasThumbnailOnDisk, serverUrl]);

  return { url, failed };
}

/** A small picture of a map that is in no library, drawn in turn with the thumbnails and gone with the card. Undefined when it cannot be drawn. */
export function useDrawnPicture(key: string, load: () => Promise<PmsMapData>): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(null);
  useEffect(() => {
    let cancelled = false, drawn = '';
    setUrl(null);
    enqueueJob({
      isCancelled: () => cancelled,
      run: async () => {
        const blob = await load().then(drawThumbnail).catch(() => null);
        if (cancelled) return;
        if (blob) drawn = URL.createObjectURL(blob);
        setUrl(drawn || undefined);
      },
    });
    drainStack();
    return () => {
      cancelled = true;
      if (drawn) URL.revokeObjectURL(drawn);
    };
  }, [key]);
  return url;
}
