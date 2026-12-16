#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Option B: a LandXML file opened while the project has work goes into it through the import dialog (files-ui.js landXmlInto →
// ifc-civil-ui.js showImport → ifc-civil-read.js applyIfcImport): lengths converted to the project's unit, coordinate systems checked,
// same-name surfaces and alignments compared (unchanged skipped, changed updated in place, one undo step), points left out.
// The dialog is stubbed: what it is shown is checked, then applied as its Import button does. Synthetic files inline.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public_html');
const app = path.join(root, 'assets/apps/civilcraft/dev');
const { imports } = JSON.parse(fs.readFileSync(path.join(app, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (name) => import(pathToFileURL(path.join(app, name)).href);
(await mod('i18n.js')).init({ strings: JSON.parse(fs.readFileSync(path.join(app, 'lang/en.json'), 'utf8')) });
const { mountFiles } = await mod('files-ui.js');
const { Project } = await mod('project.js');
const { addProfile } = await mod('profiles.js');
const { t } = await mod('i18n.js');
const { readLandXml, writeLandXml } = await mod('landxml.js');
const { applyIfcImport, readCivilIfc } = await mod('ifc-civil-read.js');
const { setCatalog, byCode, crsFromEntry } = await mod('crs.js');
setCatalog(JSON.parse(fs.readFileSync(path.join(app, 'crs-db.json'), 'utf8')));

const M = 0.3048;   // metres per international foot: EPSG:2256's, so the project's
/** A LandXML file in metres: FG (a 2-triangle TIN at height z, a breakline), alignment CL from (0,0) to (endX, 0), design profile. */
function lx({ start = 0, equation = '', z = 10, endX = 100, prof = [[0, 5], [100, 6]], profName = 'CL FG', ramp = false, crs = '<CoordinateSystem epsgCode="2256"/>', unit = '<Metric linearUnit="meter"/>' } = {}) {
  const ne = (x, y, h) => `${y} ${x}${h === undefined ? '' : ' ' + h}`;
  const al = (name, x1) => `<Alignment name="${name}" staStart="${start}" length="${x1}"><CoordGeom><Line><Start>${ne(0, 0)}</Start><End>${ne(x1, 0)}</End></Line></CoordGeom>
      ${equation}<Profile name="${name}"><ProfAlign name="${profName}">${prof.map(([s, h]) => `<PVI>${s} ${h}</PVI>`).join('')}</ProfAlign></Profile></Alignment>`;
  return `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units>${unit}</Units>${crs}<Project name="Rev"/>
  <CgPoints><CgPoint name="9">${ne(5, 5, 1)}</CgPoint></CgPoints>
  <Surfaces><Surface name="FG"><SourceData><Breaklines><Breakline name="ridge"><PntList3D>${ne(0, 0, z)} ${ne(30, 30, z)}</PntList3D></Breakline></Breaklines></SourceData>
    <Definition surfType="TIN"><Pnts><P id="1">${ne(0, 0, z)}</P><P id="2">${ne(30, 0, z)}</P><P id="3">${ne(30, 30, z + 1)}</P><P id="4">${ne(0, 30, z)}</P></Pnts>
    <Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces>
  <Alignments>${al('CL', endX)}${ramp ? al('Ramp', 40) : ''}</Alignments>
</LandXML>`;
}

/** A feet project in EPSG:2256 (international feet) with three survey points (so it has work and an existing ground from them). */
function harness({ crs = crsFromEntry(byCode(2256)) } = {}) {
  const shown = [], said = [];
  const ctx = {
    project: new Project(), view: { fit() {}, invalidateScene() {} }, say: (m) => said.push(m), refresh() {}, eg: () => ({}),
    confirmDiscard: async () => true, rebind() {}, busy() {}, gisReg: { extents: [], onProject: [], openers: [] }, gisLoad: async () => {},
    ifcUi: async () => ({ showImport: (r, name, o) => shown.push({ r, name, ...o }) }),
  };
  const p = ctx.project;
  p.state.units = 'ft'; p.state.crs = crs;
  p.setPoints([{ n: '1', x: 0, y: 0, z: 30 }, { n: '2', x: 300, y: 0, z: 31 }, { n: '3', x: 0, y: 300, z: 32 }], 'pts');
  const { openText } = mountFiles(ctx);
  /** Open a file and press Import (existing ground: as the dialog defaults, none when the project has one). */
  const prepare = async (text) => { shown.length = 0; await openText(text, 'rev.xml'); return shown[0]; };
  const apply = (d) => d.block || d.validate?.() ? null : applyIfcImport(ctx.project, d.r, { eg: -1, refs: false, file: 'rev.xml', from: null });
  const open = async (text) => { const d = await prepare(text); return d && { d, res: apply(d) }; };
  return { ctx, open, prepare, apply, shown, said };
}
const near = (a, b) => Math.abs(a - b) < 1e-6;
const maxX = (pts) => Math.max(...pts.filter(Boolean).map((q) => q.x)), maxZ = (pts) => Math.max(...pts.filter(Boolean).map((q) => q.z));

test('a revised file updates changed surfaces and alignments in place, in one undo step', async () => {
  const { ctx, open } = harness();
  const p = ctx.project;
  const v1 = await open(lx());
  assert.ok(v1, 'the import dialog is shown for a project with work');
  assert.ok(v1.d.notes.some((n) => /converted/.test(n)), 'metres → US feet said');
  assert.ok(v1.d.notes.some((n) => /points \(1\)/.test(n)), 'points left out, counted');
  assert.equal(v1.res.kept, 1);
  assert.deepEqual(v1.res.alignments.length, 1);
  const fg = { ...p.extraList()[0], tin: p.xtins.get(p.extraList()[0].id) };
  assert.ok(near(maxX(fg.tin.pts), 30 / M), 'FG converted to feet');
  assert.equal(fg.breaklines[0].name, 'ridge', 'breaklines kept');
  const cl = p.state.alignments[0], id = cl.id;
  assert.ok(near(cl.pis[1].x, 100 / M) && near(cl.pvis[1].z, 6 / M));
  p.change('corridor', (st) => { st.alignments[0].corridor = { on: false, lane: 12 }; });
  const steps = p.undoStack.length;

  const again = await open(lx());
  assert.deepEqual(again.res.same, ['FG']);
  assert.deepEqual(again.res.alSame, ['CL']);
  assert.equal(again.res.alignments.length, 0, 'no duplicate alignment');
  assert.equal(p.undoStack.length, steps, 'nothing changed: no undo step');

  const v2 = await open(lx({ z: 12, endX: 120, prof: [[0, 5], [120, 7]], ramp: true }));
  assert.deepEqual(v2.res.updated, ['FG']);
  assert.deepEqual(v2.res.alMoved, ['CL']);
  assert.deepEqual(v2.res.alProfiles, ['CL']);
  assert.equal(v2.res.alignments.length, 1, 'Ramp added');
  assert.equal(p.state.alignments.length, 2);
  const cl2 = p.state.alignments.find((a) => a.name === 'CL');
  assert.equal(cl2.id, id, 'same id');
  assert.deepEqual(cl2.corridor, { on: false, lane: 12 }, 'corridor kept');
  assert.ok(near(cl2.pis[1].x, 120 / M), 'plan updated');
  assert.ok(near(cl2.pvis[1].z, 6 / M), 'design profile unchanged');
  assert.equal(cl2.profiles[0].name, 'CL FG 2');
  assert.ok(near(cl2.profiles[0].pvis[1].z, 7 / M), "the file's profile as another profile");
  assert.ok(near(maxZ(p.xtins.get(p.extraList()[0].id).pts), 13 / M) && p.extraList()[0].breaklines.length === 1);
  assert.equal(p.undoStack.length, steps + 1, 'one undo step');

  // a revision of the same profile replaces the other profile imported before
  await open(lx({ z: 12, endX: 120, prof: [[0, 5], [120, 8]], ramp: true }));
  const cl3 = p.state.alignments.find((a) => a.name === 'CL');
  assert.equal(cl3.profiles.length, 1);
  assert.equal(cl3.profiles[0].id, cl2.profiles[0].id);
  assert.ok(near(cl3.profiles[0].pvis[1].z, 8 / M));
  p.undo();

  p.undo();
  const back = p.state.alignments.find((a) => a.name === 'CL');
  assert.equal(p.state.alignments.length, 1);
  assert.ok(near(back.pis[1].x, 100 / M) && !back.profiles?.length && !back.moreProfiles?.length && back.corridor);
  assert.ok(near(maxZ(p.xtins.get(p.extraList()[0].id).pts), 11 / M), 'FG back');
});

test('a measured-start revision leaves the active design and the undo history intact', async () => {
  const { ctx, open } = harness({ crs: null });
  const p = ctx.project;
  p.state.units = 'm';
  p.setPoints([[-20, -80], [120, -80], [120, 80], [-20, 80]].map(([x, y], i) => ({ n: String(i + 1), x, y, z: 95 })), 'EG');
  await open(lx({ crs: '', prof: [[0, 100], [100, 110]] }));
  p.change('Corridor', (s) => { s.alignments[0].corridor = { on: true }; });

  const id = p.state.alignments[0].id, steps = p.undoStack.length, version = p.version;
  const before = structuredClone(p.state);
  const checkRoad = () => {
    const a = p.state.alignments[0], al = p.alignment(a), profile = p.designProfile(a);
    assert.equal(a.id, id);
    assert.deepEqual([al.start, al.end], [0, 100]);
    assert.deepEqual(a.pvis.map(({ sta, z }) => [sta, z]), [[0, 100], [100, 110]]);
    assert.equal(profile.gradeAt(50), 0.1);
    const { sections, lines } = p.graded().items.find((x) => x.kind === 'corridor' && x.id === id);
    assert.deepEqual([sections[0].sta, sections.at(-1).sta], [0, 100]);
    assert.deepEqual([lines.CL[0], lines.CL.at(-1)], [{ x: 0, y: 0, z: 100 }, { x: 100, y: 0, z: 110 }]);
  };
  checkRoad();

  const refused = await open(lx({ crs: '', start: 80, prof: [], z: 20, ramp: true }));
  assert.match(refused.d.block, /\bCL\b/);
  assert.match(refused.d.block, /measured start.*\b0\b.*\b80\b/);
  assert.match(refused.d.block, /Open as a new project/);
  assert.equal(typeof refused.d.asNew, 'function');
  assert.equal(refused.res, null);
  assert.deepEqual(p.state, before, 'no part of the revision is applied');
  assert.equal(p.version, version);
  assert.equal(p.undoStack.length, steps);
  checkRoad();

  const revised = await open(lx({ crs: '', prof: [], equation: '<StaEquation staInternal="40" staBack="40" staAhead="1040"/>' }));
  assert.equal(revised.d.block, '');
  assert.equal(p.alignment(p.state.alignments[0]).display(50), 1050);
  assert.equal(p.undoStack.length, steps + 1);
  checkRoad();
});

test('a measured-start revision can update an alignment without station-dependent design', async () => {
  const { ctx, open } = harness({ crs: null });
  const p = ctx.project;
  p.state.units = 'm';
  await open(lx({ crs: '', prof: [] }));
  const id = p.state.alignments[0].id;
  const revised = await open(lx({ crs: '', start: 80, prof: [] }));
  assert.equal(revised.d.block, '');
  assert.equal(p.state.alignments[0].id, id);
  const al = p.alignment(p.state.alignments[0]);
  assert.deepEqual([al.start, al.end], [80, 180]);
});

test('an exported start rounded to file precision allows a display-equation revision', async () => {
  const { ctx, open } = harness();
  const p = ctx.project;
  await open(lx({ start: 80, prof: [[80, 100], [180, 110]] }));
  const [a] = p.state.alignments, steps = p.undoStack.length;
  const xml = writeLandXml({ units: 'ft', foot: 'ft', alignments: [{ ...a, alignment: p.alignment(a) }] });
  assert.match(xml, /staStart="262\.46719\d*"/);   // rounded to the precision the writer uses for alignment geometry
  const same = await open(xml);
  assert.equal(same.d.block, '');
  assert.deepEqual(same.res.alSame, ['CL']);
  assert.equal(p.undoStack.length, steps);

  const equation = '<StaEquation staInternal="400" staBack="400" staAhead="1400"/>';
  const revised = await open(xml.replace('</Alignment>', equation + '</Alignment>'));
  assert.equal(revised.d.block, '');
  const [cl] = p.state.alignments;
  assert.equal(cl.id, a.id);
  assert.equal(cl.start, a.start, 'the retained stations still use the exact measured start');
  assert.deepEqual(cl.pvis, a.pvis);
  assert.equal(p.alignment(cl).display(450), 1450);
  assert.equal(p.undoStack.length, steps + 1);
});

test('a pending LandXML import is refused if the project gains design before Import', async () => {
  const { ctx, open, prepare, apply } = harness({ crs: null });
  const p = ctx.project;
  p.state.units = 'm';
  await open(lx({ crs: '', prof: [] }));
  const pending = await prepare(lx({ crs: '', start: 80, prof: [], ramp: true }));
  assert.equal(pending.block, '');

  p.change('Add design', (s) => {
    s.alignments[0].pvis = [{ sta: 0, z: 100, L: 0 }, { sta: 100, z: 110, L: 0 }];
    s.alignments[0].corridor = { on: true };
  });
  const before = structuredClone(p.state), steps = p.undoStack.length;
  assert.equal(apply(pending), null);
  assert.match(pending.validate(), /project changed.*Open .* again/);
  assert.deepEqual(p.state, before);
  assert.equal(p.undoStack.length, steps);
});

test('coordinate systems: another system, ground against grid and Studio Live are refused; none in the file is said', async () => {
  let h = harness();
  let { d } = await open1(h, lx({ crs: '<CoordinateSystem epsgCode="2263"/>' }));
  assert.match(d.block, /cannot be imported/);
  h = harness();
  ({ d } = await open1(h, lx({ crs: '<CoordinateSystem epsgCode="2256" desc="Coordinates are ground coordinates, not grid: grid = (0, 0) + 0.9997 × rotate 0° × (point − (0, 0))"/>' })));
  assert.match(d.block, /ground coordinates/);
  h = harness();
  ({ d } = await open1(h, lx({ crs: '' })));
  assert.equal(d.block, '');
  assert.ok(d.notes.some((n) => /names no coordinate system/.test(n)));
  h = harness();
  h.ctx.project.studioLiveBound = true;
  ({ d } = await open1(h, lx()));
  assert.match(d.block, /Studio Live/);
  // a US-survey-foot file into an international-foot project: converted, the 2 ppm said
  h = harness();
  ({ d } = await open1(h, lx({ unit: '<Imperial linearUnit="USSurveyFoot"/>' })));
  assert.ok(d.notes.some((n) => /2 parts per million/.test(n)));
  assert.ok(near(maxX(d.r.surfaces[0].pts), 30 * (1200 / 3937) / M));
});
const open1 = async (h, text) => { await h.open(text); return { d: h.shown[0] }; };

test("a revised vertical curve radius, or another profile added, is not taken as unchanged", async () => {
  const { ctx, open } = harness();
  const p = ctx.project;
  const prof = (r, more = '') => lx({ prof: [] }).replace('<ProfAlign name="CL FG"></ProfAlign>',
    `<ProfAlign name="CL FG"><PVI>0 5</PVI><CircCurve length="20" radius="${r}">50 7</CircCurve><PVI>100 6</PVI></ProfAlign>${more}`);
  await open(prof(1000));
  const cl = () => p.state.alignments.find((a) => a.name === 'CL');
  assert.equal(cl().pvis[1].R, 1000 / M);
  let v = await open(prof(2000));
  assert.deepEqual(v.res.alProfiles, ['CL'], 'radius change seen');
  assert.ok(near(cl().profiles[0].pvis[1].R, 2000 / M));
  v = await open(prof(2000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>'));
  assert.deepEqual(v.res.alProfiles, ['CL'], "the file's other profile seen");
  assert.deepEqual(cl().profiles.map((x) => x.name), ['CL FG 2', 'CL alt']);
  assert.ok(near(cl().pvis[1].R, 1000 / M), 'design profile unchanged');
  v = await open(prof(2000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>'));
  assert.deepEqual(v.res.alSame, ['CL']);
  // reverted to the design profile's geometry: the revision of that name is replaced, the design profile untouched
  v = await open(prof(1000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>'));
  assert.deepEqual(v.res.alProfiles, ['CL']);
  assert.ok(near(cl().profiles[0].pvis[1].R, 1000 / M) && near(cl().pvis[1].R, 1000 / M));
  // a cant-only revision is taken; cant the file leaves out is kept
  const base = prof(1000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>');
  p.change('cant', (st) => { st.alignments[0].pis[0].cant = 3; });
  v = await open(base);
  assert.deepEqual(v.res.alSame, ['CL'], 'no cant in the file: kept');
  p.change('cant', (st) => { st.alignments[0].pis[0].cant = 4; });
  const withCant = { ...v.d.r, alignments: v.d.r.alignments.map((a) => ({ ...a, pis: a.pis.map((q, j) => j ? q : { ...q, cant: 5 }) })) };
  const res = applyIfcImport(p, withCant, { eg: -1, refs: false, file: 'rev.xml', from: null });
  assert.deepEqual(res.alMoved, ['CL']);
  assert.equal(cl().pis[0].cant, 5);
});

test('a project without work opens the file as a new project, as before', async () => {
  const h = harness();
  h.ctx.project = new Project();
  const before = h.ctx.project;
  await h.open(lx());
  assert.equal(h.shown.length, 0);
  assert.notEqual(h.ctx.project, before);
  assert.equal(h.ctx.project.points.length, 1);
});

test('a new file revision after native reopen updates the saved alternate in place', async () => {
  const { ctx, open } = harness();
  await open(lx());
  const revision = (z) => lx({ profName: 'Bid', prof: [[0, 5], [100, z]] });
  await open(revision(7));
  const saved = () => Project.fromJSON(JSON.parse(JSON.stringify(ctx.project.toJSON()))).project;
  ctx.project = saved();
  const cl = () => ctx.project.state.alignments[0];
  const [{ id, color }] = cl().profiles;
  assert.deepEqual((await open(revision(7))).res.alSame, ['CL']);
  assert.deepEqual((await open(revision(8))).res.alProfiles, ['CL']);
  assert.ok(!cl().moreProfiles && near(cl().pvis[1].z, 6 / M));
  assert.deepEqual(cl().profiles.map((x) => [x.id, x.name, x.color]), [[id, 'Bid', color]]);
  assert.ok(near(saved().state.alignments[0].profiles[0].pvis[1].z, 8 / M));
  assert.deepEqual((await open(revision(8))).res.alSame, ['CL']);
  ctx.project.undo();
  assert.ok(near(cl().profiles[0].pvis[1].z, 7 / M));
});

test('stationing moves an alternate imported before the first native save', async () => {
  const { ctx, open } = harness();
  const { restation } = await mod('restation.js');
  await open(lx());
  await open(lx({ profName: 'Bid', prof: [[0, 5], [100, 7]] }));
  const a = ctx.project.state.alignments[0];
  restation(ctx.project.state, a.id, 30);
  assert.equal(a.pvis[0].sta, 30);
  assert.equal(ctx.project.otherProfiles(a)[0].pvis[0].sta, 30);
});

test('reimporting a same-name revision after native migration does not duplicate its grade', async () => {
  const { ctx, open } = harness();
  await open(lx());
  const revision = lx({ prof: [[0, 5], [100, 9]] });
  await open(revision);
  ctx.project = Project.fromJSON(JSON.parse(JSON.stringify(ctx.project.toJSON()))).project;
  const cl = () => ctx.project.state.alignments[0];
  assert.deepEqual(cl().profiles.map((x) => x.name), ['CL FG 2']);
  assert.deepEqual((await open(revision)).res.alSame, ['CL']);
  assert.ok(cl().profiles.length === 1 && near(cl().profiles[0].pvis[1].z, 9 / M));
  assert.equal(ctx.project.undoStack.length, 0);
  await open(lx({ profName: 'New grade', prof: [[0, 5], [100, 10]] }));
  assert.deepEqual(cl().profiles.map((x) => [x.name, x.id]), [['CL FG 2', 'p2'], ['New grade', 'p3']]);
  assert.ok(near(cl().pvis[1].z, 6 / M) && near(cl().profiles[1].pvis[1].z, 10 / M));
});

// Existing terrain makes the file go through Import, even before the first alignment exists.
async function gradesIntoTin(count, match = false) {
  const { ctx, prepare, apply } = harness({ crs: null });
  const p = ctx.project = new Project();
  p.state.units = 'm';
  p.setTin('Survey', { pts: [{ x: 0, y: 0, z: 90 }, { x: 110, y: 0, z: 90 }, { x: 0, y: 40, z: 90 }], faces: [[0, 1, 2]] });
  if (match) p.state.alignments.push({ id: p.nextId('a'), name: 'CL', start: 0, pis: [{ x: 0, y: 0 }, { x: 100, y: 0 }], pvis: [] });
  const rows = Array.from({ length: count }, (_, i) => '<ProfAlign name="Grade ' + i + '"><PVI>0 ' + (100 + i) + '</PVI><PVI>100 ' + (101 + i) + '</PVI></ProfAlign>');
  const xml = lx({ crs: '' }).replace(/<Surfaces>.*<\/Surfaces>/s, '').replace(/<ProfAlign .*?<\/ProfAlign>/, rows.join(''));
  const d = await prepare(xml);
  assert.equal(d.block, '');
  const steps = p.undoStack.length;
  assert.ok(apply(d));
  assert.equal(p.undoStack.length, steps + 1);
  return { ctx, p, d };
}

const nativeCopy = (p) => Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
const gradesOf = (list) => list.map((q) => [q.name, q.pvis.map((v) => [v.sta, v.z])]);

test('Import on existing terrain warns about the 21 of 32 limit and normalizes every retained profile before Add', async () => {
  const { p, d } = await gradesIntoTin(32);
  const a = p.state.alignments[0];
  assert.ok(d.notes.includes(t('cv.lx.profiles.partial', { name: 'CL', n: 21, total: 32 })));
  assert.equal(a.profiles.length, 20);
  assert.ok(!a.moreProfiles && !('fileProfiles' in a) && !('omittedProfileNames' in a));
  assert.equal(addProfile(a, { defaultName: t('prof.default') }), null);
  p.undo();
  assert.equal(p.state.alignments.length, 0);
  assert.equal(p.state.surface.tin.pts[0].z, 90);
  p.redo();
  assert.deepEqual(nativeCopy(p).state.alignments[0].profiles, a.profiles);
});

test('adding a local grade after a smaller import preserves every incoming grade in both XML exports and IFC', async () => {
  const { ctx, p, d } = await gradesIntoTin(3);
  assert.ok(!d.notes.some((n) => n.includes('of 3 design profiles')));
  const a = p.state.alignments[0];
  assert.ok(addProfile(a, { name: 'Draft', defaultName: t('prof.default') }));
  const expected = [['Grade 0', [[0, 100], [100, 101]]], ['Grade 1', [[0, 101], [100, 102]]], ['Grade 2', [[0, 102], [100, 103]]], ['Draft', [[0, 100], [100, 101]]]];
  await checkGradeExports(ctx, expected);
});

async function checkGradeExports(ctx, expected) {
  const { civilTools } = await mod('civil-agent.js');
  const { civilIfcModel } = await mod('ifc-civil-model.js');
  const { writeCivilIfc } = await mod('ifc-civil.js');
  const { readCivilIfc } = await mod('ifc-civil-read.js');
  let menu, assistant;
  ctx.fileHost = { download(blob) { menu = blob; } };
  ctx.eg = () => ctx.project.eg();
  ctx.graded = () => ctx.project.graded();
  mountFiles(ctx).exportLandXml();
  const tool = civilTools({ project: () => ctx.project, download(bytes) { assistant = new TextDecoder().decode(bytes); } }).find((x) => x.name === 'landxml_export');
  await tool.run({});
  const ifc = writeCivilIfc(civilIfcModel(ctx.project), { schema: 'IFC4X3_ADD2' }).text;
  const a = readCivilIfc(new TextEncoder().encode(ifc), { units: 'm' }).alignments[0];
  const xmlFiles = [await menu.text(), assistant];
  for (const xml of xmlFiles) assert.deepEqual(gradesOf(readLandXml(xml).alignments[0].profiles), expected);
  assert.deepEqual(gradesOf([{ name: a.profName, pvis: a.pvis }, ...(a.moreProfiles || [])]), expected);
  return xmlFiles;
}

for (const match of [false, true]) test('Import, Add limit, restation and native reopen on a ' + (match ? 'matching' : 'new') + ' alignment', async () => {
  const { restation } = await mod('restation.js');
  const { ctx, p } = await gradesIntoTin(32, match);
  const current = () => p.state.alignments[0];
  const added = addProfile(current(), { defaultName: t('prof.default') });
  p.change('Start', () => { current().start = 500; restation(p.state, current().id, 500); });
  ctx.project = nativeCopy(p);
  const saved = ctx.project.state.alignments[0];
  assert.deepEqual([saved, ...saved.profiles].map((q) => q.pvis[0].sta), Array(21).fill(500));
  assert.equal(added, null);
  assert.equal(saved.profName, 'Grade 0');
  await checkGradeExports(ctx, Array.from({ length: 21 }, (_, i) => ['Grade ' + i, [[500, 100 + i], [600, 101 + i]]]));
  p.undo();
  assert.ok([current(), ...current().profiles].every((q) => q.pvis[0].sta === 0));
  p.redo();
  assert.deepEqual(current().profiles, saved.profiles);
});

test('a revised grade colliding with the active name keeps its identity past reopen without taking a manual suffix', async () => {
  const { ctx, open } = harness();
  await open(lx());
  const cl = () => ctx.project.state.alignments[0];
  const manual = addProfile(cl(), { name: 'CL FG 2', defaultName: t('prof.default') });
  const revision = (z) => lx({ prof: [[0, 5], [100, z]] });
  await open(revision(8));
  const revised = cl().profiles[1].id;
  ctx.project = nativeCopy(ctx.project);
  await open(revision(9));
  assert.deepEqual(cl().profiles.map((x) => [x.id, x.name]), [[manual, 'CL FG 2'], [revised, 'CL FG 3']]);
  assert.ok(near(cl().pvis[1].z, 6 / M) && near(cl().profiles[0].pvis[1].z, 6 / M) && near(cl().profiles[1].pvis[1].z, 9 / M));
});

test('a switched LandXML revision survives native reopen and a full export reimport leaves both original grades intact', async () => {
  const { ctx, open } = harness();
  await open(lx());
  await open(lx({ prof: [[0, 5], [100, 9]] }));
  const cl = () => ctx.project.state.alignments[0];
  assert.ok(ctx.project.useOtherProfile(cl().id, 0));
  ctx.project = nativeCopy(ctx.project);
  const before = structuredClone(cl());
  const { landXmlOf } = await mod('civil-agent.js');
  assert.deepEqual((await open(landXmlOf(ctx.project))).res.alSame, ['CL']);
  assert.deepEqual(cl(), before);
  assert.equal(ctx.project.undoStack.length, 0);
});

test('a same-name revision cannot consume the next alternate name supplied in the same file', async () => {
  const { ctx, open } = harness();
  await open(lx());
  const xml = lx({ prof: [[0, 5], [100, 8]] }).replace('</Profile>',
    '<ProfAlign name="CL FG 2"><PVI>0 5</PVI><PVI>100 9</PVI></ProfAlign></Profile>');
  await open(xml);
  ctx.project = nativeCopy(ctx.project);
  const a = ctx.project.state.alignments[0];
  assert.deepEqual(a.profiles.map((x) => x.name), ['CL FG 3', 'CL FG 2']);
  assert.ok(near(a.pvis[1].z, 6 / M) && near(a.profiles[0].pvis[1].z, 8 / M) && near(a.profiles[1].pvis[1].z, 9 / M));
  assert.deepEqual((await open(xml)).res.alSame, ['CL']);
});

// Drive the LandXML dialog and plain IFC reader with the same synthetic alignment and saved project.
function crossFormatProfiles() {
  const { ctx, open } = harness({ crs: null });
  const pvis = (z) => [{ sta: 0, z, L: 0 }, { sta: 100, z: z + 1, L: 0 }];
  const alignment = (p) => p.state.alignments[0];
  function road(z, name = 'Grade') {
    const p = new Project();
    p.state.units = 'm';
    p.state.alignments.push({
      id: p.nextId('a'), name: 'CL', start: 0, pis: [{ x: 0, y: 0, r: 0 }, { x: 100, y: 0, r: 0 }], profName: name, pvis: pvis(z),
    });
    return p;
  }
  ctx.project = road(101);
  const current = () => alignment(ctx.project);
  const importFile = async (format, source) => {
    if (format === 'LandXML') return (await open(landXmlOf(source))).res;
    const { text } = writeCivilIfc(civilIfcModel(source), { schema: format, now: new Date('2026-11-21T00:00:00Z') });
    return applyIfcImport(ctx.project, readCivilIfc(new TextEncoder().encode(text), { units: 'm' }), { refs: false, file: 'revised.ifc' });
  };
  const fill = (format) => {
    const maxProfiles = format === 'LandXML' ? 21 : 32;
    for (let i = current().profiles.length + 1; i < maxProfiles; i++) {
      addProfile(current(), { name: 'Spare ' + i, defaultName: t('prof.default'), base: pvis(200 + i), maxProfiles });
    }
    ctx.project = nativeCopy(ctx.project);
  };
  const grades = () => [current().pvis[0].z, ...current().profiles.slice(0, 2).map((p) => [p.id, p.name, p.pvis[0].z])];
  return { ctx, alignment, road, current, pvis, importFile, fill, grades, openLandXml: open };
}

const { landXmlOf } = await mod('civil-agent.js');
const { civilIfcModel } = await mod('ifc-civil-model.js');
const { writeCivilIfc, SCHEMAS } = await mod('ifc-civil.js');
const profileFormats = ['LandXML', ...SCHEMAS];

for (const format of profileFormats) {
  for (const origin of profileFormats) {
    test(`${origin} revision followed by a full ${format} edit keeps the two identities through reopen`, async () => {
      const { ctx, alignment, road, current, pvis, importFile, fill, grades } = crossFormatProfiles();
      assert.deepEqual((await importFile(origin, road(102))).alProfiles, ['CL']);
      ctx.project = nativeCopy(ctx.project);
      const before = structuredClone(current()), id = before.profiles[0].id;
      const file = nativeCopy(ctx.project);
      alignment(file).pvis = pvis(103);
      alignment(file).profiles[0].pvis = pvis(104);
      const result = await importFile(format, file);
      assert.deepEqual(result.alProfiles, ['CL']);
      const newId = current().profiles[1].id;
      const expected = [101, [id, 'Grade 2', 104], [newId, 'Grade 3', 103]];
      assert.deepEqual(grades(), expected);
      assert.notEqual(id, newId);
      assert.equal(ctx.project.undoStack.length, 1);
      ctx.project.undo(); assert.deepEqual(current(), before);
      ctx.project.redo(); assert.deepEqual(grades(), expected);
      ctx.project = nativeCopy(ctx.project);

      for (const replay of profileFormats) {
        const repeated = await importFile(replay, road(103));
        assert.deepEqual(grades(), expected);
        assert.deepEqual(repeated.alSame, ['CL']);
      }
      assert.equal(ctx.project.undoStack.length, 0);
      const other = origin === 'LandXML' ? 'IFC4X3_ADD2' : 'LandXML';
      fill(other);
      const full = structuredClone(current());
      assert.deepEqual((await importFile(other, road(106))).alProfiles, ['CL']);
      assert.deepEqual(grades(), [101, [id, 'Grade 2', 104], [newId, 'Grade 3', 106]]);
      assert.deepEqual((await importFile(other, road(101))).alProfiles, ['CL']);
      assert.deepEqual(grades(), [101, [id, 'Grade 2', 104], [newId, 'Grade 3', 101]]);
      assert.equal(current().profiles.length, full.profiles.length);
      ctx.project.undo(); assert.equal(current().profiles[1].pvis[0].z, 106);
      ctx.project.undo(); assert.deepEqual(current(), full);
    });
  }

  test(`a saved pair of ambiguous source claims is safe at the ${format} limit`, async () => {
    const { ctx, alignment, road, current, pvis, importFile, fill, grades } = crossFormatProfiles();
    for (const [name, z] of [['Grade 2', 104], ['Grade 3', 103]]) {
      addProfile(current(), { name, base: pvis(z), defaultName: t('prof.default') });
    }
    current().profiles[0].lxSourceName = 'Grade';
    current().profiles[0].ifcSource = { name: 'Grade 2', primary: false };
    current().profiles[1].ifcSource = { name: 'Grade', primary: true };
    fill(format);
    const saved = structuredClone(current());
    assert.deepEqual((await importFile(format, road(103))).alSame, ['CL']);
    assert.deepEqual(grades(), [101, ['p2', 'Grade 2', 104], ['p3', 'Grade 3', 103]]);
    const blocked = await importFile(format, road(106));
    assert.deepEqual(blocked.alFull, ['CL']);
    assert.deepEqual(blocked.alProfiles, []);
    assert.deepEqual(current(), saved);
    assert.equal(ctx.project.undoStack.length, 0);

    // A packet that explicitly names Grade 2 and represents Grade 3 as the primary resolves the ownership.
    const edited = nativeCopy(ctx.project);
    alignment(edited).pvis = pvis(103);
    alignment(edited).profiles = [{ ...alignment(edited).profiles[0], pvis: pvis(105) }];
    assert.deepEqual((await importFile(format, edited)).alProfiles, ['CL']);
    assert.deepEqual(grades(), [101, ['p2', 'Grade 2', 105], ['p3', 'Grade 3', 103]]);
    assert.deepEqual((await importFile(format, road(101))).alProfiles, ['CL']);
    assert.deepEqual(grades(), [101, ['p2', 'Grade 2', 105], ['p3', 'Grade 3', 101]]);
    ctx.project.undo();
    ctx.project.undo();
    assert.deepEqual(current(), saved);
  });
}

test('a differently named single-primary file does not take a saved alternate from the other format', async () => {
  const { ctx, road, current, importFile, grades } = crossFormatProfiles();
  assert.deepEqual((await importFile('IFC4X3_ADD2', road(102))).alProfiles, ['CL']);
  ctx.project = nativeCopy(ctx.project);
  const previous = structuredClone(current().profiles[0]);
  assert.deepEqual((await importFile('LandXML', road(107, 'Grade 2'))).alProfiles, ['CL']);
  assert.deepEqual(grades(), [101, ['p2', 'Grade 2', 102], ['p3', 'Grade 2 2', 107]]);
  assert.deepEqual(current().profiles[0], previous);
});

test('conflicting old source names on one grade are not writable at capacity', async () => {
  const { ctx, road, current, pvis, importFile, fill } = crossFormatProfiles();
  addProfile(current(), { name: 'Grade 2', base: pvis(104), defaultName: t('prof.default') });
  current().profiles[0].lxSourceName = 'Grade';
  current().profiles[0].ifcSource = { name: 'Other grade', primary: true };
  fill('LandXML');
  const saved = structuredClone(current());
  assert.deepEqual((await importFile('LandXML', road(104))).alSame, ['CL']);
  for (const name of ['Grade', 'Other grade']) {
    const result = await importFile('LandXML', road(106, name));
    assert.deepEqual(result.alFull, ['CL']);
    assert.deepEqual(current(), saved);
  }
  assert.equal(ctx.project.undoStack.length, 0);
});

test('generated LandXML labels do not authorize edits from repeated source names', async () => {
  const { ctx, alignment, current, pvis, fill, openLandXml } = crossFormatProfiles();
  addProfile(current(), { name: 'Bid', base: pvis(104), defaultName: t('prof.default') });
  addProfile(current(), { name: 'Bid 2', base: pvis(105), defaultName: t('prof.default') });
  const source = nativeCopy(ctx.project);
  alignment(source).profiles[0].pvis = pvis(111);
  alignment(source).profiles[1].pvis = pvis(112);
  const duplicate = landXmlOf(source).replace('<ProfAlign name="Bid 2">', '<ProfAlign name="Bid">');
  assert.deepEqual(readLandXml(duplicate).alignments[0].profiles.map((p) => p.name), ['Grade', 'Bid', 'Bid']);
  fill('LandXML');
  const before = structuredClone(current());
  const { res } = await openLandXml(duplicate);
  assert.deepEqual(current(), before);
  assert.deepEqual(res.alFull, ['CL']);
  assert.equal(ctx.project.undoStack.length, 0);
});

// Put the revision last to reproduce a name that is present in the file but beyond its import limit.
async function tailRevision(count, schema = 'IFC4X3_ADD2') {
  const h = crossFormatProfiles();
  for (let i = 2; i < count; i++) {
    addProfile(h.current(), { name: 'Other ' + i, base: h.pvis(200 + i), defaultName: t('prof.default'), maxProfiles: 32 });
  }
  assert.deepEqual((await h.importFile(schema, h.road(102))).alProfiles, ['CL']);
  h.ctx.project = nativeCopy(h.ctx.project);
  assert.equal(h.current().profiles.length + 1, count);
  assert.equal(h.current().profiles.at(-1).name, 'Grade 2');
  return h;
}

const exchangeGrades = (a) => gradesOf([{ name: a.profName, pvis: a.pvis }, ...a.profiles]);

for (const count of [20, 21, 22, 32]) {
  test(`unchanged LandXML reimport from both exporters protects the last revision of ${count} profiles`, async () => {
    const { ctx, current, openLandXml } = await tailRevision(count);
    const before = structuredClone(current());
    const fullFiles = await checkGradeExports(ctx, exchangeGrades(before));
    for (const xml of fullFiles) {
      ctx.project = nativeCopy(ctx.project);
      const { d, res } = await openLandXml(xml);
      if (count > 21) {
        assert.ok(d.notes.includes(t('cv.lx.profiles.dropped', { name: 'CL', n: count - 21 })));
        assert.equal(d.r.alignments[0].omittedProfileNames.at(-1), 'Grade 2');
      }
      assert.deepEqual(current(), before);
      assert.deepEqual(res.alSame, ['CL']);
      assert.equal(ctx.project.undoStack.length, 0);
    }
  });
}

test('a uniquely named case-only LandXML alternate remains the saved grade in both export routes', async () => {
  const { ctx, alignment, current, pvis, openLandXml } = await tailRevision(20);
  const before = structuredClone(current());
  const caseOnly = nativeCopy(ctx.project);
  const named = alignment(caseOnly).profiles.at(-1);
  named.name = 'GRADE 2';
  for (const xml of await checkGradeExports({ ...ctx, project: caseOnly }, exchangeGrades(alignment(caseOnly)))) {
    assert.deepEqual((await openLandXml(xml)).res.alSame, ['CL']);
    assert.deepEqual(current(), before);
    assert.equal(ctx.project.undoStack.length, 0);
  }
  named.pvis = pvis(107);
  const expected = structuredClone(before);
  expected.profiles.at(-1).pvis = pvis(107);
  const editedFiles = await checkGradeExports({ ...ctx, project: caseOnly }, exchangeGrades(alignment(caseOnly)));
  for (const xml of editedFiles) {
    assert.deepEqual((await openLandXml(xml)).res.alProfiles, ['CL']);
    assert.deepEqual(current(), expected);
    ctx.project.undo();
    assert.deepEqual(current(), before);
  }
});

for (const count of [20, 21]) {
  test(`both LandXML export routes preserve saved grades when duplicate labels are supplied at ${count} profiles`, async () => {
    const { ctx, current, openLandXml } = await tailRevision(count);
    const before = structuredClone(current());
    const saved = nativeCopy(ctx.project);
    const alternate = (name, z) => `<ProfAlign name="${name}"><PVI>0 ${z}</PVI><PVI>100 ${z + 1}</PVI></ProfAlign>`;
    for (const xml of await checkGradeExports(ctx, exchangeGrades(before))) {
      ctx.project = nativeCopy(saved);
      const duplicate = xml.replace(/<ProfAlign name="Grade 2">[\s\S]*?<\/ProfAlign>/, alternate('Grade 2', 107))
        .replace('</Profile>', alternate('GRADE 2', 108) + '</Profile>');
      assert.equal(readLandXml(duplicate).alignments[0].profiles.length, count + 1);
      const { d, res } = await openLandXml(duplicate);
      assert.deepEqual(current().profiles.slice(0, count - 1), before.profiles);
      assert.deepEqual(current().pvis, before.pvis);
      assert.deepEqual(res.alFull, ['CL']);
      if (count === 21) assert.ok(d.notes.includes(t('cv.lx.profiles.dropped', { name: 'CL', n: 1 })));
    }
  });
}

for (const schema of SCHEMAS) {
  test(`${schema} case-only alternate reimport is a no-op and a unique edit updates its existing ID`, async () => {
    const { ctx, alignment, current, pvis, importFile } = await tailRevision(20, schema);
    const before = structuredClone(current()), source = nativeCopy(ctx.project);
    alignment(source).profiles.at(-1).name = 'GRADE 2';
    assert.deepEqual((await importFile(schema, source)).alSame, ['CL']);
    assert.deepEqual(current(), before);
    alignment(source).profiles.at(-1).pvis = pvis(107);
    assert.deepEqual((await importFile(schema, source)).alProfiles, ['CL']);
    before.profiles.at(-1).pvis = pvis(107);
    assert.deepEqual(current(), before);
  });

  for (const count of [20, 32]) test(`${schema} duplicate labels protect saved profiles at ${count}`, async () => {
    const { ctx, alignment, current, pvis } = await tailRevision(count, schema);
    const before = structuredClone(current()), source = nativeCopy(ctx.project);
    alignment(source).profiles.at(-1).pvis = pvis(107);
    const model = civilIfcModel(source);
    model.alignments[0].more.push({ ...model.alignments[0].more.at(-1), name: 'GRADE 2', pvis: pvis(108) });
    const { text } = writeCivilIfc(model, { schema });
    const read = readCivilIfc(new TextEncoder().encode(text), { units: 'm' });
    const result = applyIfcImport(ctx.project, read, { refs: false });
    assert.deepEqual(current().pvis, before.pvis);
    assert.deepEqual(current().profiles.slice(0, count - 1), before.profiles);
    if (count === 32) {
      assert.ok(read.notes.some((note) => note.includes('31')));
      assert.deepEqual(read.alignments[0].omittedProfileNames, ['GRADE 2']);
      assert.deepEqual(result.alFull, ['CL']);
      assert.equal(ctx.project.undoStack.length, 0);
    }
  });
}

test('IFC 4.3 vertical child names beyond the cap protect a saved revision during layout-only import', async () => {
  const schema = 'IFC4X3_ADD2';
  const { ctx, current } = await tailRevision(32, schema);
  const saved = structuredClone(current());
  const model = civilIfcModel(ctx.project);
  const more = model.alignments[0].more;
  const tail = more.pop();
  more.push({ ...tail, name: 'Retained child' }, { ...tail, name: 'Surplus child' }, tail);
  const { text } = writeCivilIfc(model, { schema });
  const layoutOnly = text.replace("'MoreProfiles'", "'NotTheProfileTable'");
  assert.notEqual(layoutOnly, text);
  const read = readCivilIfc(new TextEncoder().encode(layoutOnly), { units: 'm' });
  assert.ok(read.notes.some((note) => note.includes('31')));
  assert.equal(read.alignments[0].moreProfiles.length, 31);
  assert.ok(!read.alignments[0].moreProfiles.some((p) => p.name === tail.name));
  assert.deepEqual(read.alignments[0].omittedProfileNames, ['Surplus child', 'Grade 2']);
  const result = applyIfcImport(ctx.project, read, { refs: false });
  assert.deepEqual(current(), saved);
  assert.deepEqual(result.alFull, ['CL']);
  assert.equal(ctx.project.undoStack.length, 0);
});

test('an incomplete or ambiguous batch cannot reassign an unlisted source revision', async () => {
  const { ctx, road, current, importFile, openLandXml } = await tailRevision(21);
  const before = structuredClone(current());
  const xml = landXmlOf(road(105));
  for (const labels of [Array(2).fill('Unrelated'), Array.from({ length: 21 }, (_, i) => 'Unrelated ' + i)]) {
    const rows = labels.map((name) => '<ProfAlign name="' + name + '"><PVI>0 150</PVI><PVI>100 151</PVI></ProfAlign>');
    const { res } = await openLandXml(xml.replace('</Profile>', rows.join('') + '</Profile>'));
    assert.deepEqual(current(), before);
    assert.deepEqual(res.alFull, ['CL']);
    assert.equal(ctx.project.undoStack.length, 0);
  }
  assert.deepEqual((await importFile('LandXML', road(101))).alProfiles, ['CL']);
  assert.equal(current().profiles.at(-1).id, before.profiles.at(-1).id);
  assert.equal(current().profiles.at(-1).pvis[0].z, 101);
  ctx.project.undo();
  assert.deepEqual(current(), before);
});

async function profileParserFixture() {
  const h = crossFormatProfiles();
  addProfile(h.current(), { name: 'Crown', base: h.pvis(120), defaultName: t('prof.default') });
  assert.deepEqual((await h.importFile('IFC4X3_ADD2', h.road(102))).alProfiles, ['CL']);
  h.ctx.project = nativeCopy(h.ctx.project);
  assert.deepEqual(h.grades(), [101, ['p2', 'Crown', 120], ['p3', 'Grade 2', 102]]);
  return h;
}

function editIfcProfileTable(text, edit) {
  const revised = text.replace(/('MoreProfiles',\$,IFCTEXT\(')([^']*)('\))/, (_, head, table, tail) => head + edit(JSON.parse(table)) + tail);
  assert.notEqual(revised, text, 'changed the profile table in the STEP bytes');
  return revised;
}


function withoutIfcVerticalSegments(text, name) {
  const lines = text.split(/\r?\n/);
  const vertical = lines.find((line) => line.includes('=IFCALIGNMENTVERTICAL(') && line.includes("'" + name + "'"));
  assert.ok(vertical, 'the writer emitted the named vertical layout');
  const id = vertical.slice(0, vertical.indexOf('='));
  const link = lines.find((line) => line.includes('=IFCRELNESTS(') && line.includes(',' + id + ',('));
  assert.ok(link, 'the writer linked the layout to its segment geometry');
  return text.replace(link, '');
}
function importIfcText(project, text) {
  const r = readCivilIfc(new TextEncoder().encode(text), { units: 'm' });
  const res = applyIfcImport(project, r, { refs: false, file: 'partial.ifc' });
  return { d: { r, notes: [] }, res };
}

function assertPartialProfile(d, names) {
  assert.deepEqual(d.r.alignments[0].omittedProfileNames, names);
  assert.equal([...d.notes, ...d.r.notes].filter((n) => n === t('in.al.profile.incomplete', { name: 'CL' })).length, 1);
}

for (const format of profileFormats) {
  test(format + ' short profile protects the saved revision through import, reopen and replay', async () => {
    const { ctx, current, road, importFile, openLandXml } = await profileParserFixture();
    const before = structuredClone(current());
    const shortened = format === 'LandXML'
      ? (await checkGradeExports(ctx, exchangeGrades(before))).map((xml, i) => {
        const unusable = i ? '<PVI>100 invalid</PVI>' : '';
        const text = xml.replace(/<ProfAlign name="Grade 2">[\s\S]*?<\/ProfAlign>/,
          '<ProfAlign name="Grade 2"><PVI>0 102</PVI>' + unusable + '</ProfAlign>');
        assert.notEqual(text, xml, 'shortened the grade in the exported XML');
        return text;
      })
      : [editIfcProfileTable(writeCivilIfc(civilIfcModel(ctx.project), { schema: format }).text, (rows) => {
        rows.find((p) => p.name === 'Grade 2').pvis = [[0, 102, 0], ['invalid', 103, 0]];
        return JSON.stringify(rows);
      })];
    const read = (text) => format === 'LandXML' ? openLandXml(text) : importIfcText(ctx.project, text);
    for (const text of shortened) {
      for (let replay = 0; replay < 2; replay++) {
        const { d, res } = await read(text);
        assert.equal(current().profiles[1].pvis[0].z, 102, 'short geometry must not revert the saved alternate to 101');
        assert.deepEqual(current(), before);
        assert.equal(ctx.project.undoStack.length, 0);
        assert.deepEqual(res.alSame, ['CL']);
        assertPartialProfile(d, ['Grade 2']);
        ctx.project = nativeCopy(ctx.project);
      }
    }
    assert.deepEqual((await importFile(format, road(101))).alProfiles, ['CL']);
    assert.equal(current().profiles[1].id, before.profiles[1].id);
    assert.equal(current().profiles[1].pvis[0].z, 101, 'a complete single-primary file can still intentionally revert the alternate');
    assert.deepEqual(current().profiles[0], before.profiles[0]);
    ctx.project.undo();
    assert.deepEqual(current(), before);
    ctx.project.redo();
    assert.equal(current().profiles[1].pvis[0].z, 101);
  });
}

test('an unreadable IFC profile table prevents an inferred revert', async () => {
  const { ctx, current } = await profileParserFixture();
  const before = structuredClone(current());
  const text = editIfcProfileTable(writeCivilIfc(civilIfcModel(ctx.project), { schema: 'IFC4' }).text, () => '[broken');
  const { d, res } = importIfcText(ctx.project, text);
  assert.equal(current().profiles[1].pvis[0].z, 102);
  assert.deepEqual(current(), before);
  assert.equal(ctx.project.undoStack.length, 0);
  assert.deepEqual(res.alSame, ['CL']);
  assertPartialProfile(d, [null]);
});

test('a discarded named vertical child in layout-only IFC 4.3 protects the saved revision', async () => {
  const { ctx, current } = await profileParserFixture();
  const before = structuredClone(current());
  const { text } = writeCivilIfc(civilIfcModel(ctx.project), { schema: 'IFC4X3_ADD2' });
  const shortened = withoutIfcVerticalSegments(text.replace("'MoreProfiles'", "'NotTheProfileTable'"), 'Grade 2');
  const { d, res } = importIfcText(ctx.project, shortened);
  assert.equal(current().profiles[1].pvis[0].z, 102);
  assert.deepEqual(current(), before);
  assert.equal(ctx.project.undoStack.length, 0);
  assert.deepEqual(res.alSame, ['CL']);
  assertPartialProfile(d, ['Grade 2']);
});

test('a skipped unnamed LandXML profile makes a retained alternate label ambiguous', async () => {
  const { ctx, alignment, current, pvis, fill, openLandXml } = await profileParserFixture();
  fill('LandXML');
  const before = structuredClone(current()), source = nativeCopy(ctx.project);
  alignment(source).profiles[1].pvis = pvis(107);
  const xml = landXmlOf(source).replace('</Profile>', '<ProfAlign><PVI>0 130</PVI></ProfAlign></Profile>');
  const { d, res } = await openLandXml(xml);
  assert.equal(current().profiles[1].pvis[0].z, 102);
  assert.deepEqual(current(), before);
  assert.equal(ctx.project.undoStack.length, 0);
  assert.deepEqual(res.alFull, ['CL']);
  assertPartialProfile(d, [null]);
});

for (const schema of ['IFC4', 'IFC4X3_ADD2']) {
  test(schema + ' discarded primary declaration still protects a same-label alternate', async () => {
    const { ctx, alignment, current, pvis, fill } = await profileParserFixture();
    fill(schema);
    const before = structuredClone(current()), source = nativeCopy(ctx.project);
    alignment(source).profName = 'GRADE 2';
    alignment(source).profiles[1].pvis = pvis(107);
    const { text } = writeCivilIfc(civilIfcModel(source), { schema });
    const table = text.replace(/('PVIs',\$,IFCTEXT\(')[^']*('\))/, (_, head, tail) => head + '0,101,0' + tail);
    assert.notEqual(table, text, 'the primary PVI table was shortened');
    const shortened = schema === 'IFC4X3_ADD2' ? withoutIfcVerticalSegments(table, 'GRADE 2') : table;
    const { d, res } = importIfcText(ctx.project, shortened);
    assert.equal(d.r.alignments[0].pvis.length, 0, 'the incomplete primary geometry was discarded');
    assert.equal(current().profiles[1].pvis[0].z, 102);
    assert.deepEqual(current(), before);
    assert.equal(ctx.project.undoStack.length, 0);
    assert.deepEqual(res.alFull, ['CL']);
    assertPartialProfile(d, ['GRADE 2']);
  });
}

const { buildProfile } = await mod('profile.js');
const threePoints = (mid) => [{ sta: 0, z: 100, L: 0 }, { sta: 50, z: mid, L: 0 }, { sta: 100, z: 102, L: 0 }];
const savedMidpoint = (h) => buildProfile(h.current().profiles[1].pvis).elevationAt(50);

async function pointIntegrityFixture() {
  const h = await profileParserFixture();
  h.current().profiles[1].pvis = threePoints(110);
  h.ctx.project = nativeCopy(h.ctx.project);
  assert.equal(savedMidpoint(h), 110);
  return h;
}

for (const format of profileFormats) {
  for (const primary of [true, false]) {
    for (const duplicate of [false, true]) test(format + ' rejects an entire ' + (primary ? 'primary' : 'alternate') + (duplicate ? ' with repeated stations' : ' with an invalid middle point'), async () => {
      const h = await pointIntegrityFixture();
      const { ctx, alignment, current, road, importFile, openLandXml } = h;
      const before = structuredClone(current());
      const healthy = primary ? road(100) : nativeCopy(ctx.project);
      const target = primary ? alignment(healthy) : alignment(healthy).profiles[1];
      target.pvis = threePoints(113);
      const label = primary ? 'Grade' : 'Grade 2';
      let damaged;
      if (format === 'LandXML') {
        const xml = landXmlOf(healthy);
        damaged = xml.replace('<PVI>50 113</PVI>', duplicate ? '<PVI>0 113</PVI>' : '<PVI>50 invalid</PVI>');
        assert.notEqual(damaged, xml);
      } else if (primary) {
        // A shorter IFC 4.3 layout cannot recover the point missing from the declared table.
        const endpoints = road(100);
        alignment(endpoints).pvis = [threePoints(113)[0], threePoints(113)[2]];
        const { text } = writeCivilIfc(civilIfcModel(endpoints), { schema: format });
        damaged = text.replace(/('PVIs',\$,IFCTEXT\(')[^']*('\))/, (_, head, tail) => head + (duplicate ? '0,100,0;0,113,0;100,102,0' : '0,100,0;50,,0;100,102,0') + tail);
        assert.notEqual(damaged, text);
      } else {
        const { text } = writeCivilIfc(civilIfcModel(healthy), { schema: format });
        damaged = editIfcProfileTable(text, (rows) => {
          rows.find((p) => p.name === label).pvis[1] = duplicate ? [0, 113, 0] : [50, 'invalid', 0];
          return JSON.stringify(rows);
        });
      }

      for (let replay = 0; replay < 2; replay++) {
        const { d, res } = format === 'LandXML' ? await openLandXml(damaged) : importIfcText(ctx.project, damaged);
        const undo = ctx.project.undoStack.length;
        ctx.project = nativeCopy(ctx.project);
        assert.equal(savedMidpoint(h), 110, 'reopen must retain the saved geometry at station 50');
        assert.deepEqual(current(), before);
        assert.equal(undo, 0);
        assert.deepEqual(res.alSame, ['CL']);
        assertPartialProfile(d, [label]);
      }

      assert.deepEqual((await importFile(format, healthy)).alProfiles, ['CL']);
      assert.equal(current().profiles[1].id, before.profiles[1].id);
      assert.equal(savedMidpoint(h), 113);
      assert.equal(ctx.project.undoStack.length, 1);
      ctx.project.undo();
      assert.deepEqual(current(), before);
      ctx.project.redo();
      ctx.project = nativeCopy(ctx.project);
      assert.equal(savedMidpoint(h), 113);
      assert.deepEqual((await importFile(format, healthy)).alSame, ['CL']);
      assert.equal(ctx.project.undoStack.length, 0);
    });
  }
}

for (const schema of SCHEMAS) {
  for (const invalid of [null, '', ' ', false, true]) {
    test(schema + ' rejects an alternate with a non-numeric elevation ' + JSON.stringify(invalid), async () => {
      const h = await pointIntegrityFixture();
      const { ctx, current, alignment } = h;
      const before = structuredClone(current());
      const source = nativeCopy(ctx.project);
      alignment(source).profiles = [alignment(source).profiles[1]];
      const { text } = writeCivilIfc(civilIfcModel(source), { schema });
      const damaged = editIfcProfileTable(text, (rows) => {
        rows[0].pvis[1][1] = invalid;
        return JSON.stringify(rows);
      });
      const { d, res } = importIfcText(ctx.project, damaged);
      assert.equal(savedMidpoint(h), 110);
      assert.deepEqual(current(), before);
      assert.equal(ctx.project.undoStack.length, 0);
      assert.deepEqual(res.alSame, ['CL']);
      assert.equal(d.r.alignments[0].moreProfiles, undefined, 'a rejected table grade cannot fall back to its shorter layout');
      assertPartialProfile(d, ['Grade 2']);
    });
  }
}

test('LandXML Open counts the skipped profile and keeps the established cap message', async () => {
  const { ctx, open } = harness({ crs: null });
  const source = await pointIntegrityFixture();
  const xml = landXmlOf(source.ctx.project).replace('<PVI>50 110</PVI>', '<PVI>50,</PVI>');
  ctx.project = new Project();
  await open(xml);
  assert.deepEqual(ctx.project.state.alignments[0].profiles.map((p) => p.name), ['Crown']);
  assert.ok(ctx.lastReport.includes(t('in.al.profile.incomplete', { name: 'CL' })));
  assert.ok(ctx.lastReport.includes(t('cv.lx.profiles.partial', { name: 'CL', n: 2, total: 3 })));
  assert.ok(!ctx.lastReport.includes(t('cv.lx.profiles.all', { name: 'CL', n: 2 })));

  const overCap = await tailRevision(22);
  ctx.project = new Project();
  await open(landXmlOf(overCap.ctx.project));
  assert.equal(ctx.project.state.alignments[0].profiles.length, 20);
  assert.ok(ctx.lastReport.includes(t('cv.lx.profiles.partial', { name: 'CL', n: 21, total: 22 })));
});
