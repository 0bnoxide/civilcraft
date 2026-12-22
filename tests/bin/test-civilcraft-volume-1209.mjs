#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-civilcraft-volume-1209.mjs — MW.284 Volume between two surfaces, DOM-free, in Node.
 *   node bin/test-civilcraft-volume-1209.mjs [--build dev] [--verbose]
 *
 * Hand-calculable cases (tolerance 1e-9 for the exact method, a stated one for the grid):
 *   two planes   base z = 0 on 10 x 10, comparison z = 0.1 x − 0.5: fill 12.5, cut 12.5, net 0, each over 50 area, largest 0.5; a different diagonal gives the same
 *   pyramid      apex 3 over a flat 10 x 10 base: fill 100 (1/3 · base · height). Base lowered by 1: the zero line is a square of half side 3.75:
 *                fill 56.25, cut 56.25 − 100/3 = 22.91666…
 *   outlines     a rectangle (convex) and an L (not convex) of known area for a constant difference of 1
 *   grid         cell 0.1: within 0.02 of the planes; the same cut and fill as the Earthwork block's own grid (grading.js gridVolume)
 *   factors      shrink and swell change usable / loose and never cut and fill
 *   swap         base and comparison swapped swaps cut and fill
 *   far away     the same shapes 5,000,000 away: the same volumes (1e-6)
 *   project      choices, one undo step, saved and reopened, a file with none has no key, junk cleaned, updates when a surface changes, the proposed ground
 *                against the existing ground within 2% of the grid method, the CSV read back
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const APP = path.join(REPO, 'public_html/assets/apps/civilcraft', arg('--build') || 'dev');
const VERBOSE = process.argv.includes('--verbose');
const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) { const m = manifest.imports?.[spec]; return m ? { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true } : next(spec, ctx); } });
const imp = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await imp('i18n.js'); I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const { Project } = await imp('project.js');
const { surfaceFromFaces } = await imp('tin.js');
const SV = await imp('surface-volume.js');
const { setArc } = await imp('featureline.js');
const { parseCalls, runCalls } = await imp('parcels.js');
const { gridVolume } = await imp('grading.js');

let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m + (x !== undefined ? ' — ' + JSON.stringify(x) : '')); } };
const near = (a, b, e = 1e-9) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= e;
const section = (s) => console.log('\n' + s);

const surf = (pts, faces) => surfaceFromFaces({ pts: pts.map(([x, y, z]) => ({ x, y, z })), faces }).surface;
/** A 10 x 10 square at (ox, oy) as two triangles, heights from f(x, y) at the corners; diag flips the diagonal. */
const square = (f, { ox = 0, oy = 0, diag = 0, size = 10 } = {}) => {
  const c = [[0, 0], [size, 0], [size, size], [0, size]].map(([x, y]) => [x + ox, y + oy, f(x, y)]);
  return surf(c, diag ? [[0, 1, 3], [1, 2, 3]] : [[0, 1, 2], [0, 2, 3]]);
};
const pyramid = (apex, base, { ox = 0, oy = 0 } = {}) => surf([[ox, oy, base], [ox + 10, oy, base], [ox + 10, oy + 10, base], [ox, oy + 10, base], [ox + 5, oy + 5, apex]], [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]]);
const flat = (z, o) => square(() => z, o);

section('Two planes');
{
  const base = flat(0), comp = square((x) => 0.1 * x - 0.5);
  const r = SV.compareSurfaces(base, comp);
  ok(r.ok && r.method === 'prism', 'worked out by triangle prisms');
  ok(near(r.fill, 12.5) && near(r.cut, 12.5), 'fill and cut are 12.5 each', [r.fill, r.cut]);
  ok(near(r.net, 0), 'net is 0');
  ok(near(r.fillArea, 50) && near(r.cutArea, 50) && near(r.area, 100), 'areas of cut and fill are 50 each', [r.cutArea, r.fillArea]);
  ok(near(r.maxCut, 0.5) && near(r.maxFill, 0.5), 'largest depth of cut and fill are 0.5');
  ok(r.zero.length >= 1 && r.zero.every(([a, , b]) => near(a, 5, 1e-9) && near(b, 5, 1e-9)), 'the line of no cut and no fill runs along x = 5', r.zero.slice(0, 3));
  const r2 = SV.compareSurfaces(square(() => 0, { diag: 1 }), square((x) => 0.1 * x - 0.5, { diag: 0 }));
  ok(near(r2.fill, 12.5) && near(r2.cut, 12.5), 'the other diagonal on the base gives the same');
  ok(r.pieces.length > 0 && r.pieces.every((p) => p.d.every((v) => Math.abs(v) <= 0.5 + 1e-12)), 'pieces carry the depth at their corners');
}

section('Pyramid');
{
  const r = SV.compareSurfaces(flat(0), pyramid(3, 0));
  ok(near(r.fill, 100) && near(r.cut, 0), 'a pyramid over a flat base is 100 fill and no cut', [r.fill, r.cut]);
  ok(near(r.maxFill, 3), 'its highest point is 3');
  const r2 = SV.compareSurfaces(flat(0), pyramid(3, -1));
  ok(near(r2.fill, 56.25) && near(r2.cut, 56.25 - 100 / 3), 'with the base lowered by 1: fill 56.25, cut 22.9167', [r2.fill, r2.cut]);
  ok(near(r2.net, 100 / 3), 'net is 33.33 (the volume above the plane at −1, less the 100 of the box)');
  const r3 = SV.compareSurfaces(pyramid(3, -1), flat(0));
  ok(near(r3.cut, r2.fill) && near(r3.fill, r2.cut), 'swapping base and comparison swaps cut and fill');
}

section('Outlines');
{
  const base = flat(0), comp = square((x) => 0.1 * x - 0.5);
  const rect = [{ x: 2, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 10 }, { x: 2, y: 10 }];
  const r = SV.compareSurfaces(base, comp, { region: [rect] });
  ok(near(r.fill, 4.5) && near(r.cut, 4.5), 'inside a rectangle: 4.5 and 4.5', [r.fill, r.cut]);
  const r0 = SV.compareSurfaces(base, comp, { region: [rect.slice().reverse()] });
  ok(near(r0.fill, 4.5), 'an outline drawn clockwise gives the same');
  const up = square(() => 1), L = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 }, { x: 4, y: 4 }, { x: 4, y: 10 }, { x: 0, y: 10 }];
  const rl = SV.compareSurfaces(base, up, { region: [L] });
  ok(near(rl.fill, 64) && near(rl.fillArea, 64) && near(rl.cut, 0), 'an L-shaped outline (not convex): 64 over 64 of area', [rl.fill, rl.fillArea]);
  const bow = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
  const tiny = [{ x: 5, y: 5 }, { x: 5.0001, y: 5 }, { x: 5.0001, y: 5.0001 }, { x: 5, y: 5.0001 }];
  for (const method of ['prism', 'grid']) {
    const run = (poly, cell = 1) => SV.compareSurfaces(base, up, { region: [poly], method, cell });
    ok(run(bow).why === 'outline' && run(bow.slice(0, 2)).why === 'outline', method + ' refuses crossing or incomplete rings');
    ok(near(run(tiny, 0.00001).fill, 1e-8, 1e-12), method + ' accepts a small square inside a larger surface');
    ok(near(run([...L, L[0]]).fill, 64) && run([...L, L[0], L[0]]).why === 'outline'
      && run([L[0], ...L]).why === 'outline', method + ' removes only one terminal copy of the starting corner');
  }
  const closed = [...L, L[0]];
  ok(near(SV.walkPieces(base, up, () => {}, { region: [closed] }).fill, 64) && closed.length === 7, '3D uses the same ring and leaves its closure intact');
  ok(SV.compareSurfaces(base, up, { region: [[{ x: 50, y: 50 }, { x: 60, y: 50 }, { x: 60, y: 60 }]] }).why === 'empty', 'an outline off both surfaces says there is nothing');
  const far = square(() => 1, { ox: 20 });
  ok(SV.compareSurfaces(base, far).why === 'empty', 'surfaces that do not overlap say so');
  const half = square(() => 1, { ox: 5 });
  const rh = SV.compareSurfaces(base, half);
  ok(near(rh.fill, 50) && near(rh.area, 50), 'only where both exist is counted (the overlap of 5 x 10)', [rh.fill, rh.area]);
}

section('Prism overlap inside intersecting bounds');
{
  const base = surf([[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[0, 1, 2]]);
  const upper = (x) => surf([[10, 10, 1], [x, 10, 1], [10, x, 1]], [[0, 1, 2]]);
  const empty = (r) => !r.ok && r.why === 'empty' && r.net === undefined;
  ok(empty(SV.compareSurfaces(base, upper(6))), 'disjoint triangles have no common ground');
  ok(empty(SV.compareSurfaces(base, upper(0))), 'a shared edge has no area');
  ok(empty(SV.walkPieces(base, upper(6), () => {})), '3D also reports no common ground');
  ok(SV.compareSurfaces(base, base, { keep: false }).net === 0, 'unchanged ground is valid without stored pieces');
  const overlap = upper(-2);   // the strip between x + y = 8 and x + y = 10
  ok(near(SV.compareSurfaces(base, overlap).net, 18) && near(SV.compareSurfaces(overlap, base).net, -18), 'positive overlap keeps its sign');
}

section('Grid cells');
{
  const base = flat(0), comp = square((x) => 0.1 * x - 0.5);
  const g = SV.compareSurfaces(base, comp, { method: 'grid', cell: 0.1 });
  ok(g.method === 'grid' && near(g.cell, 0.1) && g.cells === 10000, 'a typed cell size is used and says how many cells', [g.cell, g.cells]);
  ok(near(g.cut, 12.5, 0.02) && near(g.fill, 12.5, 0.02), 'close to the exact numbers', [g.cut, g.fill]);
  const gp = SV.compareSurfaces(flat(0), pyramid(3, 0), { method: 'grid', cell: 0.05 });
  ok(near(gp.fill, 100, 1), 'a pyramid by grid is within 1 of 100', gp.fill);
  const auto = SV.compareSurfaces(base, comp, { method: 'grid' });
  ok(auto.cell > 0 && auto.cells > 1000, 'with no cell size one is chosen', [auto.cell, auto.cells]);
  const gv = gridVolume(base, comp, { cell: 0.1 });
  ok(near(g.cut, gv.cut, 1e-9) && near(g.fill, gv.fill, 1e-9) && g.cells === gv.cells, 'the same cut and fill as the Earthwork grid', [g.cut, gv.cut]);
  const huge = SV.compareSurfaces(base, comp, { method: 'grid', cell: 0.0001, keep: false });
  ok(!huge.ok && huge.why === 'limit' && huge.message.includes('larger'), 'an oversized typed grid asks for a larger cell without changing it');
}

section('Grid traversal limits');
{
  const grid = (x, y, w, h, cell) => {
    const rect = (z) => surf([[x, y, z], [x + w, y, z], [x + w, y + h, z], [x, y + h, z]], [[0, 1, 2], [0, 2, 3]]);
    return SV.compareSurfaces(rect(0), rect(1), { method: 'grid', cell, keep: false });
  };
  const strip = surf([[0, 0, 1], [1e8, 0, 1], [0, 0.001, 1]], [[0, 1, 2]]);
  const bins = strip.grid();
  ok(bins.nx * bins.ny === 1 && strip.locate(1, 0.0001), 'a skinny triangle stays searchable without building an oversized lookup grid');
  const thin = grid(500000, 5000000.49, 12, 0.02, 1);
  ok(thin.ok && thin.cell === 1 && thin.cells === 12 && thin.fill === 12, 'a thin strip containing grid centers keeps its requested resolution');
  const coarseMiss = grid(0, 0, 10, 10, 25);
  ok(!coarseMiss.ok && coarseMiss.why === 'empty' && coarseMiss.fill == null && coarseMiss.message.includes('smaller cell size'),
    'a manual grid with no samples cannot report zero fill', coarseMiss);
  const auto = grid(0, 0, 10, 10);
  ok(auto.ok && auto.cell === 0.02 && auto.cells === 250000 && auto.fill === 100, 'Auto keeps its usual grid target');
  for (const r of [grid(0, 0, 1e8, 0.001), grid(0, 0, 0.01, 40000, 0)]) {
    ok(!r.ok && r.why === 'narrow' && r.message.includes('Triangle prisms'), 'Auto declines a strip too thin for its cells', r);
  }
  const triangle = surf([[0, 10, 0], [10, 0, 0], [10, 10, 0]], [[0, 1, 2]]);
  const missed = SV.compareSurfaces(triangle, flat(1), { method: 'grid', region: [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }]] });
  ok(!missed.ok && missed.why === 'empty' && missed.message, 'Auto cannot report zero if no center samples both surfaces');
  // Four partial edge cells take the same strip from 4,000,000 to 4,000,004 visits.
  for (const [y, h, coarse] of [[0.0101, 0.0499 - 0.0101, 200], [0.01, 0.04, 600]]) {
    const aligned = grid(0, y, 10000, h, 0.01), shifted = grid(0.0025, y, 10000, h, 0.01);
    const chosen = grid(0.0025, y, 10000, h, 0.02);
    ok(aligned.ok && aligned.cells === 4000000 && near(aligned.fill, 400), 'exactly four million cells still fit', aligned);
    ok(!shifted.ok && shifted.why === 'limit' && shifted.fill == null, 'an extra column cannot silently change the volume', shifted);
    ok(chosen.ok && chosen.cell === 0.02 && near(chosen.fill, coarse), 'a deliberately coarser grid uses the chosen spacing', chosen);
  }
  for (const box of [
    [0, 0, 1e8, 0.001, 0.5], [0, 0, 0.001, 1e8, 0.5], [0.1, 0.1, 2000, 2000, 1],
    [0.0025, 0, 40000, 0.01, 0.01], [0, 0.0025, 0.01, 40000, 0.01, 0.01],
    [0.0025, 0.0099, 9000, 0.0402, 0.01], [0.0099, 0.0025, 0.0402, 9000, 0.01],
    [0.0025, 0.01, 15000, 0.0201, 0.01], [0, 0.3701, 11000, 0.41 - 0.3701, 0.01],
  ]) {
    const r = grid(...box);
    ok(!r.ok && r.why === 'limit' && r.message.includes('Triangle prisms'), 'typed grids count both rounded axes before sampling', r);
  }
  const edge = grid(0, 0.3701, 11000, 0.41 - 0.3701, 0.02);
  ok(edge.ok && edge.cells === 1100000 && edge.fill === 440, 'direct spacing keeps the TIN tolerance at 20.5 times 0.02');
  for (const [x, y, cell] of [[1e16, 0, 1], [0, -1e16, 1], [2 ** 52, 0, 1], [0, 0, Number.MIN_VALUE]]) {
    const r = grid(x, y, 16, 16, cell);
    ok(!r.ok && r.why === 'precision', 'unrepresentable cell centers or area stop before traversal at ' + [x, y, cell], r);
  }
  const distant = grid(1e16, 0, 16, 16, 4);
  ok(distant.ok && distant.cell === 4 && distant.fill === 256, 'a representable choice at large coordinates retains the volume');
  ok(!grid(0, 0, 10, 10, Number.MAX_VALUE).ok, 'a non-finite cell area cannot produce a report');
}

section('Shrink and swell');
{
  const r = SV.compareSurfaces(flat(0), pyramid(3, -1), { shrink: 10, swell: 25 });
  ok(near(r.cut, 56.25 - 100 / 3) && near(r.fill, 56.25), 'cut and fill in place do not change');
  ok(near(r.usable, 0.9 * r.cut) && near(r.loose, 1.25 * r.cut), 'usable after shrink 10% and loose after swell 25%');
  ok(near(r.netAfterShrink, r.usable - r.fill), 'net after shrink is usable cut minus fill');
  const z = SV.compareSurfaces(flat(0), pyramid(3, -1));
  ok(z.shrink === 0 && z.swell === 0 && near(z.usable, z.cut) && near(z.loose, z.cut), 'no factors: nothing changes');
  const bad = SV.compareSurfaces(flat(0), pyramid(3, -1), { shrink: -5, swell: 'x' });
  ok(bad.shrink === 0 && bad.swell === 0, 'junk factors are taken as none');
}

section('Far from the origin');
{
  const o = { ox: 5000000, oy: 4000000 };
  const r = SV.compareSurfaces(square(() => 0, o), square((x) => 0.1 * x - 0.5, o));
  ok(near(r.fill, 12.5, 1e-6) && near(r.cut, 12.5, 1e-6), 'a state-plane position gives the same volumes', [r.fill, r.cut]);
  const p = SV.compareSurfaces(flat(0, o), pyramid(3, -1, o));
  ok(near(p.fill, 56.25, 1e-6) && near(p.cut, 56.25 - 100 / 3, 1e-6), 'and the pyramid', [p.fill, p.cut]);
  const gz = SV.compareSurfaces(flat(0, o), square((x) => 0.1 * x - 0.5, o), { method: 'grid', cell: 0.1 });
  ok(near(gz.cut, 12.5, 0.02), 'and by grid');
}

section('Triangles of different shapes');
{
  // two irregular TINs of the same plane pair: any triangulation of planes gives the same volume
  const f = (x, y) => 0.03 * x - 0.02 * y + 1, h = (x, y) => 0.01 * x + 0.04 * y + 0.5;
  const P = [[0, 0], [10, 0], [10, 10], [0, 10], [3, 4], [7, 6], [5, 5], [2, 8], [8, 2]];
  const A = surf(P.map(([x, y]) => [x, y, f(x, y)]), [[0, 1, 8], [1, 2, 5], [2, 3, 7], [3, 0, 4], [0, 8, 4], [8, 1, 5], [4, 8, 6], [8, 5, 6], [5, 2, 7], [5, 7, 6], [7, 3, 4], [4, 6, 7]]);
  const B = square(h, { diag: 1 });
  const r = SV.compareSurfaces(A, B);
  // exact: d = h − f is a plane over the square; integrate by the corners' formula on the two sides of its zero line, with a fine grid as the reference
  const ref = SV.compareSurfaces(A, B, { method: 'grid', cell: 0.02, keep: false });
  ok(near(r.fill, ref.fill, 0.05) && near(r.cut, ref.cut, 0.05), 'an irregular base against a square comparison agrees with a fine grid', [r.fill, ref.fill, r.cut, ref.cut]);
  ok(near(r.fill - r.cut, ((h(0, 0) + h(10, 0) + h(10, 10) + h(0, 10)) / 4 - (f(0, 0) + f(10, 0) + f(10, 10) + f(0, 10)) / 4) * 100, 1e-9), 'net equals the mean difference of the planes × the area (exact)', [r.fill - r.cut]);
}

section('Depth bands');
{
  const b = SV.bands(3, 3);
  ok(b.step === 1 && b.edges.join() === '-3,-2,-1,0,1,2,3', 'a tidy step reaches the largest depth', b);
  ok(SV.bandOf(b, -0.2) === -1 && SV.bandOf(b, 0.2) === 0 && SV.bandOf(b, 2.9) === 2 && SV.bandOf(b, 99) === 2 && SV.bandOf(b, -99) === -3, 'a depth finds its band');
  const c = SV.bands(0, 0.4);
  ok(c.step === 0.1 && c.nc === 1 && c.nf === 4, 'only fill: one cut band is kept for the legend', c);
}

section('The table as CSV');
{
  const r = SV.compareSurfaces(flat(0), pyramid(3, -1), { shrink: 10, swell: 25 });
  const csv = SV.volumeCsv(r, { title: 'Test, "quoted"', base: 'Existing ground', comp: 'Survey = 2', outline: 'None', method: 'Triangle prisms', unitLen: 'ft', unitVol: 'cu ft', unitArea: 'sq ft', date: '2026-12-09' });
  const rows = SV.parseCsv(csv), get = (k) => rows.find((x) => x[0] === k);
  ok(rows[0].join('|') === 'Item|Value|Unit', 'a header row');
  ok(get('Title')[1] === 'Test, "quoted"', 'a comma and quotes in a name survive', get('Title'));
  ok(near(Number(get('Cut')[1]), r.cut, 5e-5) && near(Number(get('Fill')[1]), r.fill, 5e-5) && near(Number(get('Net (fill minus cut)')[1]), r.net, 5e-5), 'cut, fill and net read back to 4 decimals');
  ok(get('Cut')[2] === 'cu ft' && get('Cut area')[2] === 'sq ft' && get('Largest depth of cut')[2] === 'ft', 'units in their own column');
  ok(near(Number(get('Shrink')[1]), 10) && near(Number(get('Loose cut after swell')[1]), r.loose, 5e-5), 'shrink and swell are in the table');
  ok(rows.every((x) => x.length === 3), 'every row has three cells');
  ok(SV.parseCsv(SV.volumeCsv(r, { title: '=1+1', base: 'a', comp: 'b', outline: '', method: 'm', unitLen: 'ft', unitVol: 'v', unitArea: 'a' })).find((x) => x[0] === 'Title')[1] === '=1+1', 'a name that looks like a formula is read back as it was (quoted in the file)');
  ok(/"=1\+1"/.test(SV.volumeCsv(r, { title: '=1+1', base: 'a', comp: 'b', outline: '', method: 'm', unitLen: 'ft', unitVol: 'v', unitArea: 'a' })), 'and is quoted in the file');
}

section('In a project');
const plane = (x, y) => 100 + 0.02 * x + 0.01 * y;
function world() {
  const p = new Project();
  const pts = []; let n = 1;
  for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) pts.push({ n: String(n++), x: i * 10, y: j * 10, z: plane(i * 10, j * 10), d: 'GND' });
  p.setPoints(pts, 'grid');
  return p;
}
const reopen = (p) => Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
{
  const p = world();
  ok(!('volSurfaces' in p.toJSON()), 'a project with none writes no volSurfaces key');
  ok(p.volChoices().map((c) => c.key).join() === 'eg', 'only the existing ground to start with');
  // a survey of another date: the same ground 0.5 lower, as a TIN
  const g = p.eg().surface.toFaces();
  const ids = p.addExtraSurfaces('Add survey', [{ name: 'Survey 2', pts: g.pts.map((q) => ({ ...q, z: q.z - 0.5 })), faces: g.faces }]);
  ok(ids.length === 1 && p.volChoices().map((c) => c.key).join() === 'eg,' + ids[0], 'an extra surface is a choice', p.volChoices());
  const r = p.volCompare({ base: 'eg', comp: ids[0], method: 'prism' });
  ok(r.ok && near(r.cut, 0.5 * 80 * 80, 1e-6) && near(r.fill, 0), 'a survey 0.5 lower over 80 x 80: cut 3200', [r.cut, r.fill]);
  const steps = p.undoStack.length;
  const id = p.addVolSurface('Keep volume surface', { name: 'EG to Survey 2', base: 'eg', comp: ids[0], method: 'prism', shrink: 5 });
  ok(/^vs\d+$/.test(id) && p.volSurfaces().length === 1, 'kept with an id');
  ok(p.undoStack.length === steps + 1, 'ONE undo step');
  ok(near(p.volResult(id).usable, 0.95 * 3200, 1e-6), 'its result carries the shrink');
  const q = reopen(p);
  ok(q.volSurfaces().length === 1 && q.volSurfaces()[0].shrink === 5 && q.volSurfaces()[0].name === 'EG to Survey 2', 'kept through Save and reopen');
  ok(near(q.volResult(id).cut, 3200, 1e-6), 'and worked out again on the reopened project');
  ok(JSON.stringify(Object.keys(p.toJSON().volSurfaces[0]).sort()) === JSON.stringify(['base', 'comp', 'id', 'method', 'name', 'shrink', 'show'].sort()), 'only the definition is written, never triangles', Object.keys(p.toJSON().volSurfaces[0]));
  // a change in either surface updates the result
  const g2 = p.eg().surface.toFaces();
  p.addExtraSurfaces('Add another', [{ name: 'Lower', pts: g2.pts.map((q2) => ({ ...q2, z: q2.z - 1 })), faces: g2.faces }]);
  p.setVolSurface('Compare', id, { comp: p.volChoices().at(-1).key });
  ok(near(p.volResult(id).cut, 1.0 * 6400, 1e-6), 'compared with another surface: cut 6400');
  p.undo();
  ok(near(p.volResult(id).cut, 3200, 1e-6), 'undo puts the old comparison back');
  const cnt = p.volSurfaces().length;
  p.setVolSurface('Hide', id, { show: false });
  ok(p.volSurfaces()[0].show === false && reopen(p).volSurfaces()[0].show === false, 'hidden stays hidden through Save and reopen');
  p.removeVolSurface('Remove', id);
  ok(cnt === 1 && p.volSurfaces().length === 0 && !('volSurfaces' in p.toJSON()), 'removed, and the key is gone');
  p.undo();
  ok(p.volSurfaces().length === 1, 'a removal is one undo step');
  // the ground changes: the result follows
  const base0 = p.volResult(id).cut;
  p.setPoints(p.points.map((pt) => ({ ...pt, z: pt.z + 1 })), 'grid');
  ok(near(p.volResult(id).cut, base0 + 80 * 80 * 1, 1e-6), 'when the base ground changes the volume surface is worked out again', [base0, p.volResult(id).cut]);
  // a surface that is gone
  p.removeExtraSurface(ids[0]);
  ok(p.volResult(id)?.why === 'nosurface', 'a comparison with a surface that was removed says so, and keeps the definition', p.volResult(id));
  ok(p.volSurfaces().length === 1, 'the definition stays');
}
{
  const p = world();
  // outlines
  p.change('Parcel', (s) => { (s.parcels || (s.parcels = [])).push({ id: 'pc7', name: 'Lot 7', pts: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }, { x: 10, y: 40 }] }); });
  const g = p.eg().surface.toFaces();
  const ids = p.addExtraSurfaces('Add survey', [{ name: 'S', pts: g.pts.map((q) => ({ ...q, z: q.z + 2 })), faces: g.faces }]);
  const o = p.volOutlines();
  ok(o.some((x) => x.key === 'pcpc7' && x.name === 'Lot 7'), 'a parcel is an outline', o.map((x) => x.key));
  const r = p.volCompare({ base: 'eg', comp: ids[0], method: 'prism', outline: 'pcpc7' });
  ok(near(r.fill, 2 * 900, 1e-6) && near(r.fillArea, 900, 1e-6), 'inside the parcel: fill 1800 over 900', [r.fill, r.fillArea]);
  ok(p.volCompare({ base: 'eg', comp: ids[0], method: 'prism', outline: 'pcgone' }).why === 'nooutline', 'an outline that is gone says so');
  // the proposed ground against the existing ground, prism against grid
  p.change('Pad', (s) => s.pads.push({ id: 'p1', name: 'Pad A', pts: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }], z: 100.9, cut: 2, fill: 3 }));
  ok(p.volChoices().some((c) => c.key === 'fg'), 'the proposed ground is a choice once something grades');
  const e = p.volCompare({ base: 'eg', comp: 'fg', method: 'prism' });
  const v = p.volumes(0.2);
  ok(e.ok && e.cut > 0 && e.fill > 0, 'cut and fill between the existing and the proposed ground', [e.cut, e.fill]);
  ok(Math.abs(e.cut - v.cut) / v.cut < 0.02 && Math.abs(e.fill - v.fill) / v.fill < 0.02, 'within 2% of the Earthwork block (grid 0.2)', [e.cut, v.cut, e.fill, v.fill]);
  // junk
  const j = JSON.parse(JSON.stringify(p.toJSON()));
  j.volSurfaces = [{ id: 'vs1', name: 'ok\u0000x', base: 'eg', comp: 'fg', method: 'grid', cell: -3, shrink: 1e9, outline: '<script>' }, { id: 'zz', base: 'eg', comp: 'fg' }, { id: 'vs2', base: 'eg', comp: 'eg' }, { id: 'vs3', base: 'eg', comp: 'sf1', swell: 20, show: false, spots: true }, null, 5, { id: 'vs1', base: 'eg', comp: 'fg' }];
  const q = Project.fromJSON(j).project, vs = q.volSurfaces();
  ok(vs.length === 2 && vs[0].id === 'vs1' && vs[1].id === 'vs3', 'junk and repeats are left out', vs);
  ok(vs[0].method === 'grid' && !('cell' in vs[0]) && !('shrink' in vs[0]) && !('outline' in vs[0]) && !/\u0000/.test(vs[0].name), 'bad numbers and a bad outline are cleaned', vs[0]);
  ok(vs[1].swell === 20 && vs[1].show === false && vs[1].spots === true, 'good values are kept', vs[1]);
  // old file, no key
  const old = JSON.parse(JSON.stringify(world().toJSON())); delete old.volSurfaces;
  ok(Project.fromJSON(old).project.volSurfaces().length === 0, 'an old file opens with none');
}

section('Curved comparison outlines');
{
  // Unit depth makes both the fill and its footprint equal to the clipped plan area.
  const p = new Project();
  const [base, comp] = p.addExtraSurfaces('Planes', [0, 1].map((z) => ({ name: 'Level ' + z,
    pts: [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([x, y]) => ({ x, y, z })), faces: [[0, 1, 2], [0, 2, 3]] })));
  const circle = (n, dir) => Array.from({ length: n }, (_, i) => {
    const a = dir * i * 2 * Math.PI / n;
    return { x: 10 * Math.cos(a), y: 10 * Math.sin(a), b: dir * Math.tan(Math.PI / (2 * n)) };
  });
  const disk4 = [[10, 0], [0, 10], [-10, 0], [0, -10]].map(([x, y]) => ({ x, y, b: Math.tan(Math.PI / 8) }));
  const shapes = [disk4, circle(2, -1), circle(144, -1),
    [[-10, -10], [10, -10], [10, 0], [0, 0], [0, 10], [-10, 10]].map(([x, y]) => ({ x, y })),
    [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10, b: -1 }]];
  p.change('Outlines', (s) => {
    s.parcels = shapes.map((pts, i) => ({ id: 'r' + i, name: 'Parcel ' + i, pts }));
    s.features = shapes.map((pts, i) => ({ id: 'f' + i, name: 'Line ' + i, use: 'off', closed: true, pts: pts.map((v) => ({ ...v, z: 7 })) }));
    s.features.push({ ...s.features[3], id: 'f5', closed: false });
    s.parcels.push({ id: 'r5', pts: [{ x: -10, y: 0 }, { x: 10, y: 0, b: 1 }] },
      { id: 'r6', pts: [{ x: -10, y: 0 }, { x: 10, y: 0, b: 1e-6 }] });
  });
  const disk = 100 * Math.PI, band = 2 * Math.PI * 10 * 0.01; // perimeter times the terrain chord tolerance
  const authored = (q) => JSON.stringify([...q.state.parcels, ...q.state.features].map((o) => o.pts.map(({ x, y, b, z }) => [x, y, b, z])));
  const before = authored(p);
  for (const prefix of ['pcr', 'ftf']) {
    const run = (i, cell) => p.volCompare({ base, comp, outline: prefix + i, method: cell ? 'grid' : 'prism', cell }, { keep: false });
    const prism = run(0), coarse = run(0, 2), fine = run(0, 0.1), dense = run(2);
    ok(near(prism.fill, disk, band) && near(prism.fillArea, prism.fill), prefix + ' four quarter arcs enclose a disk', prism.fill);
    ok(near(fine.fill, disk, band) && near(fine.fillArea, fine.fill) && Math.abs(fine.fill - prism.fill) < Math.abs(coarse.fill - prism.fill),
      prefix + ' finer grid approaches the prism result', [coarse.fill, fine.fill]);
    ok(near(run(1).fill, prism.fill) && near(run(1, 0.1).fill, fine.fill), prefix + ' two clockwise semicircles give the same disk');
    ok(near(dense.fill, disk, band) && Math.abs(dense.fill - disk) < Math.abs(prism.fill - disk), prefix + ' denser clockwise arcs converge on the analytic area');
    ok(near(run(3).fill, 300) && near(run(3, 1).fill, 300), prefix + ' straight concave outline is unchanged');
    ok(near(run(4).fill, 400 - disk / 2, band / 2) && near(run(4, 0.1).fill, 400 - disk / 2, band / 2), prefix + ' inward closing arc removes half a disk');
    for (const method of ['prism', 'grid']) {
      const id = p.addVolSurface('Compare', { base: comp, comp: base, method, cell: 0.1, outline: prefix + '1' });
      const saved = reopen(p).volResult(id);
      ok(near(saved.cut, method === 'grid' ? fine.fill : prism.fill) && near(saved.cutArea, saved.cut) && near(saved.fill, 0),
        prefix + ' ' + method + ' reverse comparison retains the curved outline on reopen');
    }
  }
  ok(near(p.volCompare({ base, comp, outline: 'pcr5' }).fill, disk / 2, band / 2), 'a parcel with one semicircle and its diameter');
  for (const method of ['prism', 'grid']) {
    ok(p.volCompare({ base, comp, outline: 'ftf5', method }).why === 'nooutline', method + ' excludes open lines');
    ok(p.volCompare({ base, comp, outline: 'pcr6', method }).why === 'outline', method + ' reports an outline too thin to tessellate instead of dropping the selection');
  }
  ok(authored(p) === before && authored(reopen(p)) === before, 'comparison and reopen preserve original vertices, bulges and elevations');
  const rec = { base, comp, outline: 'pcr0', method: 'prism' };
  const initial = p.volCompare(rec);
  p.change('Remove arcs', (s) => { for (const v of s.parcels[0].pts) delete v.b; });
  ok(near(initial.fill, disk, band) && near(p.volCompare(rec).fill, 200), 'changing only the bulges invalidates the cached region');
  p.undo();
  ok(near(p.volCompare(rec).fill, disk, band), 'undo restores the curved comparison');

  const deed = parseCalls('C R 10 D 270 left CB S 45 W\nC R 10 D 90 left CB N 45 E');
  const major = runCalls({ x: 10, y: 0 }, deed.calls).pts.slice(0, -1);
  const rings = [major, major.map((v, i) => ({ ...v, b: -major[1 - i].b })),
    [{ x: -10, y: 0, b: 1 }, { x: 10, y: 0, b: -1 }],
    [{ x: -10, y: 0, b: -1 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: -10, y: 5 }]];
  p.change('Deed and invalid rings', (s) => {
    for (const [i, pts] of rings.entries()) {
      s.parcels.push({ id: 'r' + (10 + i), pts });
      s.features.push({ id: 'f' + (10 + i), use: 'off', closed: true, pts: pts.map((q) => ({ ...q, z: 0 })) });
    }
  });
  for (const prefix of ['pcr', 'ftf']) for (const method of ['prism', 'grid']) {
    for (const i of [10, 11, 12, 13]) {
      const outline = prefix + i, id = p.addVolSurface('Compare', { base, comp, outline, method, cell: 0.1 });
      const live = p.volResult(id), saved = reopen(p).volResult(id);
      if (i < 12) ok(near(live.fill, disk, band) && near(saved.fill, live.fill), method + ' keeps major arc ' + outline + ' on reopen', [live.fill, saved.fill]);
      else ok(live.why === 'outline' && saved.why === 'outline', method + ' refuses retraced or crossing arcs ' + outline + ' before and after reopen', [live.fill, saved.fill]);
    }
  }

  // Straighten either semicircle in the editor. Only the second straightening removes the enclosure.
  for (const i of [0, 1]) {
    const q = reopen(p);
    const straighten = (k) => q.change('Straighten', (s) => { s.features[1] = setArc(s.features[1], k, 0); });
    straighten(i);
    for (const method of ['prism', 'grid']) {
      const id = q.addVolSurface('D', { base, comp, method, cell: 0.1, outline: 'ftf1' });
      const live = q.volResult(id), saved = reopen(q).volResult(id);
      ok(near(live.fill, disk / 2, band / 2) && near(saved.fill, live.fill), method + ' keeps the half disk on reopen after straightening segment ' + i, [live.fill, saved.fill, saved.why]);
    }
    straighten(1 - i);
    ok([q, reopen(q)].every((r) => r.volCompare({ ...rec, outline: 'ftf1' }).why === 'nooutline'), 'two straight segments cannot enclose a comparison');
  }
}

section('Survey coordinates and explicit closure');
for (const [e, n] of [[0, 0], [500000, 5000000]]) {
  const p = new Project(), xy = (x, y) => ({ x: e + x, y: n + y });
  const [base, comp] = p.addExtraSurfaces('Planes', [0, 1].map((z) => ({ name: 'Level ' + z,
    pts: [xy(-20, -20), xy(20, -20), xy(20, 20), xy(-20, 20)].map((q) => ({ ...q, z })), faces: [[0, 1, 2], [0, 2, 3]] })));
  const square = [xy(0, 0), xy(10, 0), xy(10, 10), xy(0, 10), xy(0, 0)];
  const line = { id: 'f1', name: 'Arc', use: 'off', closed: true, pts: [xy(0, 0), xy(12, 15)].map((q) => ({ ...q, z: 1 })) };
  const retraced = setArc(setArc(line, 0, 50, true), 1, 50, false);
  p.change('Outlines', (s) => {
    s.surface.boundary = square;
    s.features = [retraced];
    const [a, b] = retraced.pts.map(({ x, y, b }) => ({ x, y, b }));
    s.parcels = [{ id: 'r1', pts: [a, b] }, { id: 'r2', pts: [a, { ...b, b: b.b + Number.EPSILON }, xy(0, 0)] }];
  });
  for (const method of ['prism', 'grid']) {
    const rec = { base, comp, method, cell: 0.1 };
    const id = p.addVolSurface('Square', { ...rec, outline: 'boundary' });
    const q = reopen(p);
    ok(near(p.volResult(id).fill, 100) && near(q.volResult(id).fill, 100) && q.state.surface.boundary.length === 5,
      method + ' accepts one explicit closing point without changing the saved boundary at ' + e);
    for (const outline of ['pcr1', 'pcr2', 'ftf1']) {
      const run = (r) => r.volCompare({ ...rec, outline });
      ok(run(p).why === 'outline' && run(q).why === 'outline', method + ' refuses opposite 50 m arcs at ' + e + ' for ' + outline);
    }
    const run = () => p.volCompare({ ...rec, outline: 'ftf1' });
    p.change('Narrow lens', (s) => { s.features[0] = setArc(retraced, 1, 49, false); });
    const narrow = run();
    p.undo();
    ok(narrow.ok && narrow.fill > 0 && narrow.fill < 1 && run().why === 'outline', method + ' rechecks a narrow lens and its undo at ' + e, narrow.fill);
  }
}

section('TIN coverage and unchanged ground');
{
  const pts = [[0, 0], [10, 0], [10, 10], [0, 10], [4, 4], [6, 4], [6, 6], [4, 6]].map(([x, y]) => [x, y, 0]);
  const repeated = surf(pts, [[0, 1, 2], [0, 2, 3], [2, 1, 0]]);
  const crossing = surf(pts, [[0, 1, 2], [1, 2, 3]]); // overlap and gap of equal area
  const ring = surf(pts, [[0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]);
  const base = flat(0), up = flat(1), same = flat(0, { diag: 1 });
  const invalid = (r) => !r.ok && r.why === 'invalid' && r.cut === undefined && r.fill === undefined;
  for (const method of ['prism', 'grid']) {
    const opts = { method, cell: 1 };
    for (const [a, b] of [[repeated, up], [up, repeated], [crossing, up], [up, crossing]]) {
      const r = SV.compareSurfaces(a, b, opts);
      ok(invalid(r), method + ': reject internal overlap in either mesh', [r.why, r.cut, r.fill]);
    }
    const hole = SV.compareSurfaces(ring, up, opts);
    ok(hole.ok && near(hole.fillArea, 96) && near(hole.fill, 96), method + ': shared edges are legal and the hole stays empty');
    const zero = SV.compareSurfaces(base, same, opts);
    ok(zero.ok && zero.cut === 0 && zero.fill === 0 && zero.cutArea === 0 && zero.fillArea === 0 && zero.area === 0,
      method + ': unchanged ground has no cut or fill area', [zero.cutArea, zero.fillArea, zero.area]);
    const rows = Object.fromEntries(SV.parseCsv(SV.volumeCsv(zero, {})));
    ok(rows['Cut area'] === '0.0000' && rows['Fill area'] === '0.0000', method + ': CSV excludes unchanged areas');
    for (const z of [() => 100, (x, y) => 1.2 * x + 0.037 * y]) {
      const level = SV.compareSurfaces(square(z), square(z, { diag: 1 }), opts);
      ok(level.ok && level.area === 0 && level.cut === 0 && level.fill === 0,
        method + ': interpolation roundoff is not earthwork', [level.cutArea, level.fillArea]);
    }
    const shallow = SV.compareSurfaces(flat(100), flat(100 + 1e-9), opts);
    ok(near(shallow.fillArea, 100) && near(shallow.fill, 1e-7, 1e-11), method + ': real shallow fill survives');
    const split = SV.compareSurfaces(base, square((x) => x - 5), opts);
    ok(near(split.cutArea, 50) && near(split.fillArea, 50) && near(split.cut, 125) && near(split.fill, 125),
      method + ': a crossing still counts both sides');
  }
  let covered = 0;
  const visit = (xy, d, a, b, cx, cy, i, j, area) => { covered += area; };
  ok(invalid(SV.walkPieces(up, crossing, visit)) && covered === 0, '3D rejects overlap before drawing any pieces');
  covered = 0;
  const walked = SV.walkPieces(base, same, visit);
  ok(walked.ok && near(covered, 100) && walked.cutArea === 0 && walked.fillArea === 0, '3D sees unchanged ground once', covered);
  const half = SV.compareSurfaces(base, square((x, y) => x > y ? 3 : 0));
  ok(near(half.fill, 50) && near(half.fillArea, 50) && half.cutArea === 0, 'an unchanged face beside fill is neutral');

  const p = new Project();
  const [a, b] = p.addExtraSurfaces('Surveys', [{ name: 'Repeated', ...repeated.toFaces() }, { name: 'Upper', ...up.toFaces() }]);
  const rec = { base: a, comp: b, method: 'prism' };
  const r = p.volCompare(rec);
  ok(invalid(r) && r.message === I18N.t('cv.tin.invalid'), 'an invalid imported mesh explains the failure in the panel');
  const id = p.addVolSurface('Saved definition', rec);
  ok(invalid(reopen(p).volResult(id)), 'a reopened comparison cannot report invalid quantities');
}

section('Coincident slopes crossing zero elevation');
{
  const vertices = [[0, 0, -3], [200, 0, 57], [200, 200, 63.6], [0, 200, 3.6]];
  const faces = [[0, 1, 2], [0, 2, 3]], rotated = [[1, 2, 0], [2, 3, 0]];
  const a = surf(vertices, faces), b = surf(vertices, rotated), other = surf(vertices, [[0, 1, 3], [1, 2, 3]]);
  const level = (r) => r.ok && r.cut === 0 && r.fill === 0 && r.cutArea === 0 && r.fillArea === 0 && r.area === 0;
  const { cutFillMeshes } = await imp('cutfill-3d.js');
  for (const [base, comp] of [[a, b], [b, a], [a, other]]) {
    for (const method of ['prism', 'grid']) {
      const r = SV.compareSurfaces(base, comp, { method, cell: 4 });
      ok(level(r) && r.pieces.every((p) => p.d.every((z) => z === 0)),
        method + ': changing the starting vertex or diagonal is neutral', [r.cutArea, r.fillArea, r.net]);
    }
    const view = cutFillMeshes(base, comp, { origin: { x: 0, y: 0, z: 0 }, exag: 1 });
    ok(view.ok && [view.meshes.eg, view.meshes.fg].every((m) => m.depth.length && m.depth.every((d) => d === 0)),
      '3D shows the same zero depths');
  }
  const thin = [[0, 0, -3], [200.1, 199.2, 57], [12.3, 12.7, 63.6]];
  const narrow = surf(thin, [[0, 1, 2]]), cycled = surf(thin, [[1, 2, 0]]);
  for (const method of ['prism', 'grid']) {
    const r = SV.compareSurfaces(narrow, cycled, { method, cell: 4 });
    ok(level(r) && r.pieces.length > 0, method + ': a thin oblique face is independent of its starting vertex', r.area);
  }
  ok(cycled.tris.join() === '1,2,0', 'comparison leaves authored face order intact');
  const shifted = surf(vertices.map(([x, y, z]) => [x, y, z + 1e-9]), rotated);
  const tilted = surf(vertices.map(([x, y, z]) => [x, y, z + (x - 100) * 1e-9]), rotated);
  for (const method of ['prism', 'grid']) {
    const opts = { method, cell: 4 };
    const up = SV.compareSurfaces(a, shifted, opts), down = SV.compareSurfaces(shifted, a, opts);
    ok(near(up.fillArea, 40000) && near(down.cutArea, 40000) && near(up.fill, 4e-5) && near(down.cut, 4e-5),
      method + ': a one-billionth vertical shift still counts across the whole slope');
    const r = SV.compareSurfaces(a, tilted, opts);
    ok(near(r.cutArea, 20000, 0.01) && near(r.fillArea, 20000, 0.01) && near(r.cut, 0.001) && near(r.fill, 0.001),
      method + ': a genuine shallow crossing still splits the slope');
  }
  const p = new Project();
  const [base, comp, raised] = p.addExtraSurfaces('Surveys', [a, b, shifted].map((s, i) => ({ name: 'Survey ' + i, ...s.toFaces() })));
  const id = p.addVolSurface('Compare', { base, comp, method: 'prism' });
  ok(level(p.volResult(id)), 'the saved prism comparison is neutral');
  p.setVolSurface('Change', id, { comp: raised });
  ok(near(p.volResult(id).fillArea, 40000), 'a real change updates the saved result');
  p.undo();
  ok(level(p.volResult(id)), 'undo restores neutral coverage');
  p.setVolSurface('Grid', id, { method: 'grid', cell: 4 });
  const saved = reopen(p).volResult(id), rows = Object.fromEntries(SV.parseCsv(SV.volumeCsv(saved, {})));
  ok(level(saved) && rows['Cut area'] === '0.0000' && rows['Fill area'] === '0.0000', 'reopened grid and CSV stay neutral');
}

section('Named TIN revisions and source compatibility');
{
  const { applyIfcImport } = await imp('ifc-civil-read.js');
  const { setCatalog, byCode, crsFromEntry } = await imp('crs.js');
  const square = (z, verticalDatum = 'NAVD88') => ({
    pts: [[0, 0], [10, 0], [10, 10], [0, 10]].map(([x, y]) => ({ x, y, z })),
    faces: [[0, 1, 2], [0, 2, 3]], sourceVertical: { verticalDatum },
  });
  const site = (datum) => {
    const p = new Project();
    p.state.units = 'm';
    p.setTin('Ground', square(100), (s) => { s.surface.name = 'EG'; });
    p.addExtraSurfaces('Survey', [{ name: 'FG', ...square(110, datum) }]);
    return p;
  };
  const rec = { name: 'Survey', base: 'eg', comp: 'sf1', method: 'prism' };
  const revision = (p, z, georef = {}) => applyIfcImport(p, {
    units: 'm', georef: { verticalDatum: 'NAVD88', ...georef }, alignments: [], refs: [],
    surfaces: [{ id: 'terrain', name: 'FG', ...square(z) }],
  }, { refs: false });
  const blocked = (r) => r?.ok === false && r.why === 'incompatible' && !!r.message && !('net' in r);
  const p = site(), id = p.addVolSurface('Save', rec);
  const steps = p.undoStack.length;
  const matches = (q, key, net) => q.volSurfaces()[0].comp === key && q.xtins.has(key) && near(q.volResult(id)?.net, net);
  const seen = [];
  const off = p.on(() => seen.push(matches(p, 'sf3', 1200)));
  revision(p, 112);
  off();
  ok(seen.length === 1 && seen[0] && p.undoStack.length === steps + 1, 'the first change notification sees the replacement TIN and comparison together');
  p.undo();
  ok(matches(p, 'sf1', 1000), 'undo restores both the original TIN and comparison');
  p.redo();
  ok(matches(p, 'sf3', 1200) && matches(reopen(p), 'sf3', 1200), 'redo and native reopen keep the revised comparison');
  const other = p.addExtraSurfaces('Other', [{ name: 'Other', ...square(105) }])[0];
  const reverse = p.addVolSurface('Reverse', { ...rec, base: 'sf3', comp: other, show: false, method: 'grid', cell: 1 });
  const fixed = p.addVolSurface('Unrelated', { ...rec, comp: other });
  revision(p, 115);
  const updated = p.extraList().find((m) => m.name === 'FG').id;
  ok(matches(p, updated, 1500) && near(p.volResult(reverse)?.net, -1000) && near(p.volResult(fixed)?.net, 500),
    'all matching base and comparison references follow a second revision, leaving unrelated definitions alone');

  const bad = site('NGVD29'), saved = bad.addVolSurface('Existing definition', rec);
  for (const q of [bad, reopen(bad)]) {
    ok(blocked(q.volResult(saved)) && blocked(q.volCompare({ ...rec, base: 'sf1', comp: 'eg', method: 'grid', cell: 1 }, { keep: false })),
      'mismatched vertical datums block saved and reversed grid results, including on reopen');
  }
  const [extra] = bad.addExtraSurfaces('Other', [{ name: 'Other', ...square(105) }]);
  ok(blocked(bad.volCompare({ ...rec, base: extra })), 'two extras must also have compatible datums');
  bad.change('Pad', (s) => s.pads.push({ id: 'p1', name: 'Pad', pts: [{ x: 4, y: 4 }, { x: 6, y: 4 }, { x: 6, y: 6 }, { x: 4, y: 6 }], z: 101, cut: 1, fill: 1 }));
  ok(blocked(bad.volCompare({ ...rec, base: 'fg' })), 'proposed ground inherits the ground elevation datum');
  const q = site('  navd88 height  '), a = q.state.surface.tin, b = q.xtins.get('sf1');
  const basis = (tin, fields) => q.tinVolumeSources.set(tin, { generation: q.documentGeneration, ...fields });
  q.tinVolumeSources = new WeakMap();
  ok(near(q.volCompare(rec).net, 1000), 'matching normalized datums allow 1,000 cubic meters');
  basis(a, { zone: '11N' }); basis(b, { zone: '12N' });
  ok(blocked(q.volCompare(rec)), 'a grid change blocks an already cached comparison');
  basis(a, { coordinateSystem: { epsgCode: 32611 } }); basis(b, { coordinateSystem: { epsgCode: 32612 } });
  ok(blocked(q.volCompare(rec)), 'no unchecked result while the coordinate catalog is unavailable');
  setCatalog(JSON.parse(fs.readFileSync(path.join(APP, 'crs-db.json'), 'utf8')));
  ok(blocked(q.volCompare(rec)), 'different EPSG grids block the comparison');
  basis(b, { coordinateSystem: { epsgCode: 32611 } });
  ok(near(q.volCompare(rec).net, 1000), 'the same EPSG grid permits the comparison');
  q.state.crs = crsFromEntry(byCode(32612));
  ok(blocked(q.volCompare(rec)), 'the declared project grid must also match');
  q.state.crs = null;
  basis(b, { convertedUnit: 'ft' });
  ok(blocked(q.volCompare(rec)), 'converted source units must match');
  basis(a, { geodeticDatum: 'NAD83' }); basis(b, { geodeticDatum: 'WGS84' });
  ok(blocked(q.volCompare(rec)), 'different horizontal datums block the comparison');
  basis(a, { projection: 'UTM' }); basis(b, { projection: 'Lambert' });
  ok(blocked(q.volCompare(rec)), 'different map projections block the comparison');
  basis(b, { linearUnit: 'foot' });
  ok(blocked(q.volCompare(rec)), 'unconverted LandXML coordinates must be in the project unit');
  q.documentGeneration++;
  ok(near(q.volCompare(rec).net, 1000), 'old document declarations cannot block a new document');

  const fresh = new Project();
  fresh.state.units = 'm';
  const source = { units: 'm', georef: { crs: 'EPSG:32611' }, alignments: [], refs: [],
    surfaces: [{ id: 'ground', name: 'EG', ...square(100) }, { id: 'grade', name: 'FG', ...square(110) }] };
  applyIfcImport(fresh, source, { eg: 0, refs: false });
  ok(near(fresh.volCompare(rec).net, 1000), 'new ground and extra TIN from the same grid can be compared');
  fresh.state.crs = crsFromEntry(byCode(32612));
  ok(blocked(fresh.volCompare(rec)), 'the new TINs retain their IFC source grid');

  const imported = site();
  const savedId = imported.addVolSurface('Save', rec);
  imported.tinVolumeSources = new WeakMap([[imported.state.surface.tin, { generation: imported.documentGeneration, zone: '11N' }]]);
  let first;
  const stop = imported.on(() => { first = imported.volResult(savedId); });
  revision(imported, 112, { zone: '12N' });
  stop();
  ok(blocked(first) && blocked(imported.volResult(savedId)), 'a replacement grid is checked before a listener can publish totals');
  imported.undo();
  ok(near(imported.volResult(savedId).net, 1000), 'undo removes the incompatible replacement');
  imported.redo();
  ok(blocked(imported.volResult(savedId)), 'redo restores its grid guard');
}


section('FX.1205: cut area + fill area never exceed the overlap of the two surfaces; volumes match a fine hand sum');
{
  // two rolling grids of different extent and offset: base 0..300 x 0..200, comparison 60..420 x 40..260 -> overlap 240 x 160 = 38,400
  const grid = (x0, y0, w, h, nx, ny, f) => {
    const pts = [], faces = [];
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const x = x0 + (w * i) / nx, y = y0 + (h * j) / ny; pts.push([x, y, f(x, y)]); }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1; faces.push([a, b, d], [a, d, c]); }
    return surf(pts, faces);
  };
  const fb = (x, y) => 10 + 0.02 * x + 1.5 * Math.sin(x / 37) * Math.cos(y / 41);
  const fc = (x, y) => 10 + 0.02 * x + 1.5 * Math.sin(x / 37) * Math.cos(y / 41) + 0.8 * Math.sin((x + y) / 53) - 0.3;
  const base = grid(0, 0, 300, 200, 60, 40, fb), comp = grid(60, 40, 360, 220, 72, 44, fc);
  const overlap = 240 * 160;
  const r = SV.compareSurfaces(base, comp, { method: 'prism' });
  ok(r.ok && r.cutArea + r.fillArea <= overlap + 1e-6 && near(r.cutArea + r.fillArea, overlap, 1e-4), 'cut area + fill area = the overlap, not more', [r.cutArea, r.fillArea, overlap]);
  ok(r.cutArea < overlap && r.fillArea < overlap && r.cutArea > 0 && r.fillArea > 0, 'each on its own is less than the overlap', [r.cutArea, r.fillArea]);
  // an independent sum: bilinear-free midpoint sampling of the true height difference on a fine grid (both surfaces are piecewise-planar, so the
  // difference of the node-interpolated heights is what is sampled via compareSurfaces grid method at a fine cell)
  const g = SV.compareSurfaces(base, comp, { method: 'grid', cell: 1 });
  ok(near(g.cut, r.cut, r.cut * 0.01) && near(g.fill, r.fill, r.fill * 0.01), 'the grid method at cell 1 agrees within 1%', [g.cut, r.cut, g.fill, r.fill]);
  ok(near(g.cutArea + g.fillArea, overlap, overlap * 0.02), 'the grid areas add to the overlap within 2%', [g.cutArea, g.fillArea]);
  // a site outline smaller than the overlap bounds every area by the site
  const site = [{ x: 100, y: 60 }, { x: 300, y: 60 }, { x: 300, y: 180 }, { x: 100, y: 180 }];
  const rs = SV.compareSurfaces(base, comp, { method: 'prism', region: [site] });
  ok(rs.ok && near(rs.cutArea + rs.fillArea, 200 * 120, 1e-4), 'inside a site outline of 24,000 the areas add to 24,000', [rs.cutArea, rs.fillArea]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
