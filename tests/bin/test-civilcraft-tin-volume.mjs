#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const site = fileURLToPath(new URL('../public_html/', import.meta.url));
const app = path.join(site, 'assets/apps/civilcraft/dev');
const { imports } = JSON.parse(fs.readFileSync(path.join(app, 'manifest.json'), 'utf8'));
registerHooks({
  resolve(spec, context, next) {
    const target = imports[spec];
    return target ? { url: pathToFileURL(path.join(site, target)).href, shortCircuit: true } : next(spec, context);
  },
});
const load = (f) => import(pathToFileURL(path.join(app, f)).href);
const { surfaceFromFaces } = await load('tin.js');
const { compareTinVolumes } = await load('grading.js');
assert.equal(typeof compareTinVolumes, 'function', 'the grading module exposes the read-only two-TIN takeoff');

function mesh(xs, ys, elevation, { skip = () => false, flip = false, x0 = 2000000, y0 = 700000 } = {}) {
  const pts = ys.flatMap((y) => xs.map((x) => ({ x: x + x0, y: y + y0, z: elevation(x, y) }))), faces = [];
  for (let j = 0; j < ys.length - 1; j++) for (let i = 0; i < xs.length - 1; i++) {
    if (skip(i, j)) continue;
    const a = j * xs.length + i, b = a + 1, c = a + xs.length, d = c + 1;
    faces.push(...(flip ? [[a, b, d], [a, d, c]] : [[a, b, c], [b, d, c]]));
  }
  return surfaceFromFaces({ pts, faces }).surface;
}

function check(name, actual, expected) {
  for (const [key, value] of Object.entries(expected)) {
    if (typeof value === 'number') assert.ok(Math.abs(actual[key] - value) <= 1e-12 * Math.max(1, Math.abs(value)),
      name + ' / ' + key + ': expected ' + value + ', got ' + actual[key]);
    else assert.equal(actual[key], value, name + ' / ' + key);
  }
  console.log('  ok ' + name);
}

const xy = [0, 10];
const z = (x, y) => 100 + x / 4 + y / 8;
const base = mesh(xy, xy, z);
const grade = mesh(xy, xy, (x, y) => z(x, y) + x - 3, { flip: true });
// With depth x - 3, the cut and fill wedges have widths 3 and 7 and run 10 units.
check('intersecting planes with opposite triangulation', await compareTinVolumes(base, grade),
  { status: 'ok', cut: 45, fill: 245, net: 200, coveredArea: 100, excludedArea: 0, totalArea: 100 });
check('swapping named TINs swaps cut and fill', await compareTinVolumes(grade, base),
  { status: 'ok', cut: 245, fill: 45, net: -200, coveredArea: 100, excludedArea: 0, totalArea: 100 });
check('equal elevations over common coverage are a genuine zero', await compareTinVolumes(base, mesh(xy, xy, z, { flip: true })),
  { status: 'ok', cut: 0, fill: 0, net: 0, coveredArea: 100, excludedArea: 0 });
check('disjoint rectangles', await compareTinVolumes(base, mesh([20, 30], xy, z)),
  { status: 'no-overlap', cut: undefined, fill: undefined, net: undefined, coveredArea: 0, excludedArea: 200, totalArea: 200 });
const pts = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 0, y: 10, z: 0 }, { x: 10, y: 10, z: 0 }];
check('faces with coincident bounds that touch only along an edge',
  await compareTinVolumes(surfaceFromFaces({ pts, faces: [[0, 1, 2]] }).surface, surfaceFromFaces({ pts, faces: [[1, 3, 2]] }).surface),
  { status: 'no-overlap', cut: undefined, coveredArea: 0, excludedArea: 100, totalArea: 100 });
const xyFace = (points, z) => surfaceFromFaces({ pts: points.map(([x, y]) => ({ x, y, z })), faces: [[0, 1, 2]] }).surface;
const edgeA = [829, 178], edgeB = [-612, -758];
check('a shared non-axis-aligned edge contributes no area',
  await compareTinVolumes(xyFace([edgeA, edgeB, [-493, 884]], 0), xyFace([edgeB, edgeA, [880, 154]], 2)),
  { status: 'no-overlap', cut: undefined, coveredArea: 0 });
const repeated = surfaceFromFaces({ pts: [
  { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 0, y: 10, z: 0 },
  { x: 0, y: 0, z: 1 }, { x: 10, y: 0, z: 1 }, { x: 0, y: 10, z: 1 },
], faces: [[0, 1, 2], [3, 4, 5]] }).surface;
const across = xyFace([[8, 0], [28, 0], [8, 20]], 2);
check('partially covered TIN with internal overlapping faces is refused', await compareTinVolumes(repeated, across),
  { status: 'invalid', fill: undefined, coveredArea: undefined });
check('internal overlapping faces are also refused in the second TIN', await compareTinVolumes(across, repeated),
  { status: 'invalid', cut: undefined });
const coarse = xyFace([[0, 0], [10000, 0], [0, 10000]], 0);
const fine = xyFace([[245.42, 433.13], [245.42999999999998, 433.135], [245.42499999999998, 433.13]], 2);
const fineArea = 0.000012499999999977263;
check('a fine contained face retains its coverage against a coarse TIN', await compareTinVolumes(coarse, fine),
  { status: 'ok', coveredArea: fineArea, totalArea: 50000000, cut: 0, fill: 2 * fineArea });
check('reversing a fine and coarse TIN preserves the footprint and reverses the sign', await compareTinVolumes(fine, coarse),
  { status: 'ok', coveredArea: fineArea, totalArea: 50000000, cut: 2 * fineArea, fill: 0 });
check('partial coverage uses the area of the union', await compareTinVolumes(base, mesh([5, 15], xy, (x, y) => z(x, y) + 3)),
  { status: 'ok', cut: 0, fill: 150, net: 150, coveredArea: 50, excludedArea: 100, totalArea: 150 });
const ringCoords = [0, 4, 6, 10], hole = { skip: (i, j) => i === 1 && j === 1 };
check('a hole excludes its actual area and volume', await compareTinVolumes(base, mesh(ringCoords, ringCoords, (x, y) => z(x, y) + 2, hole)),
  { status: 'ok', cut: 0, fill: 192, net: 192, coveredArea: 96, excludedArea: 4, totalArea: 100 });
check('a hole missing from both surfaces is outside their combined footprint',
  await compareTinVolumes(mesh(ringCoords, ringCoords, z, hole), mesh(ringCoords, ringCoords, (x, y) => z(x, y) + 2, hole)),
  { status: 'ok', cut: 0, fill: 192, net: 192, coveredArea: 96, excludedArea: 0, totalArea: 96 });
// Independent closed-form cases used to verify the app's report after LandXML Open.
const crest = (x, y) => x === 2 && y === 2 ? 2 : 0;
const x2 = [0, 2];
check('opposite crease directions give a pyramid of volume 4/3',
  await compareTinVolumes(mesh(x2, x2, crest), mesh(x2, x2, crest, { flip: true })),
  { status: 'ok', cut: 0, fill: 4 / 3, net: 4 / 3, coveredArea: 4, excludedArea: 0 });
check('zero line at three eighths splits a unit square',
  await compareTinVolumes(mesh([0, 1], [0, 1], () => 0), mesh([0, 1], [0, 1], (x) => x - 3 / 8)),
  { status: 'ok', cut: 9 / 128, fill: 25 / 128, net: 1 / 8, coveredArea: 1 });
const wideDatum = [{ x: 0, y: 0, z: 100 }, { x: 10, y: 0, z: -1e-9 }, { x: 0, y: 10, z: -1e-9 }];
const tinyCut = await compareTinVolumes(surfaceFromFaces({ pts, faces: [[0, 1, 2]] }).surface,
  surfaceFromFaces({ pts: wideDatum, faces: [[0, 1, 2]] }).surface);
assert.ok(tinyCut.cut > 0 && tinyCut.cut < 1e-17, 'small cut survives alongside much larger fill');
const offset = { x0: 0, y0: 0 }, strip = 2 ** -31;
check('narrow common coverage is measured', await compareTinVolumes(mesh(xy, xy, () => 0, offset), mesh([10 - strip, 20], xy, () => 2, offset)),
  { status: 'ok', cut: 0, fill: 20 * strip, coveredArea: 10 * strip });
check('a missing or degenerate TIN is refused', await compareTinVolumes(base, mesh(xy, [0, 0], z)), { status: 'empty' });
check('non-finite elevations are refused', await compareTinVolumes(base, mesh(xy, xy, () => Infinity)), { status: 'invalid' });

const { volumeText, areaText } = await load('units.js');
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: () => JSON.stringify({ star: { volume: 'm3', area: 'm2' } }) },
  configurable: true,
});
const intlFeet = 1e8, formatMetric = (n, digits) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
assert.equal(volumeText(intlFeet, 'ft', 3, 'ft'), formatMetric(intlFeet * 0.3048 ** 3, 3) + ' m³');
assert.equal(areaText(intlFeet, 'ft', 3, 'ft'), formatMetric(intlFeet * 0.3048 ** 2, 2) + ' m²');
console.log('  ok alternate units use the declared international foot');
