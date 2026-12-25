// node scripts/portable.mjs [folder]: makes the download for Windows that needs no installation: the files of the last
// commit, the finished interface, the libraries of the server and Node.js itself, in one ZIP.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { ZipArchive } from 'archiver';

const NODE = 'https://nodejs.org/dist/latest-v26.x/';
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const out = path.resolve(process.argv[2] ?? 'dist/portable');
const target = path.join(out, 'Soldat Map Studio');
const zipFile = path.join(out, `SoldatMapStudio-${version}-windows-x64.zip`);

function run(command, args, options = {}) {
  const done = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'inherit'], ...options });
  if (done.status !== 0) throw new Error(`${command} ${args.join(' ')} ended with ${done.status ?? done.error}`);
  return done.stdout;
}
const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
async function download(name) {
  const answer = await fetch(NODE + name);
  if (!answer.ok) throw new Error(`${NODE + name}: HTTP ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
}

if (run('git', ['status', '--porcelain', '--untracked-files=no'])) throw new Error('Commit first: the download holds exactly what the last commit holds.');
fs.rmSync(target, { recursive: true, force: true });
for (const file of run('git', ['ls-files', '-z']).split('\0').filter(Boolean)) {
  if (/^(tests|\.github)\//.test(file)) continue;
  fs.cpSync(file, path.join(target, file), { preserveTimestamps: true });
}

console.log('Libraries of the server');
run(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--os=win32', '--cpu=x64'], { cwd: target });

console.log('Interface');
run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'warn', '--outDir', path.join(target, 'dist/client'), '--emptyOutDir']);

console.log('Node.js');
const [, digest, archive] = /^([0-9a-f]{64})  (node-v[\d.]+-win-x64\.zip)$/m.exec((await download('SHASUMS256.txt')).toString());
const bytes = await download(archive);
if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error(`${archive} is damaged`);
const node = new AdmZip(bytes);
for (const name of ['node.exe', 'LICENSE']) node.extractEntryTo(archive.slice(0, -4) + '/' + name, path.join(target, 'runtime'), false, true);

const zip = new ZipArchive({ zlib: { level: 9 } });
const written = fs.createWriteStream(zipFile);
zip.pipe(written);
zip.directory(target, 'Soldat Map Studio');
const closed = new Promise((resolve, reject) => { written.on('close', resolve); written.on('error', reject); zip.on('error', reject); });
await zip.finalize();
await closed;
console.log(`${zipFile}  ${(fs.statSync(zipFile).size / 2 ** 20).toFixed(0)} MB  Node.js ${archive.slice(5, -12)}`);
console.log('sha256 ' + createHash('sha256').update(fs.readFileSync(zipFile)).digest('hex'));
