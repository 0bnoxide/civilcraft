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
const { writeLandXml } = await mod('landxml.js');
const { applyIfcImport } = await mod('ifc-civil-read.js');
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
  assert.equal(cl2.moreProfiles[0].name, 'CL FG');
  assert.ok(near(cl2.moreProfiles[0].pvis[1].z, 7 / M), "the file's profile as another profile");
  assert.ok(near(maxZ(p.xtins.get(p.extraList()[0].id).pts), 13 / M) && p.extraList()[0].breaklines.length === 1);
  assert.equal(p.undoStack.length, steps + 1, 'one undo step');

  // a revision of the same profile replaces the other profile imported before
  await open(lx({ z: 12, endX: 120, prof: [[0, 5], [120, 8]], ramp: true }));
  const cl3 = p.state.alignments.find((a) => a.name === 'CL');
  assert.equal(cl3.moreProfiles.length, 1);
  assert.ok(near(cl3.moreProfiles[0].pvis[1].z, 8 / M));
  p.undo();

  p.undo();
  const back = p.state.alignments.find((a) => a.name === 'CL');
  assert.equal(p.state.alignments.length, 1);
  assert.ok(near(back.pis[1].x, 100 / M) && !back.moreProfiles?.length && back.corridor);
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
  assert.ok(near(cl().moreProfiles[0].pvis[1].R, 2000 / M));
  v = await open(prof(2000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>'));
  assert.deepEqual(v.res.alProfiles, ['CL'], "the file's other profile seen");
  assert.deepEqual(cl().moreProfiles.map((x) => x.name), ['CL FG', 'CL alt']);
  assert.ok(near(cl().pvis[1].R, 1000 / M), 'design profile unchanged');
  v = await open(prof(2000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>'));
  assert.deepEqual(v.res.alSame, ['CL']);
  // reverted to the design profile's geometry: the revision of that name is replaced, the design profile untouched
  v = await open(prof(1000, '<ProfAlign name="CL alt"><PVI>0 4</PVI><PVI>100 9</PVI></ProfAlign>'));
  assert.deepEqual(v.res.alProfiles, ['CL']);
  assert.ok(near(cl().moreProfiles[0].pvis[1].R, 1000 / M) && near(cl().pvis[1].R, 1000 / M));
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
