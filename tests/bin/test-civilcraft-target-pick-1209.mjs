#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-civilcraft-target-pick-1209.mjs — #2598 (2026-12-09): alignments and offset alignments as corridor targets (WL.25 list and template point targets),
 * the nearest-line pick behind the Pick button, and the size of the target list on a project with thousands of feature lines. DOM-free.
 *   node bin/test-civilcraft-target-pick-1209.mjs [--build dev]
 * Worked by hand. Flat ground z 100, road a1 east along y = 0 at z 100 (lane 12 at 2 %, shoulder 4 at 4 %); right edge of pavement at y = -12.
 *  a2: a line along y = -20 with a profile at z 101: width target on the right lane -> edge at y = -20 (z = 100 - 20 x 0.02 = 99.6); elevation target -> edge z 101 at y = -12.
 *  a3: y = -20 with NO profile: width works, elevation is not set (found 0, noz = 17) and the edge keeps its own 99.76.
 *  oa1: offset alignment of a1 at 18 right (offset +18, -18 on the right is y = -18): width target -> edge at y = -18; its elevation is a1's profile + slope x offset (profile flat: z 100, no cross slope) -> 100.
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const BUILD = arg('--build') || 'dev';
const APP = path.join(REPO, 'public_html/assets/apps/civilcraft', BUILD);
const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) { const m = manifest.imports?.[spec]; return m ? { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true } : next(spec, ctx); } });
const imp = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await imp('i18n.js');
I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const PJ = await imp('project.js'), CO = await imp('corridor.js'), TP = await imp('templates.js');
const TL = await imp('target-lines.js'), TU = await imp('targets-ui.js');
let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 300) : '')); } };
const near = (a, b, e = 1e-9) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= e;
const head = (s) => console.log('\n' + s);

const asm = { on: true, lane: 12, laneSlope: 0.02, shoulder: 4, shoulderSlope: 0.04, cut: 2, fill: 3, step: 25 };
const line = (id, name, y, z, extra = {}) => ({ id, name, start: 0, pis: [{ x: 0, y, r: 0 }, { x: 400, y, r: 0 }], pvis: z === null ? [] : [{ sta: 0, z, L: 0 }, { sta: 400, z, L: 0 }], sampling: null, corridor: null, ...extra });
function site() {
  const p = new PJ.Project(), pts = []; let n = 1;
  for (let x = -100; x <= 500; x += 50) for (let y = -150; y <= 150; y += 50) pts.push({ n: String(n++), x, y, z: 100, d: 'G' });
  p.setPoints(pts, 'flat');
  p.change('roads', (s) => {
    s.alignments.push({ ...line('a1', 'Main', 0, 100), corridor: { ...asm } }, line('a2', 'Edge', -20, 101), line('a3', 'Plain', -20, null));
    s.offsetAlignments = [{ id: 'oa1', name: 'Right 18', parent: 'a1', hz: [{ sta: 0, off: 18 }, { sta: 400, off: 18 }] }];
    s.features = [];
  });
  return p;
}
const item = (p) => p.graded().items.find((x) => x.id === 'a1');
const setT = (p, targets) => p.change('t', (s) => { s.alignments[0].corridor.targets = CO.cleanTargets(targets); });
const R = (what, from, part = 'eop') => ({ side: 'R', what, part, from });

head('untrusted target records');
{
  const c = CO.cleanTargets([R('width', { kind: 'alignment', id: 'a2' }), R('elev', { kind: 'alignment', id: 'a2"><' }), { ...R('width', { kind: 'offset', id: 'oa1' }), part: 'sh' }, R('elev', { kind: 'offset', id: 'a1' }), { ...R('elev', { kind: 'offset', id: 'oa7' }), part: 'sh' }]);
  ok(c.length === 3 && c[0].from.kind === 'alignment' && c[1].from.kind === 'offset' && c[2].from.id === 'oa7', 'alignment a<n> and offset oa<n> are kept; other ids and an offset named with an alignment id are dropped', c);
  const u = TP.cleanUse({ tpl: 't1', targets: { EOP: { kind: 'alignment', id: 'a2' }, X: { kind: 'offset', id: 'oa2' }, Y: { kind: 'alignment', id: 'oa2' }, Z: { kind: 'offset', id: 'a2' } } }, new Set(['t1']));
  ok(Object.keys(u.targets).sort().join() === 'EOP,X' && u.targets.EOP.kind === 'alignment' && u.targets.X.kind === 'offset', 'a template use keeps the same two kinds and no others', u);
  ok(CO.cleanTargets([R('width', { kind: 'feature', id: 'f1' })])[0].from.kind === 'feature', 'feature targets unchanged');
}

head('an alignment with a profile: width and elevation');
{
  const p = site(), base = JSON.stringify(item(p).sections.map((s) => [s.R, s.L]));
  setT(p, [R('width', { kind: 'alignment', id: 'a2' })]);
  let it = item(p);
  ok(it.sections.every((s) => near(s.R[1].y, -20)) && it.sections.every((s) => near(s.R[1].z, 100 - 20 * 0.02)), 'width: the right edge is on the line (y = -20), the lane keeps its 2 % (99.60)');
  ok(it.targets[0].found === 17 && it.targets[0].of === 17 && !it.targets[0].noz, 'found at 17 of 17 sections');
  ok(it.sections.every((s) => near(s.L[1].y, 12) && near(s.L[1].z, 99.76)), 'the left side never moves');
  setT(p, [R('elev', { kind: 'alignment', id: 'a2' })]);
  it = item(p);
  ok(it.sections.every((s) => near(s.R[1].z, 101) && near(s.R[1].y, -12)), 'elevation: the edge takes the profile elevation (101) at its own offset');
  setT(p, []);
  ok(JSON.stringify(item(p).sections.map((s) => [s.R, s.L])) === base, 'no targets: the same sections as before (byte for byte)');
}

head('alignment target grade breaks and vertical curves');
{
  const p = site(), from = { kind: 'alignment', id: 'a2' }, a = p.state.alignments[1];
  p.change('short target', () => { a.pis[1].x = 100; });
  setT(p, [R('elev', from)]);
  const grade = (pvis) => p.change('grade', () => { a.pvis = pvis.map(([sta, z, L = 0]) => ({ sta, z, L })); });
  const edge = (x) => item(p).sections.find((s) => s.sta === x).R[1];
  const hit = (x) => CO.sectionHit({ x, y: 0 }, 0, -1, p.targetLine(from));
  for (const z of [110, 90]) {
    grade([[0, 100], [50, z], [100, 100]]);
    ok(near(edge(50).z, z) && near(edge(25).z, (z + 100) / 2) && near(edge(50).y, -12), 'a straight target controls the road edge through the grade break at ' + z);
  }
  grade([[0, 100], [50, 110, 40], [100, 100]]);
  ok(near(edge(50).z, 108) && near(hit(43).z, 107.755) && near(hit(30).z, 106), 'the crest follows the parabola through the curve start, interior and crown');
  grade([[0, 100], [50, 90, 40], [100, 100]]);
  ok(near(edge(50).z, 92) && near(hit(60).z, 92.5) && near(hit(70).z, 94), 'the sag follows the parabola to the curve end');
  grade([[25, 102], [75, 106]]);
  ok([99.76, 102, 104, 106, 99.76].every((z, i) => near(edge(25 * i).z, z)) && item(p).targets[0].found === 3, 'a partial profile includes both ends and leaves the assembly alone outside');
  grade([[0, 100], [50, 102], [50, 103], [100, 100]]);
  ok(!p.designProfile(a).ok && near(edge(50).z, 99.76), 'duplicate PVIs keep the invalid profile out of the corridor');

  p.change('station equation', () => { a.start = 1000; a.eqs = [{ internal: 1020, ahead: 3000 }]; });
  grade([[900, 90], [1050, 110], [1120, 95]]);
  const pts = p.targetLine(from);
  ok(p.alignment(a).display(1050) === 3030 && near(edge(50).z, 110) && pts.length === 2 && pts[0].x === 0 && pts[1].x === 100, 'use internal stations and leave the plan unchanged');

  grade([[1000, 100], [1050, 0], [1100, 100]]);
  setT(p, [R('width', from), R('elev', from)]);
  const back = PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
  const v = item(back).sections.find((s) => s.sta === 50).R[1];
  ok(near(v.y, -20) && near(v.z, 0), 'both targets survive reopen with a zero elevation at the break');
}

head('an alignment profile leaves the plan crossings alone');
{
  const p = site(), a = p.state.alignments[1], from = { kind: 'alignment', id: 'a2' };
  const angle = Math.PI * 45.5 / 360, sta = 200 + 1000 * angle;
  p.change('bend', () => {
    a.pis = [{ x: 0, y: 0 }, { x: 1200, y: 0, r: 1000 }, { x: 1200, y: -1200 }];
    a.pvis = [{ sta: 0, z: 100 }, { sta: 2000, z: 100 }];
  });
  const plan = p.alignment(a).polyline(10, Math.PI / 360);
  const dx = Math.sin(angle + 89.9 * Math.PI / 180), dy = Math.cos(angle + 89.9 * Math.PI / 180);
  const base = { x: 200 + 1000 * Math.sin(angle) - 20 * dx, y: -1000 + 1000 * Math.cos(angle) - 20 * dy };
  const hit = () => CO.sectionHit(base, dx, dy, p.targetLine(from));
  const before = hit();
  p.change('redundant flat PVI', () => { a.pvis.splice(1, 0, { sta, z: 100 }); });
  ok(before === null && hit() === null, 'a flat PVI cannot create a near-tangent width hit between plan vertices');
  p.change('round crest', () => { a.pvis[1] = { sta, z: 110, R: 3000 }; });
  const line = p.targetLine(from), pr = p.designProfile(a);
  const i = plan.findIndex((q) => q.sta > sta), u = 0.37, l = plan[i - 1], r = plan[i];
  const x = l.x + (r.x - l.x) * u, y = l.y + (r.y - l.y) * u;
  const h = CO.sectionHit({ x, y: y + 20 }, 0, -1, line);
  ok(pr.curves[0]?.circ && line.length === plan.length && line.every((q, j) => q.x === plan[j].x && q.y === plan[j].y)
    && near(h?.t, 20) && near(h?.z, pr.elevationAt(l.sta + (r.sta - l.sta) * u)), 'a circular vertical curve supplies the elevation at the original plan chord crossing');
}
{
  const p = site(), a = p.state.alignments[1], from = { kind: 'alignment', id: 'a2' };
  const world = (x, y, angle = Math.PI / 180, north = 4800000) => ({
    x: 500000 + Math.cos(angle) * x - Math.sin(angle) * y, y: north + Math.sin(angle) * x + Math.cos(angle) * y
  });
  p.change('parallel survey target', () => {
    p.state.alignments[0].pis = [world(0, 0), world(100, 0)];
    a.pis = [world(0, -20), world(100, -20)];
    a.pvis = [{ sta: 0, z: 103 }, { sta: 25, z: 103 }, { sta: 100, z: 103 }];
  });
  const hit = (sta) => {
    const q = p.alignment(p.state.alignments[0]).pointAt(sta);
    return CO.sectionHit(q, Math.sin(q.dir), -Math.cos(q.dir), p.targetLine(from));
  };
  ok(near(hit(0)?.t, 20) && near(hit(0)?.z, 103), 'a redundant PVI preserves the first section at survey coordinates');
  p.change('partial profile at large northing', () => {
    const at = (x, y) => world(x, y, 46 * Math.PI / 180, 9000000);
    p.state.alignments[0].pis = [at(0, 0), at(100, 0)];
    a.pis = [at(0, -20), at(100, -20)];
    a.pvis = [{ sta: 25, z: 104 }, { sta: 75, z: 106 }];
  });
  ok(near(hit(75)?.z, 106) && Number.isNaN(hit(75 + 1e-6)?.z), 'survey rounding keeps a partial profile endpoint without extending the grade');
}

head('an alignment without a profile: position only');
{
  const p = site();
  setT(p, [R('width', { kind: 'alignment', id: 'a3' }), R('elev', { kind: 'alignment', id: 'a3' }, 'sh')]);
  const it = item(p), w = it.targets[0], e = it.targets[1];
  ok(w.found === 17 && it.sections.every((s) => near(s.R[1].y, -20)), 'width works without a profile');
  ok(e.found === 0 && e.of === 17 && e.noz === 17, 'elevation is not set anywhere and is counted (noz 17)', e);
  ok(it.sections.every((s) => Number.isFinite(s.R[2].z) && near(s.R[2].z, s.R[1].z - 0.04 * (Math.abs(s.R[2].y - s.R[1].y)), 1e-9)), 'the shoulder runs on from the edge at its own 4 %: no NaN reaches the section')
  ok(it.sections.every((s) => Object.values(s).flat().every((v) => !v || typeof v !== 'object' || !('z' in v) || Number.isFinite(v.z))), 'every point of every section is finite');
}

head('an offset alignment');
{
  const p = site();
  setT(p, [R('width', { kind: 'offset', id: 'oa1' }), R('elev', { kind: 'offset', id: 'oa1' })]);
  const it = item(p);
  ok(it.sections.every((s) => near(s.R[1].y, -18, 1e-6)), 'width: the edge is on the offset alignment (y = -18)', it.sections[3].R[1]);
  ok(it.sections.every((s) => near(s.R[1].z, 100, 1e-6)), 'elevation: its profile elevation (the parent flat 100)', it.sections[3].R[1]);
  ok(it.targets.every((g) => g.found === 17), 'found at every section');
}

head('offset elevations between plan vertices');
{
  const p = site(), from = { kind: 'offset', id: 'oa1' };
  const crest = [{ sta: 44, z: 100 }, { sta: 45, z: 110 }, { sta: 46, z: 100 }];
  p.change('offset target', (s) => {
    s.alignments[0].corridor.step = 5;
    s.alignments[1] = line('a2', 'Parent', 0, null, { pis: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      pvis: [{ sta: 0, z: 100 }, ...crest, { sta: 100, z: 100 }] });
    s.offsetAlignments = [{ id: 'oa1', name: 'Right 10', parent: 'a2', hz: [{ sta: 0, off: 10 }] }];
  });
  setT(p, [R('width', from), R('elev', from)]);
  const hit = (x) => CO.sectionHit({ x, y: 0 }, 0, -1, p.targetLine(from));
  const edge = (q) => item(q).sections.find((s) => s.sta === 45).R[1];
  for (const source of ['parent', 'offset']) {
    if (source === 'offset') p.change('own profile and stationing', (s) => {
      s.alignments[1].pvis = [];
      Object.assign(s.offsetAlignments[0], { start: 1000, vt: crest });
    });
    const pts = p.targetLine(from);
    ok(pts.length === 11 && pts[4].x === 40 && pts[5].x === 50 && near(hit(45).t, 10), source + ' keeps the same plan chord and width');
    ok(near(edge(p).y, -10) && near(edge(p).z, 110) && near(hit(45.5).z, 105), source + ' controls the crest and falling grade');
    const back = PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
    ok(near(edge(back).y, -10) && near(edge(back).z, 110), source + ' controls the edge after reopen');
  }
  ok(near(hit(44.001).z, 100.01) && Number.isNaN(hit(46.001).z), 'the partial offset profile stops outside its range');
  ok([44 - 5e-10, 44, 46, 46 + 5e-10].every((x) => Number.isNaN(hit(x).z)), 'keep the sampled missing grade throughout the evaluator endpoint allowance');
  ok(near(hit(44 + 1e-8).z, 100.0000001) && Number.isNaN(hit(44 - 1e-8).z), 'distinguish nearby resolved inside and outside crossings');
  const plan = TL.offsetLine({ ok: true, start: 0, end: 10, polyline: () => [{ x: 0, y: -8, sta: 0 }, { x: 10, y: -8, sta: 10 }] });
  const widthOnly = CO.sectionHit({ x: 5, y: 0 }, 0, -1, plan);
  ok(widthOnly.t === 8 && Number.isNaN(widthOnly.z), 'an unavailable offset evaluator retains width only');
  p.change('underlying parent limit', (s) => { s.alignments[1].pvis = [{ sta: 0, z: 90 }, { sta: 45, z: 90 }]; });
  ok(near(hit(43).z, 90) && near(hit(45).z, 110), 'an active offset overrides the parent even at a hidden parent limit');
  p.change('vertical curve', (s) => {
    s.alignments[1].pvis = [];
    s.offsetAlignments[0].vt = [{ sta: 0, z: 100 }, { sta: 50, z: 110, L: 40 }, { sta: 100, z: 100 }];
  });
  ok(near(edge(p).z, 107.875), 'the crossing follows the offset parabola between samples');
  p.change('no profile', (s) => { delete s.offsetAlignments[0].vt; });
  ok(near(edge(p).y, -10) && near(edge(p).z, 99.8) && item(p).targets[1].found === 0, 'a plan-only offset sets width and retains the lane slope');
  p.change('invalid offset', (s) => { s.offsetAlignments[0].vt = [{ sta: 45, z: 110 }]; });
  ok(p.targetLine(from) === null && near(edge(p).y, -12), 'an invalid offset leaves the assembly unchanged');
}

head('a short offset profile ends just before a survey-coordinate vertex');
{
  const p = site(), from = { kind: 'offset', id: 'oa1' };
  const xy = (x, y) => ({ x: 500000 + x, y: 9000000 + y });
  for (const sta of [20, 30]) {
    p.change('grade stops short', (s) => {
      s.alignments[0] = line('a1', 'Northwest', 0, 105, { pis: [xy(sta + 8, -65), xy(sta - 32, 31)] });
      s.alignments[1] = line('a2', 'East', 0, 100, { pis: [xy(0, 0), xy(30, 0)] });
      s.offsetAlignments = [{ id: 'oa1', parent: 'a2', hz: [{ sta: 0, off: 12 }], vt: [{ sta: 0, z: 110 }, { sta: sta - 1e-8, z: 110 }] }];
    });
    const a = p.alignment(p.state.alignments[0]).pointAt(52), pts = p.targetLine(from);
    const hit = (line) => CO.sectionHit(a, Math.sin(a.dir), -Math.cos(a.dir), line);
    const h = hit(pts), plain = hit(pts.map(({ x, y, z }) => ({ x, y, z })));
    ok(near(h.t, 13) && h.t === plain.t && h.z === 100 && h.z === plain.z, 'the parent grade applies at station ' + sta, h);
    if (sta === 20) ok(hit(pts.slice(1, 3)).z === 100 && hit(pts.slice(2)).z === 100, 'both adjacent chords keep the outside grade');
  }
}

head('a target that is deleted later');
{
  const p = site();
  setT(p, [R('width', { kind: 'alignment', id: 'a2' }), R('elev', { kind: 'offset', id: 'oa1' }, 'sh')]);
  p.change('del', (s) => { s.alignments = s.alignments.filter((a) => a.id !== 'a2'); s.offsetAlignments = []; });
  const it = item(p);
  ok(!it.problems.length && it.sections.length === 17, 'the corridor still builds');
  ok(it.sections.every((s) => near(s.R[1].y, -12) && near(s.R[1].z, 99.76)), 'it falls back to the assembly\'s own values');
  ok(it.targets.every((g) => g.missing), 'both targets are reported missing');
  const back = PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
  ok(back.state.alignments[0].corridor.targets.length === 2, 'the project file keeps the stale targets (so Undo and a re-draw bring them back)');
}

head('the graded surface follows the target alignment');
{
  const p = site();
  setT(p, [R('width', { kind: 'alignment', id: 'a2' })]);
  const y0 = item(p).sections[2].R[1].y;
  p.change('move', (s) => { for (const q of s.alignments.find((a) => a.id === 'a2').pis) q.y = -30; });
  ok(near(y0, -20) && near(item(p).sections[2].R[1].y, -30), 'moving the target alignment moves the road edge (the cache is dropped)', item(p).sections[2].R[1].y);
  const pvi0 = item(p).sections.length;
  p.change('prof', (s) => { const a = s.alignments.find((x) => x.id === 'a2'); a.pvis = [{ sta: 0, z: 103, L: 0 }, { sta: 400, z: 103, L: 0 }]; s.alignments[0].corridor.targets = CO.cleanTargets([R('elev', { kind: 'alignment', id: 'a2' })]); });
  const z1 = item(p).sections[2].R[1].z;
  p.change('prof2', (s) => { s.alignments.find((x) => x.id === 'a2').pvis = [{ sta: 0, z: 104, L: 0 }, { sta: 400, z: 104, L: 0 }]; });
  ok(near(z1, 103) && near(item(p).sections[2].R[1].z, 104) && pvi0 === 17, 'a new profile on the target alignment moves the elevation');
}

head('a template point target');
{
  const EX = TP.exampleTemplates('ft'), tpl = (id, nid) => ({ ...JSON.parse(JSON.stringify(EX.find((x) => x.id === 'ex-' + id))), id: nid, source: 'project' });
  const p = new PJ.Project(), pts = []; let n = 1;
  for (let x = -100; x <= 500; x += 25) for (let y = -150; y <= 150; y += 25) pts.push({ n: String(n++), x, y, z: 90, d: 'G' });
  p.setPoints(pts, 'g');
  const reg = (from) => [{ from: 0, L: { uses: [{ tpl: 'tp1' }], end: { tpl: 'tp3' } }, R: { uses: [{ tpl: 'tp1', targets: { EOP: from } }], end: { tpl: 'tp3' } } }];
  p.change('road', (s) => {
    s.templates = [tpl('lanes', 'tp1'), tpl('daylight', 'tp3')]; s.seq = 30;
    s.alignments.push({ ...line('a1', 'Main', 0, 100), corridor: { ...asm, regions: reg({ kind: 'alignment', id: 'a2' }) } }, line('a2', 'Edge', -20, 101));
  });
  const pt = (sec, side, code) => sec.det[side].find((q) => q.code === code);
  let it = item(p);
  ok(it.sections.length > 5 && it.sections.every((s) => near(pt(s, 'R', 'EOP').y, -20)), 'template point EOP on the right is placed on the alignment (y = -20)', pt(it.sections[3], 'R', 'EOP'));
  ok(near(pt(it.sections[3], 'L', 'EOP').y, 12), 'the left side keeps the template\'s own width');
  p.change('del', (s) => { s.alignments = s.alignments.filter((a) => a.id !== 'a2'); });
  it = item(p);
  ok(!it.problems.length && it.sections.every((s) => near(pt(s, 'R', 'EOP').y, -12)), 'with the alignment deleted the point is the template\'s own (y = -12), no error');
}

head('target list and the nearest-line pick');
{
  const p = site();
  p.change('f', (s) => { s.features = [{ id: 'f1', name: 'Swale', pts: [{ x: 50, y: 60, z: 99 }, { x: 350, y: 60, z: 99 }], closed: false, use: 'off', daylight: false, cut: 2, fill: 3 }]; });
  const src = TU.targetSources(p, p.state.alignments[0]);
  ok(src.map((x) => x.value).join() === 'feature:f1,alignment:a2,alignment:a3,offset:oa1', 'list: feature lines, then the other alignments (not its own), then offset alignments', src.map((x) => x.value));
  ok(/^Feature line/.test(src[0].label) && /^Alignment: Edge/.test(src[1].label) && /^Offset alignment: Right 18/.test(src[3].label), 'each is labelled by what it is', src.map((x) => x.label));
  const hit = (x, y, tol = 5, o) => TL.targetNear(p, { x, y }, tol, o);
  ok(hit(200, 62)?.from.id === 'f1' && hit(200, 62).what === 'feature', 'a click near the feature line takes it');
  ok(hit(200, -21)?.from.kind === 'alignment', 'a click near y = -20 takes an alignment (a2 or a3)');
  ok(hit(200, -17)?.from.kind === 'offset' && hit(200, -17).from.id === 'oa1', 'a click near the offset alignment takes it');
  ok(hit(200, 1)?.from.id === 'a1', 'a click on the road takes its alignment (the panel refuses its own)');
  ok(hit(200, 40) === null, 'a click in the open takes nothing (tolerance)');
  ok(hit(200, 61, 5, { kinds: ['alignment', 'offset'] }) === null, 'kinds limits what can be hit');
  ok(near(hit(200, 59.5).d, 0.5), 'the distance is returned');
}

head('2,000 feature lines: the size of the target list');
{
  const p = site();
  p.change('many', (s) => { s.features = Array.from({ length: 2000 }, (_, i) => ({ id: 'f' + (i + 1), name: 'Line ' + (i + 1), pts: [{ x: (i % 40) * 10, y: -100 + Math.floor(i / 40), z: 99 }, { x: (i % 40) * 10 + 8, y: -100 + Math.floor(i / 40), z: 99 }], closed: false, use: 'off', daylight: false, cut: 2, fill: 3 })); });
  let t0 = performance.now(); const src = TU.targetSources(p, p.state.alignments[0]); const dt = performance.now() - t0;
  console.log('       target list of 2000 features + 2 alignments + 1 offset: ' + src.length + ' entries in ' + dt.toFixed(1) + ' ms');
  ok(src.length === 2000 + 3, 'every feature line is listed');
  t0 = performance.now(); const h = TL.targetNear(p, { x: 105, y: -75 }, 3); const dn = performance.now() - t0;
  console.log('       nearest-line pick over 2000 features: ' + dn.toFixed(1) + ' ms');
  ok(h && h.what === 'feature' && dn < 2000, 'a pick finds a line in a 2,000-line project quickly (' + dn.toFixed(1) + ' ms)');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
