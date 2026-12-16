#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public_html');
const app = path.join(root, 'assets/apps/civilcraft/dev');
const read = (name) => JSON.parse(fs.readFileSync(path.join(app, name), 'utf8'));
const { imports } = read('manifest.json');
const wkts = read('crs-wkt.json');
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (name) => import(pathToFileURL(path.join(app, name)).href);
(await mod('i18n.js')).init({ strings: read('lang/en.json') });
const { mountFiles } = await mod('files-ui.js');
const { civilTools } = await mod('civil-agent.js');
const { Project } = await mod('project.js');
const { readLandXml, writeLandXml } = await mod('landxml.js');
const { kid, parseXml } = await mod('xml.js');
const { surfaceFromFaces } = await mod('tin.js');
const { byCode, crsFromEntry, setCatalog } = await mod('crs.js');
const { createNative } = await mod('ifc-native-ui.js');
const { reprojectProject } = await mod('crs-pick.js');
setCatalog(read('crs-db.json'));

const grid = crsFromEntry(byCode(2256)), origin = [1000000, 250000];
const ground = { ...grid, local: { scale: 1.001, rotation: 0, from: origin, to: origin } };
const first = { x: 1010000, y: 250000, z: 100 };
const pts = [first, { x: first.x + 100, y: first.y, z: 101 }, { x: first.x, y: first.y + 100, z: 102 }];
const tin = { pts, faces: [[0, 1, 2]] };
const surface = surfaceFromFaces(tin).surface;
const fixture = (crs, withTin = true) => writeLandXml({
  name: 'Synthetic survey', units: 'ft', foot: 'ft', crs,
  ...(withTin ? { surfaces: [{ name: 'Synthetic TIN', surface }] } : { points: [{ ...first, n: '1', d: '' }] }),
});
const declared = readLandXml(fixture(ground)).coordinateSystem.ground;
const warning = /could not confirm the original local ground frame/i;
const labelWarning = /uses the original LandXML local ground declaration.+active project coordinate system/i;
const withWkt = (xml, wkt) => xml.replace('<CoordinateSystem ', '<CoordinateSystem ogcWktCode="' + wkt.replaceAll('"', '&quot;') + '" ');

function harness(project = new Project(), confirmDiscard = async () => true) {
  const downloads = [], statuses = [], dialogs = [];
  const ctx = {
    project, eg: () => ctx.project.eg(), view: { fit() {}, invalidateScene() {} }, busy() {}, rebind(warning = '') { ctx.openWarning = warning; }, refresh() {},
    say: (msg) => statuses.push(msg), confirmDiscard,
    gisLoad: async () => {}, gisReg: { extents: [], landxmlCrs: (cs, file, p) => { p.state.crs = crsFromEntry(byCode(cs.epsgCode)); } },
    fileHost: { kind: 'browser', download: (blob, name) => downloads.push(new File([blob], name)) },
    nativeUi: async () => native, ifcUi: async () => ({ showImport: (data, file, options) => dialogs.push({ data, options }) }),
  };
  const files = mountFiles(ctx);
  const native = createNative({
    host: ctx.fileHost, project: () => ctx.project, target: () => null, fileStem: files.fileStem, say: ctx.say, busy: ctx.busy,
    async openProjectText(text, file) { const before = ctx.project; await files.openProject(text, file); return ctx.project !== before; },
  });
  const assistant = civilTools({ project: () => ctx.project, download: files.download }).find((tool) => tool.name === 'landxml_export');
  return {
    ctx, dialogs, statuses,
    async open(xml) { await files.openFile(new File([xml], 'survey.xml')); await setImmediate(); },
    async outputs() {
      files.exportLandXml();
      const menu = { xml: await downloads.at(-1).text(), status: statuses.at(-1) };
      const result = await assistant.run({});
      return { menu, assistant: { xml: await downloads.at(-1).text(), status: result.warning || '' } };
    },
    async reopenPair() {
      assert.equal(await files.saveProject(), true);
      const pair = downloads.slice(-2);
      assert.match(pair[0].name, /\.civilcraft$/);   // 0.13 DC.130: the project file is .civilcraft
      assert.match(pair[1].name, /\.ifc$/);
      const before = ctx.project;
      assert.equal(await native.openFiles(pair), true);
      assert.notEqual(ctx.project, before);
      assert.deepEqual(ctx.project.nativeWarnings, []);
      return JSON.parse(await pair[0].text());
    },
  };
}

test('ground declaration is source-only on Open, paired reopen, and both export paths', async () => {
  const h = harness();
  await h.open(fixture(ground));
  const provenance = h.ctx.project.state.landXmlSource;
  assert.equal(provenance.ground.coordinateSystem.desc, declared);
  assert.equal(provenance.ground.linearUnit, 'foot');
  // Projects saved before the elevationUnit declaration must still prove the same ground frame.
  assert.equal(provenance.ground.fingerprint, '5ca5d980d26a3b0e048727e54e39d7b5b14e7fb594d744c6887953bc6f9a2c47');
  const fresh = await h.outputs();
  const saved = await h.reopenPair();
  assert.deepEqual(saved.landXmlSource, provenance);
  assert.equal(saved.crs ?? null, null);
  assert.equal(h.ctx.project.state.crs, null);
  assert.deepEqual(h.ctx.project.state.landXmlSource, provenance);
  assert.deepEqual(h.ctx.project.state.surface.tin.pts[0], first);
  const reopened = await h.outputs();
  const existing = harness();
  await existing.open(fixture(grid));
  assert.equal(existing.ctx.project.state.crs.code, 2256);
  for (const { xml, status } of [fresh.menu, fresh.assistant, reopened.menu, reopened.assistant]) {
    const d = readLandXml(xml);
    assert.equal(d.coordinateSystem.ground, declared);
    assert.equal(d.coordinateSystem.epsgCode, 2256);
    assert.deepEqual(d.surfaces[0].pts[0], first);
    assert.doesNotMatch(status, warning);
    await existing.open(xml);
    assert.match(existing.dialogs.at(-1).options.block, /ground coordinates.+grid coordinates/i);
  }
});

test('an earlier ground open cannot replace a newer project', async () => {
  const approval = Promise.withResolvers(), asked = Promise.withResolvers();
  let firstRequest = true;
  const h = harness(new Project(), () => {
    if (!firstRequest) return true;
    firstRequest = false;
    asked.resolve();
    return approval.promise;
  });
  const pending = h.open(fixture(ground));
  await asked.promise;
  await h.open(fixture(null));
  const newer = h.ctx.project;
  newer.change('Edit newer project', (s) => { s.surface.desc = 'Keep this edit'; });
  approval.resolve(true);
  await pending;
  assert.equal(h.ctx.project, newer);
  assert.equal(newer.state.surface.desc, 'Keep this edit');
  assert.equal(newer.state.landXmlSource, undefined);
});

test('the first Undo after File Open keeps the original source declaration', async () => {
  const h = harness();
  await h.open(fixture(ground));
  const provenance = h.ctx.project.state.landXmlSource;
  h.ctx.project.change('Assign a grid CRS', (s) => { s.crs = grid; });
  h.ctx.project.undo();
  assert.equal(h.ctx.project.state.crs, null);
  assert.deepEqual(h.ctx.project.state.landXmlSource, provenance);
  for (const { xml, status } of Object.values(await h.outputs())) {
    assert.equal(readLandXml(xml).coordinateSystem.ground, declared);
    assert.doesNotMatch(status, warning);
  }
});

test('editing a surface description keeps the declared ground frame', async () => {
  const h = harness();
  await h.open(fixture(ground));
  h.ctx.project.change('Describe the survey surface', (s) => { s.surface.desc = 'Surveyed TIN'; });
  await h.reopenPair();
  for (const { xml, status } of Object.values(await h.outputs())) {
    const d = readLandXml(xml);
    assert.equal(d.surfaces[0].desc, 'Surveyed TIN');
    assert.equal(d.coordinateSystem.ground, declared);
    assert.doesNotMatch(status, warning);
  }
});

test('a ground file keeps its surface and coordinate system descriptions through Open, paired reopen and export', async () => {
  const xml = writeLandXml({ name: 'Synthetic survey', units: 'ft', foot: 'ft', crs: { ...ground, desc: 'Elevations NAVD88 (Geoid18)' },
    surfaces: [{ name: 'Synthetic TIN', desc: 'Topo from the 2024 drone flight', surface }] });
  const h = harness();
  await h.open(xml);
  assert.equal(h.ctx.project.state.surface.desc, 'Topo from the 2024 drone flight');
  assert.equal(h.ctx.project.state.landXmlSource.ground.coordinateSystem.note, 'Elevations NAVD88 (Geoid18)');
  const fresh = await h.outputs();
  await h.reopenPair();
  for (const { xml: out, status } of [...Object.values(fresh), ...Object.values(await h.outputs())]) {
    const d = readLandXml(out);
    assert.equal(d.surfaces[0].desc, 'Topo from the 2024 drone flight');
    assert.equal(d.coordinateSystem.desc, 'Elevations NAVD88 (Geoid18) ' + declared);
    assert.equal(d.coordinateSystem.ground, declared);
    assert.doesNotMatch(status, warning);
  }
});

async function expectUncertain(h) {
  for (const { xml, status } of Object.values(await h.outputs())) {
    assert.equal(readLandXml(xml).coordinateSystem, null);
    assert.match(status, warning);
  }
}

test('mixed geometry and changed native coordinates suppress the declaration with a warning', async () => {
  const h = harness();
  await h.open(fixture(ground));
  const saved = JSON.parse(JSON.stringify(h.ctx.project.toJSON()));
  saved.surface.tin.pts[0].x += 10;
  await expectUncertain(harness(Project.fromJSON(saved).project));

  const editedDeclaration = JSON.parse(JSON.stringify(h.ctx.project.toJSON()));
  editedDeclaration.landXmlSource.ground.coordinateSystem.desc = declared.replace('1.001', '1.002');
  await expectUncertain(harness(Project.fromJSON(editedDeclaration).project));

  h.ctx.project.addExtraSurfaces('Add another TIN', [{ name: 'Imported other TIN', pts: pts.map((p) => ({ ...p, x: p.x + 10 })), faces: tin.faces }]);
  await expectUncertain(h);
  await h.reopenPair();
  await expectUncertain(h);
});

test('assigning a grid CRS preserves the proved ground declaration and warns on a mixed export', async () => {
  const h = harness();
  await h.open(fixture(ground));
  h.ctx.project.change('Assign a grid CRS', (s) => { s.crs = grid; });
  await h.reopenPair();
  assert.equal(h.ctx.project.state.crs.code, 2256);
  for (const { xml, status } of Object.values(await h.outputs())) {
    const d = readLandXml(xml);
    assert.equal(d.coordinateSystem.ground, declared);
    assert.deepEqual(d.surfaces[0].pts[0], first);
    assert.match(status, labelWarning);
  }

  h.ctx.project.setPoints([{ x: first.x + 10, y: first.y, z: first.z, n: 'Grid control' }], 'grid.csv');
  await expectUncertain(h);
});

test('conversion invalidates the source fingerprint with or without a change in the control coordinates', async () => {
  for (const offset of [0, 10]) {
    const h = harness();
    await h.open(fixture(ground, false));
    h.ctx.project.editPoints('Convert coordinates', (points, s) => {
      const result = reprojectProject(s, points, (x, y) => [x + offset, y]);
      assert.equal(result.refused, null);
      assert.equal(result.moved, 1);
      s.crs = grid;
      return result.points;
    });
    assert.equal(h.ctx.project.state.landXmlSource.ground.fingerprint, null);
    await h.reopenPair();
    assert.equal(h.ctx.project.state.crs.code, 2256);
    assert.equal(h.ctx.project.points[0].x, first.x + offset);
    await expectUncertain(h);
  }
});

test('incomplete ground metadata or changed units stays source-only and warns on export', async () => {
  for (const scale of ['-1.001', '1e+308']) {
    const incomplete = harness();
    await incomplete.open(fixture(ground).replace('+ 1.001', '+ ' + scale));
    assert.equal(incomplete.ctx.project.state.landXmlSource.ground.coordinateSystem, null);
    await expectUncertain(incomplete);
  }

  const units = harness();
  await units.open(fixture(ground));
  units.ctx.project.change('Different foot definition', (s) => { s.foot = 'ftUS'; });
  await expectUncertain(units);
});

test('malformed, conflicting, and unresolved base identifiers are withheld on both export paths', async () => {
  for (const xml of [
    withWkt(fixture(ground), 'PROJCS[broken'),
    withWkt(fixture(ground), wkts[4326]),
    fixture(ground).replace('epsgCode="2256"', 'epsgCode="999999"'),
  ]) {
    const h = harness();
    await h.open(xml);
    await h.reopenPair();
    assert.equal(h.ctx.project.state.landXmlSource.ground.coordinateSystem, null);
    assert.equal(h.ctx.project.state.landXmlSource.ground.linearUnit, 'foot');
    assert.equal(h.ctx.project.state.crs, null);
    await expectUncertain(h);
  }
});

test('a validated WKT-only ground declaration survives both exporters', async () => {
  const h = harness();
  await h.open(withWkt(fixture(ground).replace(' epsgCode="2256"', ''), wkts[2256]));
  await h.reopenPair();
  assert.equal(h.ctx.project.state.crs, null);
  for (const { xml, status } of Object.values(await h.outputs())) {
    assert.equal(readLandXml(xml).coordinateSystem.ogcWktCode, wkts[2256]);
    assert.equal(readLandXml(xml).coordinateSystem.ground, declared);
    assert.doesNotMatch(status, warning);
  }
});

for (const [units, foot, linearUnit] of [['ft', 'ft', 'foot'], ['ft', 'ftUS', 'USSurveyFoot'], ['m', null, 'meter']]) {
  test('both exporters keep TIN elevation units for ' + linearUnit, async () => {
    const h = harness();
    await h.open(writeLandXml({ units, foot, surfaces: [{ name: 'Survey', surface }] }));
    await h.reopenPair();
    for (const { xml } of Object.values(await h.outputs())) {
      const doc = parseXml(xml);
      const unit = kid(kid(doc, 'Units'), units === 'm' ? 'Metric' : 'Imperial').attrs;
      const range = kid(kid(kid(doc, 'Surfaces'), 'Surface'), 'Definition').attrs;
      assert.equal(unit.linearUnit, linearUnit);
      assert.equal(unit.elevationUnit ?? 'meter', units === 'm' ? 'meter' : 'feet');   // LandXML 1.2 defaults both to meter
      assert.deepEqual([range.elevMin, range.elevMax], ['100', '102']);
      assert.deepEqual(readLandXml(xml).surfaces[0].pts, pts);
    }
  });
}

test('both exporters keep the rail gauge, pivot, cant, and design speed', async () => {
  const { project } = Project.fromJSON({
    format: 'civilcraft-project', version: 1, units: 'm',
    alignments: [{
      id: 'a1', name: 'Synthetic rail', start: 0, pvis: [],
      pis: [
        { x: 0, y: 0 }, { x: 300, y: 0, r: 400, ls1: 80, ls2: 80, tr: 'bloss', cant: 110 },
        { x: 300 + 300 * Math.cos(0.7), y: 300 * Math.sin(0.7) },
      ],
      rail: { on: true, gauge: 1520, pivot: 'centre' }, design: { speed: 100, unit: 'km/h' },
    }],
  });
  for (const { xml } of Object.values(await harness(project).outputs())) {
    const [alignment] = readLandXml(xml).alignments;
    assert.equal(alignment.cant.gauge, 1520);
    assert.equal(alignment.cant.pivot, 'centre');
    assert.equal(alignment.cant.speed, 100);
    assert.equal(alignment.pis.find((p) => p.r > 0).cant, 110);
  }
});

for (const [name, cs] of [['unlabeled', null], ['compatible grid', grid]]) {
  test(name + ' keeps the ordinary Open, paired reopen and export behavior', async () => {
    const h = harness();
    await h.open(fixture(cs).replace('<Surface name="Synthetic TIN"', '<Surface name="Synthetic TIN" desc="Topo from the 2024 drone flight"'));
    assert.equal(h.ctx.project.state.landXmlSource, undefined);
    await h.reopenPair();
    for (const { xml, status } of Object.values(await h.outputs())) {
      const d = readLandXml(xml);
      assert.equal(d.surfaces[0].desc, 'Topo from the 2024 drone flight');   // the first surface's own, not "Existing ground"
      assert.equal(d.coordinateSystem?.epsgCode ?? null, cs ? 2256 : null);
      assert.equal(d.coordinateSystem?.ground, undefined);
      assert.deepEqual(d.surfaces[0].pts[0], first);
      assert.doesNotMatch(status, warning);
    }
  });
}

function profileXml(withTin, name = 'Survey', north = 250000) {
  const samples = name === 'Synthetic TIN' ? '1000 100 1050 100.5' : '1000 98 1050 96';
  return fixture(null, withTin).replace('</LandXML>', `<Alignments name="Roads">
    <Alignment name="Spur" staStart="1000" length="50">
      <CoordGeom><Line length="50"><Start>${north} 1010000</Start><End>${north} 1010050</End></Line></CoordGeom>
      <StaEquation staInternal="1020" staBack="1020" staAhead="1040" staIncrement="increasing"/>
      <Profile name="Spur">
        <ProfSurf name="${name}"><PntList2D>${samples}</PntList2D></ProfSurf>
        <ProfAlign name="Design"><PVI>1000 101</PVI><PVI>1050 102</PVI></ProfAlign>
      </Profile>
    </Alignment></Alignments></LandXML>`);
}

for (const [label, xml, sampled] of [
  ['no terrain', profileXml(false), false],
  ['outside terrain', profileXml(true, 'Survey', 250200), false],
  ['different terrain', profileXml(true), true],
  ['matching terrain', profileXml(true, 'Synthetic TIN'), true],
]) {
  test('ProfSurf Open report and paired export with ' + label, async () => {
    const h = harness();
    await h.open(xml);
    const [source] = readLandXml(xml).alignments;
    const [ground] = source.surfProfiles;
    const notes = h.ctx.lastReport.filter((s) => s.includes('"Spur"') && s.includes('"' + ground.name + '"'));
    assert.equal(notes.length, 1);
    assert.match(notes[0], /not retained/i);
    assert.match(notes[0], sampled ? /sampled from the project surface/i : /no ground profile was available/i);
    assert.match(notes[0], /when the file opened/i);
    assert.equal(h.ctx.openWarning, 'The supplied ground profile was not retained.');
    await h.reopenPair();
    assert.equal(h.ctx.openWarning, '');
    const [a] = h.ctx.project.state.alignments;
    assert.equal(h.ctx.project.alignment(a).display(1050), 1070);
    for (const { xml: output } of Object.values(await h.outputs())) {
      const [road] = readLandXml(output).alignments;
      assert.equal(road.name, 'Spur');
      assert.deepEqual(road.profiles, source.profiles);
      assert.deepEqual(road.surfProfiles.map((x) => [x.name, x.pts.at(-1).z]), sampled ? [['Synthetic TIN', 100.5]] : []);
    }
  });
}

test('ProfSurf Open warning survives a subsequent GIS status', async () => {
  const h = harness();
  h.ctx.gisReg.landxmlCrs = (cs) => h.ctx.say('Unrecognized coordinate system: ' + cs.name);
  await h.open(profileXml(true).replace('<Project ', '<CoordinateSystem name="Site Grid"/><Project '));
  assert.equal(h.statuses.at(-1), 'Unrecognized coordinate system: Site Grid');
  assert.equal(h.ctx.openWarning, 'The supplied ground profile was not retained.');
});

test('ProfSurf import dialog accounts for the choice of project ground and Open as new uses the file alone', async () => {
  const h = harness();
  await h.open(fixture(null));
  assert.doesNotMatch(h.ctx.lastReport.join(' '), /ground profile/i);
  assert.doesNotMatch(h.statuses.at(-1), /ground profile/i);
  assert.equal(h.ctx.openWarning, '');
  const xml = profileXml(false).replace(/<Alignment [\s\S]*?<\/Alignment>/, (spur) =>
    spur + spur.replaceAll('Spur', 'Loop').replace('name="Survey"', 'name="Bore"'));
  await h.open(xml);
  const { options } = h.dialogs[0];
  // The dialog only shows the first 12 notes. Keep all affected alignments in one.
  assert(options.notes.some((s) => /"Spur".*"Survey".*"Loop".*"Bore".*selected ground surface/i.test(s)));
  await options.asNew();
  assert.match(h.ctx.lastReport.join(' '), /"Spur".*"Survey".*no ground profile was available when the file opened/i);
});

test('ProfSurf report still describes Open after importing ground into that project', async () => {
  const { applyIfcImport } = await mod('ifc-civil-read.js');
  const h = harness();
  await h.open(profileXml(false));
  const project = h.ctx.project;
  assert.equal(project.egProfile(project.state.alignments[0]).length, 0);
  await h.open(fixture(null));
  applyIfcImport(project, h.dialogs[0].data, { eg: 0, refs: false, from: null });
  assert.equal(project.egProfile(project.state.alignments[0]).at(-1).z, 100.5);
  assert.match(h.ctx.lastReport.join(' '), /"Survey".*no ground profile was available when the file opened/i);
});

test('ProfSurf keeps distinct long names and counts repeated runs once in both notices', async () => {
  const prefix = 'A'.repeat(120);
  const xml = profileXml(false, prefix + ' East').replace(/<ProfSurf [\s\S]*?<\/ProfSurf>/,
    (run) => run + run + run.replace(' East', ' West'));
  const h = harness();
  await h.open(xml);
  const note = h.ctx.lastReport.find((s) => s.includes('not retained'));
  assert.match(note, /ground profiles .* East.* West.*were not retained/);
  assert.equal(note.match(/ East/g).length, 1);
  assert.equal(h.ctx.openWarning, 'The supplied ground profiles were not retained.');
  await h.open(xml);
  assert.match(h.dialogs[0].options.notes.join(' '), /"Spur".* East.* West/);
});

test('ProfSurf keys are valid and the English fallback uses the actual profile count', async () => {
  const i18n = await mod('i18n.js');
  const keys = ['cv.lx.profsurf.none', 'cv.lx.profsurf.sampled', 'cv.lx.profsurf.status', 'lx.in.profsurf.item', 'lx.in.profsurf'];
  for (const key of keys) assert(i18n.isKey(key) && i18n.has(key), key);
  const { strings } = i18n.catalog();
  for (const key of keys.slice(0, 3)) {
    assert.match(i18n.choosePlural(strings[key], 1, 'ja'), /ground profile .*was not retained/);
    assert.match(i18n.choosePlural(strings[key], 21, 'ru'), /ground profiles .*were not retained/);
  }
});
