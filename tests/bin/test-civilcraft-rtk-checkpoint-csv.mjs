#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const app = process.env.CC_DEVSHELL ? '../public_html/assets/apps/civilcraft/dev/' : '../../app/';
const { rtkCheckpointCsv } = await import(app + 'rtk-checkpoint-csv.js');

const header = 'record_type,checkpoint_id,easting,northing,observed_z,surface_z,residual_surface_minus_observed,status,source_line,surface_id,surface_name,horizontal_crs,xy_unit,z_unit,vertical_datum,source_resolution,source_resolution_unit,rtk_independence_confirmed,rtk_uncertainty,rtk_uncertainty_unit,input_count,paired_count,bias,rmse,max_abs_error,max_abs_error_id,sample_std_dev,operator_declared';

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

test('keeps every checkpoint and status, signed numbers and full precision in one table', () => {
  const before = structuredClone(ridge);
  const csv = rtkCheckpointCsv(ridge);
  const tail = 'tn1,RTK ridge,local-A,m,m,level-A,0.25,m,true,15,mm,6,4,-0.09375,0.28641098093474,0.5,D,0.3125,surface.verticalDatum|checkpoint.horizontalCrs';
  assert.deepEqual(csv.split('\r\n'), [
    header,
    'checkpoint,A,-2,0,0,0,0,paired,2,' + tail,
    'checkpoint,B,1,1,0.625,0.5,-0.125,paired,3,' + tail,
    'checkpoint,C,-1,1,0.25,0.5,0.25,paired,4,' + tail,
    'checkpoint,D,3,0,0,-0.5,-0.5,paired,5,' + tail,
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
    rtk: { uncertaintyUnit: '＠unit' }, summary: { inputCount: 1, pairedCount: 1, bias: -1e-12, maxAbsErrorId: '-0.125' },
    rows: [{ id: '-0.125', easting: -1, northing: 0, observedZ: 0, surfaceZ: -1e-12, residual: -1e-12,
      status: '=status', sourceLine: 2 }],
  };
  const records = rtkCheckpointCsv(report).split('\r\n');
  assert.equal(records.length, 3);
  assert.deepEqual(records[1].split(','), [
    'checkpoint', "'-0.125", '-1', '0', '0', '-1e-12', '-1e-12', "'=status", '2', "'@id", "'  =name",
    "'+crs", "'＋xy", "'－z", "'\t=datum", '', "'＝unit", '', '', "'＠unit", '1', '1', '-1e-12', '', '', "'-0.125", '', '',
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
