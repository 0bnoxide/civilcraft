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
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (name) => import(pathToFileURL(path.join(app, name)).href);
(await mod('i18n.js')).init({ strings: read('lang/en.json') });
const { mountFiles } = await mod('files-ui.js');
const { civilTools } = await mod('civil-agent.js');
const { Project } = await mod('project.js');
const { readLandXml, writeLandXml } = await mod('landxml.js');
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

function harness(project = new Project()) {
  const downloads = [], statuses = [], dialogs = [];
  const ctx = {
    project, eg: () => ctx.project.eg(), view: { fit() {}, invalidateScene() {} }, busy() {}, rebind() {}, refresh() {},
    say: (msg) => statuses.push(msg), confirmDiscard: async () => true,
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
    ctx, dialogs,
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
      assert.match(pair[0].name, /\.civilcraft\.json$/);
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
  assert.match(provenance.ground.geometry, /^[a-f0-9]{64}$/);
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

  h.ctx.project.change('Add another TIN', (s) => {
    s.moreSurfaces = [{ id: 'ts2', name: 'Imported other TIN', tin: { pts: pts.map((p) => ({ ...p, x: p.x + 10 })), faces: tin.faces } }];
  });
  await expectUncertain(h);
  await h.reopenPair();
  await expectUncertain(h);
});

test('a conversion invalidates the original basis even when control coordinates coincide', async () => {
  const h = harness();
  await h.open(fixture(ground, false));
  h.ctx.project.editPoints('Convert coordinates', (points, s) => {
    const result = reprojectProject(s, points, (x, y) => [x, y]);
    assert.equal(result.refused, null);
    assert.equal(result.moved, 1);
    return result.points;
  });
  assert.equal(h.ctx.project.state.landXmlSource.ground.geometry, null);
  await h.reopenPair();
  await expectUncertain(h);
});

test('incomplete ground metadata or changed units stays source-only and warns on export', async () => {
  const incomplete = harness();
  await incomplete.open(fixture(ground).replace('+ 1.001', '+ -1.001'));
  assert.equal(incomplete.ctx.project.state.landXmlSource.ground.coordinateSystem, null);
  await expectUncertain(incomplete);

  const units = harness();
  await units.open(fixture(ground));
  units.ctx.project.change('Different foot definition', (s) => { s.foot = 'ftUS'; });
  await expectUncertain(units);
});

for (const [name, cs] of [['unlabeled', null], ['compatible grid', grid]]) {
  test(name + ' keeps the ordinary Open, paired reopen and export behavior', async () => {
    const h = harness();
    await h.open(fixture(cs));
    assert.equal(h.ctx.project.state.landXmlSource, undefined);
    await h.reopenPair();
    for (const { xml, status } of Object.values(await h.outputs())) {
      const d = readLandXml(xml);
      assert.equal(d.coordinateSystem?.epsgCode ?? null, cs ? 2256 : null);
      assert.equal(d.coordinateSystem?.ground, undefined);
      assert.deepEqual(d.surfaces[0].pts[0], first);
      assert.doesNotMatch(status, warning);
    }
  });
}
