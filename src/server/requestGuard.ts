import type { NextFunction, Request, Response } from 'express';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Pictures the game and the application can show. Nothing else is ever served from a library folder. */
const ASSET_IMAGE = /\.(?:bmp|png|gif|jpe?g|webp|tga|dds)$/i;

/**
 * A file of a texture or scenery folder that may be sent to the browser. The folders of map packs hold
 * whatever their author put there: a page or an SVG served from them would run its script as the
 * application itself, with every route open to it.
 */
export function servableAsset(diskName: string): boolean {
  return ASSET_IMAGE.test(diskName);
}

/** Headers for a file that comes from a library folder: shown as a picture, never run as a document */
export function sealAssetResponse(res: Response): void {
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'self'");
}

/**
 * Only this machine may talk to the server: foreign Host headers are rejected (DNS rebinding), and so
 * are requests that another site makes (a random web page must never read files, write files or open
 * dialogs). `blocked` and `foreign` are the two messages. The guard stands before the middleware that reads the
 * language of a request, so a refused request from a foreign site cannot set the language of the application.
 */
export function requestGuard(messages: (req: Request) => { foreign: string; blocked: string }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const text = messages(req);
    const hostHeader = String(req.headers.host || '').toLowerCase();
    const hostName = hostHeader.replace(/:\d+$/, '');
    if (!LOOPBACK_HOSTNAMES.has(hostName)) {
      res.status(403).json({ error: text.foreign });
      return;
    }
    // No page of the application is shown inside a page of another site, and no response is read as
    // another type than the one it is sent with.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    // Images, scripts and links from other pages send no Origin header, but browsers mark them with
    // Sec-Fetch-Site. Requests without the header (typed URLs, scripts such as restart.mjs) stay allowed.
    // Routes match without regard to letter case, so the check must too: /API/… reaches the same handler.
    const fetchSite = req.headers['sec-fetch-site'];
    if (req.path.toLowerCase().startsWith('/api/') && (fetchSite === 'cross-site' || fetchSite === 'same-site')) {
      res.status(403).json({ error: text.blocked });
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let originHost = '';
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        originHost = '';
      }
      if (originHost !== hostHeader) {
        res.status(403).json({ error: text.blocked });
        return;
      }
    }
    next();
  };
}
