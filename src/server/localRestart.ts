import type express from 'express';
import type { Server, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { t } from './i18n';
import { closePickers } from './platform';

/** How long a restart waits for answers that only read, and for those that may write files. */
const READING_MS = 5_000, WRITING_MS = 600_000;
/** An answer whose page has gone away may never be sent, but the work for it may go on this long. */
const LEFT_ALONE_MS = 60_000;
/** Windows for choosing a folder or a file: they write nothing and may stay open for hours. */
const PICKER = /^\/api\/system\/pick-/i;

/** `atWork` names what a restart would cut off. It is asked about first, unless the request carries `force`. */
export function installLocalRestart(app: express.Express, dataDir: string, port: number, atWork: () => string[] = () => []) {
  const secret = randomBytes(32).toString('hex');
  const tokenFile = path.join(dataDir, 'runtime', 'restart-' + port);
  let running: Server | undefined, ending = false;
  /** Requests that may change files and have no answer yet. */
  const writing = new Set<ServerResponse>();

  /** Ends the server. What is being written is finished first. */
  async function drain(server: Server) {
    ending = true;
    closePickers();
    let open = true;
    server.close(() => { open = false; });
    for (const since = Date.now(); Date.now() - since < (writing.size ? WRITING_MS : open ? READING_MS : 0); await delay(50)) {
      for (const res of writing) if (res.writableEnded) writing.delete(res);
      server.closeIdleConnections();
    }
    server.closeAllConnections();
  }

  function restart(req: express.Request, res: express.Response) {
    if (!running) { res.status(409).json({error: t('The program cannot start itself again now. Close its window and start it as always.')}); return; }
    const work = atWork();
    if (work.length && req.body?.force !== true) { res.status(409).json({running: work}); return; }
    if (work.length) console.warn('[Soldat Map Studio] The restart ends ' + work.join(', ') + '.');
    const server = running;
    running = undefined;
    // The login of the administration can only be reset by whoever can read the files of the program.
    const reset = req.body?.reset === true && req.headers['x-studio-restart'] === secret;
    writing.delete(res);
    res.status(202).json({restarting: true, writing: writing.size});
    void drain(server).then(() => {
      if (reset) {
        const account = path.join(dataDir, 'admin', 'account.json');
        if (fs.existsSync(account)) fs.renameSync(account, account + '.reset-' + Date.now());
      }
      process.exit(75);
    });
  }
  app.post('/api/system/local-restart', (req, res) => {
    if (!running || req.headers['x-studio-restart'] !== secret) { res.sendStatus(403); return; }
    restart(req, res);
  });
  // From a window of the program; requestGuard lets no other page ask.
  app.post('/api/system/restart', restart);
  return (server: Server) => {
    if (process.env.SMS_MANAGED_RESTART !== '1') return;
    server.prependListener('request', (req, res) => {
      if (ending) res.setHeader('Connection', 'close');
      if (req.method === 'GET' || req.method === 'HEAD' || PICKER.test(req.url ?? '')) return;
      writing.add(res);
      res.once('close', () => {
        if (res.writableEnded) writing.delete(res);
        else setTimeout(() => writing.delete(res), LEFT_ALONE_MS).unref();
      });
    });
    fs.mkdirSync(path.dirname(tokenFile), {recursive: true, mode: 0o700});
    fs.writeFileSync(tokenFile, secret, {mode: 0o600});
    running = server;
    process.once('exit', () => {
      try { if (fs.readFileSync(tokenFile, 'utf8') === secret) fs.unlinkSync(tokenFile); } catch { /* Already removed. */ }
    });
  };
}
