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

// Screen for an identifier only. Never compare the stripped labels or use them in reports.
const datumDescriptors = new Set([
  'vertical', 'datum', 'vdatum', 'verticaldatum', 'reference', 'coordinate', 'system', 'crs', 'vcrs', 'z',
  'height', 'heights', 'ht', 'elevation', 'elevations', 'elev', 'ellipsoidal', 'orthometric', 'geoid',
  'units', 'unit', 'mm', 'cm', 'm', 'metre', 'meter', 'metres', 'meters', 'ft', 'feet', 'foot', 'ftus', 'usft',
  'us', 'intl', 'international', 'survey', 'local', 'assumed', 'arbitrary', 'site', 'project', 'custom', 'user',
  'of', 'the', 'in', 'source', 'file', 'is', 'has', 'been', 'yet', 'to', 'be', 'by', 'info', 'information',
]);
const datumQualifiers = new Set(['benchmark', 'bench', 'bm', 'tbm', 'mark', 'level', 'ellipsoid']);
const datumStatus = new Set([
  'data', 'known', 'defined', 'available', 'applicable', 'specified', 'given', 'provided', 'supplied',
  'recorded', 'assigned', 'declared', 'established', 'verified', 'determined', 'confirmed', 'set',
  'stated', 'reported', 'entered', 'identified', 'selected', 'resolved', 'named', 'listed', 'documented',
  'decided', 'advised', 'valid', 'invalid', 'sure',
]);
function datumPlaceholder(word) {
  return /^(?:x+|na|nil|null|none|no|not|unk|tb[acd]|pending|other|default|placeholder|missing|blank|empty)$/.test(word) ||
    datumStatus.has(word.replace(/^(?:un|notyet|not|no|tobe)/, ''));
}

// The app's grid catalog contains no vertical CRS registry. Even a well-formed EPSG label is unverified.
const verticalCode = /(?:^|[^\p{L}\p{N}])e[.\s_-]*p[.\s_-]*s[.\s_-]*g(?!\p{L})/iu;
const unresolvedAbbreviation = /(?:^|[^\p{L}\p{N}])(?:t[.\s_-]*b[.\s_-]*[acd]|n[.\s_-]*a)(?![\p{L}\p{N}])/u;
const unresolvedWords = new Set([
  'or', 'vs', 'versus', 'either', 'not', 'nil', 'pending', 'tentative', 'uncertain', 'maybe',
  'verify', 'confirm', 'check', 'unresolved', 'unsure', 'missing', 'none', 'null', 'invalid', 'placeholder',
]);

function unresolvedDatum(text, words) {
  // A slash can be part of an ID such as BM-17/2. Multiple numbered vertical datums or benchmarks are ambiguous.
  if (unresolvedAbbreviation.test(text) || /[?|;]|\s\/|\/(?!\d)|\bto[\s_-]+be\b/.test(text) ||
      text.match(/\b[a-z]+vd[ -]*\d+\b/g)?.length > 1 ||
      text.match(/\b(?:t?bm|bench[ -]?mark)\b/g)?.length > 1) return true;

  // A separate "unknown" qualifier differs from a place name such as Unknown Creek BM 1.
  if (/\bunknown\b\s*[^\p{L}\p{N}\s]/u.test(text)) return true;
  return words.some((word, i) => {
    if (word === 'unknown') {
      const next = words[i + 1];
      return !next || datumDescriptors.has(next) || datumQualifiers.has(next);
    }
    if (word === 'no') return !datumQualifiers.has(words[i - 1]); // BM No. R42
    return unresolvedWords.has(word) || (/^(?:un|not|tobe)/.test(word) && datumPlaceholder(word));
  });
}

function namedDatum(name) {
  const text = name.normalize('NFKC').toLowerCase().replace(/\bu\.s\./g, 'us');
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (unresolvedDatum(text, words)) return false;

  // A bare letter can be the ID even if it looks like a unit, axis or placeholder. TBM M differs from TBM (m).
  if (/\b(?:t?bm|bench[ -]?mark)(?:[ .:-]+(?:no|number)\b)?[ .:#-]+\p{L}(?![\p{L}\p{N}])/u.test(text)) return true;

  const parts = words.filter(word => !datumDescriptors.has(word) && !datumQualifiers.has(word));
  // Rejoin punctuated abbreviations (N/A, T.B.C.) and check compact metadata such as DatumUnknown.
  const id = parts.filter(word => !datumPlaceholder(word)).join('')
    .replace(/(?:vertical)?datum|heights?|elevations?/g, '');
  if (!id || datumPlaceholder(id) || /^\d+(?:mm|cm|m|ft|ftus|usft|feet|foot|met(?:er|re)s?)$/.test(id)) return false;
  if (id.length > 1 && /\p{L}/u.test(id)) return true;
  // A number or letter needs an explicit qualifier, such as BM No. 17 or Level-A.
  return words.some(word => datumQualifiers.has(word)) &&
    parts.every(word => word === 'no' || !datumPlaceholder(word));
}

function canonical(key, value) {
  if (key === 'horizontalCrs') {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const code = /^(?:EPSG:\s*)?([1-9]\d{2,5})$/i.exec(String(value).trim());
    return code && 'EPSG:' + code[1];
  }
  if (key === 'verticalDatum') {
    if (typeof value !== 'string' || /\p{C}/u.test(value) || !namedDatum(value)) return null;
    return value.trim().replace(/\s+/g, ' ').replace(/ height$/i, '');
  }
  return ['m', 'ft', 'ftUS'].includes(value) ? value : null;
}

function matches(value, ...expected) {
  if (absent(value)) return true;
  if (typeof value !== 'string') return false;
  const label = value.trim().replace(/\s+/g, ' ').toLowerCase();
  return expected.some(name => name?.toLowerCase() === label);
}

function gridNameMatches(name, grid) {
  return matches(name, grid.name) || canonical('horizontalCrs', name) === 'EPSG:' + grid.code;
}

// IFC stores these hints independently of the CRS identifier. Accept only catalog-backed labels.
function hintsMatch(source, grid) {
  const [datum, projection] = grid.name.split(' / ');
  const zone = /\bzone (\d+[NS]?)\b/i.exec(projection)?.[1];
  return matches(source.geodeticDatum, datum, /\+datum=(\S+)/.exec(grid.proj4)?.[1]) &&
    matches(source.projection, projection, /\+proj=(\S+)/.exec(grid.proj4)?.[1]) &&
    matches(source.zone, zone, /\+zone=(\d+)\b/.exec(grid.proj4)?.[1]);
}

function referenceFor(project, tin, parsed, options) {
  const { state: s } = project, c = s.crs;
  if (!catalogLoaded()) return blocked('catalog');
  if (s.landXmlSource?.ground || c?.local || c?.axes === 'ws' || crsProblem(c, s.units) || footMismatch(s) || !['ft', 'm'].includes(s.units)) return blocked('frame');
  if (s.units === 'ft' && !absent(s.foot) && !['ft', 'ftUS'].includes(s.foot)) return blocked('frame');
  const unit = s.units === 'm' || s.foot || c ? footOf(s.units, c, s.foot) : null;
  const source = project.tinVolumeSources?.get(tin);
  if (source && source.generation !== project.documentGeneration) return blocked('stale');
  const verticalNames = v => [v?.verticalDatum, v?.verticalCoordinateSystemName].filter(name => !absent(name));
  const vertical = verticalNames(tin?.sourceVertical);
  const target = { horizontalCrs: c?.code, xyUnit: unit, zUnit: unit, verticalDatum: vertical[0] };
  const operatorDeclared = [], reference = {};
  for (const [side, known, supplied] of [['surface', target, options.surfaceReference], ['checkpoint', parsed.reference, options.checkpointReference]]) {
    if (Object.keys(supplied ?? {}).some(key => !refKeys.includes(key))) return blocked('frame', side);
    for (const key of refKeys) {
      const field = side + '.' + key;
      const values = [known[key], supplied?.[key]].filter(v => !absent(v));
      if (!values.length) return blocked('missing', field);
      if (absent(known[key])) operatorDeclared.push(field);
      if (field === 'surface.verticalDatum') {
        // Source history can contradict a declaration, but cannot fill a missing datum on a different TIN.
        values.push(...vertical.slice(1), ...[s.landXmlSource, source, source?.coordinateSystem].flatMap(verticalNames));
      }
      for (const raw of values) {
        if (key === 'verticalDatum' && typeof raw === 'string' && verticalCode.test(raw.normalize('NFKC'))) {
          return blocked('frame', field);
        }
        const value = canonical(key, raw);
        if (!value) return blocked('invalid', field);
        if (reference[key] && reference[key].toLowerCase() !== value.toLowerCase()) return blocked('conflict', field);
        reference[key] = value;
      }
    }
  }

  const { horizontalCrs, xyUnit, zUnit } = reference;
  const grid = byCode(horizontalCrs.slice(5));
  // crs.grid names a shift file for transformations. This comparison uses stored numbers without any shift.
  if (!grid || grid.axes === 'ws' || grid.unit !== xyUnit ||
      (c && (c.proj4 !== grid.proj4 || c.unit !== grid.unit || !gridNameMatches(c.name, grid) || !hintsMatch(c, grid))) ||
      (xyUnit === 'm') !== (s.units === 'm') || zUnit !== xyUnit) return blocked('frame');

  // Import evidence is per TIN and document. A saved TIN can retain its datum without its import session.
  if (source) {
    const cs = source.coordinateSystem;
    if (cs?.ground || cs?.local || (source.mapped && !cs) || !hintsMatch(source, grid) ||
        (!absent(source.convertedUnit) && source.convertedUnit !== xyUnit) ||
        (!absent(source.linearUnit) && METRES_PER[source.linearUnit] !== (xyUnit === 'm' ? 1 : FOOT_M[xyUnit]))) return blocked('frame');
    if (cs && (!gridNameMatches(cs.name, grid) || !hintsMatch(cs, grid) ||
        crsFromLandXmlForOpen(cs).crs?.code !== grid.code)) return blocked('frame');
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

// shortcut: cap synchronous validation, move large surveys to a worker before raising these limits.
const maxFaces = 250_000, maxVertices = 500_000;

// Surface.grid allocates all cells and every triangle/cell entry before returning. Bound both first.
function gridFits({ X, Y, tris, nT, ox, oy }, bounds) {
  const n = Math.max(1, Math.round(Math.sqrt(nT / 2)));
  const w = Math.max((bounds.maxX - ox) - (bounds.minX - ox), 1e-9);
  const h = Math.max((bounds.maxY - oy) - (bounds.minY - oy), 1e-9);
  const nx = Math.max(1, Math.round(n * Math.sqrt(w / h))), ny = Math.max(1, Math.round(n * Math.sqrt(h / w)));
  if (!(nx * ny <= 1_000_000)) return false;
  let entries = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i], b = tris[i + 1], c = tris[i + 2];
    const dx = Math.max(X[a], X[b], X[c]) - Math.min(X[a], X[b], X[c]);
    const dy = Math.max(Y[a], Y[b], Y[c]) - Math.min(Y[a], Y[b], Y[c]);
    entries += (Math.ceil(dx / (w / nx)) + 1) * (Math.ceil(dy / (h / ny)) + 1);
    if (entries > 4_000_000) return false;
  }
  return true;
}

// Reject any overlap, even away from the checks,
// and require touching faces to agree in height. Surface triangles are CCW (orient2d < 0).
function meshProblem(surface, rowCount) {
  const { X, Y, Z, tris, nT } = surface;
  if (nT > maxFaces || X.length > maxVertices) return 'complexity';
  const side = (a, b, c) => orient2d(X[a], Y[a], X[b], Y[b], X[c], Y[c]);
  for (let i = 0; i < tris.length; i += 3) {
    if (!(side(tris[i], tris[i + 1], tris[i + 2]) < 0)) return 'mesh';
  }
  const { area2d, area3d, bounds } = surface.stats();
  if (!nT || !Number.isFinite(area3d) || !(area2d > 0)) return 'mesh';
  if (!gridFits(surface, bounds)) return 'complexity';

  function sameHeight(a, b, p) {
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
        let outside = true, touching = false;
        for (let l = 0; l < 3; l++) {
          const c = tris[second + l];
          if (a === c || b === c) continue;
          const d = side(a, b, c);
          if (d < 0) outside = false;
          if (d === 0) {
            if (!sameHeight(a, b, c)) return false;
            touching = true;
          }
        }
        if (outside && !touching) return true; // disjoint, or only shared vertex indices on the separating line
        if (outside) separated = true;
      }
    }
    return separated;
  }

  const { start, items, nx } = surface.grid();
  const first = new Int32Array(nT);
  let visits = 0, pairs = 0;
  for (let k = start.length - 2; k >= 0; k--) {
    const count = start[k + 1] - start[k];
    visits += count * (count - 1) / 2;
    if (visits > 32_000_000 || count * rowCount > 32_000_000) return 'complexity';
    for (let i = start[k]; i < start[k + 1]; i++) first[items[i]] = k;
  }
  for (let k = 0; k < start.length - 1; k++) {
    const column = k % nx, rowStart = k - column;
    for (let i = start[k]; i < start[k + 1]; i++) {
      const a = items[i];
      for (let j = i + 1; j < start[k + 1]; j++) {
        const b = items[j];
        // Each box occupies a rectangle. Check the pair only in its first shared row and column.
        if (first[a] < rowStart && first[b] < rowStart) continue;
        if (first[a] % nx !== column && first[b] % nx !== column) continue;
        if (++pairs > 3_000_000) return 'complexity';
        if (!compatible(3 * a, 3 * b)) return 'mesh';
      }
    }
  }
  return null;
}

function sampler(surface, pts, marker) {
  const { X, Y, Z, tris, ox, oy } = surface;
  const { b, cw, ch, nx, ny, start, items } = surface.grid();
  // Use local coordinates only for binning. Translating a point to the TIN origin can round it onto a seam.
  const px = i => pts ? pts[i].x : X[i] + ox;
  const py = i => pts ? pts[i].y : Y[i] + oy;

  function edge(u, v, x, y) {
    if (Z[u] === Z[v]) return Z[u];
    const axis = Math.abs(px(u) - px(v)) >= Math.abs(py(u) - py(v)) ? px : py;
    if (axis(u) > axis(v)) [u, v] = [v, u];
    const t = ((axis === px ? x : y) - axis(u)) / (axis(v) - axis(u));
    return (1 - t) * Z[u] + t * Z[v];
  }

  return (x, y) => {
    const lx = x - ox, ly = y - oy;
    if (lx < b.minX || lx > b.maxX || ly < b.minY || ly > b.maxY) return null;
    const col = Math.min(nx - 1, Math.floor((lx - b.minX) / cw));
    const row = Math.min(ny - 1, Math.floor((ly - b.minY) / ch));
    const cell = row * nx + col;
    const weight = (a, b) => -orient2d(px(a), py(a), px(b), py(b), x, y);
    let seam = null;
    for (let s = start[cell]; s < start[cell + 1]; s++) {
      const i = items[s] * 3, a = tris[i], b = tris[i + 1], c = tris[i + 2];
      const wa = weight(b, c);
      if (wa < 0) continue;
      const wb = weight(c, a);
      if (wb < 0) continue;
      const wc = weight(a, b);
      if (wc < 0) continue;
      if ((wa > 0 && Z[a] === marker) || (wb > 0 && Z[b] === marker) || (wc > 0 && Z[c] === marker)) return NaN;
      if (wa && wb && wc) {
        if (Z[a] === Z[b] && Z[b] === Z[c]) return Z[a];
        const area = wa + wb + wc;
        return wa / area * Z[a] + wb / area * Z[b] + wc / area * Z[c];
      }
      // Check every touching face for a masked node at a T-junction. An exact vertex takes priority.
      const u = wa ? a : wb ? b : c, v = wc ? c : wb ? b : a;
      if (u === v) seam = Z[u];
      else seam ??= edge(u, v, x, y);
    }
    return seam;
  };
}

function sample(elevation, row, noData) {
  const { id, easting, northing, observedZ, sourceLine, origin } = row;
  const result = { id, easting, northing, observedZ, sourceLine, surfaceZ: null, residual: null };
  if (origin !== 'rtk') result.status = 'not-independent';
  else if (observedZ === null) result.status = 'missing-z';
  else if (observedZ === noData) result.status = 'no-data';
  else {
    const z = elevation(easting, northing);
    if (z === null) result.status = 'outside';
    else if (!Number.isFinite(z)) result.status = 'no-surface';
    else {
      result.status = 'paired';
      result.surfaceZ = z;
      result.residual = z - observedZ;
    }
  }
  return result;
}

// Neumaier summation keeps the low-order part when a larger term cancels the running sum.
function total(rows, term) {
  let sum = 0, correction = 0;
  for (const { residual } of rows) {
    if (residual === null) continue;
    const x = term(residual), next = sum + x;
    correction += Math.abs(sum) >= Math.abs(x) ? (sum - next) + x : (x - next) + sum;
    sum = next;
  }
  return sum + correction;
}

function summarize(rows) {
  let n = 0, min = Infinity, max = -Infinity, maxAbsError = null, maxAbsErrorId = null;
  for (const { id, residual: d } of rows) {
    if (d === null) continue;
    n++;
    min = Math.min(min, d);
    max = Math.max(max, d);
    if (maxAbsError === null || Math.abs(d) > maxAbsError) {
      maxAbsError = Math.abs(d);
      maxAbsErrorId = id;
    }
  }
  // Scale the sum only when it could overflow. Normalizing every term can erase a tiny net residual.
  const divisor = maxAbsError > Number.MAX_VALUE / n ? 2 ** Math.ceil(Math.log2(n)) : 1;
  const bias = !n ? null : min === max ? min : total(rows, d => d / divisor) / (n / divisor);
  const scale = maxAbsError || 1;
  const rmse = n ? scale * Math.sqrt(total(rows, d => (d / scale) ** 2) / n) : null;
  let sampleStdDev = null;
  if (n > 1) {
    // Correct the centered sum of squares for rounding of the mean (e.g. two adjacent doubles).
    const centered = d => Number.isFinite(d - bias) ? (d - bias) / scale : d / scale - bias / scale;
    const scatter = total(rows, d => centered(d) ** 2) - total(rows, centered) ** 2 / n;
    sampleStdDev = scale * Math.sqrt(Math.max(0, scatter) / (n - 1));
  }
  if ([bias, rmse, sampleStdDev].some(v => v !== null && !Number.isFinite(v))) return null;
  return { inputCount: rows.length, pairedCount: n, bias, rmse, maxAbsError, maxAbsErrorId, sampleStdDev };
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

  if (target.tin?.faces?.length > maxFaces || target.tin?.pts?.length > maxVertices) return blocked('complexity');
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
    const problem = meshProblem(built.surface, parsed.rows.length);
    if (problem) return blocked(problem);
  } catch (err) {
    if (err instanceof RangeError) return blocked('mesh');
    throw err;
  }
  // Only an explicit common sentinel can exclude a TIN value. A CSV declaration belongs to its observations.
  const elevation = sampler(built.surface, target.tin?.pts, options.noData);
  const rows = parsed.rows.map(row => sample(elevation, row, noData));
  const summary = summarize(rows);
  if (!current()) return blocked('stale');
  if (!summary) return blocked('invalid', 'residual');
  return { report: {
    surface: { id, name: target.name, sourceResolution, sourceResolutionUnit },
    ...basis, rtk: { independenceConfirmed, uncertainty, uncertaintyUnit }, summary, rows,
  }, diagnostics: [] };
}
