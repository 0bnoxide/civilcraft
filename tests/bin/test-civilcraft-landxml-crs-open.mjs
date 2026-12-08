#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Exercise the LandXML Open binding and project save/reopen without a browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public_html');
const app = path.join(root, 'assets/apps/civilcraft/dev');
const { imports } = JSON.parse(fs.readFileSync(path.join(app, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (name) => import(pathToFileURL(path.join(app, name)).href);
const I18N = await mod('i18n.js');
I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(app, 'lang/en.json'), 'utf8')) });
const { mountFiles } = await mod('files-ui.js');
const { Project } = await mod('project.js');
const coordinates = [['101', 656167.979125, 164041.994875, 3290.125], ['102', 656217.979875, 164025.995125, 3292.875]];
const values = (p) => p.points.map(({ n, x, y, z }) => [n, x, y, z]);
const landXml = (declaration) => `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="2026-11-21" time="10:20:30">
  <Units><Imperial linearUnit="foot" areaUnit="squareFoot" volumeUnit="cubicFoot" temperatureUnit="fahrenheit" pressureUnit="inHG"/></Units>
  ${declaration}<Project name="Synthetic survey"/><CgPoints>
  ${coordinates.map(([id, e, n, z]) => `<CgPoint name="${id}">${n} ${e} ${z}</CgPoint>`).join('')}
  </CgPoints></LandXML>`;

for (const [kind, declaration] of [
  ['absent', ''],
  ['unreadable', '<CoordinateSystem epsgCode="not-a-code"/>'],
  ['declared', '<CoordinateSystem epsgCode="2256"/>'],
]) {
  const shown = [];
  const offered = [];
  let loads = 0;
  const ctx = {
    project: new Project(), view: { fit() {}, invalidateScene() {} }, say: (message) => shown.push(message),
    confirmDiscard: async () => true, refresh() {}, rebind() {}, eg: () => ({}),
    gisLoad: async () => { loads++; },
    gisReg: { extents: [], landxmlCrs: (system) => offered.push(system.epsgCode) },
  };
  await mountFiles(ctx).openText(landXml(declaration), 'fixture.landxml');
  await new Promise(setImmediate); // allow the normal, lazy CRS offer to run
  assert.deepEqual(values(ctx.project), coordinates, kind);
  const back = Project.fromJSON(JSON.parse(JSON.stringify(ctx.project.toJSON()))).project;
  assert.deepEqual(values(back), coordinates, kind + ' after reopen');
  assert.equal(back.state.crs, null);
  assert.equal(back.state.units, 'ft');
  assert.equal(back.state.foot, 'ft');   // fork Slice 2: the file's international foot is kept
  const note = I18N.t('cv.lx.crs.missing');
  if (kind === 'declared') {
    assert.equal(loads, 1);
    assert.deepEqual(offered, [2256]);
    assert.ok(!ctx.lastReport?.includes(note), 'parsed declaration follows the normal offer, not the missing-CRS path');
    assert.ok(!shown.at(-1).includes(note));
  } else {
    assert.equal(loads, 0);
    assert.match(ctx.lastReport?.join(' ') || '', /no usable horizontal coordinate system.+GIS › Coordinates/i, kind + ' import report names the next step');
    assert.ok(shown.at(-1).includes(note), kind + ' status shows same actionable note');
  }
  console.log('PASS', kind, 'declaration: report, status, unchanged ENZ and unit after reopen');
}

const { writeLandXml } = await mod('landxml.js');
const { byCode, crsFromEntry, crsFromPrj, setCatalog } = await mod('crs.js');
const wkts = JSON.parse(fs.readFileSync(path.join(app, 'crs-wkt.json'), 'utf8'));
const claimed2256 = (wkt) => wkt.slice(0, -1) + ',AUTHORITY["EPSG","2256"]]';
assert.equal(crsFromPrj(claimed2256(wkts[2256])).crs.code, null, 'standalone WKT works before loading the catalog');
console.log('PASS standalone WKT before loading the catalog');
setCatalog(JSON.parse(fs.readFileSync(path.join(app, 'crs-db.json'), 'utf8')));
const { surfaceFromFaces } = await mod('tin.js');
const { install } = await mod('gis-vector-ui.js');
const grid = crsFromEntry(byCode(2256)), webMercator = crsFromEntry(byCode(3857)), california = crsFromEntry(byCode(2227));
const local = { scale: 1.001, rotation: 0, from: [1000000, 250000], to: [1000000, 250000] };
const ground = { ...grid, local };
const points = coordinates.map(([n, x, y, z]) => ({ n, x, y, z }));
const pts = [...points, { x: 656220, y: 164080, z: 3290 }];
const surfaces = [{ name: 'Synthetic TIN', surface: surfaceFromFaces({ pts, faces: [[0, 1, 2]] }).surface }];
const xmlFor = (crs, withPoints = true) => writeLandXml({ name: 'Synthetic survey', units: crs?.unit === 'm' ? 'm' : 'ft', foot: 'ft', points: withPoints ? points : [], surfaces, crs });
const groundNote = I18N.t('cv.lx.crs.ground');
const fileName = 'synthetic.landxml';
const withWkt = (xml, wkt) => xml.replace('<CoordinateSystem ', '<CoordinateSystem ogcWktCode="' + wkt.replaceAll('"', '&quot;') + '" ');
const spacedAuthority = wkts[2227].slice(0, -1) + ',AUTHORITY [ "EPSG" , "2256" ]]';
const claimed3857 = (wkt) => wkt.slice(0, -1) + ',AUTHORITY["EPSG","3857"]]';
const shiftedWebMercator = wkts[3857].replace('"False_Easting",0.0', '"False_Easting",200.0');
const malformedWkt = 'PROJCS[broken,AUTHORITY["EPSG","2256"]]';
const conflictingGrid = (xml) => xml.replace('<CoordinateSystem ', '<CoordinateSystem epsgCode="2227"/><CoordinateSystem ');
const vendorHeader = (xml) => xml.replace('<CoordinateSystem ', '<v:CoordinateSystem xmlns:v="urn:vendor" epsgCode="2227"/><CoordinateSystem ');
const vendorDesc = (xml) => xml.replace(/(<CoordinateSystem[^>]+)\/>/, '$1 xmlns:v="urn:vendor" v:desc="Vendor reference"/>');
const repeatedDesc = (xml) => xml.replace(/(<CoordinateSystem[^>]+)\/>/, '$1 desc="Vendor reference"/>');
const doubleHeader = (xml) => xml.replace('<CoordinateSystem ', '<CoordinateSystem epsgCode="2256"/><CoordinateSystem ');
const malformedEpsg = (xml) => xml.replace('epsgCode="2256"', 'epsgCode="unreadable"');
const spacedGround = (xml) => xml.replace('Coordinates are ground', 'Coordinates are  ground');

function openHarness(project = new Project(), waitForDialog = async () => {}) {
  const offers = [], shown = [], imports = [];
  const gisReg = { scene: [], extents: [], hasWork: [], onProject: [], openers: [], commands: new Map(), crsChange: [] };
  const ctx = {
    project, view: { fit() {}, invalidateScene() {} }, say: (message) => shown.push(message),
    busy() {}, confirmDiscard: async () => true, refresh() {}, rebind() {}, eg: () => ({}),
    gisLoad: async () => install(host), gisReg,
    ifcUi: async () => {
      await waitForDialog();
      return { showImport: (data, name, options) => imports.push(options) };
    },
  };
  const host = {
    reg: gisReg, ui: {}, root: { querySelector: () => null }, say: ctx.say,
    get project() { return ctx.project; },
    ask(offer) { offers.push(offer); return 'cancel'; },
  };
  const { openFile } = mountFiles(ctx);
  const open = async (xml) => {
    await openFile(new File([xml], fileName));
    await new Promise(setImmediate);
  };
  return { ctx, open, offers, shown, imports };
}

for (const [kind, xml] of [
  ['writer ground', xmlFor(ground)],
  ['explicit ground in a second header', doubleHeader(xmlFor(ground))],
  ['explicit ground with extra whitespace', spacedGround(xmlFor(ground))],
  ['unqualified ground description beside a qualified attribute', vendorDesc(xmlFor(ground))],
  ['writer local after a long description', xmlFor({ ...ground, local: { ...local, rotation: 0.25 }, desc: 'a'.repeat(500) })],
  ['ground with no base identifier', xmlFor(ground).replace(/<CoordinateSystem[^>]+>/, '<CoordinateSystem desc="Coordinates are local. Details unavailable."/>')],
]) {
  const { ctx, open, offers, shown } = openHarness();
  await open(xml);
  assert.deepEqual(offers, [], kind + ' cannot offer the base grid');
  assert.equal(ctx.project.state.crs, null);
  assert.deepEqual(values(ctx.project), coordinates, kind + ' keeps the input ENZ');
  assert.ok(ctx.lastReport?.includes(groundNote));
  assert.ok(shown.at(-1).includes(groundNote));
  console.log('PASS', kind, 'fresh File Open with ground warning');
}

for (const [kind, xml, note] of [
  ['EPSG conflicting with WKT', withWkt(xmlFor(grid), wkts[4326]), /identifiers are incomplete or disagree/],
  ['WKT grid contradicts its own authority', withWkt(xmlFor(grid), claimed2256(wkts[2227])), /identifiers are incomplete or disagree/],
  ['WKT grid contradicts its authority with extra whitespace', withWkt(xmlFor(california), spacedAuthority), /identifiers are incomplete or disagree/],
  ['UTM WKT claiming Web Mercator', withWkt(xmlFor(webMercator), claimed3857(wkts[32614])), /identifiers are incomplete or disagree/],
  ['shifted WKT claiming Web Mercator', withWkt(xmlFor(webMercator), claimed3857(shiftedWebMercator)), /identifiers are incomplete or disagree/],
  ['unparseable WKT claiming a known EPSG', withWkt(xmlFor(grid), malformedWkt), /identifiers are incomplete or disagree/],
  ['conflicting grid headers', conflictingGrid(xmlFor(grid)), /no usable horizontal coordinate system/],
  ['ambiguous repeated description', repeatedDesc(xmlFor(ground)), /no usable horizontal coordinate system/],
  ['malformed EPSG with a catalog name', malformedEpsg(xmlFor(grid)), /no usable horizontal coordinate system/],
  ['unknown EPSG with a catalog name', xmlFor({ ...grid, code: 999999 }), /EPSG:999999/],
]) {
  const { ctx, open, offers, shown } = openHarness();
  await open(xml);
  assert.deepEqual(offers, [], kind);
  assert.equal(ctx.project.state.crs, null);
  assert.deepEqual(values(ctx.project), coordinates);
  assert.match(shown.at(-1), note);
  console.log('PASS', kind, 'fresh File Open without a grid offer');
}

const localMismatch = I18N.t('lx.in.crs.local', { file: fileName });
const localPrecision = I18N.t('lx.in.crs.local.declared');
const farLocal = { ...local, scale: 1, from: [1e11, 0], to: [1e11, 0] };
const unverified = (crs) => I18N.t('lx.in.crs.unverified', { file: fileName, crs });
for (const [kind, target, source, expectedBlock, expectedNote, editXml = (xml) => xml, targetFoot = 'ft'] of [
  ['known grid to grid', grid, grid, ''],
  ['known grid to unspecified project', null, grid, '', I18N.t('lx.in.crs.project')],
  ['consistent explicit EPSG and WKT', grid, grid, '', null, (xml) => withWkt(xml, claimed2256(wkts[2256]))],
  ['compatible spherical WKT', webMercator, webMercator, '', null, (xml) => withWkt(xml, wkts[3857])],
  ['compatible spherical WKT with explicit authority', webMercator, webMercator, '', null, (xml) => withWkt(xml, claimed3857(wkts[3857]))],
  ['UTM WKT claiming Web Mercator', webMercator, webMercator, unverified('EPSG:3857'), null, (xml) => withWkt(xml, claimed3857(wkts[32614]))],
  ['shifted WKT claiming Web Mercator', webMercator, webMercator, unverified('EPSG:3857'), null, (xml) => withWkt(xml, claimed3857(shiftedWebMercator))],
  ['known grid with a foreign header', grid, grid, '', null, vendorHeader],
  ['conflicting grid headers', grid, grid, unverified('EPSG:2227'), null, conflictingGrid],
  ['WKT grid contradicts its authority', grid, grid, unverified('EPSG:2256'), null, (xml) => withWkt(xml, claimed2256(wkts[2227]))],
  ['WKT grid contradicts its spaced authority', california, california, unverified('EPSG:2227'), null, (xml) => withWkt(xml, spacedAuthority)],
  ['unparseable WKT claiming a known EPSG', grid, grid, unverified('EPSG:2256'), null, (xml) => withWkt(xml, malformedWkt)],
  ['ground description alongside foreign attribute', grid, ground, I18N.t('lx.in.crs.ground', { file: fileName, crs: grid.name }), null, vendorDesc],
  ['ambiguous repeated description', grid, ground, unverified('EPSG:2256'), null, repeatedDesc],
  ['same declared local frame', ground, ground, '', localPrecision],
  ['different scales round to the same LandXML declaration', { ...grid, local: farLocal }, { ...grid, local: { ...farLocal, scale: 1.000000000049 } }, '', localPrecision],
  ['different base projection with the same EPSG and local parameters', { ...ground, proj4: ground.proj4.replace('599999.9999976', '600002') }, ground, localMismatch],
  ['matching local parameters with inferred units', ground, ground, localMismatch, null, (xml) => xml.replace(/<Units>[\s\S]*?<\/Units>/, ''), 'ftUS'],
  ['explicit ground in a second header', grid, ground, unverified('EPSG:2256'), null, doubleHeader],
  ['invalid EPSG with a catalog name', grid, grid, unverified(grid.name), null, malformedEpsg],
  ['contradictory WKT on matching ground declaration', ground, ground, unverified('EPSG:2256'), null, (xml) => withWkt(xml, wkts[4326])],
  ['contradictory WKT with no target frame', null, grid, unverified('EPSG:2256'), null, (xml) => withWkt(xml, wkts[4326])],
  ['ground to grid with the same EPSG', grid, ground, I18N.t('lx.in.crs.ground', { file: fileName, crs: grid.name })],
  ['grid to ground with the same EPSG', ground, grid, I18N.t('lx.in.crs.grid', { file: fileName, crs: grid.name })],
  ['ground with no established target frame', null, ground, localMismatch],
  ['different local scale', ground, { ...ground, local: { ...local, scale: 1.002 } }, localMismatch],
  ['different local rotation', ground, { ...ground, local: { ...local, rotation: 0.25 } }, localMismatch],
  ['different local origin', ground, { ...ground, local: { ...local, from: [1000001, 250000] } }, localMismatch],
  ['different grid origin', ground, { ...ground, local: { ...local, to: [1000001, 250000] } }, localMismatch],
  ['unresolved EPSG with a matching name', grid, { ...grid, code: 999999 }, I18N.t('lx.in.crs.other', { file: fileName, crs: 'EPSG:999999', project: grid.name })],
  ['matching unresolved name', { ...grid, code: null, name: 'Site grid A' }, { name: ' site  GRID A ' }, '', unverified(' site  GRID A ')],
  ['different unresolved name', { ...grid, code: null, name: 'Site grid A' }, { name: 'Site grid B' }, unverified('Site grid B')],
]) {
  const project = new Project();
  project.state.crs = target;
  project.state.units = target?.unit === 'm' ? 'm' : 'ft';
  project.state.foot = targetFoot;
  project.setPoints(points.slice(0, 1), 'existing-control');
  const { ctx, open, imports } = openHarness(project);
  await open(editXml(xmlFor(source, false)));
  assert.equal(imports.length, 1, kind);
  assert.equal(imports[0].block, expectedBlock, kind);
  assert.deepEqual(imports[0].notes, expectedNote ? [expectedNote] : [], kind);
  assert.equal(ctx.project, project, 'the preflight must leave the project open');
  assert.equal(project.state.crs, target, 'the preflight must leave the CRS alone');
  assert.deepEqual(values(project), coordinates.slice(0, 1), 'the preflight must leave ENZ alone');
  console.log('PASS', kind, 'existing-project preflight');
}

// Loading the dialog must not apply a grid decision to a project that switched to ground while waiting.
const project = new Project();
project.state.crs = grid;
project.state.foot = 'ft';
project.setPoints(points.slice(0, 1), 'existing-control');
const entered = Promise.withResolvers(), ready = Promise.withResolvers();
const { open, imports: staleDialogs } = openHarness(project, () => { entered.resolve(); return ready.promise; });
const pending = open(xmlFor(grid, false));
await entered.promise;
project.change('Change project coordinate system', (state) => { state.crs = ground; });
ready.resolve();
await pending;
assert.deepEqual(staleDialogs, []);
console.log('PASS a project CRS change invalidates the pending LandXML preflight');
