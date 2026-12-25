import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, scrypt, timingSafeEqual, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { logOnce } from './apiErrors';
import { isZipSymlink, zipEntryProblem } from './zipSafety';
import { t } from './i18n';
import { GeneratorService } from './generatorService';
import { MAP_AI_JOBS, MAP_AI_MODES } from '../shared/mapgen/api';
import { questionDir } from '../../scripts/ai/mapgen/publish';
import { writeFileAtomic } from './safeFileWriter';
import { readTrainingCheckpoint, type TrainingKind } from './trainingCheckpoint';

const deriveKey = promisify(scrypt);
const sessionAge = 8 * 60 * 60 * 1000;
const cookieName = 'sms_admin';
const cookie = { path: '/api/admin', httpOnly: true, sameSite: 'strict' as const };

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

function storedSessions(file: string): Array<[string, number]> {
  try { return Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number>); } catch { return []; }
}

export function fontFromZip(bytes: Buffer) {
  const archive = new AdmZip(bytes);
  const entries = archive.getEntries();
  if (entries.length > 20000) throw new Error();
  // Only the icon face the toolbar uses is installed. Names from the ZIP never become filesystem paths.
  const matches = entries.filter(e => /(?:^|\/)webfonts\/fa-solid-900\.woff2$/i.test(e.entryName));
  if (matches.length !== 1) throw new Error();
  const entry = matches[0];
  if (isZipSymlink(entry) || zipEntryProblem(entry) || entry.header.size < 48 || entry.header.size > 4 * 1024 * 1024) throw new Error();
  const font = entry.getData();
  if (font.length !== entry.header.size || font.toString('ascii', 0, 4) !== 'wOF2' || font.readUInt32BE(8) !== font.length) throw new Error();
  const tables = font.readUInt16BE(12);
  const compressedSize = font.readUInt32BE(20);
  if (!tables || font.readUInt16BE(14) !== 0 || !compressedSize || compressedSize > font.length - 48 ||
      font.readUInt32BE(16) < 12 + tables * 16) throw new Error();
  return font;
}

export function createAdminRouter(dir: string, generator = new GeneratorService(path.join(dir, '..', 'generator'))) {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const accountFile = path.join(dir, 'account.json');
  const fontFile = path.join(dir, 'fa-solid-900.woff2');
  const sessionFile = path.join(dir, 'sessions.json');
  // Digest of the token and the end of each session, kept so that a restart does not ask for the password again.
  // They belong to the account: without one, after a reset, none of them counts.
  const sessions = new Map<string, number>(fs.existsSync(accountFile) ? storedSessions(sessionFile) : []);
  const saveSessions = () => writeFileAtomic(sessionFile, Buffer.from(JSON.stringify(Object.fromEntries(sessions))));
  const attempts: number[] = [];
  const router = express.Router();
  generator.watch();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  function session(req: express.Request) {
    return digest(req.headers.cookie?.match(/(?:^|;\s*)sms_admin=([0-9a-f]{64})(?:;|$)/)?.[1] ?? '');
  }
  function signedIn(req: express.Request) {
    return (sessions.get(session(req)) ?? 0) > Date.now();
  }
  router.get('/status', (req, res) => res.json({
    configured: fs.existsSync(accountFile), signedIn: signedIn(req), font: fs.existsSync(fontFile),
  }));
  router.get('/font', (_req, res) => {
    if (!fs.existsSync(fontFile)) { res.sendStatus(404); return; }
    res.type('font/woff2').sendFile(fontFile);
  });
  function generatorStatus(req:express.Request,res:express.Response) {
    const admin=signedIn(req);
    const status=generator.status(admin);
    if(!admin)delete status.automatic;
    return res.json(status);
  }
  const modeOf=(req:express.Request)=>MAP_AI_MODES.find(mode=>mode===req.query.mode);
  router.get('/generator',generatorStatus);
  router.get('/generator/results',(req,res)=>{
    // Keep individual labels, paths, hashes and test answers on the local server.
    const history=(kind:TrainingKind)=>{
      const progress=readTrainingCheckpoint(path.join(dir,'..','generator'),kind).progress;
      return progress?.history.slice(0,req.query.latest==='1'?1:24)??[];
    };
    try { res.json({maps:history('maps'),scenery:history('scenery')}); }
    catch (error) { logOnce('Training results cannot be read',error); res.sendStatus(503); }
  });
  router.get('/generator/activity',(req,res)=>{
    const kind=req.query.kind;
    if(kind!=='maps'&&kind!=='scenery'){res.sendStatus(400);return;}
    try { res.json(generator.activity(kind)); }
    catch (error) { logOnce('The state of the trainings cannot be read',error); res.sendStatus(503); }
  });
  router.post(['/setup', '/login'], express.json({limit: '4kb'}), async (req, res) => {
    const setup = req.path === '/setup';
    const configured = fs.existsSync(accountFile);
    if (configured === setup) { res.status(409).json({error: t('Load this page again.')}); return; }
    const now = Date.now();
    while (attempts.length && attempts[0] <= now - 60000) attempts.shift();
    if (attempts.length >= 8) { res.status(429).json({error: t('Try again in a minute.')}); return; }
    attempts.push(now);
    const name = req.body?.login, password = req.body?.password;
    if (typeof name !== 'string' || !name.trim() || name.length > 64 || typeof password !== 'string' ||
        password.length > 256 || (setup && password.length < 12)) {
      res.status(400).json({error: t('Enter a login and a password of 12 to 256 characters.')}); return;
    }
    if (setup) {
      const salt = randomBytes(24).toString('hex');
      const hash = await deriveKey(password, salt, 64) as Buffer;
      const account = JSON.stringify({name: name.trim(), salt, hash: hash.toString('hex')});
      const temp = path.join(dir, randomUUID() + '.tmp');
      fs.writeFileSync(temp, account, {mode: 0o600, flag: 'wx', flush: true});
      try {
        try { fs.linkSync(temp, accountFile); }
        catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
          // Drives without hard links (FAT32, exFAT): an exclusive create still lets only one setup win
          fs.writeFileSync(accountFile, account, {mode: 0o600, flag: 'wx', flush: true});
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        res.status(409).json({error: t('Load this page again.')}); return;
      } finally { fs.unlinkSync(temp); }
    } else {
      const account = JSON.parse(fs.readFileSync(accountFile, 'utf8'));
      const hash = await deriveKey(password, account.salt, 64) as Buffer;
      if (!timingSafeEqual(hash, Buffer.from(account.hash, 'hex')) || account.name !== name.trim()) {
        res.status(401).json({error: t('Incorrect login or password.')}); return;
      }
    }
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    const id = randomBytes(32).toString('hex');
    sessions.set(digest(id), now + sessionAge);
    saveSessions();
    res.cookie(cookieName, id, {...cookie, maxAge: sessionAge}).json({ok: true});
  });
  router.use((req, res, next) => {
    if (signedIn(req)) next();
    else res.status(401).json({error: t('Sign in under Settings → AI training.')});
  });
  router.post('/generator', express.json({limit:'1kb'}), (req,res) => {
    if (!generator.configure(req.body)) { res.sendStatus(400); return; }
    generatorStatus(req,res);
  });
  router.post('/generator/train', (req,res) => {
    res.status(generator.start() ? 202 : 409);
    generatorStatus(req,res);
  });
  router.post('/generator/cancel', (req,res) => {
    res.status(generator.cancel() ? 202 : 409);
    generatorStatus(req,res);
  });
  router.post('/generator/train-visual', (req,res) => {
    res.status(generator.start(true) ? 202 : 409);
    generatorStatus(req,res);
  });
  router.post('/generator/train-map-ai', (req,res) => {
    const run=MAP_AI_JOBS.find(name=>name===req.query.run),mode=modeOf(req);
    if (!run || run==='lesson' && !mode) { res.sendStatus(400); return; }
    res.status(generator.start(false,false,true,run,{mode,beside:req.query.beside==='1'}) ? 202 : 409);
    generatorStatus(req,res);
  });
  router.post('/generator/discard-map-ai', (req,res) => {
    res.status(generator.discardMapAi() ? 200 : 409);
    generatorStatus(req,res);
  });
  router.post('/generator/decline-map-ai', (req,res) => {
    res.status(generator.declineMapAi() ? 200 : 409);
    generatorStatus(req,res);
  });
  router.post('/generator/drop-lesson', (req,res) => {
    const mode=modeOf(req);
    if (!mode) { res.sendStatus(400); return; }
    res.status(generator.dropLesson(mode) ? 200 : 409);
    generatorStatus(req,res);
  });
  // The same map drawn by the installed Map AI and by the one that waits
  router.get('/generator/pair/:name', (req,res) => {
    const file=path.join(questionDir(path.join(dir,'..','generator','mapgen')),req.params.name);
    if (!/^[a-z_]+-\d+-(old|new)\.jpg$/.test(req.params.name) || !fs.existsSync(file)) { res.sendStatus(404); return; }
    res.type('jpeg').send(fs.readFileSync(file));
  });
  router.post('/logout', (req, res) => {
    sessions.delete(session(req));
    saveSessions();
    res.clearCookie(cookieName, cookie).json({ok: true});
  });
  router.post('/font', express.raw({type: 'application/zip', limit: '96mb', inflate: false}), (req, res) => {
    let font: Buffer;
    try { if (!Buffer.isBuffer(req.body)) throw new Error(); font = fontFromZip(req.body); }
    catch { res.status(400).json({error: t('Choose a Font Awesome web ZIP containing webfonts/fa-solid-900.woff2.')}); return; }
    const temp = path.join(dir, randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, font, {mode: 0o600, flag: 'wx'});
      fs.renameSync(temp, fontFile);
    } finally { fs.rmSync(temp, {force: true}); }
    res.json({ok: true});
  });
  const onError: express.ErrorRequestHandler = (err, _req, res, _next) => {
    const status = Number(err.status);
    res.status(status >= 400 && status <= 499 ? status : 500).json({ error: t('The request failed. Try again.') });
  };
  router.use(onError);
  return router;
}
