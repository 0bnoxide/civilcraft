#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// A LandXML file's descriptions survive open, save, reopen and export: the first surface's desc (state.surface.desc, kept by
// files-ui.js openLandXml) and the CoordinateSystem desc (kept on state.crs when its system is used, e.g. a NAVD88 note).
// The export (civil-agent.js landXmlOf, the same composition as files-ui.js exportLandXml) writes both back. Synthetic fixture inline.
import fs from 'node:fs';
import path from 'node:path';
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
    if (m) return { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true };
    return next(spec, ctx);
  },
});
const mod = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await mod('i18n.js');
I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const t = I18N.t;
const LX = await mod('landxml.js'), PJ = await mod('project.js'), AG = await mod('civil-agent.js');

let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 400) : '')); } };
const section = (s) => console.log('\n== ' + s);
const E0 = 2000000, N0 = 800000;
const tin = (name, desc) => {
  const P = [], F = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) P.push(`<P id="${j * 3 + i + 1}">${N0 + j * 100} ${E0 + i * 100} ${3000 + i + j}</P>`);
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const a = j * 3 + i + 1, b = a + 1, c = a + 3, d = a + 4; F.push(`<F>${a} ${b} ${d}</F>`, `<F>${a} ${d} ${c}</F>`); }
  return `<Surface name="${name}"${desc ? ` desc="${desc}"` : ''}><Definition surfType="TIN"><Pnts>${P.join('')}</Pnts><Faces>${F.join('')}</Faces></Definition></Surface>`;
};
const fixture = (surfDesc, csDesc) => `<?xml version="1.0" encoding="UTF-8"?>
<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units><Imperial areaUnit="squareFoot" linearUnit="USSurveyFoot" volumeUnit="cubicYard" temperatureUnit="fahrenheit" pressureUnit="inHG" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>
  <CoordinateSystem name="NAD83 / Montana (ft)" epsgCode="2256"${csDesc ? ` desc="${csDesc}"` : ''}/>
  <Project name="D"/>
  <Surfaces name="D">${tin('Survey 2024', surfDesc)}</Surfaces>
</LandXML>`;
// the project's system as the GIS catalog gives it (the offer adds the file's desc when it is used: gis-vector-ui.js landxmlCrs)
const CRS = { code: 2256, name: 'NAD83 / Montana (ft)', proj4: '+proj=lcc +lat_0=44.25 +lon_0=-109.5 +lat_1=49 +lat_2=45 +x_0=600000 +y_0=0 +datum=NAD83 +units=ft +no_defs', unit: 'ft', local: null };
/** What files-ui.js openLandXml keeps of the first surface, and the system as the offer sets it. */
function open(d) {
  const p = new PJ.Project(), s0 = d.surfaces[0];
  p.state.units = 'ft';
  p.state.surface.name = s0.name.slice(0, 120);
  if (s0.desc) p.state.surface.desc = s0.desc.slice(0, 200);
  p.state.surface.tin = { pts: s0.pts, faces: s0.faces };
  const cs = d.coordinateSystem;
  p.state.crs = cs.desc?.trim() ? { ...CRS, desc: cs.desc.trim().slice(0, 500) } : CRS;
  return p;
}
const reopen = (p) => PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;

try {
  section('the surface and coordinate system descriptions go out again');
  const d = LX.readLandXml(fixture('Topo from the 2024 drone flight', 'Elevations NAVD88 (Geoid18)'));
  ok(d.surfaces[0].desc === 'Topo from the 2024 drone flight' && d.coordinateSystem?.desc === 'Elevations NAVD88 (Geoid18)', 'read: both descriptions', { s: d.surfaces[0].desc, cs: d.coordinateSystem });
  const back = reopen(open(d));
  ok(back.state.surface.desc === 'Topo from the 2024 drone flight' && back.state.crs?.desc === 'Elevations NAVD88 (Geoid18)', 'saved and reopened, the project keeps both', { s: back.state.surface.desc, crs: back.state.crs });
  const again = LX.readLandXml(AG.landXmlOf(back));
  ok(again.surfaces[0]?.name === 'Survey 2024' && again.surfaces[0]?.desc === 'Topo from the 2024 drone flight', 'exported: the surface keeps its name and description (not "Existing ground")', again.surfaces[0] && { name: again.surfaces[0].name, desc: again.surfaces[0].desc });
  ok(again.coordinateSystem?.desc === 'Elevations NAVD88 (Geoid18)' && again.coordinateSystem.epsgCode === 2256, 'and the CoordinateSystem its description', again.coordinateSystem);

  section('a swapped ground takes its description along');
  const sw = reopen(open(d));
  sw.change('add', (s) => { s.moreSurfaces = [{ id: sw.nextId('ts'), name: 'Design', desc: 'Proposed grade', tin: { ...structuredClone(s.surface.tin) } }]; });
  sw.useOtherSurface(sw.state.moreSurfaces[0].id);
  const sd = LX.readLandXml(AG.landXmlOf(sw)).surfaces.map((x) => [x.name, x.desc]);
  ok(JSON.stringify(sd) === JSON.stringify([['Design', 'Proposed grade'], ['Survey 2024', 'Topo from the 2024 drone flight']]), 'Design made the ground: each surface keeps its own description', sd);

  section('without descriptions: as before');
  const plain = reopen(open(LX.readLandXml(fixture('', ''))));
  ok(!('desc' in plain.state.surface) && !('desc' in plain.state.crs), 'nothing kept');
  const out = LX.readLandXml(AG.landXmlOf(plain));
  ok(out.surfaces[0]?.desc === t('surface.eg') && !out.coordinateSystem?.desc, 'the surface is described as the existing ground, the system has no desc', { s: out.surfaces[0]?.desc, cs: out.coordinateSystem });

  section('a ground system keeps the file\'s note and adds its own');
  const g = reopen(open(d));
  g.state.crs = { ...g.state.crs, local: { scale: 1.0002, rotation: 0, from: [E0, N0], to: [E0, N0] } };
  const gd = LX.readLandXml(AG.landXmlOf(reopen(g))).coordinateSystem?.desc || '';
  ok(gd.startsWith('Elevations NAVD88 (Geoid18) ') && /ground coordinates, not grid/.test(gd), 'both in the desc', gd);
} catch (err) { fail++; console.log('  FAIL threw: ' + (err.stack || err)); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
