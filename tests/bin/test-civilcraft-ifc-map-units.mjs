#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'public_html/assets/apps/civilcraft/dev');
const load = (name) => import(pathToFileURL(path.join(app, name)).href);
const { imports } = JSON.parse(fs.readFileSync(path.join(app, 'manifest.json'), 'utf8'));
registerHooks({
  resolve(specifier, context, next) {
    const target = imports[specifier];
    return target ? { url: pathToFileURL(path.join(root, 'public_html', target)).href, shortCircuit: true } : next(specifier, context);
  },
});
(await load('i18n.js')).init({ strings: JSON.parse(fs.readFileSync(path.join(app, 'lang/en.json'), 'utf8')) });
const { Project } = await load('project.js');
const { createNative } = await load('ifc-native-ui.js');
const { installIfc } = await load('ifc-civil-ui.js');
const { FOOT_M } = await load('units.js');
const python = path.join(root, 'tools/detailcraft-test/venv/bin/python');

function fixture(mm, hasMapUnit) {
  const model = (m) => (m * (mm ? 1000 : 1)).toFixed(1);
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('Synthetic terrain and alignment'),'2;1');",
    "FILE_NAME('map-units.ifc','2026-11-30T00:00:00',(''),(''),'Synthetic','CivilCraft test','');",
    "FILE_SCHEMA(('IFC4X3_ADD2'));",
    'ENDSEC;',
    'DATA;',
    '#1=IFCCARTESIANPOINT((0.,0.,0.));',
    '#2=IFCAXIS2PLACEMENT3D(#1,$,$);',
    "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);",
    '#4=IFCSIUNIT(*,.LENGTHUNIT.,' + (mm ? '.MILLI.' : '$') + ',.METRE.);',
    '#5=IFCUNITASSIGNMENT((#4));',
    "#6=IFCPROJECT('0000000000000000000001',$,'Synthetic project',$,$,$,$,(#3),#5);",
    '#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    "#8=IFCPROJECTEDCRS('EPSG:5555',$,$,$,$,$," + (hasMapUnit ? '#7' : '$') + ');',
    '#9=IFCMAPCONVERSION(#3,#8,500000.125,5038500.25,31.375,1.,0.,' + (mm ? '0.001' : '1.') + ');',
    '#10=IFCCARTESIANPOINTLIST3D(((' + [2.5, 3.5, 4.5].map(model) + '),(' + [12.5, 3.5, 4.5].map(model)
      + '),(' + [2.5, 8.5, 5.5].map(model) + ')),$);',
    '#11=IFCTRIANGULATEDIRREGULARNETWORK(#10,$,.F.,((1,2,3)),$,(0));',
    "#12=IFCSHAPEREPRESENTATION(#3,'Body','Tessellation',(#11));",
    '#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));',
    '#14=IFCLOCALPLACEMENT($,#2);',
    "#15=IFCGEOGRAPHICELEMENT('0000000000000000000002',$,'Existing ground',$,$,#14,#13,$,.TERRAIN.);",
    "#16=IFCSITE('0000000000000000000003',$,'Synthetic site',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);",
    "#17=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#6,(#16,#19));",
    "#18=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000005',$,$,$,(#15),#16);",
    "#19=IFCALIGNMENT('0000000000000000000006',$,'Synthetic alignment',$,$,$,$,.NOTDEFINED.);",
    "#20=IFCALIGNMENTHORIZONTAL('0000000000000000000007',$,$,$,$,$,$);",
    "#21=IFCALIGNMENTVERTICAL('0000000000000000000008',$,$,$,$,$,$);",
    "#22=IFCRELNESTS('0000000000000000000009',$,$,$,#19,(#20,#21));",
    '#23=IFCCARTESIANPOINT((' + [2.5, 3.5].map(model) + '));',
    '#24=IFCALIGNMENTHORIZONTALSEGMENT($,$,#23,0.,0.,0.,' + model(10) + ',$,.LINE.);',
    "#25=IFCALIGNMENTSEGMENT('0000000000000000000010',$,$,$,$,$,$,#24);",
    '#26=IFCALIGNMENTVERTICALSEGMENT($,$,0.,' + model(10) + ',' + model(4.5) + ',0.,0.,$,.CONSTANTGRADIENT.);',
    "#27=IFCALIGNMENTSEGMENT('0000000000000000000011',$,$,$,$,$,$,#26);",
    "#28=IFCRELNESTS('0000000000000000000012',$,$,$,#20,(#25));",
    "#29=IFCRELNESTS('0000000000000000000013',$,$,$,#21,(#27));",
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

// The production Open router sends foreign IFC to this import dialog. Supply only its DOM and host callbacks.
function dialog() {
  const controls = new Map(), listeners = new Map();
  return {
    open: false,
    addEventListener: (name, callback) => listeners.set(name, callback),
    querySelector(selector) {
      if (!controls.has(selector)) controls.set(selector, { replaceChildren(...children) { this.children = children; }, focus() {} });
      return controls.get(selector);
    },
    showModal() { this.open = true; },
    close() { this.open = false; },
    accept() { listeners.get('click')({ target: { closest: (selector) => selector === '[data-ifc-in-ok]' } }); },
  };
}

async function open(source, fresh, offers = []) {
  let project = new Project(), status;
  project.state.units = 'm';
  if (!fresh) project.setPoints([{ n: '1', x: 0, y: 0, z: 0 }], 'Synthetic existing project');
  const inDialog = dialog(), outDialog = dialog(), noop = () => {};
  const say = (text) => { status = text; };
  const picker = installIfc({
    root: { querySelector: (selector) => selector === '[data-ifc-in]' ? inDialog : outDialog },
    project: () => project, setProject: (p) => { project = p; }, confirmDiscard: async () => true,
    busy: noop, say, refresh: noop, fitAll: noop, refocus: noop, crsOffer: (cs, file, p) => offers.push({ cs, file, current: p === project }),
  });
  const native = createNative({ busy: noop, importIfc: picker.importFile });
  globalThis.document = { createElement: () => ({}) };
  try {
    assert.equal(await native.openFiles([new File([source], 'map-units.ifc')]), true);
    assert(inDialog.open, status);
    inDialog.accept();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(project.state.surface.tin?.from, 'ifc', status);
    return project;
  } finally {
    delete globalThis.document;
  }
}

function oracle(source) {
  const code = [
    'import json, sys, ifcopenshell',
    'from ifcopenshell.util.geolocation import auto_xyz2enh',
    'file = ifcopenshell.file.from_string(sys.stdin.read())',
    'print(json.dumps([auto_xyz2enh(file, *p) for p in file.by_type("IfcCartesianPointList3D")[0].CoordList]))',
  ].join('\n');
  return JSON.parse(execFileSync(python, ['-I', '-c', code], { input: source, encoding: 'utf8' }));
}

const expected = [[500002.625, 5038503.75, 35.875], [500012.625, 5038503.75, 35.875], [500002.625, 5038508.75, 36.875]];
const near = (actual, value, label) => assert(Math.abs(actual - value) < 1e-8, label + ' expected ' + value + ' m, got ' + actual + ' m');

for (const [name, mm, hasMapUnit, fresh] of [
  ['millimetre model, metre map, existing metre project', true, true, false],
  ['millimetre model, metre map, fresh project', true, true, true],
  ['metre model and map, existing metre project', false, true, false],
  ['metre model with no explicit map unit', false, false, false],
]) {
  test(name, async (t) => {
    const source = fixture(mm, hasMapUnit);
    const map = fs.existsSync(python) ? oracle(source) : expected;
    if (!fs.existsSync(python)) t.diagnostic('IfcOpenShell unavailable; comparing against the known synthetic map coordinates');
    map.forEach((point, i) => point.forEach((coord, axis) => near(coord, expected[i][axis], 'oracle vertex ' + i)));
    const project = await open(source, fresh);
    if (!fresh) assert.equal(project.state.units, 'm');
    const metres = project.state.units === 'm' ? 1 : FOOT_M[project.state.foot];
    const points = project.state.surface.tin.pts.map(({ x, y, z }) => [x * metres, y * metres, z * metres]);
    assert.equal(points.length, map.length);
    const byEasting = (a, b) => a[0] - b[0] || a[1] - b[1];
    const tin = points.sort(byEasting), grid = map.toSorted(byEasting);
    near(tin[2][0] - tin[0][0], grid[2][0] - grid[0][0], 'TIN easting spacing at ' + tin[0].join(', '));
    for (const [axis, label] of ['easting', 'northing', 'height'].entries()) {
      near(tin[0][axis], grid[0][axis], 'TIN first ' + label);
      near(tin[1][axis], grid[1][axis], 'TIN second ' + label);
      near(tin[2][axis], grid[2][axis], 'TIN third ' + label);
    }
    const [alignment] = project.state.alignments;
    const [first, last] = alignment.pis;
    const [start, end] = alignment.pvis;
    near(first.x * metres, grid[0][0], 'alignment first easting');
    near(first.y * metres, grid[0][1], 'alignment first northing');
    near((last.x - first.x) * metres, 10, 'alignment length');
    near(start.z * metres, grid[0][2], 'profile start height');
    near((end.sta - start.sta) * metres, 10, 'profile station spacing');
  });
}

test('the file\'s coordinate system is offered for the project, as LandXML open does', async () => {
  const offers = [];
  await open(fixture(false, true), true, offers);
  assert.equal(offers.length, 1, 'one offer');
  assert.equal(offers[0].cs.epsgCode, 5555);
  assert.equal(offers[0].cs.name, 'EPSG:5555');
  assert.equal(offers[0].file, 'map-units.ifc');
  assert(offers[0].current, 'offered for the imported project');
});

// CivilCraft's own IFC in a ground system: back in the ground coordinates it was written in, the ground system offered with the
// file's system; into a project in grid coordinates it is refused (as LandXML is) and offered as a new project
const { civilIfcModel } = await load('ifc-civil-model.js');
const { writeCivilIfc } = await load('ifc-civil.js');
const UTM = { code: 32612, name: 'WGS 84 / UTM zone 12N', proj4: '+proj=utm +zone=12 +datum=WGS84 +units=m +no_defs', unit: 'm', local: null };
function groundIfc(schema) {
  const q = new Project();
  q.state.units = 'm';
  q.state.crs = { ...UTM, local: { scale: 1.00012, rotation: 0, from: [0, 0], to: [0, 0] } };   // a ground system, base 0,0
  const pts = [];
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) pts.push({ n: String(pts.length + 1), x: 600000 + i * 50, y: 5000000 + j * 50, z: 900 + i, d: 'G' });
  q.setPoints(pts, 'g.csv');
  q.state.alignments.push({ id: 'a1', name: 'Haul road', start: 0, pis: [{ x: 600020, y: 5000020, r: 0 }, { x: 600180, y: 5000180, r: 0 }], pvis: [{ sta: 0, z: 901, L: 0 }, { sta: 200, z: 903, L: 0 }] });
  return writeCivilIfc(civilIfcModel(q), { schema, seed: 'ground' }).text;
}
for (const schema of ['IFC4', 'IFC4X3_ADD2']) {
  test(schema + ': a CivilCraft file in a ground system opens in its ground coordinates and offers that system', async () => {
    const offers = [], project = await open(groundIfc(schema), true, offers);
    const [a] = project.state.alignments, p0 = project.state.surface.tin.pts.find((p) => p.z === 900);
    near(a.pis[0].x, 600020, 'alignment start easting (ground)');
    near(a.pis[0].y, 5000020, 'alignment start northing (ground)');
    near(p0.x, 600000, 'ground surface easting (ground), with the alignment');
    near(a.pvis[1].sta, 200, 'profile station (ground)');
    assert.equal(offers[0]?.cs.epsgCode, 32612);
    assert.deepEqual(offers[0].cs.local, { scale: 1.00012, rotation: 0, from: [0, 0], to: [0, 0] });
    assert.equal(project.tinVolumeSources.get(project.state.surface.tin)?.mapped, false, 'its surfaces are not grid-mapped (TIN comparisons under the ground system)');
  });
  test(schema + ': into a project in grid coordinates it is refused, Open as a new project offered', async () => {
    const project = new Project(), inDialog = dialog(), noop = () => {};
    project.state.units = 'm';
    project.state.crs = UTM;
    project.setPoints([{ n: '1', x: 0, y: 0, z: 0 }], 'Synthetic existing project');
    const picker = installIfc({ root: { querySelector: (s) => (s === '[data-ifc-in]' ? inDialog : dialog()) }, project: () => project, setProject: noop, confirmDiscard: async () => true, busy: noop, say: noop, refresh: noop, fitAll: noop, refocus: noop });
    globalThis.document = { createElement: () => ({}) };
    try { await picker.importFile(new File([groundIfc(schema)], 'ground.ifc')); } finally { delete globalThis.document; }
    assert(inDialog.open && inDialog.querySelector('[data-ifc-in-ok]').disabled === true, 'Import is off');
    assert.equal(inDialog.querySelector('[data-ifc-in-new]').hidden, false, 'Open as a new project shows');
  });
}

test('the IFC preview ignores a matching ground name when the surface has no usable faces', async () => {
  const project = new Project();
  project.state.units = 'm';
  project.state.surface.name = 'Ground Bench';
  const live = project.state.surface.tin = {
    pts: [{ x: 2000, y: 9000, z: 32 }, { x: 2010, y: 9000, z: 32 }, { x: 2000, y: 9010, z: 32 }],
    faces: [[0, 1, 2]],
  };
  const model = civilIfcModel(project), [ground] = model.surfaces;
  // The first two vertices weld together on import.
  // pts and faces, not the ground's mesh (the writer prefers a mesh)
  const thin = { key: ground.key, id: 'thin', name: 'Ground\tBench',
    pts: [{ x: 2000, y: 9000, z: 34 }, { x: 2000.0000002, y: 9000, z: 34 }, { x: 2000, y: 9010, z: 34 }], faces: [[0, 1, 2]] };
  const source = writeCivilIfc({ ...model, surfaces: [thin, ground] }, { schema: 'IFC4X3_ADD2' }).text;
  const { readCivilIfc } = await load('ifc-civil-read.js');
  const parsed = readCivilIfc(new TextEncoder().encode(source), { units: 'm' });
  assert.deepEqual(parsed.surfaces.map((s) => [s.name, s.faces.length]), [['Ground\tBench', 0], ['Ground Bench', 1]]);
  const inDialog = dialog(), noop = () => {};
  let status;
  const picker = installIfc({
    root: { querySelector: (s) => s === '[data-ifc-in]' ? inDialog : dialog() },
    project: () => project, setProject: noop, confirmDiscard: async () => true,
    busy: noop, say: (text) => { status = text; }, refresh: noop, fitAll: noop, refocus: noop,
  });
  globalThis.document = { createElement: () => ({}) };
  try {
    await picker.importFile(new File([source], 'ground.ifc'));
    assert(inDialog.open);
    const notes = inDialog.querySelector('[data-ifc-in-notes]').children.map((item) => item.textContent);
    inDialog.accept();
    assert.equal(project.state.surface.tin, live);
    assert.match(status, /Unchanged: "Ground Bench"/);
    assert(!notes.some((note) => note.includes("differs from the project's existing ground")), notes.join('\n'));
  } finally { delete globalThis.document; }
});
