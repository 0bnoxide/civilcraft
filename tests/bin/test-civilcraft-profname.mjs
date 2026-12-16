#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Synthetic LandXML design profile names and geometry through the regular Open and Export bindings.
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
const { mountFiles } = await mod('files-ui.js');
const { Project } = await mod('project.js');
const { readLandXml } = await mod('landxml.js');

const para = '<PVI>0 3000</PVI><ParaCurve length="200">500 3010</ParaCurve><PVI>1000 3005</PVI>';
const circle = '<PVI>0 100</PVI><CircCurve radius="1000" length="199.337305">500 150</CircCurve><PVI>1000 100</PVI>';
function fixture(name, geom = para, secondProfile = '') {
  const attr = name === null ? '' : ' name="' + name + '"';
  return '<?xml version="1.0" encoding="UTF-8"?>\n<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">' +
    '<Units><Imperial areaUnit="squareFoot" linearUnit="USSurveyFoot" volumeUnit="cubicYard" temperatureUnit="fahrenheit" pressureUnit="inHG"/></Units>' +
    '<Project name="Synthetic alignment"/><Alignments><Alignment name="CL-Main" length="1000" staStart="0">' +
    '<CoordGeom><Line length="1000"><Start>800000 2000000</Start><End>801000 2000000</End></Line></CoordGeom>' +
    '<Profile name="CL-Main"><ProfAlign' + attr + '>' + geom + '</ProfAlign>' + secondProfile +
    '</Profile></Alignment></Alignments></LandXML>';
}

function openBindings() {
  let exported;
  const ctx = {
    project: new Project(), view: { fit() {}, invalidateScene() {} }, say() {}, busy() {},
    confirmDiscard: async () => true, refresh() {}, rebind() {}, eg: () => ctx.project.eg(), graded: () => ctx.project.graded(),
    gisLoad: async () => null, gisReg: { extents: [] }, fileHost: { download(blob) { exported = blob; } },
  };
  const files = mountFiles(ctx);
  return {
    ctx,
    importXml: (xml) => files.openText(xml, 'synthetic.landxml'),
    reopen: (json) => files.openText(JSON.stringify(json), 'synthetic.civilcraft.json'),
    async exportXml() {
      exported = null;
      files.exportLandXml();
      return exported?.text() ?? null;
    },
  };
}

let pass = 0, fail = 0;
const ok = (condition, message) => {
  if (condition) pass++;
  else { fail++; console.log('  FAIL ' + message); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b, tol = 1e-8) => Math.abs(a - b) < tol;
const profiles = (xml) => readLandXml(xml).alignments[0].profiles;

const { ctx, importXml, reopen, exportXml } = openBindings();
const first = () => ctx.project.state.alignments[0];
await importXml(fixture('FG Design', para, '<ProfAlign name="Alternative"><PVI>0 15</PVI><PVI>1000 16</PVI></ProfAlign>'));
ok(first().profName === 'FG Design', 'Open keeps the first design profile name');
ok(ctx.lastReport?.includes(t('cv.lx.profiles.all', { name: 'CL-Main', n: 2 })), 'the all-profiles notice appears (FX.846: every profile of the alignment opens, the first is active)');
ok(first().profiles?.length === 1 && first().profiles[0].name === 'Alternative' && first().profiles[0].pvis.length === 2, 'the second design profile opens too, by name (FX.846)');
const projectFile = ctx.project.toJSON();
ok(projectFile.alignments[0].profName === 'FG Design', 'the project file stores the name');
await reopen(projectFile);
ok(first().profName === 'FG Design', 'opening the project file restores the name');
const out = profiles(await exportXml());
ok(same(out.map((p) => p.name), ['FG Design', 'Alternative']), 'LandXML export and reimport keep both names, the active one first (FX.846)');
ok(same(out[0].pvis, [{ sta: 0, z: 3000, L: 0 }, { sta: 500, z: 3010, L: 200 }, { sta: 1000, z: 3005, L: 0 }]), 'the parabolic profile geometry survives');
ctx.project.change('rename', (s) => { s.alignments[0].name = 'CL-Renamed'; });
ok(profiles(await exportXml())[0].name === 'FG Design', 'renaming the alignment leaves the imported profile name intact');

await importXml(fixture('FG &lt;Alt&gt; &amp; &quot;B&quot;'));
const escaped = await exportXml();
ok(escaped.includes('name="FG &lt;Alt&gt; &amp; &quot;B&quot;"'), 'the name is XML-escaped on export');
ok(profiles(escaped)[0].name === 'FG <Alt> & "B"', 'the escaped name reads back');
await importXml(fixture('N'.repeat(300)));
await reopen(ctx.project.toJSON());
ok(first().profName === 'N'.repeat(120), 'the persisted name is limited to 120 characters');

await importXml(fixture(null));
ok(first().profName === t('lx.def.profile'), 'an unnamed ProfAlign keeps the existing LandXML reader default');
const old = ctx.project.toJSON();
delete old.alignments[0].profName;
await reopen(old);
ok(!Object.hasOwn(first(), 'profName'), 'older saved projects still have no retained name');
ok(!Object.hasOwn(ctx.project.toJSON().alignments[0], 'profName'), 'saving an older alignment writes no name field');
ok(profiles(await exportXml())[0].name === t('cv.lx.design', { name: 'CL-Main' }), 'a project without a retained name uses the usual export name');
for (const bad of [42, { a: 1 }, '   ', '']) {
  old.alignments[0].profName = bad;
  await reopen(old);
  ok(!Object.hasOwn(first(), 'profName'), 'invalid profile name ' + JSON.stringify(bad) + ' is ignored');
}
old.alignments[0].profName = ' FG\u0007Design ';
await reopen(old);
ok(first().profName === 'FG Design', 'saved profile names are trimmed and controls become spaces');

await importXml(fixture('FG &amp; Crest', circle));
ok(first().pvis[1].R === 1000, 'Open reads a true circular vertical curve');
const circularFile = ctx.project.toJSON();
ok(circularFile.alignments[0].profName === 'FG & Crest', 'the circular profile name is saved');
ok(circularFile.alignments[0].pvis[1].R === 1000, 'the circular radius is saved');
await reopen(circularFile);
ok(first().profName === 'FG & Crest', 'the circular profile name survives reopening');
const built = ctx.project.designProfile(first());
ok(built.ok && built.curves[0]?.circ && built.curves[0].R === 1000, 'the reopened project still builds a circle');
ok(near(built.elevationAt(500), 145.012437887911), 'the reopened circle has the expected crest elevation at station 500');
const circXml = await exportXml();
ok(/<CircCurve length="199\.3373\d*" radius="1000">500 150<\/CircCurve>/.test(circXml), 'export keeps the circle, arc length, radius, PVI station and PVI elevation');
const circOut = profiles(circXml)[0];
ok(circOut.name === 'FG & Crest' && circOut.pvis[1].R === 1000, 'reading the export gives the name and circular radius');


const { civilTools, landXmlOf } = await mod('civil-agent.js');
async function assistantExportXml() {
  let xml, type;
  const tool = civilTools({ project: () => ctx.project, download(bytes, name, mime) {
    xml = new TextDecoder().decode(bytes); type = mime;
  } }).find((x) => x.name === 'landxml_export');
  await tool.run({});
  return type === 'application/xml' ? xml : null;
}
const { addProfile, setActive, importProfiles } = await mod('profiles.js');
const terrain = (z) => ({
  pts: [[0, 0], [200, 0], [200, 160], [0, 160]].map(([x, y]) => ({ x, y, z })),
  faces: [[0, 1, 2], [0, 2, 3]],
});
const grades = (z) => [{ sta: 0, z, L: 0 }, { sta: 100, z: z + 2, L: 0 }];
const savedFork = {
  format: 'civilcraft-project',
  version: 1,
  name: 'Qualification LandXML',
  units: 'm',
  crs: { code: 26915, name: 'NAD83 / UTM zone 15N', unit: 'm', proj4: '+proj=utm +zone=15 +datum=NAD83 +units=m +no_defs',
    local: { from: [0, 0], to: [500000, 4500000], scale: 1, rotation: 0 } },
  surface: { name: 'Flat ground', tin: terrain(100) },
  surfaces: [{ id: 'sf1', name: 'Alternate TIN', from: 'landxml', tin: terrain(107) }],
  alignments: [{
    id: 'a1', name: 'Qualification road', start: 0, pis: [{ x: 50, y: 60 }, { x: 150, y: 60 }],
    profName: 'Main grade', pvis: grades(103),
    moreProfiles: [{ name: 'Alternate grade', pvis: grades(104) }],
  }],
  water: {
    nodes: [{ id: 'wm1', x: 55, y: 55, z: 100 }, { id: 'wm2', x: 75, y: 55, z: 100 }],
    pipes: [{ id: 'wp1', name: 'Qualification main', a: 'wm1', b: 'wm2', d: 150 }],
  },
};

await reopen(savedFork);
ok(first().profiles?.[0]?.name === 'Alternate grade' && same(first().profiles[0].pvis, grades(104)), 'opening a fork save migrates the named grade and both PVIs');
const upgraded = ctx.project.toJSON();
ok(!Object.hasOwn(upgraded.alignments[0], 'moreProfiles'), 'saving the migrated fork project uses the release profile field');
await reopen(upgraded);
ok(same(first().profiles, upgraded.alignments[0].profiles) && first().profiles?.length === 1, 'native reopen retains migrated IDs and profiles');
const menuExport = readLandXml(await exportXml());
const assistantXml = await assistantExportXml();
const assistantExport = readLandXml(assistantXml);
const exportedNames = (d) => d.alignments[0].profiles.map((p) => [p.name, p.pvis]);
const expectedGrades = [['Main grade', grades(103)], ['Alternate grade', grades(104)]];
ok(same(exportedNames(menuExport), expectedGrades) && same(exportedNames(assistantExport), expectedGrades), 'both serialized exports retain the named profiles and their PVIs');
const extra = (d) => d.surfaces.find((s) => s.name === 'Alternate TIN');
ok([extra(menuExport), extra(assistantExport)].every((s) => s?.faces.length === 2 && s.pts.every((p) => p.z === 107)), 'both exports retain the named extra TIN, faces and elevations');
ok(menuExport.units === 'm' && assistantExport.units === 'm' && menuExport.coordinateSystem?.name === savedFork.crs.name &&
  same(menuExport.coordinateSystem, assistantExport.coordinateSystem) && assistantXml.includes('4500000'),
  'both exports retain metric units and the coordinate system and local transform');
ok(menuExport.networks.some((n) => n.type === 'water' && n.pipes[0]?.name === 'Qualification main') &&
  !assistantExport.networks.some((n) => n.type === 'water'), 'the menu still exports water mains and the assistant keeps its water behavior');

const mixed = structuredClone(savedFork);
const ma = mixed.alignments[0];
ma.profId = 'p6';
ma.profColor = 'green';
ma.profiles = [{ id: 'p7', name: 'Alternate grade', color: 'orange', pvis: grades(104) }];
const long = 'L'.repeat(120);
{
  const a = importProfiles([100, 110].map((z) => ({ name: long, pvis: grades(z) })), t('prof.default'));
  const expected = long.slice(0, 118) + ' 2';
  ok(a.profiles[0].name === expected, 'a duplicate imported name reserves room for its suffix');
  const file = structuredClone(savedFork), al = file.alignments[0];
  delete al.moreProfiles;
  Object.assign(al, a);
  al.profiles[0].name = long;
  const p = Project.fromJSON(file).project, road = p.state.alignments[0];
  ok(road.profiles[0].name === expected, 'a saved duplicate is repaired within the name limit');
  setActive(road, 'p2', t('prof.default'));
  const back = Project.fromJSON(p.toJSON()).project.state.alignments[0];
  ok(back.profName === expected && back.pvis[0].z === 110 && back.profiles[0].name === long && back.profiles[0].pvis[0].z === 100, 'switch and reopen retain the original name owners');
}
ma.moreProfiles.push({ name: 'Main grade', pvis: grades(103) },
  { name: 'ALTERNATE GRADE', pvis: grades(105) },
  { name: 'alternate grade', pvis: grades(105) },
  { name: 'Different name', pvis: grades(104) },
  { name: long, pvis: grades(106) },
  { name: long, pvis: grades(107) },
  { name: 'Incomplete', pvis: [{ sta: 'bad', z: 100 }] });
await reopen(mixed);
const resolved = first().profiles || [];
ok(first().profId === 'p6' && first().profColor === 'green' && same(first().pvis, grades(103)) &&
  same(resolved[0], ma.profiles[0]), 'mixed files retain the native active profile, existing ID and color');
ok(same(resolved.map((p) => p.name), ['Alternate grade', 'ALTERNATE GRADE 2', 'Different name', long, 'L'.repeat(118) + ' 2']),
  'same-name identical profiles coalesce, colliding elevations and independently named grades survive');
ok(same(resolved.map((p) => p.pvis), [104, 105, 104, 106, 107].map(grades)), 'name collisions keep exact PVI data from both fields');
const beforeSwitch = structuredClone(first());
const switchId = resolved.find((p) => p.name === 'ALTERNATE GRADE 2')?.id;
if (switchId) ctx.project.change('Use alternate', (s) => { setActive(s.alignments[0], switchId, t('prof.default')); });
ok(first().profName === 'ALTERNATE GRADE 2' && same(first().pvis, grades(105)), 'a migrated alternative can be activated');
const switchedMenu = profiles(await exportXml());
const switchedAssistant = profiles(landXmlOf(ctx.project));
ok(switchedMenu[0].name === 'ALTERNATE GRADE 2' && same(switchedMenu.map((p) => p.name), switchedAssistant.map((p) => p.name)), 'both exports put the new active grade first after a profile switch');
if (switchId) ctx.project.undo();
ok(same(first().profiles, beforeSwitch.profiles) && first().profId === 'p6', 'undo restores the active profile and complete migrated list');
await reopen(ctx.project.toJSON());
ok(same(first().profiles, beforeSwitch.profiles), 'reopening keeps renamed and maximum-length collision names stable');

const large = structuredClone(savedFork);
large.alignments[0].profiles = Array.from({ length: 11 }, (_, i) => ({ id: 'p' + (i + 2), name: 'Native ' + i, color: 'green', pvis: grades(110 + i) }));
large.alignments[0].moreProfiles = Array.from({ length: 20 }, (_, i) => ({ name: 'Fork ' + i, pvis: grades(150 + i) }));
await reopen(large);
const combined = first().profiles || [];
ok(combined.length === 31, 'all 11 release-format alternatives and all 20 fork alternatives migrate without truncation');
await reopen(ctx.project.toJSON());
ok(combined.length === 31 && same(first().profiles, combined), 'a migrated project over the normal profile limit survives native reopen');
const beyond = structuredClone(ctx.project.toJSON());
beyond.alignments[0].moreProfiles = [{ name: 'One more distinct grade', pvis: grades(200) }];
let rejected = false;
try { Project.fromJSON(beyond); } catch (err) { rejected = err instanceof RangeError && err.message === t('project.bad.profileCount'); }
ok(rejected, 'an already-expanded mixed file past the compatibility capacity is refused rather than truncated');
ok(profiles(landXmlOf(ctx.project)).length === 32, 'assistant XML includes every migrated profile over the normal profile limit');

const native = structuredClone(large);
delete native.alignments[0].moreProfiles;
native.alignments[0].profiles.push({ id: 'p99', color: 'orange', name: 'Past native cap', pvis: grades(199) });
await reopen(native);
ok(same(first().profiles, native.alignments[0].profiles.slice(0, 11)), 'release-only files still use their original profile loading rules');

await reopen({ ...savedFork, alignments: [], surface: {}, water: null });
const extraOnly = await exportXml();
const assistantExtraOnly = await assistantExportXml();
ok([extraOnly, assistantExtraOnly].every((xml) => typeof xml === 'string' && extra(readLandXml(xml))?.faces.length === 2),
  'both export entry points support a project with only an extra TIN');


const unnamed = structuredClone(savedFork);
delete unnamed.alignments[0].profName;
unnamed.alignments[0].moreProfiles = [{ name: 'Finished grade', pvis: grades(103) }];
await reopen(unnamed);
ok(first().profiles?.[0]?.name === 'Finished grade' && first().profName === 'Finished grade 2' &&
  same(first().pvis, grades(103)) && same(first().profiles[0].pvis, grades(103)),
  'an explicitly saved alternate keeps its name and grade even when the unnamed active grade has the same PVIs');
await reopen(ctx.project.toJSON());
ok(first().profiles?.[0]?.name === 'Finished grade' && first().profName === 'Finished grade 2', 'the explicit alternate and generated active name survive reopen');

const mixedAtNativeCap = structuredClone(native);
mixedAtNativeCap.alignments[0].moreProfiles = [{ name: 'Fork side grade', pvis: grades(201) }];
await reopen(mixedAtNativeCap);
ok(first().profiles?.length === 13 && first().profiles.some((p) => p.id === 'p99' && p.pvis[0].z === 199) &&
  first().profiles.some((p) => p.name === 'Fork side grade'), 'a mixed file retains current records beyond the ordinary release cap when they fit the migration capacity');

const fallbackCollision = structuredClone(unnamed);
delete fallbackCollision.alignments[0].moreProfiles;
fallbackCollision.alignments[0].profiles = [{ id: 'p2', name: 'Qualification road design', color: 'blue', pvis: grades(104) }];
await reopen(fallbackCollision);
ok(same(profiles(await exportXml()).map((p) => [p.name,p.pvis]), [
  ['Qualification road design 2', grades(103)], ['Qualification road design', grades(104)],
]), 'a generated active export name yields to the saved alternate name without hiding its grade');
let nullDateXml = null;
try { nullDateXml = landXmlOf(ctx.project, { date: null }); } catch { /* the release used the default date for null */ }
ok(typeof nullDateXml === 'string' && profiles(nullDateXml).length === 2, 'the assistant still uses the default date when explicitly passed null');

const { setCatalog } = await mod('crs.js');
setCatalog(JSON.parse(fs.readFileSync(path.join(app, 'crs-db.json'), 'utf8')));
await reopen(large);
const overLimitXml = await exportXml();
const original = readLandXml(overLimitXml);
const retained = exportedNames(original).slice(0, 21);
await importXml(overLimitXml);
ok(first().profiles.length === 20 &&
  ctx.lastReport?.includes(t('cv.lx.profiles.partial', { name: 'Qualification road', n: 21, total: 32 })) &&
  !ctx.lastReport?.includes(t('cv.lx.profiles.all', { name: 'Qualification road', n: 32 })),
  'LandXML Open keeps the first 21 profiles and reports the partial import');
const source = structuredClone(ctx.project.state.landXmlSource);
const kept = structuredClone(first().profiles);
await reopen(ctx.project.toJSON());
ok(kept.length === 20 && same(first().profiles, kept) && first().profName === retained[0][0] && same(first().pvis, retained[0][1]),
  'native reopen preserves the active grade and all 20 imported alternatives with their IDs');
const outputs = async () => [readLandXml(await exportXml()), readLandXml(await assistantExportXml())];
ok(source?.ground?.fingerprint && same(ctx.project.state.landXmlSource, source) &&
  (await outputs()).every((d) => d.coordinateSystem?.ground === original.coordinateSystem.ground && same(exportedNames(d), retained)),
  'native reopen and both exports preserve the imported local ground frame and the 21 named grades');
const last = first().profiles.at(-1).id;
ctx.project.change('Use last grade', (s) => { setActive(s.alignments[0], last, t('prof.default')); });
await reopen(ctx.project.toJSON());
const switched = [retained.at(-1), ...retained.slice(0, -1)];
ok(first().profId === last && same(ctx.project.state.landXmlSource, source) &&
  (await outputs()).every((d) => same(exportedNames(d), switched)),
  'the last imported grade stays active on reopen and both exports include the former active grade');
ctx.project.change('Restore first grade', (s) => { setActive(s.alignments[0], 'p1', t('prof.default')); });
ok((await outputs()).every((d) => d.coordinateSystem?.ground === original.coordinateSystem.ground && same(exportedNames(d), retained)),
  'restoring the original active grade also restores the verified ground declaration on both exports');
const ordinary = { pvis: grades(100) };
const add = (a) => addProfile(a, { defaultName: t('prof.default') });
for (let i = 0; i < 11; ++i) add(ordinary);
ok(ordinary.profiles.length === 11 && add(ordinary) === null && add(first()) === null,
  'ordinary Add stops at 12 and cannot grow an imported set beyond that limit');


for (const [title, savedName] of [
  ['Q'.repeat(113), 'Q'.repeat(113) + ' design'],
  ['Q'.repeat(119), 'Q'.repeat(119)],
  ['Qualification   road', 'Qualification road design'],
]) {
  const naming = structuredClone(fallbackCollision);
  naming.alignments[0].name = title;
  naming.alignments[0].profiles[0].name = savedName;
  await reopen(naming);
  const xml = await exportXml();
  const pair = profiles(xml);
  const agentPair = profiles(landXmlOf(ctx.project));
  ok(pair[0].name.length <= 120 && pair[0].name !== savedName && pair[1].name === savedName &&
    same(pair, agentPair), 'generated labels are unique canonical names in both exports');
  await importXml(xml);
  ok(first().profiles[0].name === savedName && same(first().profiles[0].pvis, grades(104)) &&
    first().profName !== savedName && same(first().pvis, grades(103)),
    'LandXML reopen keeps the explicit alternative name on the original grade');
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
