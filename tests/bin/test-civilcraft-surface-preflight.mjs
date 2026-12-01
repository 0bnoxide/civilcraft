#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public_html');
const app = path.join(root, 'assets/apps/civilcraft/dev');
const { imports } = JSON.parse(fs.readFileSync(path.join(app, 'manifest.json'), 'utf8'));
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (file) => import(pathToFileURL(path.join(app, file)).href);
const { surfaceFromFaces } = await mod('tin.js');
const { compareSurfaceEpsg, surfaceAudit } = await mod('surface-preflight.js');

assert.equal(compareSurfaceEpsg('', 26915).status, 'unknown-source');
assert.equal(compareSurfaceEpsg('EPSG:26915', null).status, 'unknown-project');
assert.equal(compareSurfaceEpsg('EPSG:26915', 26915).status, 'match');
assert.equal(compareSurfaceEpsg('26916', 26915).status, 'mismatch');
assert.equal(compareSurfaceEpsg('local grid', 26915).status, 'invalid-source');

const pts = [
  [0, 0, 0], [3, 0, 0], [0, 3, 6],                 // slope atan(2), area 4.5
  [8, 0, 0], [8.125, 0, 0], [8, 0.125, 0],         // area 0.0078125
  [20, 0, 0], [23, 0, 0], [20, 3, 3],              // ordinary slope, elevation on the limit
  [30, 0, 999],                                     // unused vertex
].map(([x, y, z]) => ({ x: x + 500000, y: y + 5000000, z }));
const { surface } = surfaceFromFaces({ pts, faces: [[0, 1, 2], [3, 4, 5], [6, 7, 8]] });
const before = structuredClone({ ...surface });
Object.freeze(surface);

const { elevation, steep, tiny, unchecked } = surfaceAudit(surface, { minElevation: 0, maxElevation: 3 });
assert.equal(elevation.count, 1);
assert.deepEqual(elevation.examples[0], { index: 3, x: 500000, y: 5000003, value: 6 });
assert.equal(steep.count, 1);
assert.equal(steep.examples[0].index, 1);
assert.equal(steep.examples[0].x, 500001);
assert.equal(steep.examples[0].y, 5000001);
assert.ok(Math.abs(steep.examples[0].value - 63.43494882) < 1e-8);
assert.equal(tiny.count, 1);
assert.equal(tiny.examples[0].index, 2);
assert.equal(tiny.examples[0].value, 0.0078125);
assert.equal(unchecked, 0);
assert.deepEqual({ ...surface }, before);

assert.equal(surfaceAudit(surface).elevation.count, 0, 'an omitted elevation band does not imply numeric bounds');
assert.equal(surfaceAudit(surface, { minElevation: 1 }).elevation.count, 7, 'with a lower bound only, zero is checked and higher elevations are allowed');

const atLimit = surfaceFromFaces({
  pts: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: Math.sqrt(3) }, { x: 0, y: 1, z: 0 }],
  faces: [[0, 1, 2]],
}).surface;
assert.equal(surfaceAudit(atLimit).steep.count, 0, 'a slope of exactly 60 degrees is within the limit');

const faces = Array.from({ length: 20 }, () => [3, 4, 5]);
const repeated = surfaceAudit(surfaceFromFaces({ pts, faces }).surface).tiny;
assert.equal(repeated.count, 20, 'count every finding');
assert.ok(repeated.examples.length > 0 && repeated.examples.length < repeated.count, 'bound the displayed examples');

console.log('Surface preflight checks passed');
