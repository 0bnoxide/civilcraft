#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Slice 4: the project IFC export (ifc-civil-model.js + ifc-civil.js) writes every surface and design profile the project keeps, not
// only the existing ground, the graded surface and the design profile: the other TINs a LandXML file brought (state.surfaces) go
// out as TERRAIN elements under their own names; the design profile is named (profName) and each other design profile (moreProfiles)
// is an IFC 4.3 child alignment with its own vertical layout (IFC4 / IFC2x3: CadCraft_Alignment.MoreProfiles). ifc-civil-read.js
// reads them all back with the same names, triangles and PVIs, and the import keeps the profiles and, as the project's other surfaces,
// the surfaces (named, saved and exported again). Synthetic fixture inline.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
    if (m && spec !== 'three') return { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true };
    return next(spec, ctx);
  },
});
const mod = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await mod('i18n.js');
I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const PJ = await mod('project.js'), IM = await mod('ifc-civil-model.js'), IW = await mod('ifc-civil.js'), RD = await mod('ifc-civil-read.js'), S3 = await mod('site3d.js'), XS = await mod('extra-surfaces.js');

let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); } };
const section = (s) => console.log('\n== ' + s);
const NOW = new Date('2026-11-21T00:00:00Z');
// IfcOpenShell (an independent reader: schema validation with the EXPRESS rules), when the test venv has it
const PY = path.join(REPO, 'tools/detailcraft-test/venv/bin/python');
const IOS = !process.argv.includes('--no-ifcopenshell') && fs.existsSync(PY);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ifc-more-'));
const ios = (text, name) => { const f = path.join(TMP, name); fs.writeFileSync(f, text); return JSON.parse(execFileSync(PY, ['-I', path.join(REPO, 'tools/civilcraft-test/ifc-check.py'), f, '--samples', '4'], { encoding: 'utf8', maxBuffer: 64 << 20 })); };
if (!IOS) console.log('  (IfcOpenShell not installed: its checks are skipped)');
const X0 = 1000, Y0 = 2000;
/** A 3 × 3 grid TIN (8 triangles, counter-clockwise from above) at elevation z0 + i + j. */
const grid = (z0) => {
  const pts = [], faces = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) pts.push({ x: X0 + i * 100, y: Y0 + j * 100, z: z0 + i + j });
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const a = j * 3 + i, b = a + 1, c = a + 3, d = a + 4; faces.push([a, b, d], [a, d, c]); }
  return { pts, faces };
};
/** A metre project: the existing ground and (more) the other surfaces, through the project file as a saved project would come back. */
function site(more = []) {
  const p = new PJ.Project();
  p.state.name = 'IFC more';
  p.state.units = 'm';
  p.state.surface.name = 'EG survey';
  p.state.surface.tin = grid(100);
  if (more.length) p.addExtraSurfaces('add', more.map((x) => ({ name: x.name, ...(x.desc ? { desc: x.desc } : {}), ...grid(x.z0) })));
  return PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
}
const list = (q) => q.extraList().map((m) => ({ ...m, tin: q.xtins.get(m.id) }));
const zAt = (s, x, y) => s.pts.find((q) => Math.abs(q.x - x) < 1e-6 && Math.abs(q.y - y) < 1e-6)?.z;
const SCHEMAS = ['IFC4X3_ADD2', 'IFC4', 'IFC2X3'];

try {
  section('every surface the project keeps goes into the IFC, under its own name');
  const p = site([{ name: 'FG Top', z0: 110, desc: 'finished grade' }, { name: 'Datum 2019', z0: 90 }]);
  ok(p.otherSurfaces().length === 2, 'the project keeps two other surfaces');
  const model = IM.civilIfcModel(p);
  ok(JSON.stringify(model.surfaces.map((s) => [s.key.split(':')[0], s.name])) === JSON.stringify([['eg', 'EG survey'], ['xs', 'FG Top'], ['xs', 'Datum 2019']]), 'the model: the existing ground, then the others in order', model.surfaces.map((s) => [s.key, s.name]));
  ok(model.surfaces.every((s) => s.faces.length === 8 && s.pts.length === 9), 'each with its whole TIN');
  ok(model.surfaces[1].desc === 'finished grade' && model.surfaces[1].key !== model.surfaces[2].key, 'with its description and its own id');

  for (const schema of SCHEMAS) {
    const r = IW.writeCivilIfc(model, { schema, now: NOW });
    ok(r.counts.surfaces === 3 && r.counts.triangles === 24, `${schema}: three surfaces written, 24 triangles`, r.counts);
    const gids = [...r.text.matchAll(/IFC(?:GEOGRAPHICELEMENT|BUILDINGELEMENTPROXY)\('([^']+)'/g)].map((m) => m[1]);
    ok(gids.length === 3 && new Set(gids).size === 3, `${schema}: each surface its own element (GlobalId)`, gids);
    ok((r.text.match(/'Extra surface'/g) || []).length >= 2 && r.text.includes("'finished grade'"), `${schema}: the others say what they are, and FG Top its description`);
    const back = RD.readCivilIfc(new TextEncoder().encode(r.text), { units: 'm' });
    ok(JSON.stringify(back.surfaces.map((s) => s.name)) === JSON.stringify(['EG survey', 'FG Top', 'Datum 2019']), `${schema}: read back, the same three names in order`, back.surfaces.map((s) => s.name));
    ok(back.surfaces.every((s) => s.faces.length === 8 && s.pts.length === 9), `${schema}: and the same triangles`, back.surfaces.map((s) => [s.faces.length, s.pts.length]));
    const fg = back.surfaces[1], dt = back.surfaces[2];
    ok(Math.abs(zAt(fg, X0 + 200, Y0 + 200) - 114) < 1e-6 && Math.abs(zAt(dt, X0 + 100, Y0) - 91) < 1e-6, `${schema}: and elevations`, { fg: zAt(fg, X0 + 200, Y0 + 200), dt: zAt(dt, X0 + 100, Y0) });
    ok(back.surfaces[0].kind === 'eg', `${schema}: the existing ground is still read as the existing ground`, back.surfaces.map((s) => s.kind));
    if (IOS) { const c = ios(r.text, 'surfaces-' + schema + '.ifc'); ok(c.nproblems === 0, `${schema}: IfcOpenShell finds no schema or rule problems`, c.problems); }
  }

  section('the import keeps every other surface as the project\'s own, named, saved and exported again');
  const names = (q) => q.otherSurfaces().map((x) => x.name);
  const drawn = (q) => S3.buildSite3D(S3.siteInput(q)).meshes.filter((m) => m.key.startsWith('xs:')).map((m) => m.name).join();   // the project's other surfaces in 3D
  for (const schema of SCHEMAS) {
    const back = RD.readCivilIfc(new TextEncoder().encode(IW.writeCivilIfc(model, { schema, now: NOW }).text), { units: 'm' });
    ok(back.surfaces[1]?.desc === 'finished grade' && !back.surfaces[2]?.desc, `${schema}: FG Top's description read back`, back.surfaces.map((x) => x.desc));
    const q = new PJ.Project(); q.state.units = 'm';
    const res = RD.applyIfcImport(q, back, { eg: 0, refs: true, file: 'more.ifc' });
    ok(res.eg && res.kept === 2 && !res.left && q.undoStack.length === 1, `${schema}: the ground and both other surfaces in ONE undo step`, { res, undo: q.undoStack.length });
    ok(q.state.surface.name === 'EG survey' && q.eg().surface?.nT === 8, `${schema}: EG survey is the existing ground`);
    ok(JSON.stringify(names(q)) === JSON.stringify(['FG Top', 'Datum 2019']) && q.extraList()[0].desc === 'finished grade', `${schema}: FG Top and Datum 2019 kept with their names and FG Top's description`, q.extraList().map((x) => [x.name, x.desc]));
    ok(!(q.ifcRefs || []).some((x) => x.cls === 'surface') && drawn(q) === 'FG Top,Datum 2019', `${schema}: drawn in 3D from the project, not as reference too`, { refs: (q.ifcRefs || []).map((x) => x.name), drawn: drawn(q) });
    // saved and reopened, then exported again: the same three surfaces, triangles and elevations
    const re = PJ.Project.fromJSON(JSON.parse(JSON.stringify(q.toJSON()))).project;
    ok(JSON.stringify(names(re)) === JSON.stringify(['FG Top', 'Datum 2019']) && re.otherSurfaces().every((x) => x.surface?.nT === 8), `${schema}: saved and reopened, both kept with their TINs`, names(re));
    ok(!re.ifcRefs && drawn(re) === 'FG Top,Datum 2019', `${schema}: and still drawn in 3D after the reopen`, drawn(re));
    // the same file opened again: nothing added twice
    const res2 = RD.applyIfcImport(re, back, { eg: -1, refs: true, file: 'more.ifc' });
    ok(!res2.kept && !res2.updated.length && res2.same.join() === 'EG survey,FG Top,Datum 2019' && JSON.stringify(names(re)) === JSON.stringify(['FG Top', 'Datum 2019']) && !re.undoStack.length && drawn(re) === 'FG Top,Datum 2019', `${schema}: opened again, the three surfaces are found unchanged and skipped, not added twice`, { res2, n: names(re) });
    const again = RD.readCivilIfc(new TextEncoder().encode(IW.writeCivilIfc(IM.civilIfcModel(re), { schema, now: NOW }).text), { units: 'm' });
    ok(JSON.stringify(again.surfaces.map((x) => x.name)) === JSON.stringify(['EG survey', 'FG Top', 'Datum 2019']) && again.surfaces.every((x) => x.faces.length === 8), `${schema}: exported again, the same three surfaces`, again.surfaces.map((x) => [x.name, x.faces.length]));
    ok(Math.abs(zAt(again.surfaces[1], X0 + 200, Y0 + 200) - 114) < 1e-6 && Math.abs(zAt(again.surfaces[2], X0 + 100, Y0) - 91) < 1e-6 && again.surfaces[1].desc === 'finished grade', `${schema}: with their elevations and description`);
    // undo takes them out; redo brings them back with their TINs
    q.undo();
    ok(!q.extraList().length && !q.eg().surface, `${schema}: undo takes the ground and the other surfaces back out`);
    q.redo();
    ok(JSON.stringify(names(q)) === JSON.stringify(['FG Top', 'Datum 2019']) && q.otherSurfaces().every((x) => x.surface?.nT === 8), `${schema}: redo brings them back with their TINs`, names(q));
  }
  {
    const back = RD.readCivilIfc(new TextEncoder().encode(IW.writeCivilIfc(model, { now: NOW }).text), { units: 'm' });
    // into a project that has its own ground (none chosen in the file): all three are kept, the ground stays
    const own = site(), res = RD.applyIfcImport(own, back, { eg: -1, refs: true, file: 'more.ifc' });
    ok(res.kept === 2 && res.same.join() === 'EG survey' && !res.eg && JSON.stringify(names(own)) === JSON.stringify(['FG Top', 'Datum 2019']) && own.eg().surface?.nT === 8, 'no ground chosen: the other two kept, EG survey (the project\'s own ground, unchanged) skipped, the ground stays', { res, n: names(own) });
    // a project with room for one more: one kept, the rest shown as reference and counted
    const full = site(Array.from({ length: XS.MAX_EXTRA - 1 }, (_, i) => ({ name: 'S' + i, z0: 50 + i })));
    const rf = RD.applyIfcImport(full, back, { eg: 0, refs: true, file: 'more.ifc' });
    ok(rf.kept === 1 && rf.left === 1 && full.extraList().length === XS.MAX_EXTRA && names(full).at(-1) === 'FG Top', 'room for one: FG Top kept, Datum 2019 not', rf);
    ok(full.ifcRefs.filter((x) => x.cls === 'surface').map((x) => x.name).join() === 'Datum 2019', 'Datum 2019 shown as reference (FG Top is drawn from the project)', full.ifcRefs.map((x) => x.name));
    // a new ground chosen from the file: the old ground's name is no longer the project's, so a file surface of that name is kept
    const swap = site(), rs = RD.applyIfcImport(swap, back, { eg: 1, refs: true, file: 'more.ifc' });
    ok(swap.state.surface.name === 'FG Top' && !rs.dup && JSON.stringify(names(swap)) === JSON.stringify(['EG survey', 'Datum 2019']), 'FG Top made the ground: EG survey from the file kept, not skipped as the replaced ground', { rs, n: names(swap) });
    // keep: false (the IFC of a project-file pair, shown as reference only): as before, no surface kept
    const pair = site(), rp = RD.applyIfcImport(pair, back, { eg: -1, refs: true, keep: false, file: 'more.ifc' });
    ok(!rp.kept && !pair.extraList().length && pair.ifcRefs.filter((x) => x.cls === 'surface').length === 3 && !pair.undoStack.length, 'keep: false: all three shown as reference, the project unchanged', rp);
  }

  section('opened again after edits elsewhere: a changed surface of the same name is updated in place, in one undo step');
  {
    // the file: FG Top raised by 0.5 (another program edited it), Datum 2019 and EG survey as they were
    const edited = site([{ name: 'FG Top', z0: 110.5, desc: 'finished grade v2' }, { name: 'Datum 2019', z0: 90 }]);
    edited.state.surface.tin = grid(100);
    for (const schema of SCHEMAS) {
      const back = RD.readCivilIfc(new TextEncoder().encode(IW.writeCivilIfc(IM.civilIfcModel(edited), { schema, now: NOW }).text), { units: 'm' });
      // the project as saved: FG Top with a breakline, a grading family run on it and one on the existing ground
      const q0 = site([{ name: 'FG Top', z0: 110, desc: 'finished grade' }, { name: 'Datum 2019', z0: 90 }]), id0 = q0.extraList()[0].id;
      q0.state.surfaces[0].breaklines = [{ name: 'Crest', pts: [{ x: X0, y: Y0, z: 110 }, { x: X0 + 200, y: Y0, z: 112 }] }];
      const rec = (targetId) => ({ name: 'Bench', targetId, side: 1, steps: [{ width: 5, mode: 'slope', value: -0.5 }], cut: 2, fill: 3 }), D = '0'.repeat(64);
      q0.state.gradingFamilies = [{ v: 1, id: 'f9', recipe: rec(id0), run: { recipe: rec(id0), surface: { id: 'sf90', digest: D }, offsets: [{ id: 'f90', digest: D }], daylight: null } }, { v: 1, id: 'f8', recipe: rec('eg'), run: null }];
      const q = PJ.Project.fromJSON(JSON.parse(JSON.stringify(q0.toJSON()))).project, fg0 = list(q)[0], oldTin = fg0.tin;
      ok(fg0.breaklines?.length === 1 && q.state.gradingFamilies?.length === 2, `${schema}: (the saved project has FG Top's breakline and both families)`, { bl: fg0.breaklines, f: q.state.gradingFamilies });
      const res = RD.applyIfcImport(q, back, { eg: -1, refs: true, file: 'more.ifc' });
      const fg = list(q)[0];
      ok(res.updated.join() === 'FG Top' && res.same.join() === 'EG survey,Datum 2019' && !res.kept && !res.egDiff && res.families === 1 && q.undoStack.length === 1, `${schema}: FG Top updated, the other two unchanged, one undo step`, res);
      ok(JSON.stringify(names(q)) === JSON.stringify(['FG Top', 'Datum 2019']) && fg.id !== fg0.id && fg.desc === 'finished grade v2' && !fg.breaklines && Math.abs(zAt(fg.tin, X0 + 200, Y0 + 200) - 114.5) < 1e-6, `${schema}: in its place, a new id, the file's TIN and description, its old breaklines gone with the old TIN`, fg);
      ok(q.state.gradingFamilies[0].recipe.targetId === fg.id && q.state.gradingFamilies[0].run.recipe.targetId === fg0.id && q.state.gradingFamilies[1].recipe.targetId === 'eg', `${schema}: the grading family aimed at it follows; its last run still says the old version`, q.state.gradingFamilies);
      q.undo();
      ok(list(q)[0].id === fg0.id && list(q)[0].tin === oldTin && list(q)[0].desc === 'finished grade' && q.state.gradingFamilies[0].recipe.targetId === fg0.id, `${schema}: undo brings the old TIN, description and target back`);
      q.redo();
      ok(list(q)[0].id === fg.id && Math.abs(zAt(list(q)[0].tin, X0 + 200, Y0 + 200) - 114.5) < 1e-6, `${schema}: redo, the new one again`);
      const re = PJ.Project.fromJSON(JSON.parse(JSON.stringify(q.toJSON()))).project;
      ok(Math.abs(zAt(list(re)[0].tin, X0 + 200, Y0 + 200) - 114.5) < 1e-6 && list(re)[0].desc === 'finished grade v2', `${schema}: saved and reopened, the update stays`);
      const again = RD.applyIfcImport(re, back, { eg: -1, refs: true, file: 'more.ifc' });
      ok(!again.updated.length && again.same.length === 3 && !re.undoStack.length, `${schema}: the same file once more: nothing changes`, again);
    }
    const back = RD.readCivilIfc(new TextEncoder().encode(IW.writeCivilIfc(IM.civilIfcModel(edited), { now: NOW }).text), { units: 'm' });
    // with a ground chosen from the file too: the ground and the update in the same one undo step
    const both = site([{ name: 'FG Top', z0: 110 }]), rb = RD.applyIfcImport(both, back, { eg: 2, refs: true, file: 'more.ifc' });
    ok(rb.eg && rb.updated.join() === 'FG Top' && both.state.surface.name === 'Datum 2019' && both.undoStack.length === 1 && Math.abs(zAt(list(both)[0].tin, X0 + 200, Y0 + 200) - 114.5) < 1e-6, 'a ground chosen too: both in one undo step', rb);
    both.undo();
    ok(both.state.surface.name === 'EG survey' && Math.abs(zAt(list(both)[0].tin, X0 + 200, Y0 + 200) - 114) < 1e-6, 'and one undo takes both back');
    // the existing ground is never updated this way
    const eg = site([{ name: 'FG Top', z0: 110.5 }, { name: 'Datum 2019', z0: 90 }]);
    eg.state.surface.tin = grid(99);
    const re = RD.applyIfcImport(eg, back, { eg: -1, refs: true, file: 'more.ifc' });
    ok(re.egDiff === 'EG survey' && !re.updated.length && Math.abs(zAt(eg.state.surface.tin, X0, Y0) - 99) < 1e-6 && !eg.undoStack.length, 'a changed EG survey in the file: said, the existing ground left as it is', re);
    ok(!RD.sameTin(back.surfaces[0], RD.groundTin(eg)) && RD.sameTin(back.surfaces[1], list(eg)[0].tin), 'sameTin tells the changed ground from the unchanged FG Top');
    // a grading family's output is never overwritten
    const gr = site([{ name: 'FG Top', z0: 110 }]);
    gr.state.surfaces[0].gradingFamily = true;
    const rg = RD.applyIfcImport(gr, back, { eg: -1, refs: true, file: 'more.ifc' });
    ok(rg.graded.join() === 'FG Top' && !rg.updated.length && Math.abs(zAt(list(gr)[0].tin, X0 + 200, Y0 + 200) - 114) < 1e-6, 'a grading family\'s output of that name: not overwritten, said', rg);
    // past the point limit for extra surfaces: not updated, said (a reopen would drop a surface)
    const bg = site([{ name: 'FG Top', z0: 110 }, { name: 'Datum 2019', z0: 90 }]);
    bg.state.surfaces[1].nPts = XS.MAX_TOTAL_POINTS - 8;   // Datum 2019 stands in for a big surface
    const rbg = RD.applyIfcImport(bg, back, { eg: -1, refs: true, file: 'more.ifc' });
    ok(rbg.big.join() === 'FG Top' && !rbg.updated.length && Math.abs(zAt(list(bg)[0].tin, X0 + 200, Y0 + 200) - 114) < 1e-6, 'an update past the point limit: not made, said', rbg);
    // Studio Live: not updated (it never sends a TIN), said; the rest of the import as usual
    const lv = site([{ name: 'FG Top', z0: 110 }]);
    lv.studioLiveBound = true;
    const rl = RD.applyIfcImport(lv, back, { eg: -1, refs: true, file: 'more.ifc' });
    ok(rl.live.join() === 'FG Top' && !rl.updated.length && rl.kept === 1 && Math.abs(zAt(list(lv)[0].tin, X0 + 200, Y0 + 200) - 114) < 1e-6, 'Studio Live: FG Top not updated, said; Datum 2019 still kept', rl);
  }

  const { writePair, readNative } = await mod('ifc-native.js');
  section('ambiguous IFC re-imports preserve saved surfaces and grading targets');
  {
    const frame = IM.civilIfcModel(site());
    const fg = { key: 'xs:sf1', id: 'sf1', name: 'FG', ...grid(100) };   // the writer's GlobalId comes from the key
    const second = { ...fg, key: 'xs:sf2', id: 'sf2', ...grid(101) };
    const prefix = 'F'.repeat(120);
    const longA = { ...fg, name: prefix + 'A' }, longB = { ...second, name: prefix + 'B' };
    const padded = { ...fg, name: 'FG ' };
    const boundaryLabel = prefix.slice(1), boundaryPadded = { ...fg, name: boundaryLabel + ' A' };
    const control = { ...fg, name: 'FG\tbench' }, blank = { ...fg, name: '  ' };
    const parse = (surfaces) => {
      const { text } = IW.writeCivilIfc({ ...frame, surfaces }, { schema: 'IFC4X3_ADD2', now: NOW });
      return {
        data: RD.readCivilIfc(new TextEncoder().encode(text), { units: 'm' }),
        gids: [...text.matchAll(/IFCGEOGRAPHICELEMENT\('([^']+)'/g)].map((m) => m[1]),
      };
    };
    const run = async (saved, incoming, reopen = true) => {
      const first = parse(saved), next = parse(incoming);
      const fresh = new PJ.Project();
      fresh.state.units = 'm';
      RD.applyIfcImport(fresh, first.data, { refs: false, file: 'before.ifc' });
      const targetId = list(fresh)[0].id;
      fresh.state.gradingFamilies = [{ v: 1, id: 'f8', run: null,
        recipe: { name: 'Bench', targetId, side: 1, steps: [{ width: 5, mode: 'slope', value: -0.5 }], cut: 2, fill: 3 } }];
      fresh.undoStack = [];
      const project = reopen ? PJ.Project.fromJSON(JSON.parse((await writePair(fresh, { now: NOW, stem: 'surface-matches' })).jsonText)).project : fresh;
      const before = list(project);
      const result = RD.applyIfcImport(project, next.data, { refs: false, file: 'after.ifc' });
      return { project, before, result, first, next };
    };
    for (const [label, saved, incoming, reopen] of [
      ['same two IFC GlobalIds in reverse order', [fg, second], [second, fg]],
      ['same two IFC GlobalIds in their original order', [fg, second], [fg, second]],
      ['two saved matches and one incoming TIN', [fg, second], [second]],
      ['one saved match and two incoming TINs', [fg], [second, fg]],
      ['distinct IFC names that collide after truncation', [longA, longB], [longB, longA]],
      ['trailing space after save and reopen', [padded], [second, padded]],
      ['space at the 120-character boundary', [boundaryPadded], [{ ...second, name: boundaryLabel }, boundaryPadded]],
      ['control character after save and reopen', [control], [{ ...second, name: 'FG bench' }, control]],
      ['default surface name after save and reopen', [blank], [{ ...second, name: I18N.t('xs.name.default') }, blank]],
      ['two live saved labels with one effective name', [fg, { ...second, name: 'FG ' }], [second], false],
    ]) {
      const { project, before, result, first, next } = await run(saved, incoming, reopen);
      const actual = list(project);
      const heights = (rows) => rows.map((row) => zAt(row.tin, X0, Y0));
      const unchanged = before.length === saved.length && actual.length === before.length
        && actual.every((row, i) => row.id === before[i].id && row.tin === before[i].tin);
      ok(unchanged && !result.updated.length && project.state.gradingFamilies[0].recipe.targetId === before[0].id && !project.undoStack.length,
        label + ' leaves the saved TINs and the grading target intact', { before: heights(before), after: heights(actual), target: project.state.gradingFamilies[0].recipe.targetId });
      ok(result.ambiguous?.length === 1 && result.ambiguous[0] === before[0].name && !result.same.length,
        label + ' reports the ambiguous stored name once', result);
      if (label === 'same two IFC GlobalIds in reverse order') {
        ok(new Set(first.gids).size === 2 && JSON.stringify(first.gids.toReversed()) === JSON.stringify(next.gids),
          'the IFC inputs have distinct GlobalIds and the same pair was reordered', { first: first.gids, next: next.gids });
      }
    }
    for (const [saved, incoming] of [[fg, fg], [padded, { ...fg, name: ' FG  ' }]]) {
      const unique = await run([saved], [{ ...incoming, ...grid(101) }]);
      const updated = list(unique.project)[0];
      ok(unique.result.updated.join() === 'FG' && list(unique.project).length === 1
        && zAt(updated.tin, X0, Y0) === 101 && updated.id !== unique.before[0].id
        && unique.project.state.gradingFamilies[0].recipe.targetId === updated.id && unique.project.undoStack.length === 1,
        'one unambiguous IFC match still updates the TIN and retargets its family', { incoming: incoming.name, ...unique.result });
    }

    section('existing ground keeps its native name when matching IFC surfaces');
    const egTin = { ...fg, key: 'eg', id: 'eg', name: 'EG ' };
    const namedTin = { ...second, name: 'EG', ...grid(110) };
    const raisedTin = { ...namedTin, ...grid(111) };
    const initialIfc = parse([egTin, namedTin]);
    const firstProject = new PJ.Project();
    firstProject.state.units = 'm';
    const firstImport = RD.applyIfcImport(firstProject, initialIfc.data, { eg: 0, refs: true, file: 'ground-and-tin.ifc' });
    const firstNamed = list(firstProject)[0];
    ok(new Set(initialIfc.gids).size === 2 && firstImport.eg && firstImport.kept === 1 && firstImport.refs === 0
      && firstProject.state.surface.name === 'EG ' && zAt(firstProject.state.surface.tin, X0, Y0) === 100
      && firstNamed?.name === 'EG' && zAt(firstNamed.tin, X0, Y0) === 110,
      'selecting "EG " as ground also keeps distinct "EG" as a named TIN', firstImport);

    const both = site([{ name: 'EG', z0: 110 }]);
    both.state.surface.name = 'EG ';
    const pair = await writePair(both, { now: NOW, stem: 'ground-and-tin' });
    const embedded = (await readNative(new TextEncoder().encode(pair.ifcText))).native.jsonText;
    for (const [path, json] of [['live project', null], ['native JSON', pair.jsonText], ['embedded IFC', embedded]]) {
      for (const [contents, surfaces] of [['named surface only', [raisedTin]], ['ground and named surface', [egTin, raisedTin]]]) {
        const project = json === null ? site([{ name: 'EG', z0: 110 }]) : PJ.Project.fromJSON(JSON.parse(json)).project;
        if (json === null) project.state.surface.name = 'EG ';
        const before = project.state.surface.tin;
        const result = RD.applyIfcImport(project, parse(surfaces).data, { refs: true, file: 'raised-eg.ifc' });
        const [named] = list(project);
        ok(result.updated.join() === 'EG' && !result.egDiff && !result.ambiguous.length
          && project.state.surface.name === 'EG ' && project.state.surface.tin === before && zAt(before, X0, Y0) === 100
          && list(project).length === 1 && named.name === 'EG' && zAt(named.tin, X0, Y0) === 111,
          path + ' with ' + contents + ' updates the named TIN and preserves ground', result);
      }
    }

    const ground = site();
    ground.state.surface.name = 'FG';
    const originalGround = ground.state.surface.tin;
    const groundInput = parse([second]).data;
    const protectedGround = RD.applyIfcImport(ground, groundInput, { refs: false, file: 'ground-match.ifc' });
    ok(protectedGround.egDiff === 'FG' && !list(ground).length
      && ground.state.surface.tin === originalGround && !ground.undoStack.length,
      'an exact match to existing ground leaves the ground in place and reports the difference', protectedGround);
    const referenceProject = site();
    referenceProject.state.surface.name = 'FG';
    const refOnly = RD.applyIfcImport(referenceProject, parse([fg, { ...second, name: ' FG ' }]).data,
      { keep: false, refs: true, file: 'reference.ifc' });
    ok(refOnly.refs === 2 && !refOnly.ambiguous?.length && !list(referenceProject).length,
      'reference-only import shows both matching IFC surfaces as references', refOnly);
  }

  section('vertical datum declarations stay with separately imported TINs in each native save form');
  const importDatum = (name, z, datum) => {
    const source = site();
    source.state.surface.name = name;
    source.state.crs = { code: 26912, name: 'Synthetic metric grid', unit: 'm' };
    source.state.surface.tin = {
      pts: [[500000, 4430000], [500010, 4430000], [500000, 4430010], [500010, 4430010]].map(([x, y]) => ({ x, y, z })),
      faces: [[0, 1, 2], [1, 3, 2]],
    };
    const { text } = IW.writeCivilIfc(IM.civilIfcModel(source), { schema: 'IFC4X3_ADD2', now: NOW });
    const declared = text.replace(/(IFCPROJECTEDCRS\((?:'[^']*'|\$),(?:'[^']*'|\$),(?:'[^']*'|\$),)\$/i,
      (_, prefix) => prefix + "'" + datum + "'");
    if (declared === text) throw new Error('The synthetic IFC is missing its projected CRS');
    return RD.readCivilIfc(new TextEncoder().encode(declared), { units: 'm' });
  };
  const datumProject = new PJ.Project();
  datumProject.state.units = 'm';
  RD.applyIfcImport(datumProject, importDatum('Datum base', 100, 'NAVD88'), { eg: 0, refs: false, file: 'datum-base.ifc' });
  RD.applyIfcImport(datumProject, importDatum('Datum proposal', 101, 'NGVD29'), { refs: false, file: 'datum-proposal.ifc' });
  // The final character uses two UTF-16 code units but still counts as one IFC character.
  const datumPrefix = 'D'.repeat(254);
  const fullDatum = datumPrefix + '\u{20000}';
  const fullDatumIfc = importDatum('Full-length IFC datum', 101, datumPrefix + '\\X4\\00020000\\X0\\');
  RD.applyIfcImport(datumProject, fullDatumIfc, { refs: false, file: 'full-datum.ifc' });
  const markedDatumIfc = importDatum('IFC datum with direction mark', 101, 'NGVD29\\X2\\200E\\X0\\');
  RD.applyIfcImport(datumProject, markedDatumIfc, { refs: false, file: 'marked-datum.ifc' });
  const namedDatums = (q) => [q.state.surface, ...list(q)]
    .map(({ name, tin }) => [name, tin.sourceVertical?.verticalDatum]);
  const expectedDatums = JSON.stringify([
    ['Datum base', 'NAVD88'], ['Datum proposal', 'NGVD29'],
    ['Full-length IFC datum', fullDatum], ['IFC datum with direction mark', 'NGVD29\u200E'],
  ]);
  ok(JSON.stringify(namedDatums(datumProject)) === expectedDatums, 'separate imports keep their own source declarations');
  const datumPair = await writePair(datumProject, { now: NOW, stem: 'datum-test' });
  const partner = (await readNative(new TextEncoder().encode(datumPair.ifcText))).native;
  for (const [name, json] of [['native JSON', datumPair.jsonText], ['embedded IFC JSON', partner.jsonText]]) {
    const back = PJ.Project.fromJSON(JSON.parse(json)).project;
    ok(JSON.stringify(namedDatums(back)) === expectedDatums, name + ' preserves the datum on each named TIN', namedDatums(back));
  }
  const legacy = JSON.parse(datumPair.jsonText);
  delete legacy.surface.tin.sourceVertical;
  legacy.surfaces[0].tin.sourceVertical = { verticalDatum: 29 };
  legacy.landXmlSource = { file: 'legacy.xml', verticalDatum: 'NAVD88' };
  const unknown = PJ.Project.fromJSON(legacy).project;
  ok(!('sourceVertical' in unknown.state.surface.tin) && !('sourceVertical' in list(unknown)[0].tin),
    'missing and invalid per-TIN declarations remain unknown despite a document-level declaration');

  section('a project with no other surfaces writes what it did before');
  const p0 = site(), m0 = IM.civilIfcModel(p0);
  ok(m0.surfaces.length === 1 && m0.surfaces[0].key === 'eg', 'only the existing ground');
  const r0 = IW.writeCivilIfc(m0, { now: NOW });
  ok(r0.counts.surfaces === 1 && !r0.text.includes("'Other surface'"), 'one surface, no "Other surface"');
  // the existing ground keeps the GlobalId it had (its tag is unchanged), so a re-export still matches an earlier one
  const egGid = (txt) => /IFCGEOGRAPHICELEMENT\('([^']+)'[^;]*'EG survey'/.exec(txt)?.[1];
  ok(egGid(r0.text) && egGid(r0.text) === egGid(IW.writeCivilIfc(model, { now: NOW }).text), "the existing ground's GlobalId does not change when other surfaces are added");

  section('a removed surface is no longer exported');
  const p2 = site([{ name: 'FG Top', z0: 110 }, { name: 'Datum 2019', z0: 90 }]);
  p2.removeExtraSurface(p2.extraList()[0].id);
  ok(JSON.stringify(IM.civilIfcModel(p2).surfaces.map((s) => s.name)) === JSON.stringify(['EG survey', 'Datum 2019']), 'FG Top removed: the IFC has the ground and Datum 2019');

  section('every design profile goes into the IFC, under its own name, and comes back');
  const MAIN = [{ sta: 0, z: 100, L: 0 }, { sta: 100, z: 102, L: 40 }, { sta: 280, z: 101, L: 0 }];
  const ALT = { 'Alt A': [{ sta: 0, z: 99, L: 0 }, { sta: 150, z: 103, L: 60 }, { sta: 280, z: 100, L: 0 }], 'Alt B; low | "q"': [{ sta: 0, z: 98, L: 0 }, { sta: 280, z: 99.5, L: 0 }] };
  const road = (more = true, profName = 'Main FG') => {
    const q = site();
    q.state.alignments.push({ id: q.nextId('a'), name: 'Road 1', start: 0, pis: [{ x: X0, y: Y0 }, { x: X0 + 200, y: Y0 + 200 }], pvis: MAIN.map((v) => ({ ...v })), ...(profName ? { profName } : {}),
      ...(more ? { moreProfiles: Object.entries(ALT).map(([name, pvis]) => ({ name, pvis: pvis.map((v) => ({ ...v })) })) } : {}) });
    return PJ.Project.fromJSON(JSON.parse(JSON.stringify(q.toJSON()))).project;
  };
  const near = (pv, want) => pv.length === want.length && pv.every((v, i) => Math.abs(v.sta - want[i].sta) < 1e-6 && Math.abs(v.z - want[i].z) < 1e-6 && Math.abs((v.L || 0) - want[i].L) < 1e-6);
  const pr = road(), ma = IM.civilIfcModel(pr).alignments[0];
  ok(ma.profName === 'Main FG' && JSON.stringify(ma.more.map((m) => m.name)) === JSON.stringify(Object.keys(ALT)) && ma.more.every((m) => m.v?.length), 'the model: the design profile\'s name and both other profiles, with vertical segments', { n: ma.profName, more: ma.more.map((m) => [m.name, m.v?.length]) });
  for (const schema of SCHEMAS) {
    const r = IW.writeCivilIfc(IM.civilIfcModel(pr), { schema, now: NOW });
    if (schema === 'IFC4X3_ADD2') {
      ok(r.counts.alignments === 1 && r.counts.profiles === 2, 'IFC 4.3: one alignment with two other profiles', r.counts);
      const verts = [...r.text.matchAll(/IFCALIGNMENTVERTICAL\('[^']+',\$,'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
      ok(JSON.stringify(verts) === JSON.stringify(['Main FG', ...Object.keys(ALT)]), 'IFC 4.3: three vertical layouts, each named', verts);
      ok(/IFCRELAGGREGATES\([^;]*#\d+,\(#\d+,#\d+\)\);/.test(r.text), 'IFC 4.3: the two child alignments aggregated to the road');
    } else ok(r.text.includes('MoreProfiles') && r.text.includes("'Main FG'"), `${schema}: the profiles in CadCraft_Alignment`);
    const back = RD.readCivilIfc(new TextEncoder().encode(r.text), { units: 'm' });
    ok(back.alignments.length === 1, `${schema}: read back as one alignment (the profiles are not alignments of their own)`, back.alignments.map((a) => a.name));
    const b = back.alignments[0] || {};
    ok(b.profName === 'Main FG' && near(b.pvis, MAIN), `${schema}: the design profile with its name and PVIs`, { n: b.profName, pv: b.pvis });
    ok(JSON.stringify((b.moreProfiles || []).map((m) => m.name)) === JSON.stringify(Object.keys(ALT)), `${schema}: both other profiles, names kept`, b.moreProfiles?.map((m) => m.name));
    ok((b.moreProfiles || []).every((m) => near(m.pvis, ALT[m.name])), `${schema}: with their PVIs`, b.moreProfiles);
    ok(!back.notes.some((n) => /only adds a profile/.test(n)), `${schema}: no note that a profile was skipped`, back.notes);
    if (IOS) {
      const c = ios(r.text, 'profiles-' + schema + '.ifc');
      ok(c.nproblems === 0, `${schema}: IfcOpenShell finds no schema or rule problems`, c.problems);
      if (schema === 'IFC4X3_ADD2') {
        ok(c.counts.IfcAlignment === 3 && c.tree['IfcAlignment > IfcAlignment'] === 1, 'IFC 4.3: IfcOpenShell sees the road and its two child alignments', { n: c.counts.IfcAlignment, tree: c.tree });
        // its own geometry kernel on each child's gradient curve: the profile's elevations at both ends, along the road's full length
        for (const [name, pv] of Object.entries(ALT)) {
          const ax = c.alignments.find((x) => x.name === name)?.samples?.Axis, P = ax?.pts || [];
          ok(!ax?.error && P.length > 2 && Math.abs(P[0][3] - pv[0].z) < 1e-3 && Math.abs(P[P.length - 1][3] - pv[pv.length - 1].z) < 1e-3, `IFC 4.3: IfcOpenShell evaluates ${name}'s gradient curve (ends at its PVI elevations)`, ax && { err: ax.error, a: P[0], b: P[P.length - 1] });
        }
      }
    }
    // the import keeps them (one undo step), and the project file keeps them
    const into = new PJ.Project();
    into.state.units = 'm';
    RD.applyIfcImport(into, back, { eg: -1, refs: false, file: 'more.ifc' });
    const ia = PJ.Project.fromJSON(JSON.parse(JSON.stringify(into.toJSON()))).project.state.alignments[0];
    ok(ia?.profName === 'Main FG' && !('moreProfiles' in ia) && ia.profiles?.every((m) => near(m.pvis, ALT[m.name])) && JSON.stringify(ia.profiles?.map((m) => m.name)) === JSON.stringify(Object.keys(ALT)), `${schema}: opened, saved and reopened, the alignment keeps the name and both other profiles`, ia && { n: ia.profName, m: ia.profiles?.map((m) => m.name) });
  }
  // a profile that runs past the alignment's ends (−100 … 400 on a 283 long road) or lies wholly off it comes back whole from every schema
  {
    const q = road(false);
    q.state.alignments[0].moreProfiles = [{ name: 'Long', pvis: [{ sta: -100, z: 97, L: 0 }, { sta: 140, z: 104, L: 50 }, { sta: 400, z: 99, L: 0 }] }, { name: 'Off', pvis: [{ sta: 500, z: 90, L: 0 }, { sta: 600, z: 91, L: 0 }] }];
    for (const schema of SCHEMAS) {
      const r = IW.writeCivilIfc(IM.civilIfcModel(q), { schema, now: NOW }), b = RD.readCivilIfc(new TextEncoder().encode(r.text), { units: 'm' }).alignments[0] || {};
      const m = b.moreProfiles || [];
      ok(m.length === 2 && m[0].name === 'Long' && near(m[0].pvis, q.state.alignments[0].moreProfiles[0].pvis) && m[1].name === 'Off' && near(m[1].pvis, q.state.alignments[0].moreProfiles[1].pvis), `${schema}: profiles past or off the alignment come back whole`, m);
      if (schema === 'IFC4X3_ADD2') ok(r.counts.profiles === 1, 'IFC 4.3: only the one that reaches the road gets a child layout (clipped to it)', r.counts);
    }
  }
  // the design profile itself, past both ends of the alignment or wholly off it, comes back whole and named from every schema
  for (const [how, pvis] of [['past the ends', [{ sta: -50, z: 100, L: 0 }, { sta: 100, z: 102, L: 40 }, { sta: 350, z: 101, L: 0 }]], ['wholly off', [{ sta: 500, z: 90, L: 0 }, { sta: 600, z: 91, L: 0 }]]]) {
    const q = road(false);
    q.state.alignments[0].pvis = pvis;
    for (const schema of SCHEMAS) {
      const r = IW.writeCivilIfc(IM.civilIfcModel(q), { schema, now: NOW }), b = RD.readCivilIfc(new TextEncoder().encode(r.text), { units: 'm' }).alignments[0] || {};
      ok(b.profName === 'Main FG' && near(b.pvis || [], pvis), `${schema}: a design profile ${how} comes back whole`, { n: b.profName, pv: b.pvis });
    }
  }
  const plain = road(false, null), mp = IM.civilIfcModel(plain).alignments[0], rp = IW.writeCivilIfc(IM.civilIfcModel(plain), { now: NOW });
  ok(mp.profName === 'Road 1 design' && !mp.more.length && rp.counts.profiles === 0, 'no other profiles: none written; the design profile is named "Road 1 design"', { n: mp.profName, c: rp.counts.profiles });
  ok(RD.readCivilIfc(new TextEncoder().encode(rp.text), { units: 'm' }).alignments[0]?.moreProfiles === undefined, 'and none read back');
} catch (e) {
  fail++;
  console.log('  FAIL threw: ' + (e.stack || e));
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
