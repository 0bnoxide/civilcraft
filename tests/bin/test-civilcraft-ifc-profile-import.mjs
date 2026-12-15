#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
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
const { init, t } = await mod('i18n.js');
init({ strings: JSON.parse(fs.readFileSync(path.join(app, 'lang/en.json'), 'utf8')) });
const { Project } = await mod('project.js');
const { readCivilIfc, applyIfcImport } = await mod('ifc-civil-read.js');
const { civilIfcModel } = await mod('ifc-civil-model.js');
const { SCHEMAS, writeCivilIfc } = await mod('ifc-civil.js');
const { mountFiles } = await mod('files-ui.js');
const { readLandXml } = await mod('landxml.js');
const { addProfile, setActive, setColor } = await mod('profiles.js');
const { restation } = await mod('restation.js');

const pvis = (z) => [{ sta: 0, z, L: 0 }, { sta: 100, z: z + 1, L: 0 }];
const align = (p) => p.state.alignments[0];
const names = (list) => (list || []).map((p) => p.name);
const make = () => { const p = new Project(); p.state.units = 'm'; p.state.name = 'IFC sample'; return p; };
function road(name, z) {
  const p = make();
  p.state.alignments = [{ id: p.nextId('a'), name: 'Test road', start: 0, pis: [{ x: 0, y: 0, r: 0 }, { x: 100, y: 0, r: 0 }], pvis: pvis(z), profName: name }];
  return p;
}
const def = t('prof.default');
const add = (a, name, z) => addProfile(a, { name, base: pvis(z), defaultName: def });
const reopen = (p) => Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
const parse = (text) => readCivilIfc(new TextEncoder().encode(text), { units: 'm' });
const write = (model, schema) => writeCivilIfc(model, { schema, now: new Date('2026-11-21T00:00:00Z') }).text;
const exchange = (p, schema) => parse(write(civilIfcModel(p), schema));
const apply = (p, data) => applyIfcImport(p, data, { refs: false, file: 'synthetic.ifc' });
async function landXml(p) {
  let output;
  const files = mountFiles({
    project: p, eg: () => p.eg(), graded: () => p.graded(), say() {}, fileHost: { download(blob) { output = blob; } },
  });
  files.exportLandXml();
  return (readLandXml(await output.text())).alignments[0].profiles;
}
let passed = 0, failed = 0;
async function test(label, run) {
  try { await run(); passed++; } catch (err) { failed++; console.error('FAIL ' + label + '\n' + err.stack); }
}

for (const schema of SCHEMAS) {
  const source = road('Base', 100);
  add(align(source), 'Alt 1', 110);
  const imported = exchange(source, schema);
  const fresh = () => { const p = make(); apply(p, imported); return p; };

  await test(schema + ' immediate Add, exports and restation', async () => {
    const p = fresh(), a = align(p);
    const id = add(a, 'Draft', 120);
    assert.equal(restation(p.state, a.id, 15), 6);
    a.start += 15;
    assert.deepEqual(names(a.profiles), ['Alt 1', 'Draft']);
    assert.ok(!('moreProfiles' in a));
    assert.deepEqual((await landXml(p)).map((q) => [q.name, q.pvis[0].sta, q.pvis[0].z]),
      [['Base', 15, 100], ['Alt 1', 15, 110], ['Draft', 15, 120]]);
    const b = exchange(p, schema).alignments[0];
    assert.deepEqual(b.moreProfiles.map((q) => [q.name, q.pvis[0].sta, q.pvis[0].z]), [['Alt 1', 15, 110], ['Draft', 15, 120]]);
    assert.ok(id && p.useOtherProfile(a.id, 0));
    assert.equal(align(p).profName, 'Alt 1');
    assert.deepEqual(align(reopen(p)).pvis, [{ sta: 15, z: 110, L: 0 }, { sta: 115, z: 111, L: 0 }]);
  });

  await test(schema + ' same-name revisions, own IFC replay and revert', () => {
    let p = road('Grade', 100);
    const manual = add(align(p), 'Grade 2', 92);
    const revision = (z) => exchange(road('Grade', z), schema);
    assert.deepEqual(apply(p, revision(105)).alProfiles, ['Test road']);
    const n = align(p).profiles[1];
    assert.equal(n.name, 'Grade 3');
    setColor(align(p), n.id, 'violet', def);
    assert.deepEqual(apply(p, exchange(p, schema)).alSame, ['Test road'], 'reopening the entire export in place is a no-op');
    for (const z of [106, 107, 100]) {
      p = reopen(p);
      assert.deepEqual(apply(p, revision(z)).alProfiles, ['Test road']);
      assert.deepEqual(align(p).profiles.map((q) => [q.id, q.name, q.color, q.pvis[0].z]),
        [[manual, 'Grade 2', 'blue', 92], [n.id, 'Grade 3', 'violet', z]]);
      assert.deepEqual(align(p).pvis, pvis(100));
      const steps = p.undoStack.length;
      assert.deepEqual(apply(p, revision(z)).alSame, ['Test road']);
      assert.equal(p.undoStack.length, steps);
      if (z === 100) {
        p.undo(); assert.deepEqual(align(p).profiles[1].pvis, pvis(107));
        p.redo(); assert.deepEqual(align(p).profiles[1].pvis, pvis(100));
      }
    }
    p = reopen(p);
    setActive(align(p), n.id, def);
    assert.deepEqual(apply(p, revision(108)).alProfiles, ['Test road']);
    assert.deepEqual(align(p).pvis, pvis(100), 'using an imported grade as active protects its geometry');
    assert.equal(align(p).profId, n.id);
    assert.deepEqual(align(p).profiles.find((q) => q.id === 'p1')?.pvis, pvis(100), 'the original grade is preserved after switching');
    assert.deepEqual(apply(p, revision(108)).alSame, ['Test road']);
    assert.equal(align(p).profiles.filter((q) => q.pvis[0].z === 108).length, 1);
  });

  await test(schema + ' 31 alternates round trip and remain editable at capacity', () => {
    const saved = road('Base', 100);
    align(saved).moreProfiles = Array.from({ length: 20 }, (_, i) => ({ name: 'Legacy ' + i, pvis: pvis(200 + i) }));
    align(saved).profiles = Array.from({ length: 11 }, (_, i) => ({ id: 'p' + (i + 2), name: 'Native ' + i, pvis: pvis(110 + i) }));
    const source = reopen(saved), expected = align(source).profiles;
    const imported = exchange(source, schema);
    assert.equal(imported.alignments[0].moreProfiles.length, 31);
    let p = make();
    apply(p, imported);
    const check = (a) => assert.deepEqual(a.profiles.map(({ name, pvis }) => ({ name, pvis })), expected.map(({ name, pvis }) => ({ name, pvis })));
    check(align(p));
    p = reopen(p);
    check(align(p));
    const model = civilIfcModel(source);
    const next = structuredClone(model.alignments[0].more.at(-1).pvis);
    next[1].z += 1;
    model.alignments[0].more.at(-1).pvis = next;
    const data = parse(write(model, schema));
    assert.deepEqual(apply(p, data).alProfiles, ['Test road']);
    assert.equal(align(p).profiles.length, 31);
    assert.deepEqual(align(p).profiles.at(-1).pvis, next);
    assert.equal(add(align(p), 'Too many', 250), null);
    const steps = p.undoStack.length;
    const full = apply(p, exchange(road('Another grade', 300), schema));
    assert.deepEqual(full.alFull, ['Test road']);
    assert.deepEqual(full.alProfiles, []);
    assert.equal(p.undoStack.length, steps);
    model.alignments[0].more.push({ name: 'Over the limit', pvis: pvis(300) });
    const overflow = parse(write(model, schema));
    assert.equal(overflow.alignments[0].moreProfiles.length, 31);
    assert.ok(overflow.notes.some((note) => note.includes('31') && note.includes('Test road')));
  });
}

await test('one exact legacy name remains a revision target across IFC editions', () => {
  let p = road('Base', 100);
  align(p).moreProfiles = [{ name: 'Bid', pvis: pvis(104) }];
  p = reopen(p);
  const saved = align(p).profiles[0];
  for (const [i, schema] of SCHEMAS.entries()) {
    const source = road('Base', 100);
    add(align(source), 'Bid', 105 + i);
    assert.deepEqual(apply(p, exchange(source, schema)).alProfiles, ['Test road']);
    p = reopen(p);
    assert.equal(align(p).profiles.length, 1);
    const { id, name, color, pvis: updated } = align(p).profiles[0];
    assert.deepEqual([id, name, color, updated], [saved.id, saved.name, saved.color, pvis(105 + i)]);
  }
});

await test('ambiguous IFC alternate names preserve both geometries on repeated import', () => {
  const source = road('Base', 100);
  add(align(source), 'A', 104);
  add(align(source), 'B', 106);
  add(align(source), 'C', 104);
  const model = civilIfcModel(source);
  model.alignments[0].more[1].name = 'A';
  const read = () => parse(write(model, 'IFC4X3_ADD2'));
  let p = make();
  apply(p, read());
  p = reopen(p);
  const expected = [['A', 104], ['A 2', 106], ['C', 104]];
  const grades = () => align(p).profiles.map((q) => [q.name, q.pvis[0].z]);
  assert.deepEqual(grades(), expected);
  model.alignments[0].more.reverse();
  assert.deepEqual(apply(p, read()).alSame, ['Test road']);
  assert.equal(p.undoStack.length, 0);
  assert.deepEqual(grades(), expected);
});

console.log(passed + ' passed, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
