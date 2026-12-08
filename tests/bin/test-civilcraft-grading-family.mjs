#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Synthetic grading families through the same Project methods as Feature Line Properties.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(root, 'public_html');
const app = path.join(web, 'assets/apps/civilcraft/dev');
const { imports } = JSON.parse(fs.readFileSync(path.join(app, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(web, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const { Project } = await import(pathToFileURL(path.join(app, 'project.js')));
const { init } = await import(pathToFileURL(path.join(app, 'i18n.js')));
const { createLive } = await import(pathToFileURL(path.join(app, 'live.js')));
const { checkGradingFaceSlopes } = await import(pathToFileURL(path.join(app, 'grading-family-ui.js')));
assert.equal(typeof checkGradingFaceSlopes, 'function', 'grading Preview exposes a proposed-face slope check');
init({ strings: JSON.parse(fs.readFileSync(path.join(app, 'lang/en.json'), 'utf8')) });

const xyz = (x, y, z = 100) => ({ x, y, z });
const ground = (xs = [-15, 45], ys = [-30, 30], height = () => 100, hole = () => false) => {
  const pts = ys.flatMap((y) => xs.map((x) => xyz(x, y, height(x, y))));
  const faces = [];
  for (let y = 0; y < ys.length - 1; y++) for (let x = 0; x < xs.length - 1; x++) {
    if (hole(x, y)) continue;
    const a = y * xs.length + x, b = a + 1, c = a + xs.length, d = c + 1;
    faces.push([a, b, d], [a, d, c]);
  }
  return { pts, faces };
};
const recipe = {
  name: 'Shelf proposal', targetId: 'eg', side: 1,
  steps: [{ width: 4, mode: 'slope', value: -5 }, { width: 3, mode: 'delta', value: 1 }],
  cut: 2, fill: 2,
};
const file = (opts = {}) => ({
  format: 'civilcraft-project', version: 1, units: 'm',
  surface: { name: 'Primary EG', tin: ground() },
  surfaces: [{ id: 'sf7', name: 'Independent EG', tin: ground(undefined, undefined, () => 106) }],
  features: [
    { id: 'f1', name: 'Crest', use: 'off', pts: [xyz(0, 0, 104), xyz(20, 0, 104)] },
    { id: 'f2', name: 'Manual line', use: 'off', pts: [xyz(4, 4, 101), xyz(16, 4, 101)] },
  ],
  ...opts,
});
const open = (obj = file()) => Project.fromJSON(obj).project;
const saved = (p) => JSON.parse(JSON.stringify(p.toJSON()));
const stateOf = (p) => { const { saved: timestamp, ...data } = saved(p); return data; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, String(a) + ' ≈ ' + b);

{
  let p = open();
  assert.equal(typeof p.previewGradingFamily, 'function', 'Feature Line Properties can preview a saved grading family');
  const before = stateOf(p);
  const preview = p.previewGradingFamily('f1', recipe);
  assert.equal(preview.problem, null);
  assert.deepEqual(preview, p.previewGradingFamily('f1', recipe), 'deterministic repeated preview');
  assert.deepEqual(stateOf(p), before, 'preview leaves the native project byte-equivalent apart from timestamp');
  assert.equal(p.undoStack.length, 0);
  near(preview.offsets[0][0].y, -4);
  near(preview.offsets[0][0].z, 103.8);
  near(preview.offsets[1][0].y, -7);
  near(preview.offsets[1][0].z, 104.8);
  near(preview.ties[0].point.y, -16.6);
  near(preview.ties[0].point.z, 100);
  assert.equal(preview.ties[0].kind, 'fill');
  assert.ok(preview.tin.faces.length > 2);

  assert.equal(p.applyGradingFamily(preview).problem, null);
  const family = p.gradingFamily('f1');
  const surfaceId = family.run.surface.id;
  const lineIds = family.run.offsets.map((output) => output.id);
  assert.equal(p.undoStack.length, 1);
  assert.equal(p.state.features.length, 5);
  assert.equal(p.extraList().length, 2);
  assert.equal(p.otherSurfaces().filter((s) => s.id === surfaceId)[0].name, recipe.name);
  near(p.otherSurfaces().find((s) => s.id === surfaceId).surface.elevationAt(10, -7), 104.8);
  assert.deepEqual(p.state.surface, before.surface);
  assert.deepEqual(p.state.features[1], before.features[1]);
  p.undo();
  assert.deepEqual(stateOf(p), before);
  p.redo();
  assert.equal(p.gradingFamily('f1').run.surface.id, surfaceId);

  p = open(saved(p));
  assert.deepEqual(p.gradingFamily('f1'), family);
  const rerun = p.previewGradingFamily('f1', recipe);
  assert.equal(p.applyGradingFamily(rerun).problem, null);
  assert.equal(p.undoStack.length, 0, 'unchanged replay adds no undo step');
  assert.equal(p.state.features.length, 5);

  const updated = { ...recipe, steps: [{ width: 4, mode: 'slope', value: -10 }, recipe.steps[1]] };
  assert.equal(p.saveGradingFamily('f1', updated).problem, null);
  const reopened = open(saved(p));
  assert.deepEqual(reopened.gradingFamily('f1').recipe, updated);
  assert.deepEqual(reopened.gradingFamily('f1').run.recipe, recipe);
  assert.equal(reopened.extraList().length, 2, 'save recipe leaves last run outputs alone');
  const updatePreview = reopened.previewGradingFamily('f1', updated);
  assert.equal(reopened.applyGradingFamily(updatePreview).problem, null);
  const newRun = reopened.gradingFamily('f1').run;
  assert.deepEqual(newRun.offsets.map((output) => output.id), lineIds);
  assert.equal(reopened.extraList().length, 2);
  const z = () => reopened.otherSurfaces().find((s) => s.name === recipe.name).surface.elevationAt(10, -7);
  near(z(), 104.6);
  reopened.undo();
  near(z(), 104.8);
  reopened.redo();
  near(z(), 104.6);

  const stale = reopened.previewGradingFamily('f1', updated);
  reopened.change('Manual line edit', (s) => { s.features.find((x) => x.id === 'f2').pts[0].z += 1; });
  const changed = stateOf(reopened);
  assert.equal(reopened.applyGradingFamily(stale).problem, 'stale');
  assert.deepEqual(stateOf(reopened), changed);

  const edited = open(saved(reopened));
  edited.change('Edit generated line', (s) => { s.features.find((x) => x.id === lineIds[0]).pts[0].z += 1; });
  const conflict = edited.previewGradingFamily('f1', updated);
  assert.equal(conflict.problem, 'owned');
  assert.equal(edited.applyGradingFamily(conflict).problem, 'owned');
  assert.equal(edited.state.features.find((x) => x.id === lineIds[0]).pts[0].z, 104.6);
  const editedTin = open(saved(p));
  editedTin.change('Edit proposal mesh', () => { const tin = editedTin.xtins.get(surfaceId); editedTin.setExtraTins(new Map(editedTin.xtins).set(surfaceId, { ...tin, pts: tin.pts.map((q, i) => (i ? q : { ...q, z: q.z + 1 })) })); });
  const retainedTin = stateOf(editedTin);
  assert.equal(editedTin.applyGradingFamily(editedTin.previewGradingFamily('f1', recipe)).problem, 'owned');
  assert.deepEqual(stateOf(editedTin), retainedTin);
  const taken = p.previewGradingFamily('f1', { ...recipe, name: ' independent eg ' });
  assert.equal(taken.problem, 'name');
}

{
  const p = open();
  const other = p.previewGradingFamily('f1', { ...recipe, side: -1, targetId: 'sf7', cut: 3 });
  assert.equal(other.problem, null);
  near(other.offsets[0][0].y, 4);
  near(other.offsets[0][0].z, 103.8);
  assert.equal(other.ties[0].kind, 'cut');
  near(other.ties[0].point.y, 10.6);
  near(other.ties[0].point.z, 106);

  const corner = open(file({ features: [{ ...file().features[0], pts: [xyz(0, 0, 104), xyz(20, 0, 104), xyz(20, -20, 104)] }],
    surface: { name: 'Wide EG', tin: ground([-40, 60], [-70, 30]) } }));
  const r = corner.previewGradingFamily('f1', { ...recipe, steps: [{ width: 3, mode: 'delta', value: 0 }] });
  assert.equal(r.problem, null);
  const i = r.ties.findIndex((tie) => tie.station === 20);
  assert.ok(i > 0, 'the original vertex has its own station');
  near(r.offsets[0][i].x, 17);
  near(r.offsets[0][i].y, -3);
  near(r.ties[i].point.x, 9);
  near(r.ties[i].point.y, -11);
}

{
  // Both boundaries of a 0.02 m hole have EG elevations. A step-and-bisect
  // caster, or a caster that checks only triangle-edge elevations, can jump it.
  const holed = ground([-15, 45], [-30, -8.02, -8, 30], () => 100, (_, y) => y === 1);
  const p = open(file({ surface: { name: 'Ground with a gap', tin: holed } }));
  const gap = p.previewGradingFamily('f1', recipe);
  assert.equal(gap.problem, 'ties');
  assert.ok(gap.ties.every((tie) => !tie.point && tie.kind === 'coverage'));
  assert.equal(gap.tin, null);
  assert.equal(p.applyGradingFamily(gap).problem, 'ties');
  assert.equal(p.gradingFamily('f1'), null);
  assert.equal(p.undoStack.length, 0);

  // This hole is wholly inside the grading footprint, between adjacent sample rays.
  const between = ground([-15, 0.20, 0.22, 45], [-30, -9.2, -9.1, 30], () => 100, (x, y) => x === 1 && y === 1);
  const q = open(file({ surface: { name: 'Ground with a small hole', tin: between } }));
  const gapBetween = q.previewGradingFamily('f1', recipe);
  assert.ok(gapBetween.ties.every((tie) => tie.point));
  assert.equal(gapBetween.problem, 'coverage');
  assert.equal(gapBetween.tin, null);

  // A dirty neighboring patch repeats the missing area's measure but leaves its hole empty.
  const overlap = ground([-15, 0.20, 0.25, 0.30, 45], [-30, -10, -9.95, 30], () => 100, (x, y) => x === 1 && y === 1);
  const adjacent = overlap.faces.filter((face) => face.every((v) =>
    overlap.pts[v].x >= 0.25 && overlap.pts[v].x <= 0.30 && overlap.pts[v].y >= -10 && overlap.pts[v].y <= -9.95));
  assert.equal(adjacent.length, 2);
  overlap.faces.push(...adjacent);
  const dirty = open(file({ surface: { name: 'Ground with overlapping faces and a hole', tin: overlap },
    features: [{ ...file().features[0], pts: [xyz(0, 0, 105), xyz(20, 0, 105)] }] }));
  const withHole = dirty.previewGradingFamily('f1', { ...recipe, steps: [{ width: 7, mode: 'delta', value: 0 }] });
  assert.equal(dirty.eg().surface.elevationAt(0.225, -9.975), null);
  assert.equal(withHole.problem, 'coverage', 'overlapping ground faces cannot hide NoData');
  assert.equal(dirty.applyGradingFamily(withHole).problem, 'coverage');

  // Scaling the proposed strip must not hide a real two-millimetre hole.
  const tiny = ground([-20, 12, 12.002, 1100], [-700, -100.002, -100, 30], () => 100, (x, y) => x === 1 && y === 1);
  const wide = open(file({ surface: { name: 'Wide ground with a small hole', tin: tiny },
    features: [{ ...file().features[0], pts: [xyz(0, 0, 105), xyz(1000, 0, 105)] }] }));
  const tinyGap = wide.previewGradingFamily('f1', { ...recipe, steps: [{ width: 500, mode: 'delta', value: 0 }] });
  assert.equal(wide.eg().surface.elevationAt(12.001, -100.001), null);
  assert.equal(tinyGap.problem, 'coverage', 'a real gap remains NoData on a wide grading face');
  assert.equal(wide.applyGradingFamily(tinyGap).problem, 'coverage');

  const ridge = ground([-15, 45], [-30, -10, -9, -8, 30], (_, y) => y === -9 ? 107 : 100);
  const s = open(file({ surface: { name: 'Ground with a ridge', tin: ridge } }));
  const first = s.previewGradingFamily('f1', recipe);
  assert.equal(first.problem, null);
  near(first.ties[0].point.y, -8.573333333333334);

  // A distant edge must not merge the triangle crossings of a narrow local ridge.
  const broad = ground([-15, 45], [-11000000, -25, -7.004, -7.002, -7.001, 30], (_, y) => y === -7.002 ? 110 : 100);
  const large = open(file({ surface: { name: 'Long ground with a narrow ridge', tin: broad },
    features: [{ ...file().features[0], pts: [xyz(0, 0, 105), xyz(20, 0, 105)] }] }));
  const localContact = large.previewGradingFamily('f1', { ...recipe, steps: [{ width: 7, mode: 'delta', value: 0 }] });
  assert.equal(localContact.problem, null);
  near(localContact.ties[0].point.y, -7.00149992500375);
}

{
  const surfaces = Array.from({ length: 24 }, (_, i) => ({ id: 'sf' + (i + 10), name: 'Named TIN ' + i, tin: ground() }));
  const p = open(file({ surfaces: surfaces }));
  const before = stateOf(p);
  assert.equal(p.applyGradingFamily(p.previewGradingFamily('f1', recipe)).problem, 'limit');
  assert.deepEqual(stateOf(p), before, 'no partial apply when native save cannot hold another TIN');
  const full = open(file({ surfaces: [surfaces[0]] }));
  full.state.surfaces[0].nPts = 1e7;   // stands in for extras already at the total point limit
  assert.equal(full.previewGradingFamily('f1', recipe).problem, 'limit', 'a proposal reopening would drop is refused');

  const legacy = open(file({ features: [{ ...file().features[0], id: 'line42' }] }));
  assert.equal(legacy.applyGradingFamily(legacy.previewGradingFamily('line42', recipe)).problem, null);
  const legacyReopened = open(saved(legacy));
  assert.deepEqual(legacyReopened.gradingFamily('line42'), legacy.gradingFamily('line42'), 'native legacy parent IDs retain their associations');
  assert.equal(legacyReopened.applyGradingFamily(legacyReopened.previewGradingFamily('line42', recipe)).changed, false);

  const survey = [-20, 0, 20, 40].flatMap((x) => [-30, -15, 0, 15].map((y) => [x + ',' + y, x, y, 100, 'G']));
  const builtGround = open(file({ surface: { name: 'Point-built EG' }, points: survey }));
  assert.equal(builtGround.previewGradingFamily('f1', recipe).problem, null, 'ordinary point-built ground still covers the mesh');

  const flat = open();
  const flatRecipe = { ...recipe, steps: [{ width: 4, mode: 'delta', value: -4 }] };
  const preview = flat.previewGradingFamily('f1', flatRecipe);
  assert.equal(preview.problem, null);
  assert.ok(preview.ties.every((tie) => tie.kind === 'flat'));
  assert.equal(flat.applyGradingFamily(preview).problem, null);
  assert.equal(flat.state.features.length, 3, 'flat daylight shares the outer offset');
  assert.equal(flat.gradingFamily('f1').run.daylight, null);
}

{
  const lower = ground([-10, 35], [-30, 15]);
  const upper = ground([-10, 35], [-30, 15], () => 102);
  const sheets = { pts: [...lower.pts, ...upper.pts], faces: [[4, 7, 6], [0, 1, 3], [4, 5, 7], [0, 3, 2]] };
  const p = open(file({ surface: { name: 'Ambiguous EG', tin: sheets } }));
  const check = p.previewGradingFamily('f1', { ...recipe, steps: [{ width: 4, mode: 'delta', value: 0 }] });
  assert.equal(check.problem, 'ties', 'daylight may not follow a false gradient between two overlapping ground sheets');
  assert.equal(p.applyGradingFamily(check).problem, 'ties');

  const ex = 750000, ny = 4200000;
  const projected = open(file({
    surface: { name: 'Flat projected EG', tin: ground([ex - 10, ex + 35], [ny - 30, ny + 15]) },
    features: [{ ...file().features[0], pts: [xyz(ex, ny, 104), xyz(ex + 20, ny, 104)] }],
  }));
  const vertical = projected.previewGradingFamily('f1', { ...recipe, fill: 1e-12, steps: [{ width: 4, mode: 'delta', value: 0 }] });
  assert.equal(vertical.problem, 'ties', 'a non-flat tie cannot collapse to the same XY at a different height');
  assert.equal(projected.applyGradingFamily(vertical).problem, 'ties');
  assert.equal(projected.gradingFamily('f1'), null);
  assert.equal(projected.extraList().length, 1);

  const x = 10.1;
  const adjoining = { pts: [xyz(-15, -30), xyz(x, -30), xyz(x, 30), xyz(-15, 30), xyz(x, -10), xyz(45, -30), xyz(45, -10), xyz(45, 30)],
    faces: [[0, 1, 2], [0, 2, 3], [1, 5, 6], [1, 6, 4], [4, 6, 7], [4, 7, 2]] };
  const continuous = open(file({ surfaces: [{ id: 'sf0000000000000001', name: 'Ground at a split edge', tin: adjoining }] }));
  const edge = continuous.previewGradingFamily('f1', { ...recipe, targetId: 'sf0000000000000001' });
  assert.equal(edge.problem, null, 'a coincident split edge does not make NoData and native TIN IDs remain selectable');
  assert.equal(continuous.applyGradingFamily(edge).problem, null);
  assert.equal(open(saved(continuous)).gradingFamily('f1').recipe.targetId, 'sf0000000000000001');
}

{
  const p = open(), prepared = p.previewGradingFamily('f1', recipe);
  let submitted = 0;
  const live = createLive(() => p);
  live.bind({ c: 7, on() {}, undoStack: [], redoStack: [], localChange() { submitted++; } });
  assert.equal(p.saveGradingFamily('f1', recipe).problem, 'live');
  assert.equal(p.previewGradingFamily('f1', recipe).problem, 'live');
  assert.equal(p.applyGradingFamily(prepared).problem, 'live');
  assert.equal(p.gradingFamily('f1'), null);
  assert.equal(p.state.features.length, 2);
  assert.equal(p.extraList().length, 1);
  assert.equal(submitted, 0, 'Studio Live cannot submit partial family edits');
  live.unbind();
  assert.equal(p.applyGradingFamily(p.previewGradingFamily('f1', recipe)).problem, null);
}

{
  const [start, manual] = file().features;
  let p = open(file({ features: [{ ...start, pts: [xyz(0, 0, 104), xyz(20, 0, 108)] }, manual] }));
  const whole = p.previewGradingFamily('f1', recipe);
  assert.equal(whole.problem, null);
  assert.deepEqual(p.previewGradingFamily('f1', { ...recipe, from: 0, to: 20 }), whole, 'explicit full limits match a legacy recipe');
  assert.equal(p.applyGradingFamily(whole).problem, null);
  const original = stateOf(p), oldRun = p.gradingFamily('f1').run;
  assert.equal(oldRun.recipe.from, undefined);
  assert.equal(oldRun.recipe.to, undefined);

  const limited = { ...recipe, from: 5, to: 15 };
  const preview = p.previewGradingFamily('f1', limited);
  assert.equal(preview.problem, null);
  assert.deepEqual(stateOf(p), original, 'partial preview is read-only');
  assert.deepEqual([preview.ties[0].station, preview.ties.at(-1).station], [5, 15]);
  assert.equal(preview.ties.length, 41, 'the requested span is sampled evenly');
  assert.ok(preview.tin.pts.every((v) => v.x >= 5 && v.x <= 15), 'all mesh vertices stay between both caps on the straight parent');
  near(preview.offsets[0][0].z, 104.8); // parent 105, then 4 m at -5%
  near(preview.offsets[1].at(-1).z, 107.8); // parent 107, then -0.2 m and +1 m
  near(preview.ties[0].point.y, -18.6); // starts at y=-7, then 2H:1V down 5.8 m
  near(preview.ties.at(-1).point.y, -22.6);
  assert.equal(p.saveGradingFamily('f1', limited).problem, null);
  assert.deepEqual(p.gradingFamily('f1').run, oldRun, 'Save recipe leaves the full-range run intact');
  assert.equal(p.applyGradingFamily(preview).problem, 'stale');
  assert.equal(p.applyGradingFamily(p.previewGradingFamily('f1', limited)).problem, null);
  const run = p.gradingFamily('f1').run;
  assert.equal(run.surface.id, oldRun.surface.id);
  assert.deepEqual(run.offsets.map((f) => f.id), oldRun.offsets.map((f) => f.id));
  assert.equal(run.daylight.id, oldRun.daylight.id);
  assert.deepEqual(p.state.surface, original.surface, 'existing ground is retained');
  assert.deepEqual(p.state.features.slice(0, 2), original.features.slice(0, 2), 'parent and manual line are retained');

  const proposal = () => p.otherSurfaces(run.surface.id)[0].surface;
  assert.equal(proposal().elevationAt(4.99, -4), null);
  near(proposal().elevationAt(5, -4), 104.8);
  near(proposal().elevationAt(15, -7), 107.8);
  assert.equal(proposal().elevationAt(15.01, -4), null);
  p.undo();
  near(proposal().elevationAt(4, -4), 104.6);
  assert.deepEqual(p.gradingFamily('f1').run, oldRun);
  p.redo();
  assert.equal(proposal().elevationAt(4, -4), null);
  p = open(saved(p));
  assert.deepEqual(p.gradingFamily('f1').recipe, limited);
  assert.deepEqual(p.gradingFamily('f1').run, run);
  assert.equal(p.applyGradingFamily(p.previewGradingFamily('f1', limited)).changed, false, 'reopening and rerunning keeps the same outputs');
  assert.equal(p.state.features.length, 5);
  assert.equal(p.extraList().length, 2);

  const beforeInvalid = stateOf(p);
  for (const bounds of [{ from: -1 }, { to: 0 }, { from: 15, to: 5 }, { from: 10, to: 10 }, { to: 20.01 }, { from: 20 }, { to: NaN }]) {
    const invalid = { ...recipe, ...bounds };
    const denied = p.previewGradingFamily('f1', invalid);
    assert.equal(denied.problem, 'range');
    assert.equal(denied.tin, null);
    assert.equal(p.applyGradingFamily(denied).problem, 'range');
    assert.equal(p.saveGradingFamily('f1', invalid).problem, 'range');
  }
  assert.deepEqual(stateOf(p), beforeInvalid);
  p.change('Shorten the parent', (s) => { s.features[0].pts[1].x = 12; });
  p = open(saved(p));
  assert.deepEqual(p.gradingFamily('f1').recipe, limited, 'keep the saved bounds for correction after a parent edit');
  assert.equal(p.previewGradingFamily('f1', limited).problem, 'range', 'bounds beyond a shortened parent do not silently clamp');
}

{
  const bent = open(file({ features: [{ ...file().features[0], pts: [xyz(0, 0, 104), xyz(20, 0, 104), xyz(20, 20, 108)] }] }));
  const design = { ...recipe, steps: [{ width: 2, mode: 'delta', value: 0 }] };
  const before = bent.previewGradingFamily('f1', { ...design, to: 20 });
  const after = bent.previewGradingFamily('f1', { ...design, from: 20 });
  const both = bent.previewGradingFamily('f1', { ...design, from: 8, to: 32 });
  assert.equal(before.problem, null);
  assert.equal(after.problem, null);
  assert.equal(both.problem, null);
  assert.deepEqual([before.ties[0].station, before.ties.at(-1).station], [0, 20]);
  assert.deepEqual([after.ties[0].station, after.ties.at(-1).station], [20, 40]);
  assert.deepEqual(before.offsets[0].at(-1), xyz(20, -2, 104), 'end at a vertex uses the incoming segment normal');
  assert.deepEqual(after.offsets[0][0], xyz(22, 0, 104), 'start at a vertex uses the outgoing segment normal');
  const corner = both.ties.findIndex((tie) => tie.station === 20);
  assert.ok(corner > 0);
  near(both.offsets[0][corner].x, 22);
  near(both.offsets[0][corner].y, -2);
  near(both.offsets[0].at(-1).z, 106.4);

  const local = open(file({ surface: { name: 'Middle-only EG', tin: ground([5, 15]) } }));
  assert.equal(local.previewGradingFamily('f1', recipe).problem, 'ties');
  assert.equal(local.previewGradingFamily('f1', { ...recipe, from: 7, to: 13 }).problem, null,
    'ground beyond the selected extent does not affect its ties');
}


{
  const parent = file().features[0];
  const dense = open(file({
    features: [{ ...parent, pts: Array.from({ length: 601 }, (_, i) => xyz(i, 0, 104)) }],
    surface: { name: 'Long EG', tin: ground([-5, 605]) },
  }));
  assert.equal(dense.previewGradingFamily('f1', recipe).problem, 'stations', 'the full-line station limit still applies');
  assert.equal(dense.previewGradingFamily('f1', { ...recipe, from: 1, to: 599 }).problem, 'stations',
    'the modeled range still enforces the station limit');
  const short = dense.previewGradingFamily('f1', { ...recipe, from: 250, to: 260 });
  assert.equal(short.problem, null, 'only stations inside the selected range count toward the limit');
  assert.equal(short.ties.length, 41);
  assert.deepEqual([short.ties[0].station, short.ties.at(-1).station], [250, 260]);
}

{
  const decimal = open(file({
    features: [{ ...file().features[0], pts: [xyz(0, 0, 100.02), xyz(0.3, 0, 100.02), xyz(0.3, 0.6, 100.02)] }],
  }));
  const narrow = { ...recipe, steps: [{ width: 0.02, mode: 'delta', value: 0 }] };
  const openEnd = decimal.previewGradingFamily('f1', narrow);
  assert.equal(openEnd.problem, null);
  const explicitEnd = { ...narrow, to: 0.9 };
  const rounded = decimal.previewGradingFamily('f1', explicitEnd);
  assert.equal(rounded.problem, null, 'the exact drawn end can be typed despite summation roundoff');
  assert.deepEqual(rounded, openEnd);
  assert.equal(decimal.saveGradingFamily('f1', explicitEnd).problem, null);
  assert.equal(decimal.previewGradingFamily('f1', { ...narrow, to: 0.900001 }).problem, 'range', 'reject a material overshoot');
  assert.equal(decimal.previewGradingFamily('f1', { ...narrow, from: 0.9 - 8e-9, to: 0.9 + 8e-9 }).problem, 'range',
    'end rounding cannot turn a near-empty range into a valid span');
}


{
  // These 9,000 segments each measure hypot(9.9, 2) = 10.1 drawing units.
  const pts = Array.from({ length: 9001 }, (_, i) => xyz(i * 9.9, i % 2 ? 2 : 0, 104));
  const long = open(file({
    features: [{ ...file().features[0], pts }],
    surface: { name: 'Ground at the east end', tin: ground([89040, 89125], [-25, 25]) },
  }));
  const east = { ...recipe, from: 90895, steps: [{ width: 1, mode: 'delta', value: 0 }] };
  const last = long.previewGradingFamily('f1', { ...east, to: 90900 });
  assert.equal(last.problem, null, 'typing the exact end accepts accumulated decimal roundoff');
  assert.deepEqual(last, long.previewGradingFamily('f1', east));
  assert.equal(long.saveGradingFamily('f1', { ...east, to: 90900 }).problem, null);
  assert.equal(long.previewGradingFamily('f1', { ...east, to: 90900.000001 }).problem, 'range');

  for (const side of [-1, 1]) {
    const beforeBend = long.previewGradingFamily('f1', { ...east, side, from: 90885, to: 90889.9 });
    assert.equal(beforeBend.problem, null, 'a typed bend station ends the range on its incoming leg');
    const cap = beforeBend.offsets[0].at(-1);
    near(cap.x, 89090.1 + side * 2 / 10.1);
    near(cap.y, 2 - side * 9.9 / 10.1);
  }
  const afterBend = long.previewGradingFamily('f1', { ...east, from: 90889.9, to: 90895 });
  assert.equal(afterBend.problem, null, 'a typed bend station starts the range on its outgoing leg');
  near(afterBend.offsets[0][0].x, 89090.1 - 2 / 10.1);
  near(afterBend.offsets[0][0].y, 2 - 9.9 / 10.1);
}


{
  const parent = { ...file().features[0], pts: [xyz(0, 0), xyz(30, 0)] };
  let p = open(file({ features: [parent, file().features[1]] }));
  const square = { ...recipe, from: 4, to: 24, steps: [{ width: 4, mode: 'delta', value: 2 }] };
  const ramp = { ...square, startTaper: 6.25, endTaper: 4.25 };
  const original = p.previewGradingFamily('f1', square);
  assert.equal(original.problem, null);
  assert.deepEqual(p.previewGradingFamily('f1', { ...square, startTaper: 0, endTaper: 0 }), original);
  assert.equal(p.applyGradingFamily(original).problem, null);
  const untouched = stateOf(p), oldRun = p.gradingFamily('f1').run, tinId = oldRun.surface.id;

  const preview = p.previewGradingFamily('f1', ramp);
  assert.equal(preview.problem, null);
  assert.deepEqual(preview.offsets[0][0], xyz(4, 0), 'the start taper narrows to the held toe');
  assert.deepEqual(preview.offsets[0].at(-1), xyz(24, 0), 'the end taper narrows to the held toe');
  assert.deepEqual(preview.ties[0].point, xyz(4, 0));
  assert.deepEqual(preview.ties.at(-1).point, xyz(24, 0));
  for (const [i, tie] of preview.ties.entries()) {
    const factor = Math.min(1, (tie.station - 4) / 6.25, (24 - tie.station) / 4.25);
    near(preview.offsets[0][i].y, -4 * factor);
    near(preview.offsets[0][i].z, 100 + 2 * factor);
    near(tie.point.y, -8 * factor);
    near(tie.point.z, 100);
  }
  assert.ok(preview.ties.some((t) => t.station === 10.25));
  assert.ok(preview.ties.some((t) => t.station === 19.75));
  assert.deepEqual(stateOf(p), untouched);
  assert.equal(p.applyGradingFamily(preview).problem, 'measuring', 'tapered Apply needs the ground comparison');
  const takeoff = await preview.takeoff();
  assert.equal(takeoff.problem, null);
  // Both tapered cross-sections scale as factor squared. At full width the fill area is
  // (4 * 2 / 2) + (4 * 2 / 2) = 8, over 9.5 full units plus (6.25 + 4.25) / 3 taper units.
  near(takeoff.fill, 104);
  near(takeoff.cut, 0);
  near(takeoff.coveredArea, 118);
  assert.deepEqual(stateOf(p), untouched, 'the takeoff is read-only');

  assert.equal(p.applyGradingFamily(preview).problem, null);
  const run = p.gradingFamily('f1').run;
  assert.equal(run.surface.id, tinId);
  assert.deepEqual(run.offsets.map((x) => x.id), oldRun.offsets.map((x) => x.id));
  assert.equal(run.daylight.id, oldRun.daylight.id);
  assert.deepEqual(p.state.features.slice(0, 2), untouched.features.slice(0, 2));
  assert.deepEqual(p.state.surface, untouched.surface);
  const z = (x, y) => p.otherSurfaces(tinId)[0].surface.elevationAt(x, y);
  near(z(4, 0), 100);
  near(z(10.25, -4), 102);
  assert.equal(z(4.25, -2), null);
  p.undo();
  near(z(4.25, -2), 101);
  p.redo();
  assert.equal(z(4.25, -2), null);

  p = open(saved(p));
  assert.deepEqual(p.gradingFamily('f1').recipe, ramp);
  assert.deepEqual(p.gradingFamily('f1').run, run);
  const repeat = p.previewGradingFamily('f1', ramp);
  assert.equal((await repeat.takeoff()).problem, null);
  assert.equal(p.applyGradingFamily(repeat).changed, false);
  assert.equal(p.extraList().length, 2);
  assert.equal(p.state.features.length, 4);

  const regenerate = { ...ramp, startTaper: 8 };
  assert.equal(p.saveGradingFamily('f1', regenerate).problem, null);
  assert.deepEqual(p.gradingFamily('f1').run, run);
  const later = p.previewGradingFamily('f1', regenerate);
  near((await later.takeoff()).fill, 8 * (20 - (8 + 4.25) * 2 / 3));
  assert.equal(p.applyGradingFamily(later).problem, null);
  assert.equal(p.gradingFamily('f1').run.surface.id, tinId);

  // Mirror the section, reverse the rise, and taper only the end.
  const cut = p.previewGradingFamily('f1', { ...square, side: -1, endTaper: 6, steps: [{ width: 4, mode: 'slope', value: -50 }] });
  assert.equal(cut.problem, null);
  near(cut.offsets[0][0].y, 4);
  assert.deepEqual(cut.offsets[0].at(-1), xyz(24, 0));
  const cutReport = await cut.takeoff();
  assert.equal(cutReport.problem, null);
  near(cutReport.cut, 8 * (14 + 6 / 3));
  near(cutReport.fill, 0);
}

{
  const parent = { ...file().features[0], pts: [xyz(0, 0), xyz(30, 0)] };
  const p = open(file({ features: [parent] }));
  const good = { ...recipe, from: 4, to: 24, startTaper: 6.25 };
  for (const lengths of [{ startTaper: -1 }, { endTaper: NaN }, { startTaper: 21 }, { startTaper: 12, endTaper: 9 }]) {
    assert.equal(p.previewGradingFamily('f1', { ...good, ...lengths }).problem, 'taper');
    assert.equal(p.saveGradingFamily('f1', { ...good, ...lengths }).problem, 'taper');
  }
  const missedTip = open(file({ features: [parent], surface: { name: 'Starts too late', tin: ground([4.1, 45]) } }));
  const failed = missedTip.previewGradingFamily('f1', good);
  assert.equal(failed.problem, 'taper-ground');
  assert.equal(failed.tin, null);
  assert.equal(missedTip.applyGradingFamily(failed).problem, 'taper-ground');
  assert.equal(missedTip.extraList().length, 1);

  const highToe = open(file({ features: [{ ...parent, pts: [xyz(0, 0, 101), xyz(30, 0, 101)] }] }));
  const high = highToe.previewGradingFamily('f1', good);
  assert.equal(high.problem, 'taper-ground', 'the tip cannot change the held parent or leave a step to EG');
  assert.deepEqual(highToe.state.features[0].pts, [xyz(0, 0, 101), xyz(30, 0, 101)]);

  const step = [{ width: 4, mode: 'delta', value: 2 }];
  const hole = ground([-15, 5.52, 5.54, 45], [-30, -1.8, -1.78, 30], () => 100, (x, y) => x === 1 && y === 1);
  const gapped = open(file({ features: [parent], surface: { name: 'Gap inside the taper', tin: hole } }));
  const incomplete = gapped.previewGradingFamily('f1', { ...good, steps: step });
  assert.ok(incomplete.ties.every((t) => t.point), 'the NoData hole lies between successful rays');
  assert.equal(incomplete.problem, 'coverage');
  assert.equal(gapped.applyGradingFamily(incomplete).problem, 'coverage');

  const repeated = ground();
  repeated.faces.push(repeated.faces[0].slice());
  const overlapping = open(file({ features: [parent], surface: { name: 'Overlapping ground faces', tin: repeated } }));
  const invalid = overlapping.previewGradingFamily('f1', { ...good, steps: step });
  assert.equal(invalid.problem, null, 'the exact comparison guards invalid faces even with complete daylight');
  assert.equal((await invalid.takeoff()).problem, 'taper-volume');
  assert.equal(overlapping.applyGradingFamily(invalid).problem, 'taper-volume');
  assert.equal(overlapping.undoStack.length, 0);

  const beforeSave = p.previewGradingFamily('f1', good);
  assert.equal(p.saveGradingFamily('f1', good).problem, null);
  assert.equal((await beforeSave.takeoff()).problem, 'stale');
  assert.equal(p.applyGradingFamily(beforeSave).problem, 'stale');
}


{
  const p = open(file({ units: 'ft', features: [{ ...file().features[0], pts: [xyz(0, 0), xyz(20, 0)] }] }));
  const design = { ...recipe, cut: 1.5, fill: 1.5, steps: [{ width: 2, mode: 'delta', value: 1 }] };
  const square = p.previewGradingFamily('f1', design);
  const tapered = p.previewGradingFamily('f1', { ...design, startTaper: 2, endTaper: 2 });
  assert.equal(square.problem, null);
  assert.equal(tapered.problem, null);
  const limit = 100 / 1.5;
  const squareCheck = checkGradingFaceSlopes(square.tin, limit);
  near(squareCheck.maximum, limit);
  assert.deepEqual(squareCheck.aboveLimit, [], 'a face at the limit is not highlighted');
  // In the daylight band of the taper, the transverse grade is 2/3 and
  // the longitudinal grade is (1 + 2/1.5) / 2 = 7/6. The resultant is sqrt(65)/6.
  const taperCheck = checkGradingFaceSlopes(tapered.tin, limit);
  near(taperCheck.maximum, 100 * Math.sqrt(65) / 6);
  assert.equal(tapered.tin.faces.length, 156);
  assert.equal(taperCheck.aboveLimit.length, 14);
  for (const index of taperCheck.aboveLimit) {
    const face = tapered.tin.faces[index].map((i) => tapered.tin.pts[i]);
    assert.ok(face.every((p) => p.x <= 2) || face.every((p) => p.x >= 18), 'the highlighted faces are on the taper ends');
  }
  assert.deepEqual(checkGradingFaceSlopes(tapered.tin, 66.667), taperCheck);
}

{
  const x = 750000, y = 4200000;
  // The projected triangle uses perpendicular five-unit legs with rises 3 and 4,
  // so the combined gradient has magnitude 1 and nonzero components in x and y.
  const mixed = { pts: [xyz(x, y), xyz(x + 3, y + 4, 103), xyz(x - 4, y + 3, 104),
    xyz(0, 0), xyz(1, 0), xyz(0, 1)], faces: [[3, 4, 5], [0, 2, 1]] };
  const check = checkGradingFaceSlopes(mixed, 99.9);
  near(check.maximum, 100);
  assert.deepEqual(check.aboveLimit, [1], 'the steep face keeps its original index after reversing its winding');
  assert.deepEqual(checkGradingFaceSlopes(mixed, 100).aboveLimit, []);
  assert.deepEqual(checkGradingFaceSlopes(mixed), { maximum: check.maximum, aboveLimit: [], invalidLimit: false });
  assert.deepEqual(checkGradingFaceSlopes(mixed, -1), { maximum: check.maximum, aboveLimit: [], invalidLimit: true });
  assert.deepEqual(checkGradingFaceSlopes({ ...mixed, faces: [[3, 4, 5]] }, 0), { maximum: 0, aboveLimit: [], invalidLimit: false });
  assert.equal(checkGradingFaceSlopes({ pts: [...mixed.pts, xyz(2, 0, 101)], faces: [...mixed.faces, [3, 4, 6]] }, 50), null,
    'a zero-area face invalidates the report rather than silently shrinking the checked mesh');
  assert.equal(checkGradingFaceSlopes({ ...mixed, faces: [] }, 50), null);
  assert.equal(checkGradingFaceSlopes(null, 50), null);
}

console.log('Saved grading families: deterministic preview, signed offsets, exact ties, NoData, apply, ownership, undo and reopen passed.');
