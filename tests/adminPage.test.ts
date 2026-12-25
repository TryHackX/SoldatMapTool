import { all, get, render, serve, settle } from './dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { AdminPage } from '../src/client/components/AdminPage';

const idle = { device: 'auto', stage: 'idle', done: 0, total: 0, model: null };
const automatic = { enabled: false, maps: 20, scenery: 8, quietMinutes: 3, intervalMinutes: 45 };

test('the settings of the training stay while the session lasts, and an ended one leads back to the sign-in', async (t) => {
  for (const [ended, answer] of [
    [false, { ...idle, automatic }],
    // Without a session the server sends the public summary, or refuses
    [true, idle],
    [true, new Response('{}', { status: 401 })],
  ] as const) {
    let asked = 0;
    const { restore } = serve({
      '/api/admin/status': () => ({ configured: true, signedIn: asked++ === 0 || !ended, font: false }),
      '/api/admin/generator': () => answer, '/api/admin/generator/caps': {}, '/api/languages': { languages: [] }, '/api/own-work': { copies: [], folder: '' },
    });
    t.after(restore);
    const page = await render(createElement(AdminPage));
    await settle(100);
    assert.equal(all('button', 'Sign in').length, ended ? 1 : 0);
    assert.equal(/You were signed out\. Sign in again\./.test(page.box.textContent!), ended);
    if (ended) assert.equal(document.activeElement, get('field', /^Login/));
    await page.close();
  }
});
