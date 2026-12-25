import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorDocument, emptySelection } from '../src/client/editor/EditorDocument';
import { createEmptyMap, makeQuadPolys } from '../src/shared/emptyMap';
import { mirrorAxisFor, mirrorScenery, propSide, syncMirroredScenery } from '../src/shared/mirroredScenery';
import { prepareMapForSave } from '../src/shared/pmsCompiler';
import { computePropAabb, type PmsMapData, type PmsProp } from '../src/shared/pmsParser';

const white = { r: 255, g: 255, b: 255, a: 255 };
function prop(x: number, y = 40, extra: Partial<PmsProp> = {}): PmsProp {
  return { index: 0, active: true, style: 1, width: 40, height: 60, x, y, rotation: .2, scaleX: 1, scaleY: 1, alpha: 255,
    color: white, level: 1, ...extra };
}
/** A symmetric floor about x = 0, a tree and a crate on each side that differ, and a lamp on the axis. */
function decorated(): PmsMapData {
  const map = createEmptyMap({ title: 't', texture: 'default.bmp' });
  map.polygons = makeQuadPolys(-400, 100, 400, 140, { polyType: 0, bounciness: 1, topColor: white, bottomColor: white });
  map.scenery = [{ index: 1, filename: 'tree.bmp', usedCount: 3, date: 0 }, { index: 2, filename: 'crate.bmp', usedCount: 2, date: 0 },
    { index: 3, filename: 'lamp.bmp', usedCount: 1, date: 0 }];
  map.props = [prop(-300), prop(-150, 60, { style: 2 }), prop(250, 30), prop(-20, 0, { style: 3, rotation: 0 }), prop(100, 70, { style: 2 })];
  map.props.forEach((p, index) => { p.index = index; });
  return prepareMapForSave(map, { geometryDirty: true });
}
const centre = (p: PmsProp) => { const b = computePropAabb(p); return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }; };
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
/** Every prop off the axis has its mirror image on the other side. */
function symmetric(map: PmsMapData, axis = 0) {
  return map.props.every((p) => {
    const c = centre(p);
    if (propSide(p, axis) === 'centre') return true;
    return map.props.some((q) => q.style === p.style && near(centre(q).x, 2 * axis - c.x) && near(centre(q).y, c.y) &&
      near(q.scaleX, -p.scaleX) && near(q.rotation, -p.rotation));
  });
}

test('keeping one half replaces the scenery of the other half with its mirror image', () => {
  const map = decorated();
  assert.equal(mirrorAxisFor(map), 0);
  const made = mirrorScenery(map, 0, 'left');
  // The left tree and crate and the lamp on the axis stay in their order; their mirrors follow
  assert.deepEqual(made.from, [0, 1, 3, 0, 1]);
  assert.deepEqual(made.mirrored, [false, false, false, true, true]);
  assert.deepEqual(made.map.props.map((p) => p.index), [0, 1, 2, 3, 4]);
  assert.equal(made.map.props[3].style, 1);
  assert.ok(near(centre(made.map.props[3]).x, -centre(map.props[0]).x));
  assert.ok(symmetric(made.map));
  assert.equal(made.map.polygons, map.polygons, 'terrain is not touched');
  assert.equal(made.map.props.filter((p) => propSide(p, 0) === 'right').length, 2, 'the old right half is gone');
});

test('an edit of one half is mirrored onto the other, whichever half it is', () => {
  const base = mirrorScenery(decorated(), 0, 'left').map;
  // Move the right tree (a mirror) up and to the right: the left tree follows
  const moved = { ...base, props: base.props.map((p, i) => (i === 3 ? { ...p, x: p.x + 50, y: p.y - 20 } : p)) };
  const synced = syncMirroredScenery(base, moved, 0)!;
  assert.equal(synced.side, 'right');
  assert.ok(symmetric(synced.map));
  const trees = synced.map.props.filter((p) => p.style === 1).map(centre);
  assert.ok(trees.some((c) => near(c.x, centre(moved.props[3]).x)) && trees.some((c) => near(c.x, -centre(moved.props[3]).x)));
  // Delete the left crate: its mirror goes too
  const deleted = { ...base, props: base.props.filter((_, i) => i !== 1) };
  const afterDelete = syncMirroredScenery(base, deleted, 0)!;
  assert.equal(afterDelete.map.props.filter((p) => p.style === 2).length, 0);
  // Add a crate on the right: a mirror appears on the left
  const added = { ...base, props: [...base.props, prop(320, 50, { style: 2, index: base.props.length })] };
  const afterAdd = syncMirroredScenery(base, added, 0)!;
  assert.equal(afterAdd.map.props.filter((p) => p.style === 2).length, 4);
  assert.ok(symmetric(afterAdd.map));
  // Nothing to do when the props did not change, or only the lamp on the axis did
  assert.equal(syncMirroredScenery(base, { ...base, polygons: [] }, 0), undefined);
  const lamp = { ...base, props: base.props.map((p, i) => (i === 2 ? { ...p, alpha: 120 } : p)) };
  assert.equal(syncMirroredScenery(base, lamp, 0), undefined);
});

test('the editor keeps the halves mirrored while dragging, and undo restores the earlier scenery', () => {
  const doc = new EditorDocument({ map: decorated() });
  const original = doc.getSnapshot().map;
  let snap = doc.mirrorSceneryFrom('right', 0);
  assert.deepEqual(snap.sceneryMirror, { axisX: 0 });
  assert.ok(symmetric(snap.map));
  // The right tree (index 0 now) is selected and dragged; each frame is computed from where the drag started
  doc.setSelection({ ...emptySelection(), props: [0] });
  const start = doc.getSnapshot().map;
  const frame = (dx: number) => ({ ...start, props: start.props.map((p, i) => (i === 0 ? { ...p, x: p.x + dx } : p)) });
  for (const dx of [10, 25, 40]) snap = doc.commit({ label: 'Move selection', nextMap: frame(dx), transactionId: 'obj_move_1797000000000' });
  assert.ok(symmetric(snap.map));
  const tree = snap.map.props[snap.selection.props[0]];
  assert.ok(near(centre(tree).x, centre(start.props[0]).x + 40), 'the dragged tree stays selected and follows the pointer');
  assert.equal(snap.map.props.filter((p) => p.style === 1 && near(centre(p).x, -centre(tree).x)).length, 1);
  assert.equal(snap.undoStack.length, 2, 'one undo step for the mirror and one for the whole drag');
  // Turned off, an edit stays on its own half
  snap = doc.setSceneryMirror(null);
  const lonely = { ...snap.map, props: [...snap.map.props, prop(300, 0, { index: snap.map.props.length })] };
  snap = doc.commit({ label: 'Place scenery', nextMap: lonely });
  assert.equal(snap.map.props.length, lonely.props.length);
  doc.undo();
  snap = doc.undo();
  assert.deepEqual(snap.sceneryMirror, null, 'turned off by hand');
  snap = doc.undo();
  assert.equal(snap.map, original);
  assert.equal(snap.sceneryMirror, null, 'undoing the mirror step turns mirrored decorating off');
  snap = doc.redo();
  assert.deepEqual(snap.sceneryMirror, { axisX: 0 }, 'redoing it turns it on again');
  snap = doc.jumpToHistoryDepth(0);
  assert.equal(snap.sceneryMirror, null);
  assert.equal(snap.map, original);
});

test('undo and redo never switch mirrored decorating on again over a half decorated by hand', () => {
  const count = (doc: EditorDocument) => doc.getSnapshot().map.props.length;
  const put = (doc: EditorDocument, x: number) => {
    const { map } = doc.getSnapshot();
    doc.commit({ label: 'Place scenery', nextMap: { ...map, props: [...map.props, prop(x, 0, { index: map.props.length })] } });
  };
  const back = (doc: EditorDocument, steps: number) => { for (let i = 0; i < steps; i++) doc.undo(); };
  const again = (doc: EditorDocument, steps: number) => { for (let i = 0; i < steps; i++) doc.redo(); };
  const mirror = (doc: EditorDocument) => doc.getSnapshot().sceneryMirror?.axisX ?? null;

  for (const jump of [false, true]) {
    const doc = new EditorDocument({ map: decorated() });
    doc.mirrorSceneryFrom('left', 0);
    doc.setSceneryMirror(null);
    put(doc, 300); // one tree only on the right
    if (jump) { doc.jumpToHistoryDepth(0); doc.jumpToHistoryDepth(2); } else { back(doc, 2); again(doc, 2); }
    assert.equal(mirror(doc), null);
    const before = count(doc);
    put(doc, -200);
    assert.equal(count(doc), before + 1, 'the tree on the right is still there');
  }

  // A second start about another axis: undoing it goes back to the first one, unless mirroring was switched off by hand
  const doc = new EditorDocument({ map: decorated() });
  doc.mirrorSceneryFrom('left', 0);
  doc.mirrorSceneryFrom('left', 20);
  back(doc, 1);
  assert.equal(mirror(doc), 0);
  again(doc, 1);
  assert.equal(mirror(doc), 20);
  doc.setSceneryMirror(null);
  back(doc, 1);
  assert.equal(mirror(doc), null);

  // Mirroring a map that is mirrored already changes nothing, so there is no step, and no other step takes the blame
  const twice = new EditorDocument({ map: mirrorScenery(decorated(), 0, 'left').map });
  put(twice, 0);
  twice.mirrorSceneryFrom('left', 0);
  const steps = twice.getSnapshot().undoStack.length;
  twice.mirrorSceneryFrom('left', 0);
  assert.equal(twice.getSnapshot().undoStack.length, steps);
  assert.equal(mirror(twice), 0);
});
