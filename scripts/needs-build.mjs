// Exit code 1 when the built client (dist/client) is missing, of another version or older than any client/shared
// source file, so the launcher rebuilds the UI automatically after an update instead of serving a stale interface.
import fs from 'fs';
import path from 'path';
import './english.mjs';

const dist = path.join('dist', 'client');
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
if (!fs.existsSync(path.join(dist, 'index.html'))) process.exit(1);
// The download for Windows comes without the tools that build the interface and uses the one it brings.
if (!fs.existsSync(path.join('node_modules', 'vite'))) process.exit(0);
if (read(path.join(dist, 'version.txt')) !== JSON.parse(read('package.json')).version) process.exit(1);
const builtAt = fs.statSync(path.join(dist, 'index.html')).mtimeMs;

function hasNewerFile(p) {
  const st = fs.statSync(p);
  if (st.isDirectory()) return fs.readdirSync(p).some((f) => hasNewerFile(path.join(p, f)));
  return st.mtimeMs > builtAt;
}

const inputs = ['src/client', 'src/shared', 'languages/en.json', 'languages/earlier-keys.json', 'index.html', 'vite.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json'];
process.exit(inputs.some((p) => fs.existsSync(p) && hasNewerFile(p)) ? 1 : 0);
