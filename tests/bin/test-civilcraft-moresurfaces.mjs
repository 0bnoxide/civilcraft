#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Slice 3 (D3) on 0.13's extra surfaces (extra-surfaces.js, #39): every named TIN in a LandXML file survives a round trip with its
// description, breaklines and boundary; one can be made the existing ground (fork #29); a file the fork saved (moreSurfaces, ts ids)
// opens as extra surfaces with its grading family still matching. Limits, ids, history and Live: test-civilcraft-extra-surfaces.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const BUILD = arg('--build') || 'dev';
const VERBOSE = process.argv.includes('--verbose');
const APP = path.join(REPO, 'public_html/assets/apps/civilcraft', BUILD);
const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
registerHooks({
  resolve(spec, ctx, next) {
    const m = manifest.imports?.[spec];
    if (m) return { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true };
    return next(spec, ctx);
  },
});
const mod = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await mod('i18n.js');
I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const t = I18N.t;
const LX = await mod('landxml.js'), PJ = await mod('project.js'), AG = await mod('civil-agent.js');
const LV = await mod('live.js'), CP = await mod('crs-pick.js');
const FORK = path.join(REPO, 'tools/civilcraft-test/fixtures/fork-moresurfaces.civilcraft.json');   // saved by the fork's code before 0.13 (origin/main 44f5311a)

let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); } };
const section = (s) => console.log('\n== ' + s);
const E0 = 2000000, N0 = 800000;
// a 3 × 3 grid of points (2 × 2 cells, 8 triangles) at elevation z0 + i + j; ids 1..9
const tinXml = (name, z0, src = '', desc = '') => {
  const P = [], F = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) P.push(`<P id="${j * 3 + i + 1}">${N0 + j * 100} ${E0 + i * 100} ${z0 + i + j}</P>`);
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const a = j * 3 + i + 1, b = a + 1, c = a + 3, d = a + 4; F.push(`<F>${a} ${b} ${d}</F>`, `<F>${a} ${d} ${c}</F>`); }
  return `<Surface name="${name}"${desc ? ` desc="${desc}"` : ''}>${src}<Definition surfType="TIN"><Pnts>${P.join('')}</Pnts><Faces>${F.join('')}</Faces></Definition></Surface>`;
};
const fgSrc = `<SourceData><Breaklines><Breakline brkType="standard" name="Crest"><PntList3D>${N0 + 50} ${E0} 3101 ${N0 + 50} ${E0 + 200} 3103</PntList3D></Breakline></Breaklines>` +
  `<Boundaries><Boundary name="Outer" bndType="outer"><PntList2D>${N0} ${E0} ${N0} ${E0 + 200} ${N0 + 200} ${E0 + 200} ${N0 + 200} ${E0} ${N0} ${E0}</PntList2D></Boundary></Boundaries></SourceData>`;
const fixture = (extra) => `<?xml version="1.0" encoding="UTF-8"?>
<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units><Imperial areaUnit="squareFoot" linearUnit="USSurveyFoot" volumeUnit="cubicYard" temperatureUnit="fahrenheit" pressureUnit="inHG" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>
  <Project name="S3"/>
  <Surfaces name="S3">${tinXml('EG', 3000)}${extra}</Surfaces>
</LandXML>`;
const S3 = tinXml('FG Top', 3100, fgSrc, 'finished grade') + tinXml('Datum', 2990) + `<Surface name="Lines only"><SourceData><Breaklines><Breakline name="b"><PntList3D>${N0} ${E0} 1 ${N0 + 10} ${E0} 2</PntList3D></Breakline></Breaklines></SourceData></Surface>`;

/** What files-ui.js openLandXml keeps of a file's surfaces. */
function open(d) {
  const p = new PJ.Project();
  p.state.units = d.units || 'ft';
  const s0 = d.surfaces[0];
  p.state.surface.name = s0.name.slice(0, 120);
  if (s0.faces.length) p.state.surface.tin = { pts: s0.pts, faces: s0.faces };
  p.addExtraSurfaces('open', d.surfaces.slice(1).filter((x) => x.faces.length).map((x) => ({ name: x.name, from: 'landxml', pts: x.pts, faces: x.faces, desc: x.desc, breaklines: x.breaklines, boundary: x.boundary })));
  p.undoStack = [];
  return p;
}
/** The export as files-ui.js exportLandXml composes its surfaces (the existing ground, then the others). */
function exportOf(p) {
  const surfaces = [], r = p.eg();
  if (r.surface) surfaces.push({ name: p.state.surface.name, desc: t('surface.eg'), surface: r.surface, breaklines: p.egBreaklines(), boundary: p.state.surface.boundary });
  for (const x of p.otherSurfaces()) if (x.surface) surfaces.push({ name: x.name, desc: x.desc, surface: x.surface, breaklines: x.breaklines, boundary: x.boundary });
  return LX.writeLandXml({ name: 'S3', units: p.state.units, surfaces });
}
const names = (d) => d.surfaces.map((x) => x.name);
const reopen = (p) => PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
const zAt = (rec, x, y) => rec.pts.find((q) => q && Math.abs(q.x - x) < 1e-6 && Math.abs(q.y - y) < 1e-6)?.z;
const list = (q) => q.extraList().map((m) => ({ ...m, tin: q.xtins.get(m.id) }));

try {
  section('three TINs (and one without triangles): open, save, reopen, export, read again');
  const d = LX.readLandXml(fixture(S3));
  ok(JSON.stringify(names(d)) === JSON.stringify(['EG', 'FG Top', 'Datum', 'Lines only']), 'read: four surfaces', names(d));
  const p = open(d);
  ok(p.state.surface.name === 'EG' && p.state.surface.tin?.faces.length === 8, 'the first is the existing ground');
  ok(JSON.stringify(p.extraList().map((x) => x.name)) === JSON.stringify(['FG Top', 'Datum']), 'the other two TINs are kept, in order', p.extraList().map((x) => x.name));
  const back = reopen(p), ms = list(back);
  ok(ms.length === 2 && ms.every((x) => /^sf\d+$/.test(x.id) && x.tin.faces.length === 8 && x.tin.pts.length === 9), 'the project file keeps them, with their TINs', ms.map((x) => [x.id, x.tin?.faces?.length]));
  ok(ms[0].desc === 'finished grade' && ms[0].breaklines?.[0]?.name === 'Crest' && ms[0].boundary?.length === 4, 'and FG Top keeps its description, breakline and boundary', { desc: ms[0].desc, bl: ms[0].breaklines?.length, bnd: ms[0].boundary?.length });
  const again = LX.readLandXml(exportOf(back));
  ok(JSON.stringify(names(again)) === JSON.stringify(['EG', 'FG Top', 'Datum']), 'the export writes all three, in order', names(again));
  const fg = again.surfaces[1];
  ok(fg.faces.length === 8 && Math.abs(zAt(fg, E0 + 200, N0 + 200) - 3104) < 1e-9 && Math.abs(zAt(again.surfaces[2], E0 + 100, N0) - 2991) < 1e-9, 'with the same triangles and elevations', { faces: fg.faces.length, z: zAt(fg, E0 + 200, N0 + 200) });
  ok(fg.desc === 'finished grade' && fg.breaklines[0]?.name === 'Crest' && fg.boundary?.length >= 4, 'and their source data', { desc: fg.desc, bl: fg.breaklines.length, bnd: fg.boundary?.length });
  ok(JSON.stringify(names(LX.readLandXml(AG.landXmlOf(back)))) === JSON.stringify(['EG', 'FG Top', 'Datum']), "the assistant's LandXML export writes the same three", names(LX.readLandXml(AG.landXmlOf(back))));
  const r = CP.reprojectProject(back.state, back.points, (x, y) => [x + 1, y + 1]);
  ok(r.refused === t('crs.reproject.tin') && r.moved === 0, 'converting coordinates is refused while the project holds TINs from the file', r);

  section('a removal in Studio Live is sent to the others');
  {
    const q = reopen(p), live = LV.createLive(() => q), sent = [];
    live.bind({ on() {}, undoStack: [], redoStack: [], localChange(x) { sent.push(x); } });
    ok(q.removeExtraSurface(q.extraList()[0].id) && sent.length === 1 && JSON.stringify(sent[0].ops).includes('surfaces') && !JSON.stringify(sent[0].ops).includes('3104'), 'sent once, without the TIN', sent.length);
    const n = q.extraList().length + 1;
    live.apply(sent[0].inverse);
    ok(q.extraList().length === n && q.extraList().every((m) => q.xtins.has(m.id)) && reopen(q).extraList().length === n, 'its Live undo brings the TIN back, and saving keeps it', q.extraList().length);
    live.unbind();
  }

  section('use another surface as the existing ground');
  {
    const u = reopen(p), at = (q) => q.eg().surface?.elevationAt(E0 + 100, N0 + 100);
    const [fgId, datumId] = u.extraList().map((x) => x.id);
    const zs = (q) => JSON.stringify(q.contours().map((c) => c.z));
    const c0 = zs(u), steps = u.undoStack.length;
    u.tinVolumeSources = new WeakMap([[u.state.surface.tin, 'EG basis'], [u.xtins.get(fgId), 'FG basis']]);
    const r = u.useExtraAsGround(fgId);
    ok(r.name === 'FG Top' && r.was === 'EG' && r.families === 0 && !r.lines && u.undoStack.length === steps + 1, 'one undo step', { r, steps: u.undoStack.length });
    ok(u.state.surface.name === 'FG Top' && u.state.surface.desc === 'finished grade' && Math.abs(at(u) - 3102) < 1e-9, 'FG Top is the existing ground, with its description', at(u));
    ok(zs(u) !== c0, 'the contours follow it');
    ok(u.state.surface.breaklines[0]?.name === 'Crest' && u.state.surface.boundary?.length === 4, 'with its own breakline and boundary');
    const ms = list(u);
    ok(JSON.stringify(ms.map((x) => x.name)) === JSON.stringify(['Datum', 'EG']) && !ms.some((x) => x.id === fgId) && ms[1].tin.faces.length === 8, 'the old ground is kept as an extra surface', ms.map((x) => [x.id, x.name]));
    ok(Math.abs(u.extraBuilt(ms[1].id).surface.elevationAt(E0 + 100, N0 + 100) - 3002) < 1e-9, 'with its own elevations');
    ok(u.tinVolumeSources.get(u.state.surface.tin) === 'FG basis' && u.tinVolumeSources.get(ms[1].tin) === 'EG basis', 'each TIN keeps its import basis for the cut and fill compare');
    ok(JSON.stringify(names(LX.readLandXml(exportOf(u)))) === JSON.stringify(['FG Top', 'Datum', 'EG']), 'the export writes the new ground first');
    const back2 = reopen(u);
    ok(back2.state.surface.name === 'FG Top' && Math.abs(at(back2) - 3102) < 1e-9 && JSON.stringify(list(back2).map((x) => [x.name, x.tin.faces.length])) === JSON.stringify([['Datum', 8], ['EG', 8]]), 'save and reopen keep the swap');
    u.undo();
    ok(u.state.surface.name === 'EG' && Math.abs(at(u) - 3002) < 1e-9 && zs(u) === c0, 'undo brings the old ground back', at(u));
    ok(JSON.stringify(list(u).map((x) => [x.id, x.name, x.tin?.faces?.length, x.breaklines?.length || 0])) === JSON.stringify([[fgId, 'FG Top', 8, 1], [datumId, 'Datum', 8, 0]]), 'and FG Top to the list with its TIN and breakline');
    u.redo();
    ok(u.state.surface.name === 'FG Top' && Math.abs(at(u) - 3102) < 1e-9, 'redo swaps again');
    u.undo();
    ok(u.useExtraAsGround('sf999').problem === 'none', 'no such surface: refused');
    // the extras' points as their list records them: after the swap the extras are Datum and the old ground; put Datum one point too close to the 10-million limit
    const datum = u.state.surfaces.find((m) => m.id === datumId), real = datum.nPts, eg = u.state.surface.tin.pts.length;
    datum.nPts = 1e7 - eg + 1;
    const steps2 = u.undoStack.length;
    ok(u.useExtraAsGround(fgId).problem === 'toomany' && u.state.surface.name === 'EG' && u.extraList().length === 2 && u.undoStack.length === steps2, 'refused when the old ground would put the extras over 10 million points (it would be dropped on reopening); nothing changes');
    datum.nPts = 1e7 - eg;
    ok(!u.useExtraAsGround(fgId).problem && u.state.surface.name === 'FG Top', 'exactly at the limit: allowed');
    u.undo(); datum.nPts = real;
    // an old ground with more points than one extra surface may hold (5 million) would be cut short as an extra: refused, nothing changes
    const tin0 = u.state.surface.tin, steps3 = u.undoStack.length;
    u.state.surface.tin = { pts: new Array(5e6 + 1), faces: [] };   // only its length is read before the refusal
    ok(u.useExtraAsGround(fgId).problem === 'toobig' && u.extraList().length === 2 && u.undoStack.length === steps3, 'an old ground of 5,000,001 points: refused, not kept short');
    u.state.surface.tin = tin0;
    // a surface over 5 million points offered as an extra (a referenced ground): left out whole, never kept cut short; the others in the same call go in
    const n0 = u.extraList().length, small = { name: 'Small', pts: [{ x: E0, y: N0, z: 1 }, { x: E0 + 10, y: N0, z: 1 }, { x: E0, y: N0 + 10, z: 1 }], faces: [[0, 1, 2]] };
    const huge = new Array(5e6 + 1).fill(small.pts[0]); huge[1] = small.pts[1]; huge[2] = small.pts[2];   // one shared point object: cheap, and every entry valid (cleanTin would keep the first 5 million)
    const got = u.addExtraSurfaces('add', [{ name: 'Huge', pts: huge, faces: [[0, 1, 2], [0, 1, 5e6]] }, small]);
    ok(got.length === 1 && u.extraList().length === n0 + 1 && u.extraList().at(-1).name === 'Small' && !u.extraList().some((m) => m.name === 'Huge'), 'a 5,000,001-point surface is left out, not truncated; the small one is taken', got);
    u.undo();
  }
  {
    // the existing ground built from points, with a drawn breakline; a grading family targets FG Top, another was run on the ground
    const q = reopen(p);
    q.state.surface.tin = null;
    q.setPoints([[0, 0], [200, 0], [0, 200], [200, 200], [100, 100]].map(([dx, dy], i) => ({ n: String(i + 1), x: E0 + dx, y: N0 + dy, z: 5000 + (dx + dy) / 100, d: 'GR' })));
    q.state.surface.breaklines = [{ name: 'Drawn', pts: [{ x: E0, y: N0 + 100, z: 5001 }, { x: E0 + 200, y: N0 + 100, z: 5003 }] }];
    const fgId = q.extraList()[0].id;
    q.state.gradingFamilies = [{ v: 1, id: 'f1', recipe: { targetId: fgId }, run: null }, { v: 1, id: 'f2', recipe: { targetId: 'eg' }, run: { recipe: { targetId: 'eg' } } }];
    q.undoStack = [];
    const z0 = q.eg().surface.elevationAt(E0 + 100, N0 + 100);
    const r = q.useExtraAsGround(fgId);
    ok(r.was === 'EG' && r.families === 1 && r.lines === true, 'counts the family run on the old ground, says the lines stayed', r);
    ok(q.state.gradingFamilies[0].recipe.targetId === 'eg' && q.state.gradingFamilies[1].recipe.targetId === 'eg', 'the family that targeted FG Top now targets the existing ground');
    ok(q.state.surface.tin?.faces.length === 8 && Math.abs(q.eg().surface.elevationAt(E0 + 100, N0 + 100) - 3102) < 1e-9, 'FG Top is the ground');
    ok(q.points.length === 5 && q.state.surface.breaklines[0]?.name === 'Drawn' && !q.state.surface.boundary, 'the points and the drawn breakline stay');
    const copy = list(q).at(-1);
    ok(copy.name === 'EG' && copy.tin.faces.length > 0 && Math.abs(q.extraBuilt(copy.id).surface.elevationAt(E0 + 100, N0 + 100) - z0) < 1e-9 && copy.breaklines?.[0]?.name === 'Drawn' && copy.breaklines !== q.state.surface.breaklines, 'the point ground is kept as a TIN copy, with a copy of its breakline', { faces: copy.tin.faces.length, z0 });
    ok(list(reopen(q)).at(-1).tin.faces.length === copy.tin.faces.length, 'and saved with the project');
    q.undo();
    ok(q.state.surface.tin === null && Math.abs(q.eg().surface.elevationAt(E0 + 100, N0 + 100) - z0) < 1e-9 && q.state.gradingFamilies[0].recipe.targetId === fgId && q.extraList()[0].id === fgId, 'undo: built from the points again, the family retargeted back');
    const live = LV.createLive(() => q);
    live.bind({ on() {}, undoStack: [], redoStack: [], localChange() {} });
    ok(q.useExtraAsGround(fgId).problem === 'live' && q.extraList()[0].id === fgId, 'refused in Studio Live');
    live.unbind();
    q.change('mark', (s) => { s.surfaces[1].gradingFamily = true; });
    ok(q.useExtraAsGround(q.extraList()[1].id).problem === 'none', "a grading family's own surface is not offered");
  }

  section('a file the fork saved (moreSurfaces, ts ids) opens as extra surfaces');
  {
    const raw = JSON.parse(fs.readFileSync(FORK, 'utf8'));
    ok(Array.isArray(raw.moreSurfaces) && !raw.surfaces && raw.moreSurfaces.map((x) => x.id).join() === 'ts7,ts10', 'the fixture is in the fork\'s format', raw.moreSurfaces?.map((x) => x.id));
    const { project: f, notes } = PJ.Project.fromJSON(JSON.parse(JSON.stringify(raw)));
    const xs = list(f);
    ok(JSON.stringify(xs.map((x) => [x.id, x.name, !!x.gradingFamily])) === JSON.stringify([['sf7', 'Independent EG', false], ['sf10', 'Shelf proposal', true]]), 'both kept, ts ids made sf ids, the family output still marked', xs.map((x) => [x.id, x.name, x.gradingFamily]));
    ok(!notes.length && !('moreSurfaces' in f.state), 'nothing said, no old list left in the state', notes);
    const ind = xs[0];
    ok(ind.desc === 'Survey 2019' && ind.breaklines?.[0]?.name === 'Crest' && ind.boundary?.length === 4 && ind.tin.sourceVertical?.verticalDatum === 'NAVD88' && ind.tin.faces.length === 2, 'description, breakline, boundary and source vertical datum kept', { desc: ind.desc, sv: ind.tin.sourceVertical });
    const fam = f.gradingFamily('f1');
    ok(fam.recipe.targetId === 'sf7' && fam.run.recipe.targetId === 'sf7' && fam.run.surface.id === 'sf10', 'the grading family follows the new ids', { t: fam.recipe.targetId, s: fam.run.surface.id });
    const rerun = JSON.parse(JSON.stringify(f.toJSON())), g = PJ.Project.fromJSON(rerun).project, pv = g.previewGradingFamily('f1', { ...fam.recipe, cut: 3 });
    ok(!pv.problem && !g.applyGradingFamily(pv).problem && g.extraList().length === 2 && g.gradingFamily('f1').run.surface.id === 'sf10', 'run again: it replaces its own output (the claim still matches)', pv.problem);
    const again = PJ.Project.fromJSON(JSON.parse(JSON.stringify(f.toJSON()))).project;
    ok(!('moreSurfaces' in f.toJSON()) && JSON.stringify(list(again).map((x) => [x.id, x.desc || null, x.tin.faces.length])) === JSON.stringify(xs.map((x) => [x.id, x.desc || null, x.tin.faces.length])), 'saved again: written as surfaces, reopened the same');
    ok(JSON.stringify(names(LX.readLandXml(exportOf(f)))) === JSON.stringify(['Primary EG', 'Independent EG', 'Shelf proposal']), 'and exported to LandXML');
    const shared = new PJ.Project();
    LV.createLive(() => shared).load(LV.createLive(() => f).snapshot());
    ok(shared.extraList().length === 2 && shared.xtins.get('sf10')?.faces.length === f.xtins.get('sf10').faces.length && !shared.xtins.has('sf7') && JSON.parse(f.snapshot()).familyTins && !('familyTins' in shared.state), 'Studio Live carries the grading family\'s proposal TIN, not the other TINs');
    ok(shared.removeExtraSurface('sf7') && shared.extraList().map((x) => x.id).join() === 'sf10', 'a participant without that TIN can still remove the surface', shared.extraList().map((x) => x.id));
    const sent = [], lf = LV.createLive(() => f);
    lf.bind({ on() {}, undoStack: [], redoStack: [], localChange(x) { sent.push(x); } });
    f.change('rename', (s) => { s.name = 'Renamed'; });
    lf.unbind();
    ok(sent.length === 1 && !JSON.stringify(sent[0].ops).includes('familyTins'), 'an unrelated edit in Live does not resend the proposal TIN', sent.map((x) => JSON.stringify(x.ops).slice(0, 200)));
    ok(f.nextId('sf') !== 'sf7' && f.nextId('sf') !== 'sf10', 'new ids do not collide with the migrated ones');
    const bare = JSON.parse(JSON.stringify(raw)); delete bare.moreSurfaces;   // the fork removed its last surface: no list saved, the family kept
    const kept = PJ.Project.fromJSON(bare).project.gradingFamily('f1');
    ok(kept?.recipe.targetId === 'sf7' && kept.run?.surface.id === 'sf10', 'with no surfaces left, the family is still kept under the new ids', kept?.recipe);
  }
} catch (e) {
  fail++;
  console.log('  FAIL threw: ' + (e.stack || e));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
