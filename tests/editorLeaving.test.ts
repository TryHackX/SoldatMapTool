import { all, click, get, press, render, serve, settle, type } from './dom';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { EditorDraftRecoveryBanner } from '../src/client/editor/components/EditorDraftRecoveryBanner';
import { EditorNewMapModal } from '../src/client/editor/components/EditorNewMapModal';
import { EditorSaveModal } from '../src/client/editor/components/EditorSaveModal';
import { EditorTopBar } from '../src/client/editor/components/EditorTopBar';
import { DraftAutosave } from '../src/client/editor/draftAutosave';
import type { RecoveredDraft } from '../src/client/editor/keptMaps';
import { serializePms } from '../src/shared/pmsParser';
import { mapOf, openEditor, triangle } from './openEditor';

const map = () => mapOf({ polygons: [triangle([0, 0], [100, 0], [100, 80])] });

/** The parts of the App that save and leave, on the editor of the test. */
async function screen(editor: Awaited<ReturnType<typeof openEditor>>) {
  const none = () => {};
  const node = () => {
    const now = editor.now;
    if (!now.snapshot) return createElement('p', null, 'Library');
    return createElement('div', null,
      createElement(EditorTopBar, { ...now, snapshot: now.snapshot, validationErrors: 0, validationWarnings: 0, validationPending: false, onUndo: none, onRedo: none,
        onOpenNewMap: none, onOpenProject: none, onSaveProject: asNew => void now.saveProject(asNew), onOpenSave: () => now.setSaveWindow('save'), onOpenSymmetry: none,
        onOpenValidation: none, onOpenCommandPalette: none, onExitEditor: force => { now.closeEditor(force); },
        onSaveAndLeave: () => void now.saveAndLeave(), onTogglePanels: none, onQuickSave: () => void now.quickSave() }),
      createElement(EditorSaveModal, { open: now.saveWindow !== null, leaveAfterSave: now.saveWindow === 'leave', onClose: now.closeSaveWindow, snapshot: now.snapshot, onSave: now.saveMapToDisk }));
  };
  const page = await render(node());
  const draw = async (wait = 0) => { await settle(); await page.rerender(node()); await settle(wait); await page.rerender(node()); };
  return { draw, press: async (name: string, wait = 0) => { await click(get('button', name)); await draw(wait); } };
}

/** Disk of the save routes: which names exist, and what was sent. */
function disk(existing: Record<string, object> = {}) {
  const state = { files: { ...existing }, saves: [] as Array<Record<string, unknown>>, refuse: '', records: undefined as object | undefined };
  const previous = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const name = body.baseName as string, answer = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (String(url).endsWith('/save-check')) {
      return state.refuse ? answer({ error: state.refuse }, 400) : answer({ baseName: name, fileName: name + '.pms', outputPath: 'C:/maps/' + name + '.pms',
        exists: name in state.files, isSameAsSource: body.sourceMapId === name, isOwnSave: false, existingMapTitle: null, ...state.files[name] });
    }
    if (String(url).endsWith('/editor/save')) {
      state.saves.push(body);
      if (name in state.files && !body.confirmOverwrite) return answer({ error: `File ${name}.pms already exists` }, 409);
      state.files[name] = {};
      return answer({ baseName: name, fileName: name + '.pms', outputPath: 'C:/maps/' + name + '.pms', newMapId: name, backupDir: null, crc32: 7, fileSize: 9, records: state.records });
    }
    return previous(url, init);
  }) as typeof fetch;
  return { state, restore: () => { globalThis.fetch = previous; } };
}

async function edited(t: TestContext, sourceBaseName: string | null = 'ctf_ash') {
  const editor = await openEditor(t, map());
  await editor.act(() => editor.now.openMapInEditor({ map: map(), sourceMapId: sourceBaseName, sourceBaseName, initialBaseName: sourceBaseName ? undefined : 'ctf_new' }));
  await change(editor);
  return editor;
}
const change = async (editor: Awaited<ReturnType<typeof openEditor>>) => {
  await editor.act(() => { editor.now.commitMutation('update_map_settings', { ...editor.map, mapName: editor.map.mapName + '!' }); });
};

test('Save and leave asks for a name once, leaves when the map is saved and stays when it is not', async t => {
  const editor = await edited(t);
  const files = disk({ ctf_ash_e: {} });
  t.after(files.restore);
  const page = await screen(editor);
  await page.press('Leave');
  await page.press('Save and leave', 200);
  // The proposed name exists already: without the tick nothing is saved
  assert.equal((get('button', /replace the \.pms/) as HTMLButtonElement).disabled, true);
  await page.press('Cancel');
  assert.ok(editor.now.isOpen && editor.now.isDirty);
  // Cancelled: an ordinary save afterwards does not leave
  await page.press('Save .pms', 200);
  await type(get('field', 'Name of the map (without .pms)'), 'ctf_ash_2');
  await page.draw(200);
  await click(get('button', 'Save .pms', document.querySelector('form')!));
  await page.draw();
  assert.ok(editor.now.isOpen);
  await click(all('button', 'Close').at(-1)!);
  await page.draw();
  assert.ok(editor.now.isOpen, 'the wish to leave was given up with the first window');
  // Saved before in this session: straight to the same file and out
  await change(editor);
  await page.draw();
  await page.press('Leave');
  await page.press('Save and leave', 20);
  assert.equal(editor.now.isOpen, false);
  assert.deepEqual(files.state.saves.map(save => [save.baseName, save.expectedCrc32]), [['ctf_ash_2', undefined], ['ctf_ash_2', 7]]);
});

test('Save and leave keeps the editor open when the disk refuses, and leaves after the second try', async t => {
  const editor = await edited(t, null);
  const files = disk();
  t.after(files.restore);
  const page = await screen(editor);
  await page.press('Leave');
  await page.press('Save and leave', 200);
  files.state.files.ctf_new = {}; // another program puts a file there after the check
  await click(get('button', 'Save and leave'));
  await page.draw(200);
  assert.ok(editor.now.isOpen);
  assert.match(get('dialog').textContent!, /ctf_new\.pms already exists/);
  // The window has looked again and offers the overwrite
  await click(get('checkbox', /^Replace ctf_new\.pms/));
  await click(get('button', /replace the \.pms/));
  await page.draw();
  assert.equal(editor.now.isOpen, false);
});

test('a rating that could not follow the map is read before the editor closes', async t => {
  const editor = await edited(t);
  const files = disk();
  t.after(files.restore);
  files.state.records = { sameName: false, error: 'locked' };
  const page = await screen(editor);
  await page.press('Leave');
  await page.press('Save and leave', 200);
  await page.press('Save and leave', 20);
  assert.ok(editor.now.isOpen);
  assert.match(document.querySelector('form')!.textContent!, /rating and category could not follow: locked/);
  await click(all('button', 'Close').at(-1)!);
  await page.draw();
  assert.equal(editor.now.isOpen, false);
});

test('the save window says which map would be replaced, and Enter after saving only closes it', async t => {
  const editor = await edited(t);
  const files = disk({ ctf_ash: { isSameAsSource: true, existingMapTitle: 'Ash' }, ctf_two: { existingMapTitle: 'Two' }, ctf_mine: { isOwnSave: true } });
  t.after(files.restore);
  const page = await screen(editor);
  await page.press('Save .pms', 200);
  assert.deepEqual(all('button', /Use the name/).length, 0, 'the name is the proposed one already');
  await page.press('Original (ctf_ash)', 200);
  const text = () => document.querySelector('form')!.textContent!;
  assert.match(text(), /This is the map you opened/);
  assert.match(text(), /copy of the file as it is now goes to data\/backups/);
  const name = () => get('field', 'Name of the map (without .pms)');
  await type(name(), 'ctf_two'); await page.draw(200);
  assert.match(text(), /Its title: Two/);
  await type(name(), 'ctf_mine'); await page.draw(200);
  assert.match(text(), /You saved this file from this editor before/);
  await type(name(), 'con'); await page.draw(200);
  assert.match(text(), /reserved by Windows/);
  assert.equal((get('button', 'Save .pms', document.querySelector('form')!) as HTMLButtonElement).disabled, true);
  await type(name(), 'ctf_łódź'); await page.draw(200);
  assert.match(text(), /only English letters/);
  files.state.files['ctf_łódź'] = {};
  await type(name(), 'ctf_łódź2'); await type(name(), 'ctf_łódź'); await page.draw(200);
  assert.doesNotMatch(text(), /only English letters/, 'a map that has such a name can be saved again');
  files.state.refuse = 'The Soldat game folder is not configured';
  await type(name(), 'ctf_free'); await page.draw(200);
  assert.match(text(), /game folder is not configured/);
  files.state.refuse = '';
  await type(name(), 'ctf_free2'); await page.draw(200);
  const submit = async () => {
    await editor.act(() => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await page.draw(20);
  };
  await submit();
  assert.match(text(), /Saved ctf_free2\.pms/);
  await submit();
  assert.equal(document.querySelector('form'), null);
  assert.equal(files.state.saves.length, 1);
  assert.equal(editor.now.snapshot!.sourceBaseName, 'ctf_ash', 'the original stays the original');
});

test('the opened map is still named as such after the edit was saved under another name', async t => {
  const editor = await edited(t);
  const files = disk({ ctf_ash: {} });
  t.after(files.restore);
  const page = await screen(editor);
  await page.press('Save .pms', 200);
  await editor.act(() => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await page.draw(20);
  assert.equal(editor.now.snapshot!.sourceMapId, 'ctf_ash_e');
  await editor.act(() => editor.now.closeSaveWindow(true));
  await page.draw();
  await editor.act(() => editor.now.setSaveWindow('save'));
  await page.draw(200);
  assert.doesNotMatch(document.querySelector('form')!.textContent!, /This is the map you opened/);
  await page.press('Original (ctf_ash)', 200);
  assert.match(document.querySelector('form')!.textContent!, /This is the map you opened/);
});

test('a recovered draft of an edit that was saved under another name knows the map it began with', async t => {
  const editor = await openEditor(t, map());
  await editor.act(() => { editor.now.closeEditor(true); editor.now.openMapInEditor({ map: map(), sourceMapId: 'ctf_ash_e', openedMapId: 'ctf_ash', sourceBaseName: 'ctf_ash',
    initialBaseName: 'ctf_ash_e', draftId: 'draft_a', startDirty: true }); });
  const files = disk({ ctf_ash: {}, ctf_ash_e: {} });
  t.after(files.restore);
  const page = await screen(editor);
  await page.press('Save .pms', 200);
  assert.doesNotMatch(document.querySelector('form')!.textContent!, /This is the map you opened/);
  await page.press('Original (ctf_ash)', 200);
  assert.match(document.querySelector('form')!.textContent!, /This is the map you opened/);
});

test('a browser that can only download a project offers to save it, not to leave', async t => {
  const editor = await openEditor(t, map());
  await editor.act(() => { editor.now.closeEditor(true); editor.now.openMapInEditor({ map: map(), initialBaseName: 'ctf_kz_one', projectFile: true }); });
  await change(editor);
  const page = await screen(editor);
  await page.press('Leave');
  assert.deepEqual([all('button', 'Save and leave').length, all('button', 'Save project').length], [0, 2]);
  Object.assign(window, { showSaveFilePicker: async () => { throw new DOMException('no', 'AbortError'); } });
  t.after(() => { delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker; });
  await page.draw();
  assert.deepEqual([all('button', 'Save and leave').length, all('button', 'Save project').length], [1, 1]);
});

test('Save and leave closes only the map it saved', async t => {
  const editor = await edited(t);
  const files = disk();
  t.after(files.restore);
  await editor.act(() => editor.now.saveMapToDisk({ baseName: 'ctf_ash_e', destination: 'soldat_maps' }).then(() => {}));
  await change(editor);
  await editor.act(async () => {
    const leaving = editor.now.saveAndLeave();
    editor.now.openMapInEditor({ map: map(), initialBaseName: 'ctf_other' });
    await leaving;
  });
  assert.equal(files.state.saves.length, 2);
  assert.equal(editor.now.snapshot?.currentBaseName, 'ctf_other');
});

test('Save first in the New map window saves over it, and the window then has nothing to discard', async t => {
  const editor = await edited(t);
  const files = disk();
  t.after(files.restore);
  let open = true;
  const node = () => createElement('div', null,
    open && createElement(EditorNewMapModal, { open, onClose: () => { open = false; }, availableTextures: [], hasUnsavedChanges: editor.now.isDirty, onSaveFirst: editor.now.saveOpenMap, onCreateMap: () => {} }),
    createElement(EditorSaveModal, { open: editor.now.saveWindow !== null, leaveAfterSave: false, onClose: editor.now.closeSaveWindow, snapshot: editor.now.snapshot!, onSave: editor.now.saveMapToDisk }));
  const page = await render(node());
  const draw = async (wait = 0) => { await settle(wait); await page.rerender(node()); };
  await click(get('button', 'Save first'));
  await draw();
  await draw(200);
  assert.equal(all('field', 'Name of the map (without .pms)').length, 1);
  // Escape takes the window on top only
  await press('Escape');
  await draw();
  assert.deepEqual([open, editor.now.saveWindow, editor.now.isDirty], [true, null, true]);
  await click(get('button', 'Save first'));
  await draw();
  await draw(300);
  await click(get('button', 'Save .pms'));
  await draw(50);
  assert.equal(files.state.saves.length, 1);
  assert.ok(open && !editor.now.isDirty);
  assert.equal(all('button', 'Save first').length, 0);
  // Saved once, it is saved again without a question
  await change(editor);
  await draw();
  await editor.act(() => editor.now.closeSaveWindow(true));
  await draw();
  await click(get('button', 'Save first'));
  await draw(50);
  assert.deepEqual([files.state.saves.length, editor.now.saveWindow, editor.now.isDirty], [2, null, false]);
});

test('a new map gets no mark of an edited copy, and a long name only a quiet hint', async t => {
  const editor = await edited(t, null);
  const files = disk();
  t.after(files.restore);
  const page = await screen(editor);
  await page.press('Save .pms', 200);
  assert.deepEqual(all('button', /Original|Use the name/).length, 0);
  await type(get('field', 'Name of the map (without .pms)'), 'ctf_kz_ai_1090216343');
  await page.draw();
  await page.press('Suggest a short filename');
  assert.equal((get('field', 'Name of the map (without .pms)') as HTMLInputElement).value, 'ctf_kz_ai_109021');
});

test('a project is written to its file and left; cancelling its window stays', async t => {
  const editor = await openEditor(t, map());
  await editor.act(() => editor.now.openMapInEditor({ map: map(), initialBaseName: 'ctf_kz_one', projectFile: true }));
  await change(editor);
  let asked = 0, cancel = true, writes = 0;
  const handle = { name: 'ctf_kz_two.smaproj', getFile: async () => ({ lastModified: writes }),
    createWritable: async () => ({ write: async () => { writes++; }, close: async () => {}, abort: async () => {} }) };
  Object.assign(window, { showSaveFilePicker: async () => { asked++; if (cancel) throw new DOMException('no', 'AbortError'); return handle; } });
  t.after(() => { delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker; });
  const page = await screen(editor);
  await page.press('Leave');
  await page.press('Save and leave', 20);
  assert.ok(editor.now.isOpen && editor.now.isDirty);
  cancel = false;
  await page.press('Save project', 20);
  assert.equal(editor.now.snapshot!.currentBaseName, 'ctf_kz_two');
  await change(editor);
  await editor.key('s', { ctrlKey: true });
  await page.draw(20);
  assert.deepEqual([asked, writes, editor.now.isDirty], [2, 2, false]);
  await page.press('File');
  await page.press('Save project as…', 20);
  assert.equal(asked, 3);
  await change(editor);
  await page.draw();
  await page.press('Leave');
  await page.press('Save and leave', 20);
  assert.deepEqual([asked, writes, editor.now.isOpen], [3, 4, false]);
});

test('two failed recovery writes in a row are told once, one alone is not', async () => {
  const told: boolean[] = [];
  const drafts = new DraftAutosave((_id, worked) => told.push(worked));
  const work = map();
  const fail = async () => { throw new Error('disk full'); };
  await drafts.save('a', work, fail);
  assert.deepEqual(told, []);
  await drafts.save('a', work, async () => {});
  await drafts.save('a', { ...work }, fail);
  assert.deepEqual(told, [true]);
  await drafts.save('a', { ...work }, fail);
  await drafts.save('a', { ...work }, async () => {});
  assert.deepEqual(told, [true, false, true]);
});

test('the title bar says when the recovery draft cannot be written, and takes it back', async t => {
  let autosave = () => {};
  const every = window.setInterval;
  window.setInterval = ((work: () => void, ms: number) => { if (ms === 20000) autosave = work; return every(work, ms); }) as typeof every;
  t.after(() => { window.setInterval = every; });
  const editor = await edited(t);
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  let works = false;
  const sent: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return previous(url, init);
    sent.push(JSON.parse(String(init.body)));
    if (!works) throw new TypeError('Failed to fetch');
    return new Response('{}');
  }) as typeof fetch;
  const page = await screen(editor);
  const turn = async () => { await editor.act(() => autosave()); await page.draw(5); };
  await turn();
  assert.equal(all('any', 'Unsaved').length > 0, true);
  await turn();
  assert.ok(all('any', 'Unsaved, no recovery draft').length);
  await turn();
  assert.equal(editor.said.filter(line => /recovery draft cannot be written/.test(line)).length, 1);
  works = true;
  await turn();
  assert.equal(all('any', 'Unsaved, no recovery draft').length, 0);
  assert.deepEqual([sent[0].sourceBaseName, sent[0].sourceMapId, sent[0].baseName], ['ctf_ash', 'ctf_ash', 'ctf_ash_e']);
  // A drawn tunnel is no part of a .pms, so the draft carries it beside the map
  await editor.act(() => editor.now.setTunnelPath([{ x: 0, y: 0 }, { x: 300, y: 0 }]));
  await turn();
  assert.deepEqual((sent.at(-1)!.sketch as { path: unknown }).path, [{ x: 0, y: 0 }, { x: 300, y: 0 }]);
});

test('a draft that another tab has open is marked and cannot be deleted or opened', async t => {
  const held = new Set<string>();
  const locks = { request: async (name: string, work: () => Promise<void>) => { held.add(name); await work(); held.delete(name); },
    query: async () => ({ held: [...held].map(name => ({ name })) }) };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
  t.after(() => { delete (navigator as { locks?: unknown }).locks; });
  const editor = await edited(t); // stands for the other tab
  const id = editor.now.snapshot!.draftId;
  const pms = Buffer.from(serializePms(map())).toString('base64');
  const draft = { draftId: id, baseName: 'ctf_ash_e', title: '', updatedAt: 1, sourceMapId: 'ctf_ash', polygonCount: 1, propCount: 0, fileSize: 1 };
  const server = serve({ 'GET /api/editor/drafts': { drafts: [draft] },
    [`/api/editor/drafts/${id}/claim`]: { ...draft, draftId: 'fresh', sourceBaseName: 'ctf_ash', mapAiMode: 'climb', pmsBase64: pms } });
  t.after(server.restore);
  const recovered: RecoveredDraft[] = [];
  await render(createElement(EditorDraftRecoveryBanner, { isEditorOpen: false, onRecoverDraft: opts => { recovered.push(opts); } }));
  await settle(850);
  const buttons = () => [get('button', 'Restore draft'), get('button', 'Discard')].map(b => (b as HTMLButtonElement).disabled);
  assert.match(document.body.textContent!, /ctf_ash_e is being edited in another tab/);
  assert.deepEqual(buttons(), [true, true]);
  // The other tab is gone: coming back to this one offers the draft
  await editor.act(() => { editor.now.closeEditor(true); });
  await settle();
  assert.equal(held.size, 0);
  await editor.act(() => { window.dispatchEvent(new Event('focus')); });
  await settle(10);
  assert.deepEqual(buttons(), [false, false]);
  await click(get('button', 'Restore draft'));
  await settle(10);
  assert.deepEqual([recovered[0].sourceBaseName, recovered[0].initialBaseName, recovered[0].mapAiMode], ['ctf_ash', 'ctf_ash_e', 'climb']);
});

test('before the page loads again the map is put aside at once, and a failure is told', async t => {
  const editor=await openEditor(t,mapOf({polygons:[triangle([0,0],[50,0],[0,50])]}));
  assert.equal(await editor.now.keepDraft(),true,'nothing was changed');
  await editor.act(() => editor.now.updateHeader({mapName:'Changed'}));
  let status=503,written=0;
  t.mock.method(globalThis,'fetch',async (url:string) => {
    assert.match(String(url),/\/api\/editor\/drafts\//);
    written++;
    return new Response(null,{status});
  });
  assert.equal(await editor.now.keepDraft(),false);
  status=200;
  assert.equal(await editor.now.keepDraft(),true);
  assert.equal(await editor.now.keepDraft(),true);
  assert.equal(written,2,'the same map is not written twice');
});
