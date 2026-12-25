#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const app = process.env.CC_DEVSHELL ? '../public_html/assets/apps/civilcraft/dev/' : '../../app/';
const { rtkCheckpointCsv } = await import(app + 'rtk-checkpoint-csv.js');

const header = 'record_type,checkpoint_id,easting,northing,observed_z,surface_z,residual_surface_minus_observed,status,source_line,surface_id,surface_name,horizontal_crs,xy_unit,z_unit,vertical_datum,source_resolution,source_resolution_unit,run_rtk_independence_confirmed,rtk_uncertainty,rtk_uncertainty_unit,input_count,paired_count,bias,rmse,max_abs_error,max_abs_error_id,sample_std_dev,operator_declared';

// Synthetic ridge z = 1 - |x| / 2. Only A-D pair. The serializer must use the supplied report.
const ridge = {
  surface: { id: 'tn1', name: 'RTK ridge', sourceResolution: 0.25, sourceResolutionUnit: 'm' },
  reference: { horizontalCrs: 'local-A', xyUnit: 'm', zUnit: 'm', verticalDatum: 'level-A' },
  operatorDeclared: ['surface.verticalDatum', 'checkpoint.horizontalCrs'],
  rtk: { independenceConfirmed: true, uncertainty: 15, uncertaintyUnit: 'mm' },
  summary: { inputCount: 6, pairedCount: 4, bias: -3/32, rmse: Math.sqrt(21)/16, maxAbsError: 0.5, maxAbsErrorId: 'D', sampleStdDev: 0.3125 },
  rows: [
    { id: 'A', easting: -2, northing: 0, observedZ: 0, surfaceZ: 0, residual: 0, status: 'paired', sourceLine: 2 },
    { id: 'B', easting: 1, northing: 1, observedZ: 0.625, surfaceZ: 0.5, residual: -0.125, status: 'paired', sourceLine: 3 },
    { id: 'C', easting: -1, northing: 1, observedZ: 0.25, surfaceZ: 0.5, residual: 0.25, status: 'paired', sourceLine: 4 },
    { id: 'D', easting: 3, northing: 0, observedZ: 0, surfaceZ: -0.5, residual: -0.5, status: 'paired', sourceLine: 5 },
    { id: 'OUT', easting: 3, northing: 2, observedZ: 0, surfaceZ: null, residual: null, status: 'outside', sourceLine: 6 },
    { id: 'BLANK', easting: 0, northing: 1, observedZ: null, status: 'missing-z', sourceLine: 7 },
  ],
};

test('keeps every checkpoint and status and signed numbers in one table', () => {
  const before = structuredClone(ridge);
  const csv = rtkCheckpointCsv(ridge);
  const maxTail = 'tn1,RTK ridge,local-A,m,m,level-A,0.25,m,true,15,mm,6,4,-0.09375,0.286411,0.5,D,0.3125,surface.verticalDatum|checkpoint.horizontalCrs';
  const tail = maxTail.replace(',D,', ',,');
  assert.deepEqual(csv.split('\r\n'), [
    header,
    'checkpoint,A,-2,0,0,0,0,paired,2,' + tail,
    'checkpoint,B,1,1,0.625,0.5,-0.125,paired,3,' + tail,
    'checkpoint,C,-1,1,0.25,0.5,0.25,paired,4,' + tail,
    'checkpoint,D,3,0,0,-0.5,-0.5,paired,5,' + maxTail,
    'checkpoint,OUT,3,2,0,,,outside,6,' + tail,
    'checkpoint,BLANK,0,1,,,,missing-z,7,' + tail,
    '',
  ]);
  assert.deepEqual(ridge, before);
});

test('empty input keeps one summary record, with zero and false distinct from unknowns', () => {
  const report = {
    surface: { id: 'tn1', name: 'RTK ridge' }, reference: null, rtk: { independenceConfirmed: false },
    summary: { inputCount: 0, pairedCount: 0, bias: null }, rows: [],
  };
  const records = rtkCheckpointCsv(report).split('\r\n');
  assert.equal(records.length, 3);
  const [head, row, end] = records;
  assert.equal(head, header);
  assert.deepEqual(row.split(','), [
    'summary', '', '', '', '', '', '', '', '', 'tn1', 'RTK ridge', '', '', '', '', '', '', 'false', '', '', '0', '0', '', '', '', '', '', '',
  ]);
  assert.equal(end, '');
});

test('zero pairs still emits exclusions, omitting unavailable measures and unrelated metadata', () => {
  const report = {
    surface: { id: 'sf2', name: 'Grid', file: 'private.tif' }, reference: { xyUnit: 'ft', zUnit: 'm' },
    rtk: { uncertainty: 0, uncertaintyUnit: 'm' }, summary: { inputCount: 1, pairedCount: 0, rmse: NaN },
    rows: [{ id: '001', easting: 1.2345678901234567, northing: 0, observedZ: 0, surfaceZ: NaN,
      residual: -Infinity, status: 'no-data', sourceLine: 12, path: 'private.csv' }],
  };
  const records = rtkCheckpointCsv(report).split('\r\n');
  assert.equal(records.length, 3);
  assert.deepEqual(records[1].split(','), [
    'checkpoint', '001', '1.2345678901234567', '0', '0', '', '', 'no-data', '12',
    'sf2', 'Grid', '', 'ft', 'm', '', '', '', '', '0', 'm', '1', '0', '', '', '', '', '', '',
  ]);
});

test('escapes embedded quotes, commas and line breaks without losing Unicode or splitting records', () => {
  const report = {
    surface: { id: 'tn2', name: 'Côte "A", 西\r\nnew' }, reference: { horizontalCrs: 'x\ry', verticalDatum: 'N\nZ' },
    summary: { inputCount: 1, pairedCount: 1, bias: 0, rmse: 0, maxAbsError: 0, maxAbsErrorId: 'A,"B"' },
    rows: [{ id: 'A,"B"', easting: 0, northing: 0, observedZ: 0, surfaceZ: 0, residual: 0, status: 'paired', sourceLine: 2 }],
  };
  assert.equal(rtkCheckpointCsv(report), header + '\r\n' +
    'checkpoint,"A,""B""",0,0,0,0,0,paired,2,tn2,"Côte ""A"", 西\r\nnew","x\ry",,,"N\nZ",,,,,,1,1,0,0,0,"A,""B""",,\r\n');
});

test('guards text prefixes, including whitespace and fullwidth forms, while keeping negatives numeric', () => {
  const report = {
    surface: { id: '@id', name: '  =name', sourceResolutionUnit: '＝unit' },
    reference: { horizontalCrs: '+crs', xyUnit: '＋xy', zUnit: '－z', verticalDatum: '\t=datum' },
    rtk: { uncertaintyUnit: '＠unit' }, summary: { inputCount: 1, pairedCount: 1, bias: -0.25, maxAbsErrorId: '-0.125' },
    rows: [{ id: '-0.125', easting: -1, northing: 0, observedZ: 0, surfaceZ: -0.25, residual: -0.25,
      status: '=status', sourceLine: 2 }],
  };
  const records = rtkCheckpointCsv(report).split('\r\n');
  assert.equal(records.length, 3);
  assert.deepEqual(records[1].split(','), [
    'checkpoint', "'-0.125", '-1', '0', '0', '-0.25', '-0.25', "'=status", '2', "'@id", "'  =name",
    "'+crs", "'＋xy", "'－z", "'\t=datum", '', "'＝unit", '', '', "'＠unit", '1', '1', '-0.25', '', '', "'-0.125", '', '',
  ]);
});

test('operator declarations survive even without rows and receive the same text protection', () => {
  const report = { surface: { id: 'sf1', name: 'G' }, summary: { inputCount: 0, pairedCount: 0 }, rows: [] };
  for (const [operatorDeclared, expected] of [[[], ''], [['checkpoint.zUnit'], 'checkpoint.zUnit'], [['=id'], "'=id"]]) {
    const record = rtkCheckpointCsv({ ...report, operatorDeclared }).split('\r\n')[1].split(',');
    assert.equal(record.length, 28);
    assert.equal(record[27], expected);
  }
});

test('one leading escape is reversible for formula-like IDs, literal apostrophes and the maximum ID', () => {
  const ids = ['=1+1', "'=1+1", "''=1+1", "'plain", "'", '＋1', '  @A', '001'];
  const rows = ids.map((id, i) => ({ ...ridge.rows[0], id, sourceLine: i + 2 }));
  for (const maxAbsErrorId of ids) {
    const summary = { ...ridge.summary, inputCount: rows.length, pairedCount: rows.length, maxAbsErrorId };
    const records = rtkCheckpointCsv({ ...ridge, rows, summary }).split('\r\n').slice(1, -1).map(s => s.split(','));
    const decode = text => text.replace(/^'/, '');
    assert.deepEqual(records.map(r => decode(r[1])), ids);
    assert.deepEqual(records.map(r => r[25]).filter(Boolean), [records[ids.indexOf(maxAbsErrorId)][1]]);
    assert.ok(records.every(r => !/^\s*[=+\-@＝＋－＠]/.test(r[1])));
  }
});

test('an 8192-character maximum ID is preserved once in the maximum column without dropping any rows', () => {
  const maxAbsErrorId = '=' + 'x'.repeat(8191);
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...ridge.rows[0], id: i === 998 ? maxAbsErrorId : 'P' + i, sourceLine: i + 2 }));
  const summary = { ...ridge.summary, inputCount: 1000, pairedCount: 1000, maxAbsErrorId };
  const csv = rtkCheckpointCsv({ ...ridge, rows, summary });
  assert.ok(Buffer.byteLength(csv) < 300000);
  assert.equal(csv.split('\r\n').length, 1002);
  assert.equal(csv.split("'" + maxAbsErrorId).length, 3);
});

test('rounds float noise in computed values to the report precision and keeps entered values', () => {
  // Values from the Dec 2026 browser check: 100.2 - 100.25 and friends.
  const report = {
    surface: { id: 'eg', name: 'Existing ground' }, reference: { zUnit: 'm' },
    summary: { inputCount: 2, pairedCount: 2, bias: 0.046666666666666856, rmse: 0.08286535263103872,
      maxAbsError: 0.09999999999999432, maxAbsErrorId: 'CP2', sampleStdDev: 0.08386497083605826 },
    rows: [
      { id: 'CP1', easting: 2.123456789, northing: 2, observedZ: 100.2512345, surfaceZ: 100.20000000000002,
        residual: -0.04999999999999716, status: 'paired', sourceLine: 2 },
      { id: 'CP2', easting: 5, northing: 5, observedZ: 100.4, surfaceZ: 100.5, residual: 4e-15, status: 'paired', sourceLine: 3 },
    ],
  };
  const records = rtkCheckpointCsv(report).split('\r\n').map(r => r.split(','));
  assert.deepEqual(records[1].slice(2, 7), ['2.123456789', '2', '100.2512345', '100.2', '-0.05']);
  assert.deepEqual(records[2].slice(4, 7), ['100.4', '100.5', '0']);
  assert.deepEqual([22, 23, 24, 25, 26].map(i => records[2][i]), ['0.046667', '0.082865', '0.1', 'CP2', '0.083865']);
});

test('refuses a complete export over 16 MiB measured in UTF-8 bytes', () => {
  const rows = Array(1000).fill(ridge.rows[0]);
  assert.throws(() => rtkCheckpointCsv({ ...ridge, rows, surface: { name: '水'.repeat(6000) } }), RangeError);
});
