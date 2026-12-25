import { spawn, spawnSync } from 'node:child_process';
import './english.mjs';

let openBrowser = process.argv.includes('--open');
const url = 'http://127.0.0.1:' + Number(process.env.PORT || 4321) + '/';

function showBrowser() {
  const win = process.platform === 'win32';
  const opener = win ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const browser = spawn(opener, win ? ['url.dll,FileProtocolHandler', url] : [url], {stdio:'ignore', detached:true, windowsHide:true});
  browser.on('error', () => console.log('Open ' + url));
  browser.unref();
}

/** Is it this application that already uses the port? */
async function studioAnswers() {
  try {
    const status = await (await fetch(url + 'api/admin/status', {signal: AbortSignal.timeout(5000)})).json();
    return ['configured', 'signedIn', 'font'].every(key => typeof status[key] === 'boolean');
  } catch { return false; }
}

for (;;) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: {...process.env, SMS_MANAGED_RESTART: '1'},
  });
  child.on('message', message => {
    if (!openBrowser || message !== 'ready') return;
    openBrowser = false;
    showBrowser();
  });
  const stop = () => child.kill('SIGTERM');
  // In Windows this would end the server at once. It gets Ctrl+C by itself and first copies the work of its owner.
  const interrupt = process.platform === 'win32' ? () => {} : stop;
  process.once('SIGTERM', stop);
  process.once('SIGINT', interrupt);
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });
  process.off('SIGTERM', stop);
  process.off('SIGINT', interrupt);
  if (code === 76 && await studioAnswers()) {
    console.log('Soldat Map Studio is already running at ' + url);
    if (openBrowser) showBrowser();
    break;
  }
  if (code !== 75) { process.exitCode = code; break; }
  if (spawnSync(process.execPath, ['scripts/needs-install.mjs']).status !== 0 &&
      spawnSync('npm install', {stdio:'inherit', shell:true}).status !== 0) { process.exitCode = 1; break; }
  if (spawnSync(process.execPath, ['scripts/needs-build.mjs']).status !== 0) {
    const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], {stdio:'inherit'});
    if (build.status !== 0) { process.exitCode = 1; break; }
  }
}
