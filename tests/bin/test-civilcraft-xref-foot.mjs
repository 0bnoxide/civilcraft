#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// module: none
/**
 * test-civilcraft-xref-foot.mjs — fork: external references (xref.js, 0.16) keep the foot-aware unit check of ref-bundle.js. DOM-free.
 *   node bin/test-civilcraft-xref-foot.mjs [--build dev]
 * International and US survey feet differ by 2 ppm, so a 'ft' file of the other foot is another length and is refused, as corridors' references are.
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const APP = path.join(REPO, 'public_html/assets/apps/civilcraft', arg('--build') || 'dev');
const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) { const m = manifest.imports?.[spec]; return m ? { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true } : next(spec, ctx); } });
const imp = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await imp('i18n.js'); I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const { Project } = await imp('project.js');
const X = await imp('xref.js');
let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x) : '')); } };
const near = (a, b, e = 1e-6) => Number.isFinite(a) && Math.abs(a - b) <= e;
const section = (s) => console.log('\n' + s);

const plane = (z, name) => { const p = new Project(), pts = []; let n = 1; for (let x = 0; x <= 100; x += 25) for (let y = 0; y <= 100; y += 25) pts.push({ n: String(n++), x, y, z, d: 'G' }); p.setPoints(pts, name); p.state.surface.name = name; return p; };
const road = (id, name, z) => ({ id, name, start: 0, pis: [{ x: 0, y: 0, r: 0 }, { x: 100, y: 0, r: 0 }], pvis: [{ sta: 0, z, L: 0 }, { sta: 100, z, L: 0 }], corridor: null });


section('a source in the other foot');
const ftUS = (p) => { p.state.units = 'ft'; p.state.foot = 'ftUS'; return p; };
const ftIntl = (p) => { p.state.units = 'ft'; p.state.foot = 'ft'; return p; };
const S = ftUS(plane(100, 'Survey'));
S.change('a', (s) => { s.alignments.push(road('a1', 'Main St', 101)); });
const C = ftIntl(plane(90, 'Base'));
const r = X.referenceFile(C, S, 's.civilcraft', { surfaces: '*', alignments: '*' });
ok(!r.ok && r.why === 'units' && r.units === 'ftUS', 'a US-foot source is refused by an international-foot file', r);
ok(!(C.state.alignments || []).length && !C.refSurfaces().length, 'nothing was copied');

section('an empty file takes the source unit and foot');
const E = new Project();   // a new file is in US survey feet
const Si = ftIntl(plane(100, 'Survey'));
const r2 = X.referenceFile(E, Si, 'i.civilcraft', { surfaces: '*', alignments: '*', adoptUnits: true });
ok(r2.ok && E.state.units === 'ft' && E.state.foot === 'ft', 'an international-foot source: units ft and the international foot adopted', [r2, E.state.units, E.state.foot]);

section('refresh checks the unit too');
const D = ftUS(plane(90, 'Base'));
ok(X.referenceFile(D, S, 's.civilcraft', { surfaces: '*', alignments: '*' }).ok, 'same foot: referenced');
const S2 = ftIntl(plane(100, 'Survey'));
S2.change('a', (s) => { s.alignments.push(road('a1', 'Main St', 105)); });
const r3 = X.refreshFile(D, S2, 's.civilcraft');
ok(!r3.ok && r3.why === 'units' && r3.units === 'ft', 'a source now in international feet is not read again', r3);
ok(D.state.alignments[0].pvis[0].z === 101, 'the referenced alignment is unchanged');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
