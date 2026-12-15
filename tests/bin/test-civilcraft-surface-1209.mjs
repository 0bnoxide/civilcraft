#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-civilcraft-surface-1209.mjs — s-2582 (surface edits) and s-2578 (Station and offset input), DOM-free, in Node.
 *   node bin/test-civilcraft-surface-1209.mjs [--build dev] [--verbose]
 *
 * The ground is a 5 x 5 grid of points 10 apart on the plane z = 100 + 0.02 x + 0.01 y (so any triangulation gives the same height):
 *   boundary   a corner added on a side, moved, taken out; a move or a removal that would make the outline cross itself is refused;
 *              one undo step, saved and reopened; a file with no edits is written exactly as before (no `edits` key);
 *   edits      delete triangle (area stays empty after another point is added = triangulated again), delete by line (every triangle the line
 *              passes through, a line along an edge deletes none), add point (z kept), remove point (the odd point is out, the plane is back),
 *              flip (the edge is swapped and the heights are unchanged; a border and a concave edge are refused), each ONE undo step and kept
 *              through Save and reopen; an edit that no longer fits is kept and reported dormant; a surface read as a TIN takes the deletions;
 *              junk in a file is cleaned;
 *   station    stationOffsetPoint(): a point at a station and offset on a line, an arc, and with a bearing and a distance.
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const APP = path.join(REPO, 'public_html/assets/apps/civilcraft', arg('--build') || 'dev');
const VERBOSE = process.argv.includes('--verbose');
const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) { const m = manifest.imports?.[spec]; return m ? { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true } : next(spec, ctx); } });
const imp = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await imp('i18n.js'); I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const { Project } = await imp('project.js');
const SE = await imp('surface-edit.js');
let SO = null; try { SO = await imp('station-offset.js'); } catch { SO = null; }

let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x) : '')); } };
const near = (a, b, e = 1e-6) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= e;
const section = (s) => console.log('\n' + s);
const plane = (x, y) => 100 + 0.02 * x + 0.01 * y;

function world() {
  const p = new Project();
  const pts = [];
  let n = 1;
  for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) pts.push({ n: String(n++), x: i * 10, y: j * 10, z: plane(i * 10, j * 10), d: 'GND' });
  p.setPoints(pts, 'grid');
  return p;
}
const reopen = (p) => Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
const tris = (p) => p.eg().surface.nT;

// ------------------------------------------------------------------------------------------------ the boundary
section('The boundary');
{
  const sq = [{ x: 5, y: 5 }, { x: 35, y: 5 }, { x: 35, y: 35 }, { x: 5, y: 35 }];
  ok(SE.isSimple(sq), 'a square is a simple outline');
  ok(!SE.isSimple([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]), 'a bow tie is not');
  const ns = SE.nearestSide(sq, 20, 0);
  ok(ns.k === 0 && near(ns.u, 0.5) && near(ns.d, 5) && near(ns.x, 20) && near(ns.y, 5), 'the nearest side of a square to a point below it', ns);
  const b5 = SE.insertVertex(sq, 0, 0.5);
  ok(b5.length === 5 && near(b5[1].x, 20) && near(b5[1].y, 5) && sq.length === 4, 'a corner added in the middle of side 1 (the old outline is left as it was)');
  ok(SE.moveVertex(b5, 1, 20, 0)?.[1].y === 0, 'the new corner moves out');
  ok(SE.moveVertex(b5, 1, 20, 40) === null, 'a move that crosses the outline over itself is refused');
  ok(SE.removeVertex(b5, 1)?.length === 4, 'a corner taken out');
  ok(SE.removeVertex([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }], 0) === null, 'a triangle keeps its three corners');

  const p = world();
  p.change('Boundary', (s) => { s.surface.boundary = sq; });
  const t0 = tris(p), a0 = p.eg().surface.stats().area2d;
  ok(near(a0, 900, 1e-6), 'the outline cuts the ground to 30 x 30', a0);
  const steps = p.undoStack.length;
  p.change('Edit boundary', (s) => { s.surface.boundary = SE.insertVertex(s.surface.boundary, 0, 0.5); s.surface.boundary = SE.moveVertex(s.surface.boundary, 1, 20, 10); });
  ok(p.undoStack.length === steps + 1, 'adding and moving a corner is ONE undo step');
  const a1 = p.eg().surface.stats().area2d;
  ok(near(a1, 900 - 0.5 * 30 * 5, 1e-6), 'the surface follows the new outline (a notch in the south side)', a1);
  const q = reopen(p);
  ok(q.state.surface.boundary.length === 5 && near(q.eg().surface.stats().area2d, a1, 1e-6), 'saved and reopened');
  p.undo();
  ok(p.state.surface.boundary.length === 4 && near(p.eg().surface.stats().area2d, a0, 1e-6) && tris(p) === t0, 'Undo puts the square back');
}

// ------------------------------------------------------------------------------------------------ the edits
section('Edits to the triangulation');
let w = world();
const nAll = tris(w);
ok(nAll === 32, 'a 5 x 5 grid is 32 triangles', nAll);
ok(!('edits' in w.toJSON().surface), 'a file with no edits has no edits key (written as before)');
{
  const S = w.eg().surface, T = SE.triangleAt(S, 17, 7), cx = (T.pts[0].x + T.pts[1].x + T.pts[2].x) / 3, cy = (T.pts[0].y + T.pts[1].y + T.pts[2].y) / 3;
  ok(T && T.pts.length === 3, 'a triangle found under a point');
  const steps = w.undoStack.length;
  w.change('Delete triangle', (s) => { (s.surface.edits ||= []).push({ k: 'tri', pts: T.pts.map((v) => ({ x: v.x, y: v.y })) }); });
  ok(tris(w) === nAll - 1 && w.eg().surface.elevationAt(cx, cy, 0) === null && w.undoStack.length === steps + 1, 'a triangle deleted: one less, a hole there, one undo step');
  ok(w.eg().report.edits?.[0]?.state === 'applied', 'the report says the edit was applied');
  w.undo();
  ok(!w.state.surface.edits && w.eg().surface.elevationAt(cx, cy, 0) !== null && tris(w) === nAll, 'Undo gives the triangle back');
  w.redo();
  ok(tris(w) === nAll - 1, 'Redo deletes it again');
  // triangulated again with another point: the hole stays
  const extra = { n: '99', x: 45, y: 45, z: plane(45, 45), d: 'GND' };
  w.setPoints([...w.points, extra], 'grid');
  ok(w.eg().surface.elevationAt(cx, cy, 0) === null, 'the hole is kept when the surface is triangulated again (a new point)');
  const r = reopen(w);
  ok(r.state.surface.edits.length === 1 && r.eg().surface.elevationAt(cx, cy, 0) === null, 'saved and reopened: the edit is kept');
}
w = world();
{
  const S = w.eg().surface;
  const line = [{ x: 5, y: 25 }, { x: 35, y: 25 }];
  const n = SE.crossedBy(S, line);
  ok(n >= 6 && n <= 12, 'a line across the grid passes through some triangles', n);
  w.change('Delete by line', (s) => { (s.surface.edits ||= []).push({ k: 'line', pts: line }); });
  ok(tris(w) === nAll - n, 'every triangle the line passes through is deleted', [tris(w), nAll, n]);
  ok(w.eg().surface.elevationAt(20, 25, 0) === null && w.eg().surface.elevationAt(20, 5, 0) !== null, 'a gap along the line, ground elsewhere');
  ok(SE.crossedBy(S, [{ x: 0, y: 20 }, { x: 40, y: 20 }]) === 0, 'a line that runs along the edges of the grid touches triangles but passes through none');
  ok(SE.crossedBy(S, [{ x: 0, y: 20.5 }, { x: 40, y: 20.5 }]) > 0, 'moved a half unit it passes through triangles');
  ok(SE.crossedBy(S, [{ x: 0, y: 0 }, { x: 0, y: 40 }]) === 0, 'a line along the outer edge deletes nothing');
}
w = world();
{
  const steps = w.undoStack.length;
  w.change('Add point', (s) => { (s.surface.edits ||= []).push({ k: 'add', x: 25, y: 25, z: 200 }); });
  ok(near(w.eg().surface.elevationAt(25, 25), 200) && w.undoStack.length === steps + 1, 'an added point holds its height');
  ok(w.eg().report.edits[0].state === 'applied', 'applied');
  ok(near(reopen(w).eg().surface.elevationAt(25, 25), 200), 'kept through Save and reopen');
}
w = world();
{
  // the point at (20, 20) is wrong: 50 ft too high; take it out of the surface
  const pts = w.points.map((q) => (q.x === 20 && q.y === 20 ? { ...q, z: plane(20, 20) + 50 } : q));
  w.setPoints(pts, 'grid');
  ok(near(w.eg().surface.elevationAt(20, 20), plane(20, 20) + 50), 'the odd point is in the surface');
  w.change('Remove point', (s) => { (s.surface.edits ||= []).push({ k: 'rm', x: 20, y: 20 }); });
  ok(near(w.eg().surface.elevationAt(20, 20), plane(20, 20), 1e-6), 'taken out: the surface is the plane again there');
  ok(w.points.some((q) => q.x === 20 && q.y === 20), 'the survey point itself stays in the project');
  ok(w.eg().report.edits[0].state === 'applied' && near(reopen(w).eg().surface.elevationAt(20, 20), plane(20, 20), 1e-6), 'applied and kept through reopen');
}
w = world();
{
  const S = w.eg().surface;
  const f = SE.flipAt(S, 25, 24.9);
  ok(f.ok === true || ['concave', 'border', 'fixed'].includes(f.why), 'flipAt answers', f);
  // find a flippable interior edge: try the middle of each cell diagonal
  let found = null;
  for (let j = 0; j < 4 && !found; j++) for (let i = 0; i < 4 && !found; i++) { const r = SE.flipAt(S, i * 10 + 5.01, j * 10 + 4.99); if (r.ok) found = r; }
  ok(found, 'an interior edge that can be swapped is found');
  const before = tris(w), z0 = w.eg().surface.elevationAt(13, 17);
  const steps = w.undoStack.length;
  w.change('Flip', (s) => { (s.surface.edits ||= []).push({ k: 'flip', a: found.a, b: found.b, c: found.c, d: found.d }); });
  const S2 = w.eg().surface;
  ok(tris(w) === before && w.undoStack.length === steps + 1 && w.eg().report.edits[0].state === 'applied', 'flipped: the same number of triangles, one undo step, applied');
  ok(near(S2.elevationAt(13, 17), z0, 1e-9), 'the heights are unchanged (the plane)');
  const again = SE.flipAt(S2, (found.c.x + found.d.x) / 2, (found.c.y + found.d.y) / 2);
  ok(again.ok && ((near(again.a.x, found.c.x) && near(again.a.y, found.c.y)) || (near(again.a.x, found.d.x) && near(again.a.y, found.d.y))), 'the new edge c-d is the one found next, and flips back', again);
  ok(SE.flipAt(S2, 0.1, 5).ok === false, 'an edge on the border cannot be swapped', SE.flipAt(S2, 0.1, 5));
  const r = reopen(w);
  ok(r.state.surface.edits[0].k === 'flip' && r.eg().report.edits[0].state === 'applied', 'kept through Save and reopen');
}
w = world();
{
  // an edit that no longer fits is kept, and shown as dormant
  w.change('Boundary', (s) => { s.surface.boundary = [{ x: 5, y: 5 }, { x: 35, y: 5 }, { x: 35, y: 35 }, { x: 5, y: 35 }]; });
  w.change('Edits', (s) => { (s.surface.edits ||= []).push({ k: 'add', x: 500, y: 500, z: 1 }, { k: 'rm', x: 777, y: 777 }); });
  const rep = w.eg().report.edits;
  ok(rep[0].state === 'dormant' && rep[1].state === 'dormant' && w.state.surface.edits.length === 2, 'a point outside the ground and a point that is not there are kept, dormant');
}
section('A surface read as a TIN');
{
  const w2 = world();
  const F = w2.eg().surface.toFaces();
  const p = new Project();
  p.setTin('From a file', { pts: F.pts, faces: F.faces }, () => {});
  const n0 = tris(p), T = SE.triangleAt(p.eg().surface, 17, 7), cx = (T.pts[0].x + T.pts[1].x + T.pts[2].x) / 3, cy = (T.pts[0].y + T.pts[1].y + T.pts[2].y) / 3;
  p.change('Delete triangle', (s) => { (s.surface.edits ||= []).push({ k: 'tri', pts: T.pts.map((v) => ({ x: v.x, y: v.y })) }); });
  ok(tris(p) === n0 - 1 && p.eg().surface.elevationAt(cx, cy, 0) === null, 'the deletion works on a TIN read from a file');
}
section('Untrusted data');
{
  const bad = SE.cleanEdits([{ k: 'tri', pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }] }, { k: 'tri', pts: [{ x: 'a', y: 0 }] }, { k: 'add', x: 1, y: 2, z: NaN }, { k: 'zzz' }, null, 7,
    { k: 'line', pts: [{ x: 0, y: 0 }] }, { k: 'rm', x: 1, y: 2 }, { k: 'flip', a: { x: 0, y: 0 }, b: { x: 1, y: 0 } },
    { k: 'line', pts: [{ x: 0, y: 0 }, { x: 5, y: 5 }] }, { k: 'add', x: 1, y: 2, z: 3 }]);
  ok(bad.length === 3 && bad.map((e) => e.k).join() === 'rm,line,add', 'a flat triangle, a bad point, an unknown kind, a one-point line and a half flip are dropped', bad.map((e) => e.k));
  ok(SE.cleanEdits('x').length === 0 && SE.cleanEdits(new Array(6000).fill({ k: 'rm', x: 1, y: 1 })).length === SE.MAX_EDITS, 'not a list = none; a long list is cut');
  const obj = JSON.parse(JSON.stringify(world().toJSON()));
  obj.surface.edits = [{ k: 'add', x: 1, y: 1, z: 'nope' }, { k: 'rm', x: 5, y: 5 }];
  const q = Project.fromJSON(obj).project;
  ok(q.state.surface.edits.length === 1, 'a file with a bad edit opens, the bad one dropped');
}

section('Edited ground under a proposed surface');
{
  const p = new Project(), points = [];
  for (let x = 0; x <= 120; x += 10) for (let y = 0; y <= 120; y += 10) {
    points.push({ n: String(points.length + 1), x, y, z: x === 90 && y === 90 ? 140 : 100, d: 'GND' });
  }
  p.setPoints(points, 'survey');
  const box = (a, b, c, d) => [{ x: a, y: b }, { x: c, y: b }, { x: c, y: d }, { x: a, y: d }];
  p.change('Pad', (s) => {
    s.surface.boundary = box(5, 5, 115, 115);
    s.surface.breaklines.push({ name: 'Ridge', pts: [{ x: 80, y: 65, z: 106 }, { x: 110, y: 65, z: 106 }] });
    s.pads.push({ id: 'pd1', name: 'Pad', pts: box(25, 25, 45, 45), z: 103, cut: 2, fill: 2 });
    (s.parcels ||= []).push({ id: 'r1', name: 'Away from pad', pts: box(80, 80, 110, 110) });
  });
  const check = (q, what) => {
    const eg = q.eg().surface, fg = q.graded().surface;
    for (const [x, y, z] of [[105, 95, 115], [90, 90, 100], [95, 65, 106]]) {
      const pair = [eg.elevationAt(x, y), fg?.elevationAt(x, y)];
      ok(pair.every((h) => near(h, z)), what + ': both surfaces at ' + x + ',' + y + ' are ' + z, pair);
    }
    ok(fg && fg.elevationAt(2, 2) === null && fg.elevationAt(106, 14) === null, what + ': boundary and deleted area survive');
    ok(near(eg.elevationAt(35, 35), 101) && near(fg?.elevationAt(35, 35), 103), what + ': the design replaces the edit inside it');
    ok(q.eg().report.edits?.every((e) => e.state === 'applied'), what + ': the ground still reports the edits');
    const v = q.volCompare({ base: 'eg', comp: 'fg', method: 'prism', outline: 'pcr1' });
    ok(v.ok && near(v.cut, 0) && near(v.fill, 0), what + ': no false cut or fill outside the design', [v.cut, v.fill]);
  };
  const before = p.graded().surface;
  p.change('Edit ground', (s) => {
    s.surface.edits = [{ k: 'add', x: 105, y: 95, z: 115 }, { k: 'rm', x: 90, y: 90 },
      { k: 'add', x: 35, y: 35, z: 101 }, { k: 'tri', pts: [{ x: 80, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 40 }] }];
  });
  const groundData = ({ edits, boundary, breaklines, maxEdge }) => JSON.stringify([edits, boundary, breaklines, maxEdge]);
  const authored = groundData(p.state.surface);
  check(p, 'edit');
  p.undo();
  ok(near(before.elevationAt(90, 90), 140) && near(p.graded().surface.elevationAt(90, 90), 140), 'undo restores the original high survey point');
  p.redo();
  check(p, 'redo');
  const first = p.volCompare({ base: 'eg', comp: 'fg' });
  p.change('Lift pad', (s) => { s.pads[0].z = 105; });
  const lifted = p.volCompare({ base: 'eg', comp: 'fg' });
  ok(near(p.graded().surface.elevationAt(35, 35), 105) && lifted.fill > first.fill, 'a changed pad updates the proposal and comparison');
  p.change('Invalid slope', (s) => { s.pads[0].fill = 0; });
  ok(!p.graded().surface && p.volCompare({ base: 'eg', comp: 'fg' }).why === 'nosurface' && near(p.eg().surface.elevationAt(105, 95), 115),
    'a failed rebuild leaves edited ground and no stale proposal or comparison');
  p.undo(); p.undo();
  p.change('Existing terrain', (s) => {
    s.features.push({ id: 'f1', name: 'Platform', use: 'off', closed: true, pts: box(65, 25, 85, 45).map((pt) => ({ ...pt, z: 108 })) });
    (s.terrains ||= []).push({ id: 'tn1', name: 'Existing', on: true, use: 'existing', features: ['f1'], boundary: 'f1', points: [], holes: [], objects: [] });
  });
  check(p, 'existing terrain');
  ok(near(p.eg().surface.elevationAt(75, 35), 108) && near(p.graded().surface.elevationAt(75, 35), 108), 'the existing terrain still updates both surfaces');
  check(reopen(p), 'reopen');
  p.undo();
  p.change('Corridor instead of pad', (s) => {
    s.pads = [];
    s.alignments.push({ id: 'a1', name: 'Road', start: 0, pis: [{ x: 25, y: 35, r: 0 }, { x: 65, y: 35, r: 0 }],
      pvis: [{ sta: 0, z: 103, L: 0 }, { sta: 40, z: 103, L: 0 }],
      corridor: { on: true, lane: 6, laneSlope: 0.02, shoulder: 2, shoulderSlope: 0.04, cut: 2, fill: 3, step: 5 } });
  });
  check(p, 'corridor');
  ok(groundData(p.state.surface) === authored && p.points.length === points.length && p.points.some((q) => q.x === 90 && q.y === 90 && q.z === 140),
    'rebuilds do not change the authored ground or survey');
}

section('A deletion that would remove every ground triangle');
{
  const square = (a, b) => [{ x: a, y: a }, { x: b, y: a }, { x: b, y: b }, { x: a, y: b }];
  const corners = square(0, 100).map((pt, i) => ({ ...pt, n: String(i + 1), z: 100, d: 'GND' }));
  const line = { k: 'line', pts: [{ x: 49, y: 40 }, { x: 49, y: 60 }] };
  const dormant = (e) => e?.state === 'dormant' && e.n === 0;
  for (const use of ['pad', 'existing', 'design']) {
    const p = new Project();
    p.setPoints(corners, 'survey');
    p.change('Design', (s) => {
      if (use !== 'design') s.pads.push({ id: 'pd1', name: 'Pad', pts: use === 'pad' ? square(35, 65) : square(8, 22), z: 102, cut: 2, fill: 2 });
      if (use === 'pad') return;
      s.features.push({ id: 'f1', name: 'Platform', use: 'off', closed: true, pts: square(35, 65).map((pt) => ({ ...pt, z: 102 })) });
      (s.terrains ||= []).push({ id: 'tn1', name: 'Terrain', on: true, use, features: ['f1'], boundary: 'f1', points: [], holes: [], objects: [] });
    });
    const volumes = (q) => ['prism', 'grid'].map((method) => q.volCompare({ base: 'eg', comp: 'fg', method, cell: 1 }, { keep: false }));
    const before = volumes(p);
    const check = (q, step) => {
      const label = use + ' ' + step, { surface, report } = q.eg(), fg = q.graded().surface;
      if (step === 'undo') ok(!q.state.surface.edits?.length, label + ' removes the line');
      else {
        ok(JSON.stringify(q.state.surface.edits) === JSON.stringify([line]), label + ' keeps the authored line');
        ok(dormant(report.edits?.[0]) && report.notes.includes(I18N.t('se.note.none-left')), label + ' reports the rejected deletion', report.edits);
      }
      ok(near(surface.elevationAt(50, 50, 0), use === 'existing' ? 102 : 100) && near(fg?.elevationAt(50, 50, 0), 102)
        && near(surface.stats().area2d, 10000) && near(fg.stats().area2d, 10000), label + ' keeps the ground and proposal intact');
      volumes(q).forEach((v, i) => {
        ok(before[i].ok && v.ok && ['area', 'cut', 'fill'].every((k) => near(v[k], before[i][k])),
          label + ' preserves ' + before[i].method + ' area, cut and fill', [before[i].fill, v.fill]);
      });
    };
    p.change('Delete by line', (s) => { s.surface.edits = [line]; });
    check(p, 'edit');
    p.undo(); check(p, 'undo');
    p.redo(); check(p, 'redo');
    check(reopen(p), 'reopen');
    if (use === 'pad') {
      p.change('More ground points and a pad clear of the line', (s) => {
        s.surface.edits.push(...square(30, 70).map((pt) => ({ k: 'add', ...pt, z: 100 })));
        s.pads[0].pts = square(8, 22);
      });
      const q = reopen(p);
      ok(q.eg().report.edits[0].state === 'applied' && q.eg().surface.elevationAt(49, 50, 0) === null
        && q.graded().surface?.elevationAt(49, 50, 0) === null, 'the same line takes effect on both surfaces once it deletes only some faces');
    }
  }

  // Two individual deletions cover the flipped mesh. Falling back to the original faces still keeps the point edits.
  const points = [...corners.slice(0, 3), { x: 25, y: 50, z: 130 }];
  const moves = [{ k: 'rm', x: 25, y: 50 }, { k: 'add', x: 0, y: 100, z: 100 }];
  const S = SE.buildEdited({ points }, moves).surface;
  const flip = { k: 'flip', ...SE.flipAt(S, 49.9, 50) };
  const F = SE.buildEdited({ points }, [...moves, flip]).surface;
  const erase = [[10, 35], [90, 65]].map(([x, y]) => ({ k: 'tri', pts: SE.triangleAt(F, x, y).pts }));
  const { surface, report } = SE.buildEdited({ points }, [...moves, flip, ...erase]);
  ok(String(F.tris) !== String(S.tris) && String(surface.tris) === String(S.tris) && report.edits.slice(2).every(dormant),
    'the rejected flip and triangle deletions match the returned faces', report.edits);
  ok(report.edits.slice(0, 2).every((e) => e.state === 'applied' && e.n === 1) && near(surface.elevationAt(25, 50), 100),
    'the point removal and addition remain applied');
}

// ------------------------------------------------------------------------------------------------ station and offset
section('Station and offset input');
if (!SO) ok(false, 'station-offset.js not found');
else {
  const { buildAlignment } = await imp('alignment.js');
  const line = buildAlignment({ pis: [{ x: 0, y: 0 }, { x: 100, y: 0 }], start: 1000 });
  let r = SO.pointAt(line, 1050, 10);
  ok(r.ok && near(r.x, 50) && near(r.y, -10), 'station 1050 offset +10 (right) on an east line is (50, -10)', r);
  r = SO.pointAt(line, 1050, -10);
  ok(r.ok && near(r.x, 50) && near(r.y, 10), 'offset -10 (left) is (50, 10)', r);
  const arc = buildAlignment({ pis: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }].map((q, i) => (i === 1 ? { ...q, r: 50 } : q)), start: 0 });
  const a = arc.pointAt(arc.elements.find((e) => e.type === 'arc').sta + 10);
  const r2 = SO.pointAt(arc, arc.elements.find((e) => e.type === 'arc').sta + 10, 5);
  ok(r2.ok && near(Math.hypot(r2.x - a.x, r2.y - a.y), 5, 1e-9), 'on a curve the offset is measured square to the centreline', r2);
  const back = arc.stationOffset(r2.x, r2.y);
  ok(near(back.sta, arc.elements.find((e) => e.type === 'arc').sta + 10, 1e-6) && near(back.off, 5, 1e-6), 'stationOffset() gives the same station and offset back', back);
  ok(SO.pointAt(line, 5000, 0).ok === false && SO.pointAt(null, 1, 1).ok === false && SO.pointAt(line, NaN, 0).ok === false, 'a station off the line, no line, or a bad number: refused');
  const b = SO.fromBearing({ x: 10, y: 10 }, 'N 45-00-00 E', 100, 'ft');
  ok(b.ok && near(b.x, 10 + 100 * Math.SQRT1_2, 1e-9) && near(b.y, 10 + 100 * Math.SQRT1_2, 1e-9), 'bearing N 45 E and 100 from (10, 10)', b);
  ok(SO.fromBearing({ x: 0, y: 0 }, 'AZ 90', 20, 'ft').x === 20 && SO.fromBearing({ x: 0, y: 0 }, 'S 90 W', 20, 'ft').ok === true, 'azimuth 90 is due east; S 90 W is due west');
  ok(SO.fromBearing({ x: 0, y: 0 }, 'banana', 20).ok === false && SO.fromBearing({ x: 0, y: 0 }, 'N 10 E', -3).ok === false, 'a bad bearing or a negative distance is refused');
  ok(SO.readStation('10+50', 'ft') === 1050 && SO.readStation('1050.5', 'ft') === 1050.5 && SO.readStation('x', 'ft') === null, 'stations read as 10+50 or 1050.5');
  ok(SO.readOffset('12.5') === 12.5 && SO.readOffset('-3') === -3 && SO.readOffset('L 3') === -3 && SO.readOffset('r 4') === 4 && SO.readOffset('3 L') === -3 && SO.readOffset('') === null, 'offsets read with a sign or an L or R', null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
