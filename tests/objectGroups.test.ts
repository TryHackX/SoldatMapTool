import { FREE, LAYERS, circle, mapOf, picture, spawn, triangle } from './openEditor';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeProjectFile, encodeProjectFile } from '../src/client/editor/projectFile';
import { deleteSelection, duplicateSelection, EditorDocument, emptySelection, extractSelectionBundle, insertElementBundle, reorderSelectedPolygons, reorderSelectedProps, type StepName } from '../src/client/editor/EditorDocument';
import { splitEdgeAt } from '../src/client/editor/vertexTool';
import { EditorSpatialIndex } from '../src/client/editor/spatialIndex';
import { cutAtAxis, groupImages, imagesOppositeOf } from '../src/shared/bothHalves';
import { uprightAxis, type HalvesMirror } from '../src/shared/mirrorAxis';
import { groupFormedBy, joinToGroup, leaveGroups, objectsOfGroup, readStoredGroups, storedGroups, withoutHiddenGroups, type ObjectPlaces } from '../src/shared/objectGroups';
import { mirrorMapElements, prepareMapForSave } from '../src/shared/pmsCompiler';
import { parsePmsFull, serializePms, type PmsMapData } from '../src/shared/pmsParser';
import { mirrorScenery, symmetrizeMap } from '../src/shared/symmetrizeMap';
import { subdividePolygons } from '../src/shared/terrainGenerator';

type Chosen = Partial<ReturnType<typeof emptySelection>>;
const chosen = (part: Chosen) => ({ ...emptySelection(), ...part });
/** A tree of a trunk, a crown, a start and a collider on the left, with loose things before, between and after them. */
const TREE: Chosen = { polygons: [1], props: [1], spawns: [1], colliders: [0] };
function garden(): PmsMapData {
  const map = mapOf({
    polygons: [triangle([-400, 0], [-300, 0], [-350, 40]), triangle([-220, -100], [-180, -100], [-200, 0]), triangle([300, 0], [400, 0], [350, 40])],
    props: [picture(-350, -20, 30, 30), picture(-200, -140, 80, 60, { index: 1 }), picture(350, -20, 30, 30, { index: 2 })],
    spawnpoints: [spawn(-350, -60, 1), spawn(-200, -200, 5, 1)],
    colliders: [circle(-200, -150, 40)],
  });
  return map;
}
const planted = (map = garden(), part = TREE, name = 'Tree') => joinToGroup(map, chosen(part), name).map;
const names = (map: PmsMapData) => (map.editorGroups ?? []).map(({ name }) => name);
/** How many objects of each kind are in the group with this name */
const sizes = (map: PmsMapData, name: string) => {
  const group = map.editorGroups?.find((g) => g.name === name);
  const { polygons, props, spawns, colliders, waypoints } = group ? objectsOfGroup(map, group.id) : emptySelection();
  return [polygons.length, props.length, spawns.length, colliders.length, waypoints.length];
};
const MIRROR: HalvesMirror = { ...uprightAxis(0), swapTeams: true };

test('a group follows its objects through deleting, ordering, cutting and undo', () => {
  const doc = new EditorDocument({ map: garden() });
  const edit = (label: StepName, change: (map: PmsMapData) => PmsMapData) => doc.commit({ label, nextMap: change(doc.getSnapshot().map) }).map;
  const middle = (map: PmsMapData) => {
    const { polygons, props, spawns, colliders } = objectsOfGroup(map, map.editorGroups![0].id);
    return [...polygons.map((i) => map.polygons[i].vertices[0].x), ...props.map((i) => map.props[i].x), ...spawns.map((i) => map.spawnpoints[i].x), ...colliders.map((i) => map.colliders[i].x)];
  };
  const tree = middle(edit('make_a_group', (map) => planted(map)));
  edit('delete_selection', (map) => deleteSelection(map, chosen({ polygons: [0], props: [0], spawns: [0] })));
  assert.deepEqual(middle(doc.getSnapshot().map), tree, 'what lay before it is gone and all numbers moved up');
  edit('scenery_order_front', (map) => reorderSelectedProps(map, [0], 'front').nextMap);
  edit('polygon_draw_order', (map) => reorderSelectedPolygons(map, [0], 'front').nextMap);
  assert.deepEqual(middle(doc.getSnapshot().map), tree);
  edit('divide_polygons', (map) => subdividePolygons(map, objectsOfGroup(map, 1).polygons).nextMap);
  assert.deepEqual(sizes(doc.getSnapshot().map, 'Tree'), [4, 1, 1, 1, 0], 'the pieces of a polygon stay in its group');
  edit('split_polygon_edge', (map) => splitEdgeAt(map, { polyIndex: objectsOfGroup(map, 1).polygons[0], edgeIndex: 0, x: -210, y: -100 }, true).map);
  assert.deepEqual(sizes(doc.getSnapshot().map, 'Tree'), [5, 1, 1, 1, 0]);
  doc.jumpToHistoryDepth(1);
  assert.deepEqual(middle(doc.getSnapshot().map), tree);
  doc.undo();
  assert.equal(doc.getSnapshot().map.editorGroups, undefined);
  doc.redo();
  doc.redo();
  assert.deepEqual(middle(doc.getSnapshot().map), tree);
  edit('delete_selection', (map) => deleteSelection(map, { ...emptySelection(), ...objectsOfGroup(map, 1) }));
  assert.equal(doc.getSnapshot().map.editorGroups, undefined, 'a group without objects is gone');
});

test('a polygon that is cut at the axis stays in its group with both pieces', () => {
  const map = planted(mapOf({ polygons: [triangle([-100, 0], [100, 0], [30, 80])], props: [picture(0, -40, 20, 20)] }), { polygons: [0], props: [0] });
  const cut = cutAtAxis(map, MIRROR);
  assert.ok(cut.polygons.length > 1);
  assert.deepEqual(sizes(cut, 'Tree'), [cut.polygons.length, 1, 0, 0, 0]);
});

test('a copy of a group is a new group with the same name and a number, also on another map', () => {
  const once = duplicateSelection(planted(), { ...emptySelection(), ...objectsOfGroup(planted(), 1) })!;
  assert.deepEqual(names(once.nextMap), ['Tree', 'Tree 2']);
  assert.deepEqual(sizes(once.nextMap, 'Tree 2'), [1, 1, 1, 1, 0]);
  assert.equal(groupFormedBy(once.nextMap, once.nextSelection)?.name, 'Tree 2', 'the copy is selected');
  const twice = duplicateSelection(once.nextMap, once.nextSelection)!;
  assert.deepEqual(names(twice.nextMap), ['Tree', 'Tree 2', 'Tree 3']);

  const copied = JSON.parse(JSON.stringify(extractSelectionBundle(planted(), { ...emptySelection(), ...objectsOfGroup(planted(), 1) })));
  assert.deepEqual(names(insertElementBundle(garden(), copied.bundle, copied.bounds, 0, 0).nextMap), ['Tree']);
  const part = extractSelectionBundle(planted(), chosen({ props: [1] }))!;
  assert.equal(part.bundle.groups, undefined, 'one picture of a tree is no tree');
});

test('one group takes loose objects in, and what leaves it is loose again', () => {
  const map = planted();
  const grown = joinToGroup(map, chosen({ ...TREE, polygons: [0, 1] }), 'Other').map;
  assert.deepEqual([names(grown), sizes(grown, 'Tree')], [['Tree'], [2, 1, 1, 1, 0]]);
  const two = joinToGroup(map, chosen({ polygons: [0, 2] }), 'Tree').map;
  assert.deepEqual(names(two), ['Tree', 'Tree 2']);
  const joined = joinToGroup(two, chosen({ ...TREE, polygons: [0, 1, 2] }), 'Base').map;
  assert.deepEqual([names(joined), sizes(joined, 'Base')], [['Base'], [3, 1, 1, 1, 0]]);
  assert.deepEqual(sizes(leaveGroups(map, chosen({ props: [1] })), 'Tree'), [1, 0, 1, 1, 0]);
  assert.equal(leaveGroups(map, chosen(TREE)).editorGroups, undefined);
});

test('the mirrored half gets groups of its own, and a group across the axis takes its other half in', () => {
  const base = garden();
  // A gate over the axis: its right half is replaced by the image of the left one
  base.polygons.push(triangle([-60, -50], [60, -50], [0, 0]));
  base.props.push(picture(-40, -80, 20, 20, { index: 3 }), picture(40, -90, 24, 24, { index: 4 }));
  const map = planted(planted(base), { polygons: [3], props: [3, 4] }, 'Gate');
  const symmetric = (from: PmsMapData) => {
    const made = symmetrizeMap(from, { axis: MIRROR, side: 'left', swapTeams: true })!.map;
    return groupImages(from, made, imagesOppositeOf(made, MIRROR, 'left'), MIRROR);
  };
  const made = symmetric(map);
  assert.deepEqual(names(made), ['Tree', 'Gate', 'Tree 2']);
  assert.deepEqual([sizes(made, 'Tree'), sizes(made, 'Tree 2')], [[1, 1, 1, 1, 0], [1, 1, 1, 1, 0]]);
  assert.equal(sizes(made, 'Gate')[1], 2);
  assert.equal(sizes(made, 'Gate')[0] % 2, 0, 'both halves of the cut polygon');
  assert.ok(objectsOfGroup(made, 3).polygons.every((i) => made.polygons[i].vertices.every(({ x }) => x > 0)));
  assert.deepEqual(names(symmetric(made)), ['Tree', 'Gate', 'Tree 2'], 'once more: the old right half went, and its name is free');

  // Only the pictures are made anew: they join the terrain of the tree on the other side
  const turned = { ...made, props: made.props.map((p) => (p.x > 100 ? { ...p, y: p.y - 30 } : p)) };
  const again = mirrorScenery(turned, MIRROR, 'left'), scenery = groupImages(turned, again, imagesOppositeOf(again, MIRROR, 'left', 'props'), MIRROR);
  assert.deepEqual([sizes(scenery, 'Tree'), sizes(scenery, 'Tree 2'), names(scenery).length], [[1, 1, 1, 1, 0], [1, 1, 1, 1, 0], 3]);
});

test('with both halves edited a new group gets a counterpart, and no edit mixes the two', () => {
  const doc = new EditorDocument({ map: mapOf({ polygons: [triangle([-400, 0], [-300, 0], [-350, 40]), triangle([400, 0], [300, 0], [350, 40])] }) });
  doc.setMirror(MIRROR);
  const { bundle, bounds } = extractSelectionBundle(planted(), chosen(TREE))!;
  const put = insertElementBundle(doc.getSnapshot().map, bundle, bounds, -200, -100);
  const { map, selection } = doc.commit({ label: 'paste_elements', ...put });
  assert.deepEqual(names(map), ['Tree', 'Tree 2']);
  assert.deepEqual([sizes(map, 'Tree'), sizes(map, 'Tree 2')], [[1, 1, 1, 1, 0], [1, 1, 1, 1, 0]]);
  assert.equal(groupFormedBy(map, selection)?.name, 'Tree', 'the one that was put down is selected');
  // One more picture in the tree on the left goes into the tree on the right as well
  doc.setOpenGroup(1, emptySelection());
  const next = { ...map, props: [...map.props, picture(-230, -100, 20, 20, { index: map.props.length })] };
  const grown = doc.commit({ label: 'place_scenery', nextMap: next, nextSelection: chosen({ props: [map.props.length] }) }).map;
  assert.deepEqual([sizes(grown, 'Tree'), sizes(grown, 'Tree 2')], [[1, 2, 1, 1, 0], [1, 2, 1, 1, 0]]);
  const cleared = doc.commit({ label: 'delete_selection', nextMap: deleteSelection(grown, chosen(objectsOfGroup(grown, 1))), nextSelection: emptySelection() }).map;
  assert.equal(cleared.editorGroups, undefined);
});

test('flipping in its place keeps a group together', () => {
  const map = planted(), targets = objectsOfGroup(map, 1);
  assert.deepEqual(sizes(mirrorMapElements(map, { mode: 'flip_in_place', axis: uprightAxis(-200), swapTeams: false, targets }).nextMap, 'Tree'), [1, 1, 1, 1, 0]);
});

test('a project file keeps the groups, and the map in it is the same as without them', () => {
  // The first picture is never drawn: saving edited scenery drops it, and the numbers behind it move up
  const plain = parsePmsFull(serializePms(prepareMapForSave(garden(), { geometryDirty: true, sceneryDirty: true })));
  const doc = new EditorDocument({ map: plain });
  doc.commit({ label: 'make_a_group', nextMap: planted(plain) });
  assert.equal(doc.isSceneryDirty(), false, 'joining pictures is no change of the scenery');
  const prepared = prepareMapForSave(doc.getSnapshot().map, { geometryDirty: doc.isGeometryDirty(), sceneryDirty: doc.isSceneryDirty() });
  assert.deepEqual(serializePms(prepared), serializePms(plain));
  const locked = { ...prepared, editorGroups: prepared.editorGroups!.map((group) => ({ ...group, locked: true as const })) };
  const { map } = decodeProjectFile(encodeProjectFile('garden', locked));
  assert.deepEqual([names(map), sizes(map, 'Tree'), map.editorGroups![0].locked], [['Tree'], [1, 1, 1, 1, 0], true]);
  assert.equal(decodeProjectFile(encodeProjectFile('garden', plain)).map.editorGroups, undefined);

  const gone = { ...planted(), props: garden().props.map((p, i) => ({ ...planted().props[i], active: i > 0 && p.active })) };
  const compacted = prepareMapForSave(gone, { sceneryDirty: true });
  assert.equal(compacted.props.length, 2);
  const [stored] = storedGroups(compacted)!;
  assert.deepEqual(stored.props, [0]);
  assert.deepEqual(readStoredGroups([{ name: 'Tree', props: [0, -1, 'x', 1.5], polygons: 'no' }, { name: '' }, null, 7]),
    [{ name: 'Tree', polygons: [], props: [0], spawns: [], colliders: [], waypoints: [] }]);
});

test('nothing on the map finds a hidden or locked group, and a hidden one is not drawn', () => {
  const everything: ObjectPlaces = { polygons: [0, 1, 2], props: [0, 1, 2], spawns: [0, 1], colliders: [0], waypoints: [] };
  const state = (change: { hidden?: true; locked?: true }) => ({ ...planted(), editorGroups: [{ id: 1, name: 'Tree', ...change }] });
  const LOCKS = { polygons: false, sceneryBack: false, sceneryMid: false, sceneryFront: false, spawns: false, flags: false, bonuses: false, colliders: false, waypoints: false };
  const seen = (map: PmsMapData) => {
    const index = new EditorSpatialIndex(map), { polygons, props, spawns, colliders } = index.selectInBox(-1000, -1000, 1000, 1000, LAYERS, LOCKS);
    return { hits: index.pickObjectsAtPoint(-200, -120, 1, LAYERS, LOCKS).length, corners: index.pickVerticesAtPoint(-200, 0, 1, LAYERS, LOCKS).length,
      caught: index.snapPoint(-203, 2, 1, { ...(FREE as Required<typeof FREE>), gridSize: 16, weldSharedVertices: true, snapToVertices: true }).indicator !== null,
      polygons, props, spawns, colliders };
  };
  assert.deepEqual(seen(state({})), { hits: 1, corners: 1, caught: true, polygons: [0, 1, 2], props: [0, 1, 2], spawns: [0, 1], colliders: [0] });
  const rest = { hits: 0, corners: 0, polygons: [0, 2], props: [0, 2], spawns: [0], colliders: [] };
  assert.deepEqual(seen(state({ locked: true })), { ...rest, caught: true });
  assert.deepEqual(seen(state({ hidden: true })), { ...rest, caught: false });
  assert.equal(withoutHiddenGroups(state({ locked: true })).props.length, everything.props.length);
  const { polygons, props, spawnpoints, colliders } = withoutHiddenGroups(state({ hidden: true }));
  assert.deepEqual([polygons.length, props.length, spawnpoints.length, colliders.length], [2, 2, 1, 0]);
});
