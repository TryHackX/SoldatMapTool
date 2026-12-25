/** Runs the driver of the Map AI training (scripts/ai/train-mapgen.ts) on a small made-up library, with a stand-in for its Python trainers. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../src/server/trainingStore';
import { TSX_ARGS } from '../src/server/platform';
import { makeQuadPolys } from '../src/shared/emptyMap';
import { parsePmsFull, serializePms, soldatCrc32 } from '../src/shared/pmsParser';
import { buildSyntheticPms } from './helpers';
import { tempDir } from './scratch';

/** Notes the arguments a trainer was started with and leaves the files of a finished one. A file `no-torch` stands for a
 * missing PyTorch, `worse` for an autoencoder worse than the installed one, `hang` for a map network that trains on for hours. */
const TRAINERS = `import json, os, sys, time
args = sys.orig_argv[1:]
if args and args[0] == '-u':
    name, args = os.path.basename(args[1]), args[2:]
    with open('started.txt', 'a') as f:
        f.write(json.dumps([name] + args) + '\\n')
    def leave(file, **report):
        open(file, 'w').write('learned by ' + name)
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

/** A data folder and a Soldat folder with `count` maps of different ground, and what a test does with them. */
export function mapAiLibrary(count: number) {
  const root = tempDir('sms-map-ai-'), maps = path.join(root, 'soldat', 'maps'), generator = path.join(root, 'data', 'generator');
  for (const dir of ['data/generator', 'python', 'soldat/maps', 'soldat/textures', 'soldat/scenery-gfx']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'config.json'), JSON.stringify({ soldatPath: path.join(root, 'soldat') }));
  fs.writeFileSync(path.join(root, 'python', 'sitecustomize.py'), TRAINERS);
  const file = (i: number) => path.join(maps, `arena${i}.pms`);
  const addMap = (i: number) => {
    const map = parsePmsFull(buildSyntheticPms({ spawns: 1 }));
    map.polygons = makeQuadPolys(0, 70, 100 + 80 * i, 80);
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
    try { db.prepare('INSERT OR REPLACE INTO training_source(id,crc32,fileSize,rating,categoryId) VALUES(?,?,?,?,?)').run(`maps/arena${i}`, crc32, fileSize, rating, category); }
    finally { db.close(); }
  };
  const env = { ...process.env, NODE_NO_WARNINGS: '1', TSX_TSCONFIG_PATH: path.resolve('tsconfig.json'), PYTHONPATH: path.join(root, 'python') };
  const command = [...TSX_ARGS, path.resolve('scripts/ai/train-mapgen.ts')];
  const started = () => (fs.existsSync(path.join(root, 'started.txt')) ? fs.readFileSync(path.join(root, 'started.txt'), 'utf8') : '')
    .split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
  return {
    root, generator, models: path.join(generator, 'mapgen'), run: path.join(generator, 'mapgen', 'run'), file, addMap, judge,
    keyOf(i: number) { const { crc32, fileSize } = print(i); return `${crc32.toString(16)}/${fileSize}`; },
    mark(name: 'no-torch' | 'worse' | 'hang', on = true) {
      if (on) fs.writeFileSync(path.join(root, name), '');
      else fs.rmSync(path.join(root, name), { force: true });
    },
    /** Runs the driver to its end and says which trainers it started. */
    train(...args: string[]) {
      fs.rmSync(path.join(root, 'started.txt'), { force: true });
      const { status, stdout, stderr } = spawnSync(process.execPath, [...command, ...args], { cwd: root, encoding: 'utf8', timeout: 60_000, env });
      const runs = started();
      return { status, stdout, stderr, runs, started: runs.map(run => run[0]) };
    },
    /** Starts the driver and ends it, as the end of the program does, once `reached` answers true. */
    async cutShort(args: string[], reached: () => boolean) {
      const child = spawn(process.execPath, [...command, ...args], { cwd: root, env, stdio: 'ignore' });
      const gone = new Promise(done => child.once('close', done));
      for (const until = Date.now() + 25_000; !reached() && child.exitCode === null;) {
        if (Date.now() > until) throw new Error('The training did not get that far');
        await new Promise(done => setTimeout(done, 50));
      }
      if (child.exitCode !== null) throw new Error(`The training ended by itself with ${child.exitCode}`);
      child.kill('SIGKILL');
      await gone;
      return started();
    },
  };
}
