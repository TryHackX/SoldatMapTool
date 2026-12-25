/** Runs the driver of the Map AI training (scripts/ai/train-mapgen.ts) on a small made-up library, with a stand-in for its Python trainers. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../src/server/trainingStore';
import { PYTHON, TSX_ARGS } from '../src/server/platform';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms, soldatCrc32, type PmsPolygon } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';
import { tempDir } from './scratch';

/** Notes the arguments a trainer was started with and leaves the files of a finished one, and draws maps with some ground as the
 * worker does. A file `no-torch` stands for a missing PyTorch, `worse` for an autoencoder worse than the installed one, `hang` for
 * a map network that trains on for hours, `slow` for a card that draws slowly, `no-drawing` for a worker that dies, `good-lesson` for extra lessons that help. */
const TRAINERS = `import json, os, sys, time
args = sys.orig_argv[1:]
if args[:2] == ['-B', '-u'] and os.path.basename(args[2]) == 'worker.py':
    if os.path.exists('no-drawing'):
        os._exit(1)
    fresh = os.path.basename(args[3]) == 'run'
    for line in sys.stdin:
        request = json.loads(line)
        if request['cmd'] == 'quit':
            break
        if os.path.exists('slow'):
            time.sleep(.5)
        with open('drawn.txt', 'a') as f:
            f.write(json.dumps([('new' if fresh else 'old'), request['mode'], request['seed'], (request['layout'][0] or {}).get('name')]) + '\\n')
        size, planes = 64, os.path.join(request['out'], 'pair-0.planes')
        def plane(value):
            return bytes(size * 40) + bytes([value]) * (size * 24)
        with open(planes, 'wb') as f:
            f.write(b''.join(plane(1 if k == 0 else 200 if k == 3 and fresh else 90 if k in (3, 4, 5) else 255 if k in (2, 6) else 0) for k in range(24)))
        print(json.dumps(dict(id=request['id'], maps=[dict(left=-128, top=-128, width=size, height=size, mode=request['mode'], seed=request['seed'], index=0,
            spawns=[[1, -60, 20], [2, 60, 20]], props=[], colliders=[], globals=None, nearest=.2, planes=planes)])), flush=True)
    os._exit(0)
if args and args[0] == '-u':
    name, args = os.path.basename(args[1]), args[2:]
    with open('started.txt', 'a') as f:
        f.write(json.dumps([name] + args) + '\\n')
    def leave(file, **report):
        # No two trainings give the same long network. The autoencoder is part of the digests, which a test compares.
        open(file, 'w').write('learned by ' + name + ('' if name == 'train_autoencoder.py' else ' at %d' % time.time_ns()))
        json.dump(dict(dict(seconds=60, hardware='test', heldOutLoss=.4, steps=9, params=1, pictures=2, textures=3), **report), open(file[:-3] + '.json', 'w'))
    if name == 'check.py' and os.path.exists('no-torch'):
        print("Traceback (most recent call last):\\nModuleNotFoundError: No module named 'torch'", file=sys.stderr, flush=True)
        os._exit(1)
    if name == 'train_autoencoder.py':
        both = dict(maps=150, installed=dict(edge=.98, colour=.03), now=dict(edge=.9, colour=.03))
        leave(args[1], compared=both if os.path.exists('worse') else None, heldOutScores=dict(kind=.99, edge=.98, iou=.98, colour=.03))
    if name == 'latents.py':
        os.makedirs(args[2], exist_ok=True)
        for file in ('latents.bin', 'signatures.npy'):
            open(os.path.join(args[2], file), 'w').write('x')
        json.dump(dict(mean=[0], std=[1], empty=[0]), open(os.path.join(args[2], 'latents.json'), 'w'))
    if name in ('train_flow.py', 'train_objects.py'):
        checkpoint = args[args.index('--checkpoint') + 1]
        if '--focus' in args:
            leave(args[2], lesson=dict(mode=args[args.index('--focus') + 1], maps=30, shared=.4, now=.36 if os.path.exists('good-lesson') else .399))
            os._exit(0)
        if name == 'train_flow.py' and os.path.exists('hang'):
            open(checkpoint, 'w').write('five hours')
            print('@progress 18000 21600 map network', flush=True)
            while os.path.exists('hang'):
                time.sleep(.1)
            os._exit(3)
        leave(args[2])
    sys.stdout.flush()
    os._exit(0)
`;

/** For tests in which the stand-ins run: without a Python nothing can stand in for the trainers */
export const needsPython = { skip: spawnSync(PYTHON, ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))'], { windowsHide: true }).status === 0 ? false : 'needs Python 3.10' };

/** Runs a program of the project to its end. On Linux a Node 26 that was just started stands still now and then, before it has done
 * anything, and hears no signal but the last one: such a start is given up and made again. */
export function runNode(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, begun = () => false) {
  for (let tries = 1; ; tries++) {
    const result = spawnSync(process.execPath, args, { ...options, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
    if (tries === 3 || result.signal !== 'SIGKILL' || result.stdout || result.stderr || begun()) return result;
  }
}

/** A data folder and a Soldat folder with `count` maps of different ground, and what a test does with them. */
export function mapAiLibrary(count: number) {
  const root = tempDir('sms-map-ai-'), maps = path.join(root, 'soldat', 'maps'), generator = path.join(root, 'data', 'generator');
  for (const dir of ['data/generator', 'python', 'soldat/maps', 'soldat/textures', 'soldat/scenery-gfx']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'config.json'), JSON.stringify({ soldatPath: path.join(root, 'soldat') }));
  fs.writeFileSync(path.join(root, 'python', 'sitecustomize.py'), TRAINERS);
  const file = (i: number) => path.join(maps, `arena${i}.pms`);
  const addMap = (i: number, polygons: PmsPolygon[] = makeQuadPolys(0, 70, 100 + 80 * i, 80)) => {
    const map = parsePmsFull(buildSyntheticPms({ spawns: 1 }));
    map.polygons = polygons;
    fs.writeFileSync(file(i), serializePms(map));
  };
  for (let i = 0; i < count; i++) addMap(i);
  const print = (i: number) => {
    const bytes = fs.readFileSync(file(i));
    return { crc32: soldatCrc32(bytes), fileSize: bytes.length };
  };
  /** The owner's stars and category (number 6 excludes) for a map. */
  const judge = (i: number, rating: number | null, category: number | null) => {
    const { crc32, fileSize } = print(i), db = openStore(generator);
    try { db.prepare('INSERT OR REPLACE INTO training_source(id,crc32,fileSize,rating,categoryId) VALUES(?,?,?,?,?)').run(`arena${i}`, crc32, fileSize, rating, category); }
    finally { db.close(); }
  };
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_NO_WARNINGS: '1', TSX_TSCONFIG_PATH: path.resolve('tsconfig.json'), PYTHONPATH: path.join(root, 'python') };
  const command = [...TSX_ARGS, path.resolve('scripts/ai/train-mapgen.ts')];
  const started = () => (fs.existsSync(path.join(root, 'started.txt')) ? fs.readFileSync(path.join(root, 'started.txt'), 'utf8') : '')
    .split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
  return {
    root, env, generator, models: path.join(generator, 'mapgen'), run: path.join(generator, 'mapgen', 'run'), file, addMap, judge,
    keyOf(i: number) { const { crc32, fileSize } = print(i); return `${crc32.toString(16)}/${fileSize}`; },
    /** What the worker was asked to draw: side, mode, seed and layout map. */
    drawn: () => (fs.existsSync(path.join(root, 'drawn.txt')) ? fs.readFileSync(path.join(root, 'drawn.txt'), 'utf8') : '')
      .split('\n').filter(Boolean).map(line => JSON.parse(line) as ['old' | 'new', string, number, string | null]),
    mark(name: 'no-torch' | 'worse' | 'hang' | 'slow' | 'no-drawing' | 'good-lesson', on = true) {
      if (on) fs.writeFileSync(path.join(root, name), '');
      else fs.rmSync(path.join(root, name), { force: true });
    },
    /** A whole training. The objects network asks for more maps than a test wants to export, so the export tells of more. */
    trainAll(...args: string[]) {
      const first = this.train('cpu', ...args, '--stop-after', 'flow');
      if (first.status) return first;
      const meta = path.join(this.run, 'dataset', 'meta.json'), told = JSON.parse(fs.readFileSync(meta, 'utf8'));
      fs.writeFileSync(meta, JSON.stringify({ ...told, heldOut: 20, train: { ...told.train, maps: 300, byMode: { ctf: 200, climb: 24, db: 9 } } }));
      return this.train('--resume');
    },
    /** Runs the driver to its end and says which trainers it started. */
    train(...args: string[]) {
      fs.rmSync(path.join(root, 'started.txt'), { force: true });
      const { status, stdout, stderr } = runNode([...command, ...args], { cwd: root, env }, () => started().length > 0);
      const runs = started();
      return { status, stdout, stderr, runs, started: runs.map(run => run[0]) };
    },
    /** Starts the driver and ends it, as the end of the program does, once `reached` answers true. */
    async cutShort(args: string[], reached: () => boolean) {
      // Its trainers end with it, as when the computer goes off: Windows sees to that, elsewhere the whole group is ended
      const group = process.platform !== 'win32', child = spawn(process.execPath, [...command, ...args], { cwd: root, env, stdio: 'ignore', detached: group });
      const gone = new Promise(done => child.once('close', done));
      try {
        for (const until = Date.now() + 120_000; !reached() && child.exitCode === null;) {
          if (Date.now() > until) throw new Error('The training did not get that far');
          await new Promise(done => setTimeout(done, 50));
        }
        if (child.exitCode !== null) throw new Error(`The training ended by itself with ${child.exitCode}`);
      } finally {
        if (group && child.exitCode === null) process.kill(-child.pid!, 'SIGKILL');
        else child.kill('SIGKILL');
        await gone;
      }
      return started();
    },
  };
}
