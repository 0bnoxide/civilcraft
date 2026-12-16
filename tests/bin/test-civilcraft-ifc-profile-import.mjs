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

  await test(schema + ' circular grades keep their radii and identity on replay', () => {
    const p = road('Base', 100);
    add(align(p), 'Circular', 110);
    const crest = (z) => [{ sta: 0, z, L: 0 }, { sta: 50, z: z + 10, L: 0, R: 100 }, { sta: 100, z, L: 0 }];
    align(p).pvis = crest(90);
    align(p).profiles[0].pvis = crest(100);
    const text = write(civilIfcModel(p), schema);
    const data = parse(text);
    const feet = readCivilIfc(new TextEncoder().encode(text), { units: 'ft', foot: 'ft' }).alignments[0];
    for (const grade of [feet, feet.moreProfiles[0]]) assert.ok(Math.abs(grade.pvis[1].R * 0.3048 - 100) < 1e-6);
    if (schema.startsWith('IFC4X3')) {
      const stale = text.replace('0,90,0;50,100,0,100;', '0,90,0;50,105,0,100;');
      assert.notEqual(stale, text);
      assert.ok(Math.abs(parse(stale).alignments[0].pvis[1].z - 100) < 1e-5, 'a conflicting property table cannot override the layout');
    }
    assert.deepEqual(data.alignments[0].moreProfiles[0].pvis, crest(100));
    assert.deepEqual(data.alignments[0].pvis, crest(90));
    assert.deepEqual(apply(p, data).alSame, ['Test road']);
    assert.deepEqual(align(reopen(p)).profiles[0].pvis, crest(100));
  });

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

  const withRevision = () => {
    const p = road('Grade', 101);
    apply(p, exchange(road('Grade', 102), schema));
    setColor(align(p), align(p).profiles[0].id, 'violet', def);
    return reopen(p);
  };
  for (const capacity of [1, 31]) {
    await test(schema + ' edits a displayed alternate in place with ' + capacity + ' saved alternates', () => {
      let p = withRevision();
      for (let i = 1; i < capacity; i++) {
        addProfile(align(p), { name: 'Spare ' + i, base: pvis(200 + i), defaultName: def, maxProfiles: 32 });
      }
      p = reopen(p);
      const before = structuredClone(align(p));
      const source = reopen(p);
      align(source).profiles[0].pvis = pvis(103);
      const edited = exchange(source, schema);
      assert.deepEqual(edited.alignments[0].pvis, pvis(101));
      assert.deepEqual(edited.alignments[0].moreProfiles[0], { name: 'Grade 2', pvis: pvis(103) });
      const result = apply(p, edited);
      const after = structuredClone(before);
      after.profiles[0].pvis = pvis(103);
      assert.deepEqual(align(p), after);
      assert.deepEqual(result.alFull, []);
      assert.deepEqual(result.alProfiles, ['Test road']);
      assert.equal(p.undoStack.length, 1);
      p.undo(); assert.deepEqual(align(p), before);
      p.redo(); assert.deepEqual(align(p), after);
      assert.deepEqual(apply(p, edited).alSame, ['Test road']);
      assert.equal(p.undoStack.length, 1);
      if (capacity === 31) {
        align(source).pvis = pvis(104);
        const full = apply(p, exchange(source, schema));
        assert.deepEqual(full.alFull, ['Test road']);
        assert.deepEqual(align(p), after, 'a refused new primary leaves the display edit and its source intact');
        assert.equal(p.undoStack.length, 1);
      }

      // The alternate still owns the original single-primary revision once it is the only grade in the file.
      p = reopen(p);
      assert.deepEqual(apply(p, exchange(road('Grade', 101), schema)).alProfiles, ['Test road']);
      after.profiles[0].pvis = pvis(101);
      assert.deepEqual(align(p), after);
    });
  }

  await test(schema + ' separates an explicitly named alternate from the continuing primary revision', () => {
    let p = withRevision();
    const source = reopen(p);
    const before = structuredClone(align(p));
    const namedId = before.profiles[0].id;
    let revisionId;
    const seen = [];
    for (const z of [103, 104, 105]) {
      align(source).pvis = pvis(z);
      const previous = structuredClone(align(p));
      assert.deepEqual(apply(p, exchange(source, schema)).alProfiles, ['Test road']);
      const after = structuredClone(align(p));
      assert.deepEqual(after.pvis, pvis(101));
      revisionId ||= after.profiles[1]?.id;
      seen.push(after.profiles.map((q) => [q.id, q.name, q.pvis[0].z]));
      assert.equal(p.undoStack.length, 1);
      p.undo(); assert.deepEqual(align(p), previous);
      p.redo(); assert.deepEqual(align(p), after);
      p = reopen(p);
    }
    assert.ok(revisionId && revisionId !== namedId);
    assert.deepEqual(seen, [103, 104, 105].map((z) => [[namedId, 'Grade 2', 102], [revisionId, 'Grade 3', z]]));
    assert.equal(align(p).profiles[0].color, 'violet');
    assert.equal(align(p).profiles.filter((q) => q.ifcSource?.primary && q.ifcSource?.name === 'Grade').length, 1);
    assert.deepEqual(apply(p, exchange(p, schema)).alSame, ['Test road']);
    assert.deepEqual(apply(p, exchange(road('Grade', 101), schema)).alProfiles, ['Test road']);
    assert.deepEqual(align(p).profiles.map((q) => [q.id, q.pvis[0].z]), [[namedId, 102], [revisionId, 101]]);
  });

  await test(schema + ' a different single-primary identity cannot claim a displayed alternate', () => {
    const p = withRevision();
    const named = structuredClone(align(p).profiles[0]);
    assert.deepEqual(apply(p, exchange(road('Grade 2', 107), schema)).alProfiles, ['Test road']);
    assert.deepEqual(align(p).profiles[0], named);
    assert.deepEqual(align(p).profiles.slice(1).map((q) => [q.name, q.pvis[0].z]), [['Grade 2 2', 107]]);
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

await test('an older duplicate primary source keeps its saved grades and gains a single new owner', () => {
  const schema = 'IFC4X3_ADD2';
  const p = road('Grade', 101);
  const source = { name: 'Grade', primary: true };
  for (const [name, z] of [['Grade 2', 102], ['Grade 3', 103], ['Grade 4', 104]]) {
    add(align(p), name, z);
    align(p).profiles.at(-1).ifcSource = { ...source };
  }
  const before = align(p).profiles.map((q) => [q.id, q.pvis]);
  const file = road('Grade', 105);
  add(align(file), 'Grade 2', 102);
  const saved = reopen(p);
  assert.deepEqual(apply(saved, exchange(file, schema)).alProfiles, ['Test road']);
  const owner = align(saved).profiles.at(-1);
  assert.deepEqual(align(saved).profiles.filter((q) => q.ifcSource?.primary), [owner]);
  align(file).pvis = pvis(106);
  assert.deepEqual(apply(saved, exchange(file, schema)).alProfiles, ['Test road']);
  assert.deepEqual(align(saved).profiles.slice(0, -1).map((q) => [q.id, q.pvis]), before);
  assert.deepEqual(align(saved).profiles.at(-1), { ...owner, pvis: pvis(106) });
});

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
