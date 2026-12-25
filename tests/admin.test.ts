import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import AdmZip from 'adm-zip';
import { createAdminRouter } from '../src/server/adminRouter';
import { validateCourseModel, type CourseModel } from '../src/shared/courseModel';

test('local admin setup is single-use, protects package installs, persists the account and revokes sessions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'soldat-admin-test-'));
  const dir = path.join(root,'data','admin');
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const app = express();
  app.use('/api/admin',createAdminRouter(dir));
  const server = app.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/admin/';
  const credentials = {login:'test',password:randomUUID()};
  const post = (route: string, form: { login: string; password: string }) => fetch(base+route,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form),
  });
  assert.equal((await fetch(base+'font',{method:'POST'})).status,401);
  assert.equal((await fetch(base+'generator/train',{method:'POST'})).status,401);
  assert.equal((await fetch(base+'generator/train-visual',{method:'POST'})).status,401);
  assert.equal((await fetch(base+'generator',{method:'POST'})).status,401);
  assert.equal((await (await fetch(base+'generator')).json()).device,'auto');
  const setup = await Promise.all([post('setup',credentials),post('setup',credentials)]);
  assert.deepEqual(setup.map(r => r.status).sort(),[200,409]);
  assert.ok(!(await fs.readFile(path.join(dir,'account.json'),'utf8')).includes(credentials.password));
  assert.equal((await post('login',{...credentials,password:'wrong'})).status,401);
  const login = await post('login',credentials);
  assert.equal(login.status,200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const configure = (device:string)=>fetch(base+'generator',{method:'POST',headers:{cookie,'Content-Type':'application/json'},
    body:JSON.stringify({device})});
  assert.equal((await configure('../invalid')).status,400);
  assert.equal((await configure('cuda')).status,200);
  assert.equal((await (await fetch(base+'generator')).json()).device,'cuda');
  const font = await fs.readFile(path.resolve('node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2'));
  const zip = new AdmZip();
  zip.addFile('my-pack/webfonts/fa-solid-900.woff2',font);
  zip.addFile('my-pack/css/all.css',Buffer.from('unused'));
  const upload = (buffer: Buffer) => fetch(base+'font',{method:'POST',
    headers:{cookie,'Content-Type':'application/zip'},body:new Uint8Array(buffer)});
  assert.equal((await upload(zip.toBuffer())).status,200);
  assert.equal((await upload(Buffer.from('invalid package'))).status,400);
  assert.deepEqual(Buffer.from(await (await fetch(base+'font')).arrayBuffer()),font);
  assert.deepEqual((await fs.readdir(dir)).sort(),['account.json','fa-solid-900.woff2','sessions.json']);
  await fetch(base+'logout',{method:'POST',headers:{cookie}});
  assert.equal((await configure('cpu')).status,401);
  assert.equal((await upload(zip.toBuffer())).status,401);
});

test('a restart keeps the session, a new account and a logout end it, and the file holds no token', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sms-admin-'));
  const dir = path.join(root,'data','admin');
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const open: Array<() => Promise<void>> = [];
  t.after(async () => { for (const close of open) await close(); });
  const start = async () => {
    const app = express();
    app.use('/api/admin',createAdminRouter(dir));
    const server = app.listen(0, '127.0.0.1');
    await once(server,'listening');
    open.push(() => new Promise<void>(done => server.close(() => done())));
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/admin/';
  };
  const first = await start();
  const setup = await fetch(first+'setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:'me',password:randomUUID()})});
  const cookie = setup.headers.getSetCookie()[0].split(';')[0];
  const signedIn = async (base: string, sent = cookie) => (await (await fetch(base+'status',{headers:{cookie:sent}})).json()).signedIn;
  const stored = path.join(dir,'sessions.json');
  assert.ok(!(await fs.readFile(stored,'utf8')).includes(cookie.split('=')[1]));
  assert.equal(await signedIn(await start()), true);
  assert.equal(await signedIn(first, 'sms_admin='+'0'.repeat(64)), false);
  const digest = Object.keys(JSON.parse(await fs.readFile(stored,'utf8')))[0];
  assert.equal(await signedIn(first, 'sms_admin='+digest), false, 'what stands in the file does not open anything');
  // The time of a session goes on while the program is off
  await fs.writeFile(stored, JSON.stringify({[digest]: Date.now()-1}));
  assert.equal(await signedIn(await start()), false);
  await fs.writeFile(stored, JSON.stringify({[digest]: Date.now()+60000}));
  // The password was reset: the account is gone
  await fs.rename(path.join(dir,'account.json'), path.join(root,'account.json'));
  assert.equal(await signedIn(await start()), false);
  await fs.rename(path.join(root,'account.json'), path.join(dir,'account.json'));
  const last = await start();
  assert.equal(await signedIn(last), true);
  await fetch(last+'logout',{method:'POST',headers:{cookie}});
  assert.equal(await signedIn(await start()), false);
});

function trainedModel():CourseModel {
  return {version:1,device:'cuda',created:new Date().toISOString(),spatial:{version:1,hardware:'GPU',params:1,
    peakMiB:0,seconds:1,train:100,validation:8,scanned:108,used:108,excluded:0,unreadable:0,rated:0,classified:0,error:.01,
    baseline:.2}};
}

test('the status keeps the statistics of an older training without its obsolete networks, and cancel needs a running job and a session',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sms-admin-'));
  const dir=path.join(root,'data','admin');
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const stored=trainedModel();
  Object.assign(stored,{modes:{ctf:{training:80,hidden:Array(48).fill(Array(800).fill(.123456))}}});
  assert.ok(validateCourseModel(stored));
  await fs.mkdir(path.join(root,'data','generator'),{recursive:true});
  await fs.writeFile(path.join(root,'data','generator','model.json'),JSON.stringify(stored));
  const app=express();
  app.use('/api/admin',createAdminRouter(dir));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve())));
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/admin/';
  const open=await (await fetch(base+'generator')).json();
  assert.equal(open.cancellable,false);
  assert.equal(open.cancelled,false);
  assert.deepEqual([open.automatic,open.queue],[undefined,undefined],'the settings only for the signed-in page');
  assert.equal((await fetch(base+'generator/cancel',{method:'POST'})).status,401);
  const credentials={login:'test',password:randomUUID()};
  const post=(route:string)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials)});
  assert.equal((await post('setup')).status,200);
  const cookie=(await post('login')).headers.getSetCookie()[0].split(';')[0];
  const summary=await (await fetch(base+'generator',{headers:{cookie}})).json();
  assert.ok(summary.automatic&&summary.queue);
  assert.equal(summary.model.spatial.used,108);
  assert.equal(summary.model.modes,undefined);
  assert.deepEqual(open.model,summary.model);
  assert.ok(JSON.stringify(summary).length<20000);
  // Nothing is training: the request is refused and the status is returned unchanged.
  const refused=await fetch(base+'generator/cancel',{method:'POST',headers:{cookie}});
  assert.equal(refused.status,409);
  assert.equal((await refused.json()).stage,'idle');
});
