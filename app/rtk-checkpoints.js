/* SPDX-License-Identifier: Apache-2.0 */
/** Read-only RTK checks. Coordinates and elevations must already be in the selected TIN's frame. */
import { orient2d } from 'robust-predicates';
import { isNum, footOf, footMismatch, METRES_PER, FOOT_M } from './units.js';
import { byCode, catalogLoaded, crsProblem } from './crs.js';
import { crsFromLandXmlForOpen } from './gis-read.js';

const formats = ['PNEZD', 'PENZD', 'PNEZ', 'PENZ'];
const headers = new Map([
  ['id', 'P'], ['point', 'P'], ['pt', 'P'], ['p', 'P'],
  ['easting', 'E'], ['e', 'E'], ['x', 'E'], ['northing', 'N'], ['n', 'N'], ['y', 'N'],
  ['elevation', 'Z'], ['elev', 'Z'], ['z', 'Z'], ['description', 'D'], ['desc', 'D'], ['d', 'D'], ['code', 'D'],
  ['origin', 'O'],
]);
function number(s) {
  const n = Number(s);
  if (!isNum(s) || !Number.isFinite(n)) return NaN;
  return n === 0 && /[1-9]/.test(s.split(/[eE]/)[0]) ? NaN : n;
}

// Single physical line per record. Never recover from a stray quote by shifting columns.
function fields(line) {
  const cell = /(?:[ \t]*"((?:[^"]|"")*)"[ \t]*|([^",]*))(,|$)/y;
  const row = [];
  for (;;) {
    const match = cell.exec(line);
    if (!match) return null;
    row.push((match[1] === undefined ? match[2] : match[1].replace(/""/g, '"')).trim());
    if (!match[3]) return row;
  }
}

/** A header is required unless the caller explicitly declares the order. Origin is optional after the regular fields.
 *  Leading # key: value lines may state reference fields, EPSG, units or noData. Unknown declarations block the file. */
export function parseCheckpointCsv(csv, format = 'auto') {
  const rows = [], ids = new Set(), reference = {};
  let sourceLine = 0, order = '', noData = null;
  const fail = code => ({ rows: [], diagnostics: [{ code, sourceLine }] });
  if (typeof csv !== 'string' || (format !== 'auto' && !formats.includes(format))) return fail('header');
  for (const line of csv.replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    sourceLine++;
    if (!line.trim()) continue;
    if (/^\s*#/.test(line)) {
      const m = /^\s*#\s*(horizontalCrs|EPSG|xyUnit|zUnit|units|verticalDatum|noData)\s*[:=]\s*(.+?)\s*$/i.exec(line);
      if (order || !m || !m[2].trim()) return fail('metadata');
      const key = m[1].toLowerCase(), value = m[2].trim();
      if (key === 'nodata') {
        if (noData !== null || !Number.isFinite(number(value))) return fail('metadata');
        noData = number(value);
      } else {
        const keys = { epsg: ['horizontalCrs'], horizontalcrs: ['horizontalCrs'], xyunit: ['xyUnit'],
          zunit: ['zUnit'], units: ['xyUnit', 'zUnit'], verticaldatum: ['verticalDatum'] };
        for (const k of keys[key]) {
          if (reference[k]) return fail('metadata');
          reference[k] = key === 'epsg' ? 'EPSG:' + value : value;
        }
      }
      continue;
    }
    const row = fields(line);
    if (!row) return fail('quoting');
    if (!order) {
      const letters = row.map(v => headers.get(v.toLowerCase()) || '?').join('');
      const bare = letters.replace(/O$/, '');
      if (formats.includes(bare)) {
        if (format !== 'auto' && format !== bare) return fail('header');
        order = letters;
        continue;
      }
      if (format === 'auto') return fail('header');
      order = format;
    }
    if (row.length !== order.length) return fail('columns');
    const id = row[0], easting = number(row[order.indexOf('E')]), northing = number(row[order.indexOf('N')]);
    const observedZ = row[3] === '' ? null : number(row[3]);
    if (!id || /[\x00-\x1f\x7f]/.test(id)) return fail('id');
    if (ids.has(id)) return fail('duplicate');
    if (!Number.isFinite(easting) || !Number.isFinite(northing) || Number.isNaN(observedZ)) return fail('number');
    ids.add(id);
    const origin = order.endsWith('O') ? row.at(-1).toLowerCase() : 'rtk';
    rows.push({ id, easting, northing, observedZ, origin, sourceLine });
  }
  return { rows, reference, noData, diagnostics: [] };
}

const blocked = (code, field) => ({ report: null, diagnostics: [field ? { code, field } : { code }] });
const absent = v => v == null || v === '';
const refKeys = ['horizontalCrs', 'xyUnit', 'zUnit', 'verticalDatum'];

function canonical(key, value) {
  if (key === 'horizontalCrs') {
    const code = /^(?:EPSG:\s*)?([1-9]\d{2,5})$/i.exec(String(value).trim());
    return code && 'EPSG:' + code[1];
  }
  if (key === 'verticalDatum') {
    const name = typeof value === 'string' && value.trim().replace(/\s+/g, ' ');
    return name && !/^(?:unknown|unspecified|none|n\/?a|null|\?)$/i.test(name) ? name : null;
  }
  return ['m', 'ft', 'ftUS'].includes(value) ? value : null;
}

function referenceFor(project, tin, parsed, options) {
  const { state: s } = project, c = s.crs;
  if (!catalogLoaded()) return blocked('catalog');
  if (s.landXmlSource?.ground || c?.local || c?.axes === 'ws' || crsProblem(c, s.units) || footMismatch(s) || !['ft', 'm'].includes(s.units)) return blocked('frame');
  const unit = s.units === 'm' || s.foot || c ? footOf(s.units, c, s.foot) : null;
  const vertical = tin?.sourceVertical;
  const target = { horizontalCrs: c?.code, xyUnit: unit, zUnit: unit,
    verticalDatum: vertical?.verticalDatum || vertical?.verticalCoordinateSystemName };
  const operatorDeclared = [], reference = {};
  for (const [side, known, supplied] of [['surface', target, options.surfaceReference], ['checkpoint', parsed.reference, options.checkpointReference]]) {
    if (Object.keys(supplied ?? {}).some(key => !refKeys.includes(key))) return blocked('frame', side);
    for (const key of refKeys) {
      const field = side + '.' + key;
      const values = [known[key], supplied?.[key]].filter(v => !absent(v));
      if (!values.length) return blocked('missing', field);
      if (absent(known[key])) operatorDeclared.push(field);
      for (const raw of values) {
        const value = canonical(key, raw);
        if (!value) return blocked('invalid', field);
        if (reference[key] && reference[key].toLowerCase() !== value.toLowerCase()) return blocked('conflict', field);
        reference[key] = value;
      }
    }
  }

  const { horizontalCrs, xyUnit, zUnit } = reference;
  const grid = byCode(horizontalCrs.slice(5));
  if (!grid || grid.axes === 'ws' || grid.unit !== xyUnit || (c && c.proj4 !== grid.proj4) ||
      (xyUnit === 'm') !== (s.units === 'm') || zUnit !== xyUnit) return blocked('frame');

  // Import evidence is per TIN and document. A saved TIN can retain its datum without its import session.
  const source = project.tinVolumeSources?.get(tin);
  if (source) {
    if (source.generation !== project.documentGeneration) return blocked('stale');
    const cs = source.coordinateSystem;
    if (cs?.ground || cs?.local || (source.mapped && !cs) ||
        (source.convertedUnit && source.convertedUnit !== xyUnit) ||
        (source.linearUnit && METRES_PER[source.linearUnit] !== (xyUnit === 'm' ? 1 : FOOT_M[xyUnit]))) return blocked('frame');
    if (cs && crsFromLandXmlForOpen(cs).crs?.code !== grid.code) return blocked('frame');
  }
  return { reference, operatorDeclared };
}

function targetOf(project, id) {
  const { surface, terrains = [] } = project.state;
  if (id === 'eg' && surface.tin) return { name: surface.name, tin: surface.tin, build: () => project.eg() };
  const extra = project.extraList().find(x => x.id === id);
  if (extra && project.xtins.has(id)) return { name: extra.name, tin: project.xtins.get(id), build: () => project.extraBuilt(id) };
  const terrain = terrains.find(t => t.id === id);
  if (terrain) return { terrain, name: terrain.name, build: () => project.terrainBuilt(terrain) };
  return null;
}

// Check the original records before surfaceFromFaces can discard faces or coerce a missing Z to zero.
function validRecords({ pts, faces }) {
  return Array.isArray(pts) && Array.isArray(faces) && faces.length > 0 && faces.every(f => Array.isArray(f) &&
    f.length === 3 && f.every(i => Number.isInteger(i) && Number.isFinite(pts[i]?.x) && Number.isFinite(pts[i].y) && Number.isFinite(pts[i].z)));
}

// elevationAt returns the first covering face. Reject any overlap, even away from the checks,
// and require touching faces to agree in height. Surface triangles are CCW (orient2d < 0).
function validMesh(surface) {
  const { X, Y, Z, tris, nT } = surface;
  const side = (a, b, c) => orient2d(X[a], Y[a], X[b], Y[b], X[c], Y[c]);
  for (let i = 0; i < tris.length; i += 3) {
    if (!(side(tris[i], tris[i + 1], tris[i + 2]) < 0)) return false;
  }
  const { area2d, area3d } = surface.stats();
  if (!nT || !Number.isFinite(area3d) || !(area2d > 0)) return false;

  function sameHeight(a, b, p) {
    if (a === p || b === p) return true;
    const axis = Math.abs(X[b] - X[a]) >= Math.abs(Y[b] - Y[a]) ? X : Y;
    const t = (axis[p] - axis[a]) / (axis[b] - axis[a]);
    if (t < 0 || t > 1) return true; // collinear, beyond the segment
    const expected = Z[a] + (Z[b] - Z[a]) * t;
    return Math.abs(Z[p] - expected) <= 32 * Number.EPSILON * Math.max(1, Math.abs(Z[a]), Math.abs(Z[b]));
  }

  function compatible(i, j) {
    let separated = false;
    for (let pass = 0; pass < 2; pass++) {
      const first = pass ? j : i, second = pass ? i : j;
      for (let k = 0; k < 3; k++) {
        const a = tris[first + k], b = tris[first + (k + 1) % 3];
        let outside = true;
        for (let l = 0; l < 3; l++) {
          const c = tris[second + l], d = side(a, b, c);
          if (d < 0) outside = false;
          if (d === 0 && !sameHeight(a, b, c)) return false;
        }
        if (outside) separated = true;
      }
    }
    return separated;
  }

  const { start, items } = surface.grid();
  for (let k = 1; k < start.length; k++) {
    for (let i = start[k - 1]; i < start[k]; i++) {
      for (let j = i + 1; j < start[k]; j++) if (!compatible(3 * items[i], 3 * items[j])) return false;
    }
  }
  return true;
}

function sample(surface, row, noData, surfaceNoData) {
  const { id, easting, northing, observedZ, sourceLine, origin } = row;
  const result = { id, easting, northing, observedZ, sourceLine, surfaceZ: null, residual: null };
  if (origin !== 'rtk') result.status = 'not-independent';
  else if (observedZ === null) result.status = 'missing-z';
  else if (observedZ === noData) result.status = 'no-data';
  else {
    const z = surface.elevationAt(easting, northing);
    if (z === null) result.status = 'outside';
    else if (!Number.isFinite(z) || z === surfaceNoData) result.status = 'no-surface';
    else {
      result.status = 'paired';
      result.surfaceZ = z;
      result.residual = z - observedZ;
    }
  }
  return result;
}

function summarize(rows) {
  let n = 0, sum = 0, squares = 0, maxAbsError = null, maxAbsErrorId = null;
  for (const { id, residual: d } of rows) {
    if (d === null) continue;
    n++;
    sum += d;
    squares += d * d;
    if (maxAbsError === null || Math.abs(d) > maxAbsError) {
      maxAbsError = Math.abs(d);
      maxAbsErrorId = id;
    }
  }
  const bias = n ? sum / n : null;
  let scatter = 0;
  if (n > 1) for (const { residual: d } of rows) if (d !== null) scatter += (d - bias) ** 2;
  if (![sum, squares, scatter].every(Number.isFinite)) return null;
  return { inputCount: rows.length, pairedCount: n, bias, rmse: n ? Math.sqrt(squares / n) : null,
    maxAbsError, maxAbsErrorId, sampleStdDev: n > 1 ? Math.sqrt(scatter / (n - 1)) : null };
}

/** Caller loads the CRS catalog and guards document and input ownership across async reads via isCurrent().
 *  Returns { report, diagnostics }. A blocked run has no report. No pairs gives a report with null statistics.
 *  Residual = selected TIN minus independent observation. Resolution and uncertainty are labels only. */
export function runRtkCheckpoints(project, options = {}) {
  const { surfaceId: id, csv, format, independenceConfirmed, uncertainty = null, uncertaintyUnit = null,
    sourceResolution = null, sourceResolutionUnit = null, isCurrent = () => true } = options;
  if (independenceConfirmed !== true) return blocked('independence');
  if (!project || !isCurrent()) return blocked('stale');
  const { version, documentGeneration, pointsVersion } = project;
  const current = () => isCurrent() && project.version === version && project.documentGeneration === documentGeneration && project.pointsVersion === pointsVersion;
  const target = targetOf(project, id);
  if (!target) return blocked('unavailable');
  const parsed = parseCheckpointCsv(csv, format);
  if (parsed.diagnostics.length) return { report: null, diagnostics: parsed.diagnostics };
  const basis = referenceFor(project, target.tin, parsed, options);
  if (basis.diagnostics) return basis;
  const noData = options.noData ?? parsed.noData;
  if (noData !== null && !Number.isFinite(noData)) return blocked('invalid', 'noData');
  if (parsed.noData !== null && parsed.noData !== noData) return blocked('conflict', 'noData');
  for (const [key, value, unit] of [['uncertainty', uncertainty, uncertaintyUnit], ['sourceResolution', sourceResolution, sourceResolutionUnit]]) {
    if (value === null && unit === null) continue;
    if (!Number.isFinite(value) || value < 0 || (key === 'sourceResolution' && !value) ||
        !['m', 'mm', 'cm', 'ft', 'ftUS'].includes(unit)) return blocked('invalid', key);
  }

  if (target.tin && !validRecords(target.tin)) return blocked('mesh');
  const tn = target.terrain;
  if (tn?.objects?.length && project.eg().rebuilding) return blocked('unavailable');
  const built = target.build();
  if (!current()) return blocked('stale');
  if (!built?.surface || built.rebuilding) return blocked('unavailable');
  if (built.report?.errors.length || built.report?.notes.length || built.problems?.length || built.notes?.length) return blocked('mesh');
  if (tn?.boundary || tn?.holes?.length) {
    const data = built.parts ? built.parts.find(p => p.isLines)?.data : built.data;
    if ((tn.boundary && !data?.outer) || data?.holes?.length !== (tn.holes?.length ?? 0)) return blocked('mesh');
  }
  try {
    if (!validMesh(built.surface)) return blocked('mesh');
  } catch (err) {
    if (err instanceof RangeError) return blocked('mesh');
    throw err;
  }
  // Only an explicit common sentinel can exclude a TIN value. A CSV declaration belongs to its observations.
  const rows = parsed.rows.map(row => sample(built.surface, row, noData, options.noData));
  const summary = summarize(rows);
  if (!current()) return blocked('stale');
  if (!summary) return blocked('invalid', 'residual');
  return { report: {
    surface: { id, name: target.name, sourceResolution, sourceResolutionUnit },
    ...basis, rtk: { independenceConfirmed, uncertainty, uncertaintyUnit }, summary, rows,
  }, diagnostics: [] };
}
