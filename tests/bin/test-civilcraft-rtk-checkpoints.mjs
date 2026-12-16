#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../public_html');
const app = path.join(root, 'assets/apps/civilcraft/dev');
const json = (file) => JSON.parse(fs.readFileSync(path.join(app, file), 'utf8'));
const { imports } = json('manifest.json');
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (file) => import(pathToFileURL(path.join(app, file)).href);
const { parseCheckpointCsv, runRtkCheckpoints } = await mod('rtk-checkpoints.js');

const header = 'Point,Easting,Northing,Elevation,Description';
const reference = { horizontalCrs: 'EPSG:26912', xyUnit: 'm', zUnit: 'm', verticalDatum: 'level-A' };
const directives = '# EPSG: 26912\n# xyUnit: m\n# zUnit: m\n# verticalDatum: level-A\n';

test('literal axes, leading zeroes, quoted commas and physical line numbers survive', () => {
  const r = parseCheckpointCsv('\uFEFF' + directives + '# noData: -9999\n' + header + '\r\n001,1,2,0,"two, ""words"""\r\n\n"A,B",0,-1,,check\r\n');
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(r.reference, reference);
  assert.equal(r.noData, -9999);
  assert.deepEqual(r.rows.map(q => [q.id, q.easting, q.northing, q.observedZ, q.sourceLine]), [['001', 1, 2, 0, 7], ['A,B', 0, -1, null, 9]]);
  for (const input of ['ID,Northing,Easting,Z\nA,2,1,0', 'Point,N,E,Z,D\nA,2,1,0,ok']) {
    const q = parseCheckpointCsv(input).rows[0];
    assert.deepEqual([q.easting, q.northing], [1, 2]);
  }
  assert.equal(parseCheckpointCsv('A,2,1,0,ok', 'PNEZD').rows[0].easting, 1);
  assert.equal(parseCheckpointCsv('A,1,2,0,ok', 'PENZD').rows[0].easting, 1);
});

test('never guess, override headers or silently skip bad rows', () => {
  for (const [input, code, line, format] of [
    ['A,1,2,0,desc', 'header', 1],
    ['bad,row\nA,2,1,0,ok', 'header', 1],
    [header + '\nA,1,2,0,a', 'header', 1, 'PNEZD'],
    ['Point,Easting (m),Northing (m),Elevation (m),Description\nA,1,2,3,cp', 'header', 1],
    ['Point,Longitude,Latitude,Elevation,Description,Quality\nA,100,40,0,cp,FIX', 'header', 1],
    ['Point,N,E,Z,N\nA,2,1,0,ok', 'header', 1],
    ['# units: m\n# units: ft\n' + header, 'metadata', 2],
    ['# unknown: m\n' + header, 'metadata', 1],
    [header + '\nA,2,1,0,ok\n A ,2,1,0,ok', 'duplicate', 3],
    [header + '\n ,2,1,0,ok', 'id', 2],
    [header + '\nA,1,2,0', 'columns', 2],
    [header + '\nA,1,2,0,ok,extra', 'columns', 2],
    [header + '\nA,1,2,0,"oops', 'quoting', 2],
    [header + '\nA,1,2,0,"ok"tail', 'quoting', 2],
    [header + '\nA,1,2,0,b"ad', 'quoting', 2],
    [header + '\nA,1,2,0,ok\n# units: m', 'metadata', 3],
    ...['1e999', 'NaN', 'Infinity', '0x20', '1.2m'].map(z => [header + '\nA,1,2,' + z + ',ok', 'number', 2]),
    [header + '\nA,,2,0,ok', 'number', 2],
    [header + '\nA,1,Infinity,0,ok', 'number', 2],
  ]) {
    const r = parseCheckpointCsv(input, format);
    assert.deepEqual(r.rows, [], input);
    assert.equal(r.diagnostics[0]?.code, code, input);
    assert.equal(r.diagnostics[0]?.sourceLine, line, input);
  }
});

(await mod('i18n.js')).init({ strings: json('lang/en.json') });
const { Project } = await mod('project.js');
const { gridTin } = await mod('terrain.js');
const { byCode, setCatalog, crsFromEntry } = await mod('crs.js');
setCatalog(json('crs-db.json'));
const crs = code => crsFromEntry(byCode(code));
const flat = z => ({ pts: [[0, 0], [4, 0], [0, 4]].map(([x, y]) => ({ x, y, z })), faces: [[0, 1, 2]] });

function site() {
  const p = new Project();
  const corners = [[0, -4, 1], [4, 0, -1], [0, 4, 1], [-4, 0, -1]].map(([x, y, z]) => ({ x, y, z }));
  p.change('Synthetic ridge', s => {
    s.units = 'm';
    s.crs = crs(26912);
    s.features = [
      { id: 'f1', name: 'Diamond', closed: true, pts: corners, use: 'off', stroke: 0 },
      { id: 'f2', name: 'Crest', closed: false, pts: [corners[0], corners[2]], use: 'off', stroke: 0 },
    ];
    s.terrains = [{ id: 'tn1', name: 'RTK ridge', on: false, features: ['f2'], boundary: 'f1', holes: [], points: [] }];
  });
  p.setTin('Different ground', { ...flat(9), sourceVertical: { verticalDatum: 'level-A' } });
  return p;
}

const opts = { surfaceId: 'tn1', independenceConfirmed: true, checkpointReference: reference,
  surfaceReference: { verticalDatum: 'level-A' }, csv: header + '\nA,0,0,0,ok' };
const run = (p, patch = {}) => runRtkCheckpoints(p, { ...opts, ...patch });
const blocked = (result, code) => {
  assert.equal(result.report, null);
  assert.equal(result.diagnostics[0]?.code, code);
};
const snapshot = p => {
  const { saved, ...data } = p.toJSON();
  return structuredClone([data, p.version, p.pointsVersion, p.dirty, p.undoStack.length, p.redoStack.length]);
};

function layeredSite(n, lo, hi) {
  const p = site(), pts = [], faces = [];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) {
    const i = pts.length;
    pts.push({ x: 10 * x / n, y: 10 * y / n, z: 100 });
    if (x < n && y < n) faces.push([i, i + 1, i + n + 2], [i, i + n + 2, i + n + 1]);
  }
  p.setTin('Survey', { pts, faces, sourceVertical: { verticalDatum: 'level-A' } });
  p.change('Add platform to existing ground', s => {
    s.features = [{ id: 'f1', name: 'Platform', use: 'off', closed: true,
      pts: [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].map(([x, y]) => ({ x, y, z: 108 })) }];
    s.terrains = [{ id: 'tn1', name: 'Platform', use: 'existing', on: true, features: ['f1'], boundary: 'f1', points: [], holes: [] }];
  });
  return p;
}

for (const [n, lo, hi, count] of [[12, 3, 7, 152], [4, 2.5, 5.5, 25], [1, 3, 7, 12]]) {
  test('stored survey and added terrain stay separate when ground rebuilds from ' + (n + 1) ** 2 + ' to ' + count + ' vertices', () => {
    const p = layeredSite(n, lo, hi);
    const csv = 'Point,E,N,Z\n001,3.5,3.5,108\n002,5,5,108\nA,4,4,108\ncontrol,0,0,100\nOUT,12,12,108';
    const check = q => {
      const before = snapshot(q);
      const rows = surfaceId => run(q, { surfaceId, csv }).report.rows.map(r => [r.id, r.surfaceZ, r.residual, r.status]);
      const outside = ['OUT', null, null, 'outside'];
      assert.deepEqual(rows('eg'), [['001', 100, -8, 'paired'], ['002', 100, -8, 'paired'], ['A', 100, -8, 'paired'],
        ['control', 100, 0, 'paired'], outside]);
      assert.deepEqual(rows('tn1'), [['001', 108, 0, 'paired'], ['002', 108, 0, 'paired'], ['A', 108, 0, 'paired'],
        ['control', null, null, 'outside'], outside]);
      assert.equal(run(q, { surfaceId: 'eg', csv, noData: 100 }).report.rows[0].status, 'no-surface');
      assert.deepEqual(snapshot(q), before);
    };
    const combined = p.eg().surface;
    assert.equal(combined.X.length, count);
    assert.equal(combined.elevationAt(4, 4), 108);
    check(p);
    check(Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project);
    p.change('Hide platform', s => { s.terrains[0].on = false; });
    check(p);
    p.undo();
    check(p);
    p.redo();
    check(p);
  });
}

test('a stored TIN keeps its face deletions and extent when terrain is added beyond the survey', () => {
  const p = layeredSite(1, 11, 15);
  p.change('Remove triangle', s => {
    s.surface.edits = [{ k: 'tri', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }];
  });
  const csv = 'Point,E,N,Z\nkept,4,6,100\ndeleted,6,4,100\nextension,12,12,108';
  const { report } = run(p, { surfaceId: 'eg', csv });
  assert.deepEqual(report.rows.map(r => [r.status, r.residual]), [['paired', 0], ['outside', null], ['outside', null]]);
  assert.equal(run(p, { surfaceId: 'tn1', csv }).report.rows[2].surfaceZ, 108);
});

// Synthetic acceptance site. Both sides of the crest obey z = 1 - |x| / 2 for |x| + |y| <= 4.
const checks = ['A,-2,0,0,check', 'B,1,1,0.625,check', 'C,-1,1,0.25,check', 'D,3,0,0,check',
  'OUT,3,2,0,check', 'BLANK,0,1,,check', 'MASK,0,-1,-9999,check'];
const mixed = [header + ',Origin', ...checks.map(row => row + ',rtk'), 'DEM,1,0,8,check,raster', 'SELF,0,0,1,check,calculated'];

test('four independent pairs out of nine on the named ridge, with no project, geometry or history changes', () => {
  const p = site(), before = snapshot(p);
  const input = { csv: mixed.join('\n'), noData: -9999, uncertainty: 15, uncertaintyUnit: 'mm', sourceResolution: 0.25, sourceResolutionUnit: 'm' };
  const { report: r, diagnostics } = run(p, input);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(r.surface, { id: 'tn1', name: 'RTK ridge', sourceResolution: 0.25, sourceResolutionUnit: 'm' });
  assert.deepEqual(r.reference, reference);
  assert.deepEqual(r.rtk, { independenceConfirmed: true, uncertainty: 15, uncertaintyUnit: 'mm' });
  assert.deepEqual(r.summary, { inputCount: 9, pairedCount: 4, bias: -3 / 32, rmse: Math.sqrt(21) / 16,
    maxAbsError: 0.5, maxAbsErrorId: 'D', sampleStdDev: 0.3125 });
  assert.deepEqual(r.rows.map(q => q.residual), [0, -0.125, 0.25, -0.5, null, null, null, null, null]);
  assert.deepEqual(r.rows.map(q => q.status), ['paired', 'paired', 'paired', 'paired', 'outside', 'missing-z', 'no-data', 'not-independent', 'not-independent']);
  assert.deepEqual(r.rows[0], { id: 'A', easting: -2, northing: 0, observedZ: 0, surfaceZ: 0, residual: 0, status: 'paired', sourceLine: 2 });
  assert.equal(run(p, { surfaceId: 'eg' }).report.rows[0].surfaceZ, 9);
  assert.equal(run(p).report.rows[0].surfaceZ, 1);
  assert.deepEqual(snapshot(p), before);
});

test('masked hole, adjacent face and same-name extra surface are resolved from their IDs', () => {
  const p = site(), grid = { c0: 0, r0: 0, step: 1, nx: 5, ny: 5, z: new Float64Array(25).fill(8) };
  grid.z[12] = NaN;
  const tin = gridTin(grid, { gt: [-2.5, 1, 0, 2.5, 0, -1] }, { fn: (x, y) => [x, y] });
  const [surfaceId] = p.addExtraSurfaces('Grid', [{ name: 'RTK ridge', from: 'grid', ...tin }]);
  const before = snapshot(p);
  const r = run(p, { surfaceId, csv: header + '\nGAP,0.25,0.125,8,c\nIN,1.25,0.25,8,c' }).report;
  assert.deepEqual(r.rows.map(q => [q.status, q.surfaceZ]), [['outside', null], ['paired', 8]]);
  assert.equal(r.summary.pairedCount, 1);
  assert.equal(r.summary.sampleStdDev, null);
  assert.equal(r.summary.maxAbsError, 0);
  assert.equal(r.summary.maxAbsErrorId, 'IN');
  assert.deepEqual(snapshot(p), before);
});

test('no pairs leave statistics unavailable, and opposite errors cancel only in the mean', () => {
  const p = site();
  for (const csv of ['', header, [mixed[0], ...mixed.slice(5)].join('\n')]) {
    const r = run(p, { csv, noData: -9999 }).report;
    assert.deepEqual(r.summary, { inputCount: csv.includes('OUT') ? 5 : 0, pairedCount: 0, bias: null, rmse: null,
      maxAbsError: null, maxAbsErrorId: null, sampleStdDev: null });
  }
  const control = run(p, { csv: header + '\nW,-1,0,0.5,c\nE,1,0,0.5,c' }).report;
  assert.equal(control.summary.rmse, 0);
  const shifted = run(p, { csv: header + '\nW,-0.75,0,0.5,c\nE,1.25,0,0.5,c' }).report;
  assert.deepEqual(shifted.rows.map(r => r.residual), [0.125, -0.125]);
  assert.deepEqual([shifted.summary.bias, shifted.summary.rmse, shifted.summary.maxAbsErrorId], [0, 0.125, 'W']);
  assert.equal(run(p, { csv: header + '\nZ,0,0,-9999,c' }).report.summary.bias, 10000);
});

test('file and TIN declarations cannot be overridden, missing declarations are separately labeled', () => {
  const p = site(), csv = directives + opts.csv;
  const known = run(p, { surfaceId: 'eg', csv, checkpointReference: {}, surfaceReference: {} }).report;
  assert.deepEqual(known.operatorDeclared, []);
  assert.deepEqual(run(p, { csv, checkpointReference: {} }).report.operatorDeclared, ['surface.verticalDatum']);
  assert.equal(run(p).report.operatorDeclared.includes('checkpoint.xyUnit'), true);
  blocked(run(p, { surfaceId: 'eg', surfaceReference: { verticalDatum: 'NGVD29' } }), 'conflict');
  blocked(run(p, { csv: csv.replace('26912', '26913') }), 'conflict');
  blocked(run(p, { csv: '# noData: -9999\n' + csv, noData: -1 }), 'conflict');
  blocked(run(p, { checkpointReference: {}, csv: opts.csv }), 'missing');
  blocked(run(p, { surfaceReference: {} }), 'missing');
  blocked(run(p, { surfaceReference: { verticalDatum: 'unknown' } }), 'unverifiedDatum');
  blocked(run(p, { csv: header + '\nA,0,0,bad,z' }), 'number');
  blocked(run(p, { uncertainty: 1 }), 'invalid');
  blocked(run(p, { sourceResolution: -1, sourceResolutionUnit: 'm' }), 'invalid');
});

test('unconfirmed independence, mismatched spatial basis, unknown CRS and local transforms block before sampling', () => {
  const p = site();
  p.terrainBuilt = () => assert.fail('built an incompatible target');
  for (const independenceConfirmed of [false, 'true', undefined]) blocked(run(p, { independenceConfirmed }), 'independence');
  for (const [key, value] of Object.entries({ horizontalCrs: 'EPSG:26913', xyUnit: 'ft', zUnit: 'ftUS', verticalDatum: 'NGVD29' })) {
    blocked(run(p, { checkpointReference: { ...reference, [key]: value } }), 'conflict');
  }
  for (const patch of [{ local: true }, { frame: 'local-B' }, { axes: 'ws' }]) {
    blocked(run(p, { checkpointReference: { ...reference, ...patch } }), 'frame');
  }
  p.state.crs = { ...crs(26912), local: { scale: 1, rotation: 0, from: [0, 0], to: [10, 10] } };
  blocked(run(p), 'frame');
  p.state.crs = { ...crs(26912), proj4: crs(26913).proj4 };
  blocked(run(p), 'frame');
  p.state.crs = null;
  blocked(run(p), 'missing');
  for (const horizontalCrs of ['EPSG:4326', 'EPSG:999999']) {
    const both = { ...reference, horizontalCrs };
    blocked(run(p, { checkpointReference: both, surfaceReference: both }), 'frame');
  }
});

test('both foot definitions and both axes require exact matches, even when the numeric coordinates agree', () => {
  for (const [code, unit, other] of [[2256, 'ft', 'ftUS'], [2227, 'ftUS', 'ft']]) {
    const p = site();
    Object.assign(p.state, { units: 'ft', foot: unit, crs: crs(code) });
    const ref = { ...reference, horizontalCrs: 'EPSG:' + code, xyUnit: unit, zUnit: unit };
    assert.equal(run(p, { checkpointReference: ref }).report.summary.bias, 1);
    for (const key of ['xyUnit', 'zUnit']) blocked(run(p, { checkpointReference: { ...ref, [key]: other } }), 'conflict');
    p.state.foot = other;
    blocked(run(p, { checkpointReference: ref }), 'frame');
  }
});

test('stale, rebuilding and unavailable targets never fall back to another surface', () => {
  const p = site();
  blocked(run(p, { surfaceId: 'sf404' }), 'unavailable');
  blocked(run(p, { isCurrent: () => false }), 'stale');
  const t = p.terrainBuilt(p.state.terrains[0]);
  p.terrainBuilt = () => ({ ...t, rebuilding: true });
  blocked(run(p), 'unavailable');
  p.terrainBuilt = () => { p.version++; return t; };
  blocked(run(p), 'stale');
});

test('import-time evidence from this document also constrains the selected TIN', () => {
  const p = site(), tin = p.state.surface.tin;
  for (const conflict of [{ linearUnit: 'USSurveyFoot' }, { convertedUnit: 'ft' },
    { coordinateSystem: { epsgCode: 26913 } }, { coordinateSystem: { ground: true, epsgCode: 26912 } },
    { coordinateSystem: { epsgCode: 26912, ogcWktCode: 'invalid' } }]) {
    p.tinVolumeSources = new WeakMap([[tin, { generation: p.documentGeneration, ...conflict }]]);
    blocked(run(p, { surfaceId: 'eg' }), 'frame');
  }
});

const mesh = (p, pts, faces) => {
  p.setTin('Synthetic mesh', { pts: pts.map(([x, y, z]) => ({ x, y, z })), faces });
  return run(p, { surfaceId: 'eg', csv: header + '\nV,0,0,0,c\nMID,2,0,1,c\nEDGE,2,2,0,c' });
};
const tri = [[0, 0, 0], [4, 0, 2], [0, 4, 0]];
const two = [[0, 1, 2], [3, 4, 5]];

test('legal shared edges, vertices and a matching T-junction are covered', () => {
  const p = site();
  for (const result of [
    mesh(p, [...tri, [4, 4, 2]], [[0, 1, 2], [3, 2, 1]]),
    mesh(p, [...tri, [0, 0, 0], [4, 0, 2], [2, -2, 4]], two),
    mesh(p, [...tri, [2, 0, 1], [3, -1, 2], [1, -1, 0]], two),
  ]) {
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.report.rows.map(row => row.surfaceZ), [0, 1, 1]);
  }
});

test('refuse duplicate, contained and crossing triangles and conflicting seam heights in either order', () => {
  for (const vertices of [
    tri, [[0, 0, 1], [4, 0, 1], [0, 4, 1]], [[1, 1, 0], [2, 1, 0], [1, 2, 0]],
    [[-1, 1, 0], [5, 1, 0], [2, 5, 0]], [[0, 0, 1], [4, 0, 2], [2, -2, 0]],
    [[2, 0, 0], [3, -1, 0], [1, -1, 0]], [[0, 0, 1], [-1, 0, 0], [0, -1, 0]],
  ]) {
    for (const faces of [two, [...two].reverse()]) blocked(mesh(site(), [...tri, ...vertices], faces), 'mesh');
  }
});

test('reject damaged faces and invalid source heights before coercion can turn them into zero', () => {
  for (const face of [[0, 1, 1], [0, 1, 99], [0, 1, 3], [0, 1], [0, 1, 2, 3]]) {
    blocked(mesh(site(), [...tri, [1, 0, 1]], [[0, 1, 2], face]), 'mesh');
  }
  for (const z of [NaN, Infinity, null, '0']) blocked(mesh(site(), [[0, 0, z], tri[1], tri[2]], [two[0]]), 'mesh');
});

test('non-finite elevation samples remain excluded', () => {
  for (const value of [Infinity, -Infinity, NaN]) {
    const p = site();
    const surface = p.eg().surface;
    surface.stats();
    surface.Z[0] = value; // corrupt a cached sample after the original mesh was validated
    const r = run(p, { surfaceId: 'eg' }).report;
    assert.equal(r.summary.pairedCount, 0);
    assert.deepEqual([r.rows[0].status, r.rows[0].surfaceZ, r.rows[0].residual], ['no-surface', null, null]);
  }
});

test('reopened ground coordinates cannot be treated as grid just by assigning an EPSG code', () => {
  const p = site();
  p.state.landXmlSource = { ground: { coordinateSystem: null, linearUnit: 'meter', fingerprint: null } };
  const before = snapshot(p);
  blocked(run(p, { surfaceId: 'eg' }), 'frame');
  assert.deepEqual(snapshot(p), before);
});

test('unresolved rings and a rebuilding ground dependency cannot supply a terrain height', () => {
  const p = site(), tn = p.state.terrains[0];
  tn.holes.push('f404');
  blocked(run(p), 'mesh');
  tn.holes = [];
  const built = p.terrainBuilt(tn);
  tn.objects = [{ id: 'p1', kind: 'pad' }];
  p.eg = () => ({ surface: built.surface, rebuilding: true });
  p.terrainBuilt = () => assert.fail('used a stale derived terrain');
  blocked(run(p), 'unavailable');
});

test('CSV NoData applies only to the observations, preserving a genuine zero on the ridge', () => {
  const r = run(site(), { csv: '# noData: 0\n' + header + '\nA,-2,0,0.5,c\nB,1,1,0,c' }).report;
  assert.deepEqual(r.rows.map(q => [q.status, q.residual]), [['paired', -0.5], ['no-data', null]]);
});

test('a nonzero value below floating point range cannot become a measured zero', () => {
  blocked(run(site(), { csv: header + '\nA,0,0,-1e-999,c' }), 'number');
  const valid = run(site(), { csv: header + '\nA,0e-999,0,0.0e2,  "a, b"' });
  assert.equal(valid.report.summary.bias, 1);
});

test('a per-run projected grid may fill an absent CRS, without assigning it to the project', () => {
  const p = site();
  p.state.crs = null;
  const r = run(p, { surfaceReference: reference }).report;
  assert.ok(r.operatorDeclared.includes('surface.horizontalCrs'));
  assert.equal(p.state.crs, null);
});

test('only contributing TIN vertices can mask a sample, including at a shared edge', () => {
  const p = site(), tin = flat(100);
  tin.pts[0].z = -9999;
  tin.pts.push({ x: 4, y: 4, z: 100 });
  for (const faces of [[[0, 1, 2], [3, 2, 1]], [[3, 2, 1], [0, 1, 2]]]) {
    p.setTin('Masked corner', { ...tin, faces });
    const csv = header + '\nIN,1,1,100,c\nMASK,0,0,100,c\nEDGE,2,2,100,c\nV,0,4,100,c\nOK,3,3,100,c\nOUT,5,5,100,c';
    const { rows, summary } = run(p, { surfaceId: 'eg', csv, noData: -9999 }).report;
    assert.deepEqual(rows.map(r => r.status), ['no-surface', 'no-surface', 'paired', 'paired', 'paired', 'outside']);
    assert.deepEqual(rows.map(r => r.residual), [null, null, 0, 0, 0, null]);
    assert.equal(summary.pairedCount, 3);
  }
});

test('the last barycentric weight can round positive on the edge opposite a masked vertex', () => {
  const p = site(), tin = flat(100);
  tin.pts[1].x = 10;
  tin.pts[2].z = -9999;
  p.setTin('Masked third vertex', tin);
  const csv = header + '\nEDGE,3,0,100,c\nINSIDE,3,1e-16,100,c';
  const { rows } = run(p, { surfaceId: 'eg', csv, noData: -9999 }).report;
  assert.deepEqual(rows.map(r => [r.status, r.surfaceZ]), [['paired', 100], ['no-surface', null]]);
});

test('a valid interpolation can equal the marker, including zero', () => {
  const p = site(), tin = flat(1);
  tin.pts[0].z = -1;
  p.setTin('Zero crossing', tin);
  const csv = header + '\nZERO,1,1,100,c\nOBS,1,1,0,c';
  const { rows } = run(p, { surfaceId: 'eg', csv, noData: 0 }).report;
  assert.deepEqual(rows.map(r => [r.status, r.surfaceZ, r.residual]), [['paired', 0, -100], ['no-data', null, null]]);
});

test('a vertical datum, a vertical system name and document evidence must all agree', () => {
  const p = site(), tin = p.state.surface.tin;
  const input = { surfaceId: 'eg', surfaceReference: {}, checkpointReference: { ...reference, verticalDatum: 'NAVD88' } };
  tin.sourceVertical = { verticalDatum: 'NAVD88', verticalCoordinateSystemName: 'NAVD88 height' };
  assert.equal(run(p, input).report.reference.verticalDatum, 'NAVD88');
  tin.sourceVertical.verticalCoordinateSystemName = 'NGVD29 height';
  blocked(run(p, input), 'conflict');
  tin.sourceVertical.verticalCoordinateSystemName = 'unknown';
  blocked(run(p, input), 'unverifiedDatum');
  tin.sourceVertical = { verticalCoordinateSystemName: 'NAVD88 height' };
  assert.equal(run(p, input).report.reference.verticalDatum, 'NAVD88');
  p.state.landXmlSource = { file: 'synthetic.xml', verticalDatum: 'NGVD29' };
  blocked(run(p, input), 'conflict');
});

test('matching placeholder labels cannot establish a vertical datum', () => {
  for (const verticalDatum of ['-', '\u2014', '???', 'not known', 'unknown datum', 'not available', 'not specified', 'TBD', 'N / A', 'undefined', '0', '\u200bunknown']) {
    const r = run(site(), { surfaceReference: { verticalDatum }, csv: '# verticalDatum: ' + verticalDatum + '\n' + opts.csv,
      checkpointReference: { ...reference, verticalDatum } });
    blocked(r, 'unverifiedDatum');
  }
});

test('project and import names cannot contradict or hide behind a valid EPSG code', () => {
  const p = site(), tin = p.state.surface.tin;
  const check = name => {
    p.tinVolumeSources = new WeakMap([[tin, { generation: p.documentGeneration, coordinateSystem: { epsgCode: 26912, name } }]]);
    return run(p, { surfaceId: 'eg' });
  };
  for (const name of [crs(26912).name, 'EPSG:26912']) assert.equal(check(name).report.summary.pairedCount, 1);
  for (const name of [crs(26913).name, 'EPSG:26913', 'EPSG:26912 (UTM 13N)', 'unknown', 'Unresolved grid']) blocked(check(name), 'frame');
  p.state.crs.name = crs(26913).name;
  blocked(run(p), 'frame');
});

test('IFC datum, projection and zone each require independent corroboration from the grid', () => {
  const p = site(), tin = p.state.surface.tin;
  const source = { generation: p.documentGeneration, mapped: true, convertedUnit: 'm',
    coordinateSystem: { name: 'EPSG:26912', epsgCode: 26912 }, geodeticDatum: 'NAD83', projection: 'UTM', zone: '12N' };
  const check = patch => {
    p.tinVolumeSources = new WeakMap([[tin, { ...source, ...patch }]]);
    return run(p, { surfaceId: 'eg' });
  };
  assert.equal(check({}).report.summary.pairedCount, 1);
  assert.equal(check({ zone: '12' }).report.summary.pairedCount, 1);
  for (const patch of [{ geodeticDatum: 'NAD27' }, { geodeticDatum: 'unknown' }, { projection: 'LCC' },
    { projection: 'unverified' }, { zone: '13N' }, { zone: '12S' }, { zone: '?' }]) blocked(check(patch), 'frame');
  blocked(check({ generation: p.documentGeneration - 1 }), 'stale');
});

test('a grid shift file name alone does not transform stored coordinates or establish a reference', () => {
  const p = site(), control = run(p);
  p.state.crs.grid = 'synthetic.gsb';
  assert.deepEqual(run(p), control);
  blocked(run(p, { checkpointReference: { ...reference, horizontalCrs: 'EPSG:26913' } }), 'conflict');
});

test('squaring tiny residuals must not turn RMSE or sample standard deviation into zero', () => {
  const p = site();
  p.setTin('Flat', flat(0));
  const { summary } = run(p, { surfaceId: 'eg', csv: header + '\nA,1,1,1e-165,c\nB,2,1,-1e-165,c' }).report;
  assert.equal(summary.bias, 0);
  assert.equal(summary.rmse, 1e-165);
  assert.equal(summary.sampleStdDev, Math.SQRT2 * 1e-165);
});

function fan(n) {
  const pts = [{ x: 0, y: 0, z: 1 }], faces = [];
  for (let i = 0; i < n; i++) {
    const angle = 2 * Math.PI * i / n;
    pts.push({ x: Math.cos(angle), y: Math.sin(angle), z: 1 });
    faces.push([0, i + 1, (i + 1) % n + 1]);
  }
  return { pts, faces };
}

test('a 1700-face fan remains usable and a denser fan stops without producing a partial report', () => {
  const p = site();
  p.setTin('Fan', fan(1700));
  assert.equal(run(p, { surfaceId: 'eg' }).report.summary.bias, 1);
  p.setTin('Dense fan', fan(2300));
  const before = snapshot(p);
  blocked(run(p, { surfaceId: 'eg' }), 'complexity');
  assert.deepEqual(snapshot(p), before);
});

test('a long thin triangle is refused before the grid can allocate millions of empty cells', () => {
  const p = site(), tin = flat(0);
  tin.pts[1].x = 1e10;
  tin.pts[2].y = 1e-6;
  p.setTin('Too thin', tin);
  p.eg().surface.grid = () => assert.fail('allocated an oversized grid');
  blocked(run(p, { surfaceId: 'eg' }), 'complexity');
});

test('one robust sign decides both coverage and NoData at a diagonal, regardless of order, winding or bins', () => {
  const points = [[0.1, 3.9], [2, 2], [2, 1.9999999999999998], [2, 2.0000000000000004],
    [2, 1.99999999], [2, 2.00000001], [4, 0], [0, 4], [3, 3]];
  const csv = [header, ...points.map(([x, y], i) => [i, x, y, 99, 'c'].join(','))].join('\n');
  // All these binary64 coordinates are exact multiples of 2^-56. Adding as doubles loses the side.
  const fixed = v => BigInt(v * 2 ** 56);
  const expected = points.map(([x, y]) => fixed(x) + fixed(y) < fixed(4) ? ['no-surface', null] : ['paired', 100]);
  for (const extra of [false, true]) for (const reversed of [false, true]) for (const clockwise of [false, true]) {
    const p = site(), tin = flat(100);
    tin.pts[0].z = -9999;
    tin.pts.push({ x: 4, y: 4, z: 100 });
    tin.faces = [[2, 1, 3], [0, 1, 2]];
    if (reversed) tin.faces.reverse();
    if (clockwise) tin.faces = tin.faces.map(f => f.toReversed());
    if (extra) for (let x = -40; x < 0; x += 5) {
      const i = tin.pts.length;
      tin.pts.push(...flat(10).pts.map(v => ({ ...v, x: v.x + x, y: v.y - 8 })));
      tin.faces.push([i, i + 1, i + 2]);
    }
    p.setTin('Seam', tin);
    const { rows } = run(p, { csv, noData: -9999, surfaceId: 'eg' }).report;
    assert.deepEqual(rows.map(r => [r.status, r.surfaceZ]), expected, JSON.stringify({ extra, reversed, clockwise }));
  }
});

test('outer and collinear edges include exact points only, with and without a marker', () => {
  const p = site(), tin = flat(0);
  tin.pts[1].z = 8;
  tin.pts[2].z = 4;
  p.setTin('z = 2x + y', tin);
  const csv = header + '\nE,1,0,2,c\nV,4,0,8,c\nBEYOND,4.000000000000001,0,0,c\nOUT,1,-1e-12,0,c\nIN,1,1,3,c\nDIAG,2,2,6,c';
  for (const noData of [null, -9999]) {
    const { rows } = run(p, { surfaceId: 'eg', csv, noData }).report;
    assert.deepEqual(rows.map(r => r.status), ['paired', 'paired', 'outside', 'outside', 'paired', 'paired']);
    assert.deepEqual(rows.map(r => r.residual), [0, 0, null, null, 0, 0]);
  }
});

test('a masked node at a T-junction cannot be hidden by a longer valid edge', () => {
  const pts = [[0, 0, -1], [4, 0, 1], [0, 4, 1], [2, 0, 0], [1, -1, 1], [3, -1, 1]];
  const csv = header + '\nJUNCTION,2,0,1,c\nGOOD,1,1,1,c\nEDGE,1,0,1,c';
  for (const faces of [two, two.toReversed()]) {
    const p = site();
    p.setTin('T', { pts: pts.map(([x, y, z]) => ({ x, y, z })), faces });
    const { rows } = run(p, { surfaceId: 'eg', csv, noData: 0 }).report;
    assert.deepEqual(rows.map(r => [r.status, r.surfaceZ]), [['no-surface', null], ['paired', 0], ['paired', -0.5]]);
  }
});

test('absent datum labels remain absent through punctuation, case and unit decorations', () => {
  const p = site();
  const check = verticalDatum => run(p, { surfaceReference: { verticalDatum }, checkpointReference: {},
    csv: directives.replace('level-A', verticalDatum) + opts.csv });
  for (const name of ['Not defined', 'Unavailable', 'Not supplied', 'Unknown (m)', 'NOT_DEFINED', 'Not-supplied [ft]',
    'Unknown datum (US survey feet)', 'n/a (ftUS)', 'No datum', 'Undetermined', 'To be determined', 'Not recorded',
    'Not assigned', 'Unspecified (metres)', 'Not declared', 'Unset', 'Not yet defined', 'Unknown vertical datum (m)']) {
    blocked(check(name), 'unverifiedDatum');
  }
  for (const name of ['NAVD88', 'NGVD29', 'Local datum BM-17 (m)', 'Assumed BM-100', 'Maple Road BM-77', 'Unknown Creek BM 1']) {
    assert.equal(check(name).report.reference.verticalDatum, name);
  }
});

function residualSummary(values) {
  const p = site();
  p.setTin('Zero', flat(0));
  const csv = [header, ...values.map((d, i) => [i, 1, 1, -d, 'c'].join(','))].join('\n');
  return run(p, { surfaceId: 'eg', csv }).report.summary;
}

test('compensated bias retains a small residual between opposite large ones in all six orders', () => {
  for (const large of [1e16, -1e16]) for (const index of [0, 1, 2]) {
    const values = [large, -large];
    values.splice(index, 0, 1);
    const s = residualSummary(values);
    assert.equal(s.bias, 1 / 3);
    assert.equal(s.sampleStdDev, 1e16);
    assert.equal(s.rmse, 1e16 * Math.sqrt(2 / 3));
  }
  assert.equal(residualSummary([1e165, 1e-165, -1e165]).bias, 1e-165 / 3);
});

test('constant decimals have zero scatter and retain their original bias at any scale', () => {
  for (const d of [0.1, -0.1, 1e-165, 1e308]) {
    const s = residualSummary([d, d, d]);
    assert.deepEqual([s.bias, s.rmse, s.sampleStdDev], [d, Math.abs(d), 0]);
  }
  assert.equal(residualSummary([1e16, 1e16 + 2]).sampleStdDev, Math.SQRT2);
});

test('a distant grid cell does not shift fractional source vertices or admit their outside neighbors', () => {
  for (const extra of [false, true]) {
    const p = site(), tin = flat(20);
    for (const v of tin.pts) v.x += 0.1;
    if (extra) {
      tin.pts.push(...flat(20).pts.map(v => ({ ...v, x: v.x - 40 })));
      tin.faces.push([3, 4, 5]);
    }
    p.setTin('Fractional boundary', tin);
    const csv = header + '\nNODE,0.1,0,20,c\nON,0.1,2,20,c\nOUT,0.09999999999999999,2,20,c\nIN,0.10000000000000002,2,20,c';
    const { rows } = run(p, { surfaceId: 'eg', csv }).report;
    assert.deepEqual(rows.map(r => r.status), ['paired', 'paired', 'outside', 'paired']);
  }
});

function refuseDatums(labels) {
  const p = site(), tin = p.state.surface.tin;
  for (const verticalDatum of labels) {
    const csv = directives.replace('level-A', verticalDatum) + opts.csv;
    tin.sourceVertical = { verticalDatum };
    const imported = run(p, { csv, surfaceId: 'eg', surfaceReference: {}, checkpointReference: {} });
    const explicit = run(p, { surfaceReference: { verticalDatum }, checkpointReference: { ...reference, verticalDatum } });
    for (const result of [imported, explicit]) {
      assert.equal(result.report, null, verticalDatum);
      assert.deepEqual(result.diagnostics, [{ code: 'unverifiedDatum', field: 'surface.verticalDatum' }], verticalDatum);
    }
    // Exercise the checkpoint declaration independently so an invalid surface cannot mask a bad file.
    const file = run(p, { csv, checkpointReference: {} });
    const entered = run(p, { checkpointReference: { ...reference, verticalDatum } });
    for (const result of [file, entered]) {
      assert.equal(result.report, null, verticalDatum);
      assert.deepEqual(result.diagnostics, [{ code: 'unverifiedDatum', field: 'checkpoint.verticalDatum' }], verticalDatum);
    }
  }
}

test('matching absent or generic labels cannot establish a datum on locked imports or explicit entry', () => {
  refuseDatums([
    'Unknown height (m)', 'No datum provided', 'No datum specified', 'TBC', 'T.B.C.', 'T B D', 'T_B_A', 'TBC elevation [ftUS]',
    'Unknown (m) height', 'Unspecified Elevations (US survey foot)', 'N/A height [ft]', 'HEIGHT (m)', 'elev. (ft-us)',
    'No vertical datum has been supplied', 'Datum not given', 'No elevation datum declared', 'not yet determined',
    'Datum unavailable', 'Reference not established', 'not recorded in file', 'No VDatum', 'no data', 'to be confirmed',
    'No datum is available', 'Not a datum', 'T.B.C. (U.S. survey feet)', 'Unknown Elev. (meters)', 'NotDefined',
    'UnknownDatum', 'DatumUnknown', 'NoDatumProvided', 'NotApplicable Elevation', 'None given', 'No information',
    'NoData', 'Unknown (m) / N.A.', 'Not reported', 'UnknownHeight (m)', 'Not entered', 'No datum in source file',
    'No reference stated', 'Not identified', 'Not selected', 'Unspecified height [cm]', 'No datum information provided',
    'Not indicated by vendor', 'No valid datum provided', 'Assumed 100ft', 'To be advised', 'Unknown height (ft Intl)',
    'Placeholder', 'TBD (metres) height', 'Pending', 'Unresolved', 'Not applicable', 'N/A (m)', 'XXX', 'default',
    'Local', 'Local site datum', 'Assumed 100 ft', 'Arbitrary datum', 'Project vertical coordinate system',
    'Site benchmark', 'Benchmark (m)', 'Ellipsoidal height (m)', 'Orthometric height', 'Unspecified benchmark',
    'Local elevation reference', 'Other', '0.000 m', '\uff34\uff22\uff23',
  ]);
});

test('qualifiers and alternatives leave a named datum or benchmark unresolved', () => {
  refuseDatums([
    'NAVD88 or NGVD29', 'BM-17 or BM-18', 'NAVD88 / NGVD29', 'NAVD88/NGVD29', 'NAVD88 | NGVD29',
    'NAVD88 vs NGVD29', 'NAVD88 and NGVD29', 'NGVD29 (NAVD88)', 'NAVD 88 + NGVD 29', 'BM-17 & BM-18',
    'Local BM-17 (m) OR BM-18 (m)', 'BM-17/BM-18', 'BM-X or TBM Z', 'BM No. 17A or 17B',
    'NAVD88 (TBC)', 'NAVD88 (unconfirmed)', 'NAVD88?', 'TBD - NAVD88', 'NAVD88 height [m] (T.B.C.)',
    'NAVD88 (to be confirmed)', 'NAVD88 [not verified]', 'NAVD88 (unknown)', 'NAVD88 (pending)',
    'Unknown - check surveyor', 'Unknown - ask surveyor', 'Unspecified - contact surveyor', 'Unknown - NAVD88',
    'Unknown height (m) - check surveyor', 'Unknown BM-17', 'NAVD88 (unknown datum)', 'NAVD88 (verify)',
    'NAVD88 (check surveyor)', 'NAVD88 (to-be-confirmed)', 'NAVD88 - confirm with surveyor', 'BM-17 [pending]',
    'BM No. N.A.', 'NAVD88 (N.A.)', 'NAVD88 [NA]', 'NAVD88 (nil)', 'NAVD88_T.B.C.',
    'BM-17 (T.B.D.)', 'TBM M (unverified)', 'BM-X (TBC)', 'BM No. R42?', 'BM No. TBD', 'TBM (m)', 'BM [m]',
    'BM No.', 'Bench Mark No.', 'No BM-17', 'BM No. unknown', 'Local BM (ft)', 'TBM - not confirmed', 'Benchmark height (m)',
  ]);
});

test('the projected grid catalog cannot verify any vertical EPSG declaration', () => {
  refuseDatums([
    'EPSG:0', 'EPSG:26912', 'EPSG:4326', 'EPSG:5703', 'EPSG 5703 height (m)', 'epsg26912', 'EPSG::5703',
    'EPSG-26912', 'E.P.S.G. 26912', 'urn:ogc:def:crs:EPSG::5703', 'NAVD88 (EPSG:5703)', 'EPSG:26912 or NAVD88',
    '\uff25\uff30\uff33\uff27\uff1a26912',
  ]);
});

test('bare benchmark identifiers survive numbering, punctuation and trailing units', () => {
  const p = site(), tin = p.state.surface.tin;
  for (const verticalDatum of [
    'BM No. 17A', 'BM No. R42', 'Local BM-X', 'TBM M', 'TBM Z', 'BM No. X', 'TBM M (m)', 'Local BM-Z [metres]',
    'Bench Mark No. 17A', 'BM No. A', 'BM-X [m]', 'BM #R-42 (m)', 'BM 17A', 'TBM: Z', 'Benchmark No. M', 'BM-17/2', 'Local TBM-X (m)',
    'Unknown Creek BM 1', 'NAVD88 (GEOID18)', 'Ordnance Datum Newlyn',
  ]) {
    tin.sourceVertical = { verticalDatum };
    const csv = directives.replace('level-A', verticalDatum) + opts.csv;
    const imported = run(p, { csv, surfaceId: 'eg', surfaceReference: {}, checkpointReference: {} });
    const explicit = run(p, { surfaceReference: { verticalDatum }, checkpointReference: { ...reference, verticalDatum } });
    for (const result of [imported, explicit]) {
      assert.equal(result.report?.reference.verticalDatum, verticalDatum, verticalDatum);
      assert.equal(result.report.rows[0].status, 'paired', verticalDatum);
    }
  }
});

test('named vertical references and explicit local benchmark identifiers retain their identity and provenance', () => {
  const p = site(), tin = p.state.surface.tin;
  for (const verticalDatum of ['NAVD88', 'NGVD29', 'North American Vertical Datum of 1988', 'CGVD2013', 'AHD',
    'Ordnance Datum Newlyn', 'WGS 84 ellipsoid', 'EGM96', 'Local BM-17 (m)', 'Cedar Creek BM 101',
    'Assumed BM #100', 'Level-A', 'TBM 2', 'Unknown Creek BM 1', 'Local benchmark 17', 'BM-17 [metres]',
    'Local BM No. 17', 'DHHN2016', 'N.Z.V.D. 2016']) {
    tin.sourceVertical = { verticalDatum };
    const r = run(p, { surfaceId: 'eg', surfaceReference: {}, checkpointReference: {},
      csv: directives.replace('level-A', verticalDatum) + opts.csv });
    assert.equal(r.report?.reference.verticalDatum, verticalDatum, verticalDatum);
    assert.deepEqual(r.report.operatorDeclared, []);
    const manual = run(p, { csv: '# EPSG: 26912\n# units: m\n' + opts.csv,
      surfaceReference: { verticalDatum }, checkpointReference: { verticalDatum } });
    assert.equal(manual.report?.reference.verticalDatum, verticalDatum, verticalDatum);
    assert.deepEqual(manual.report.operatorDeclared, ['surface.verticalDatum', 'checkpoint.verticalDatum']);
  }
  Object.assign(p.state, { units: 'ft', foot: 'ftUS', crs: crs(2227) });
  const verticalDatum = 'BM-17 [US survey foot]';
  tin.sourceVertical = { verticalDatum };
  const r = run(p, { surfaceId: 'eg', surfaceReference: {}, checkpointReference: {},
    csv: '# EPSG: 2227\n# units: ftUS\n# verticalDatum: ' + verticalDatum + '\n' + opts.csv });
  assert.equal(r.report?.reference.verticalDatum, verticalDatum);
});

test('absence screening cannot erase a disagreement or let supplied values replace imported records', () => {
  const p = site(), tin = p.state.surface.tin;
  const check = (surface, file, supplied) => {
    tin.sourceVertical = surface;
    return run(p, { surfaceId: 'eg', surfaceReference: supplied, checkpointReference: supplied,
      csv: directives.replace('level-A', file) + opts.csv });
  };
  const known = { verticalDatum: 'NAVD88' };
  blocked(check(known, 'NGVD29', known), 'conflict');
  blocked(check(known, 'Unknown height (m)', known), 'unverifiedDatum');
  blocked(check({ verticalDatum: 'No datum provided' }, 'NAVD88', known), 'unverifiedDatum');
  blocked(check({ ...known, verticalCoordinateSystemName: 'TBC' }, 'NAVD88', known), 'unverifiedDatum');
  blocked(check({ ...known, verticalCoordinateSystemName: 'NAVD88 (TBC)' }, 'NAVD88', known), 'unverifiedDatum');
  blocked(check(known, 'NAVD88 or NGVD29', known), 'unverifiedDatum');
  blocked(check({ verticalDatum: 'EPSG:26912' }, 'NAVD88', known), 'unverifiedDatum');
  blocked(check({ verticalDatum: 'BM No. 17A' }, 'BM No. 17B', {}), 'conflict');
  blocked(check({ verticalDatum: 'TBM M' }, 'TBM Z', {}), 'conflict');
  blocked(check({ verticalDatum: 'Local BM-17 (m)' }, 'Local BM-18 (m)', {}), 'conflict');
  blocked(check({ verticalDatum: 'Local BM-17 (m)' }, 'Local BM-17 (ft)', {}), 'conflict');
  blocked(check({ verticalDatum: 'NAVD88 (GEOID18)' }, 'NAVD88 (GEOID12B)', {}), 'conflict');
});

test('only a single supported vertical declaration fits the complete input', () => {
  const labels = ['NAVD88', 'NGVD29', 'WGS84 ellipsoid', 'EGM96', 'BM17', 'BM18'];
  for (const join of [' and ', '_', ' + ', ' / ', '/', ';', ' or ', ' | ', ' ']) {
    refuseDatums(labels.flatMap(a => labels.map(b => a + join + b)));
  }
  for (const base of labels) {
    refuseDatums(['Unknown if ', 'Unknown whether ', 'Possibly ', 'Unknown ', 'arbitrary '].map(prefix => prefix + base));
    refuseDatums([' (confirmation required)', ' (maybe)', ' - ask surveyor', ' (m) [ft]', ' height height'].map(tag => base + tag));
  }
  for (const code of ['26912', '5703', '0']) {
    refuseDatums(['EPSGCode:', 'EPSGCode ', 'verticalEPSG:', 'EPSG Code = ', 'EPSG_', 'EPSG::'].map(prefix => prefix + code));
  }
  refuseDatums(['Maple Road site datum', 'Cedar Creek site datum', 'BM No. ABC', 'ellipsoid-B', 'not-a-label',
    'BM No. NAVD88', 'BM-17/NGVD29', 'TBM (M)', 'NAVD88 (metres]', 'NAVD88 (m) (m)', 'NAVD88'.padEnd(201, ' ') + 'height',
    'NAVD88 / GEOID99Z', 'NGVD29 (GEOID18)', 'Local BM-17 / GEOID18', 'GEOID18', 'NAVD88/GEOID18/GEOID12B']);
});

test('supported datum spellings, height and unit annotations retain the declared geoid', () => {
  const p = site(), tin = p.state.surface.tin;
  const check = (surface, file) => {
    tin.sourceVertical = { verticalDatum: surface };
    return run(p, { surfaceId: 'eg', surfaceReference: {}, checkpointReference: {},
      csv: directives.replace('level-A', file) + opts.csv });
  };
  const models = ['GEOID18', 'GEOID12B', 'GEOID12A', 'GEOID09', 'GEOID03'];
  for (const model of models) {
    for (const datum of ['NAVD88', 'navd 88', 'NAVD-88', 'North American Vertical Datum of 1988']) {
      for (const suffix of ['/' + model, ' / ' + model, ' (' + model + ')', ' (' + model.toLowerCase() + ')']) {
        const file = datum + suffix;
        for (const label of [file, file + ' height (m)', file + ' metres', file + ' [metres] elevation', 'Height (m): ' + file]) {
          const result = check('NAVD88 (' + model + ')', label);
          assert.equal(result.report?.rows[0].status, 'paired', label);
          assert.ok(result.report.reference.verticalDatum.toUpperCase().includes(model));
          assert.deepEqual(result.report.operatorDeclared, []);
        }
      }
    }
    for (const other of models.filter(other => other !== model)) {
      blocked(check('NAVD88/' + model, 'NAVD88 (' + other + ')'), 'conflict');
    }
    blocked(check('NAVD88', 'NAVD88/' + model), 'conflict');
    blocked(check('NAVD88/' + model, 'NAVD88'), 'conflict');
  }
  for (const unit of ['ft', 'ftUS', 'US survey foot']) {
    const label = 'NAVD88 (' + unit + ')';
    blocked(check(label, label), 'conflict');
  }
  assert.equal(check('NAVD88 / GEOID-18', 'NAVD88 (GEOID 18) meters').report.rows[0].status, 'paired');
  assert.equal(check('NGVD 29', 'National Geodetic Vertical Datum of 1929').report.rows[0].status, 'paired');
});

test('automation can import a declared LandXML TIN and compare a CSV without overriding either reference', async () => {
  const { readLandXml } = await mod('landxml.js');
  const { applyIfcImport } = await mod('ifc-civil-read.js');
  const p = new Project();
  const xml = '<LandXML><Units><Metric linearUnit="meter"/></Units>' +
    '<CoordinateSystem epsgCode="26912" verticalDatum="NAVD88 / GEOID18" verticalCoordinateSystemName="NAVD88 (GEOID18) height"/>' +
    '<Surfaces><Surface name="Synthetic"><Definition surfType="TIN"><Pnts>' +
    '<P id="1">0 0 100</P><P id="2">0 4 100</P><P id="3">4 0 100</P></Pnts>' +
    '<Faces><F>1 2 3</F></Faces></Definition></Surface></Surfaces></LandXML>';
  const data = readLandXml(xml);
  Object.assign(p.state, { units: data.units, crs: crs(data.coordinateSystem.epsgCode) });
  const result = applyIfcImport(p, { ...data, georef: data.sourceVertical, refs: [] },
    { eg: 0, file: 'synthetic.xml', from: 'landxml' });
  assert.equal(result.eg, true);
  const before = snapshot(p);
  const csv = '# EPSG: 26912\n# units: m\n# verticalDatum: NAVD88 (GEOID18)\nPoint,E,N,Z\nA,1,1,100';
  const compare = input => run(p, { csv: input, surfaceId: 'eg', surfaceReference: {}, checkpointReference: {} });
  const { report } = compare(csv);
  assert.equal(report?.rows[0].residual, 0);
  assert.deepEqual(report.operatorDeclared, []);
  blocked(compare(csv.replace('GEOID18', 'GEOID12B')), 'conflict');
  assert.deepEqual(snapshot(p), before);
  const tin = p.state.surface.tin;
  p.tinVolumeSources = new WeakMap([[tin, { generation: p.documentGeneration, verticalDatum: 'NAVD88 (GEOID12B)' }]]);
  blocked(compare(csv), 'conflict');
  p.tinVolumeSources.delete(tin);
  tin.sourceVertical.verticalCoordinateSystemName = 'NAVD88 (GEOID12B)';
  blocked(compare(csv), 'conflict');
});
