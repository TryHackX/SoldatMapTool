import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline/promises';

const port = Number(process.env.PORT || 4321);
const url = 'http://127.0.0.1:' + port;
const tokenFile = path.join('data', 'runtime', 'restart-' + port);
async function agrees(question, word) {
  const prompt = createInterface({input: process.stdin, output: process.stdout});
  const answer = await prompt.question(question);
  prompt.close();
  return answer.trim().toUpperCase() === word;
}
try {
  const token = fs.readFileSync(tokenFile, 'utf8');
  const reset = process.argv.includes('--reset-admin');
  if (reset && !await agrees('Reset the local admin login? Type RESET to continue: ', 'RESET')) process.exit(1);
  const ask = force => fetch(url + '/api/system/local-restart', {method: 'POST',
    headers: {'X-Studio-Restart': token, 'Content-Type':'application/json'}, body: JSON.stringify({reset, force})});
  let response = await ask(process.argv.includes('--force'));
  if (response.status === 409) {
    console.log('A restart now would end:\n' + (await response.json()).running.map(work => '  - ' + work + '.').join('\n'));
    if (!process.stdin.isTTY) throw new Error('Nothing was restarted. Add --force to restart all the same.');
    if (!await agrees('Restart all the same? Type YES to continue: ', 'YES')) { console.log('Nothing was restarted.'); process.exit(0); }
    response = await ask(true);
  }
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const current = () => { try { return fs.readFileSync(tokenFile, 'utf8'); } catch { return undefined; } };
  // The server finishes what it is writing before it ends, ten minutes at most.
  for (let i = 0; current() === token; i++) {
    if (i === 20) console.log('Waiting: the program still finishes writing files.');
    if (i === 1300) throw new Error('The server has not ended. Check its console.');
    await delay(500);
  }
  let ready = false;
  for (let i = 0; i < 180 && !ready; i++) {
    await delay(500);
    try { ready = !!current() && (await fetch(url + '/api/admin/status')).ok; }
    catch { /* Build or restart in progress. */ }
  }
  if (!ready) throw new Error('The server has not reported ready. Check its console.');
  console.log('Soldat Map Studio ready at ' + url + (reset ? '/admin' : ''));
} catch (err) {
  console.error('Restart failed. Start the server with the launcher or npm start. ' + err.message);
  process.exitCode = 1;
}
