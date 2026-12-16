/* SPDX-License-Identifier: Apache-2.0 */
/**
 * design-points.js — design points (0.12 CV.7, a tester's lab-pass request). No DOM; the Node test drives it (bin/test-civilcraft-cvpoints.mjs).
 *
 * A design point is a survey-style point (number, easting, northing, elevation, description) that was placed in the project, not read from a
 * survey file. It lives in the same point table as the survey points and is marked by its side record `blk: { src: 'design' }` (the record a
 * point made from a drawing block uses for its own `blk`), so it is selected, edited, moved, deleted, undone, copied, saved, added to a terrain,
 * snapped to, staked and exported exactly as a survey point is. The project file writes the row [n, x, y, z, d, { src: 'design' }]; an older
 * build reads that as a plain survey point. The existing ground is built from survey points only (project.js egRows).
 *
 *   isDesign(p) · sourceOf(p) → 'design' | 'survey' · designBlk() → { src: 'design' }
 *   cleanRange(o) → { from, to | null } | null          the project's design number range (untrusted: the file and the tool's box)
 *   nextNumber(table, { range, source }) → { n, inRange } the next point number: with a range, after the highest number used inside it
 *       (the range's start when none), skipping numbers in use; past the end it takes the lowest free number inside the range; with the
 *       range full (or none) it is the survey rule: the highest whole-number name (outside the range) + 1, skipping numbers in use. `inRange` false = fell
 *       back to the plain next number.
 *   checkDesignPoint(table, spec, range) → { ok, point, errors, message }
 *       spec: { x, y, z ('' / null = none), d, n ('' = the next number) } as numbers or typed text.
 *   addDesignPoint(project, spec, { label }) → the same result; on ok ONE undo step (project.editPointTable)
 *   designPoints(project) → [point]                      every design point, in table order (kept until the points change)
 *   setSource(project, names, source, { label }) → n changed: marks the named points design or survey (ONE undo step)
 */

import { t } from './i18n.js';

const CTRL = /[\u0000-\u001f\u007f]/g;
const LIMIT_XY = 1e9, LIMIT_Z = 1e6;

export const designBlk = () => ({ src: 'design' });
export const isDesign = (p) => !!p && !!p.blk && p.blk.src === 'design';
export const sourceOf = (p) => (isDesign(p) ? 'design' : 'survey');

const numberOf = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const s = String(v ?? '').trim().replace(/,/g, '');
  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? Number(s) : NaN;
};

/** A number range from the file or the tool: { from, to } whole numbers 1 ≤ from ≤ to < 1e12 (to may be empty = no end); else null. */
export function cleanRange(o) {
  if (!o || typeof o !== 'object') return null;
  const from = Math.floor(numberOf(o.from)), to = o.to === null || o.to === undefined || o.to === '' ? null : Math.floor(numberOf(o.to));
  if (!(from >= 1 && from < 1e12)) return null;
  if (to !== null && !(to >= from && to < 1e12)) return null;
  return { from, to };
}

const whole = /^[0-9]{1,15}$/;
/** Keep one exact-name index per table version, independent of the size or number of ranges. */
const SCAN = new WeakMap();
function scan(table, range, count) {
  let c = SCAN.get(table);
  if (c && c.version !== table.version) c = null;
  const key = range ? range.from + ':' + (range.to ?? '') : '';
  if (c?.key !== key) {
    let top = -1, out = 0;
    for (const n of c?.names || table.names()) if (whole.test(n)) {
      const v = Number(n);
      if (range && v >= range.from && (range.to === null || v <= range.to)) top = Math.max(top, v);
      else out = Math.max(out, v);
    }
    c = { version: table.version, key, top, out, gap: range?.from, names: c?.names };
    SCAN.set(table, c);
  }
  // A single placement above the maximum needs only one lookup. Batches and wraps can need many.
  if (count > 1 || (range && range.to === c.top)) c.names ??= table.nameSet?.() ?? new Set(table.names());
  return c;
}

function taken(table, name) {
  const c = SCAN.get(table);
  return c?.names && c.version === table.version ? c.names.has(name) : table.indexOfName(name) >= 0;
}

export function nextNumber(table, { range = null } = {}) {
  return designNumbers(table, range).next().value;
}

/** Offer each number once: above the highest in range, then gaps below, then the survey sequence. */
export function* designNumbers(table, range, count = 1) {
  const T = table && typeof table.indexOfName === 'function' ? table : { names: function* () { for (const p of table || []) yield p.n; }, indexOfName: (n) => (table || []).findIndex((p) => p.n === n), version: 0 };
  const R = cleanRange(range), s = scan(T, R, count);
  if (R) {
    const first = s.top >= 0 ? s.top + 1 : R.from;
    for (let v = first; R.to === null || v <= R.to; v++) if (!taken(T, String(v))) yield { n: String(v), inRange: true };
    // Remember only the occupied prefix. A preview must leave the first gap available.
    while (s.gap < first && taken(T, String(s.gap))) s.gap++;
    for (let v = s.gap; v < first; v++) if (!taken(T, String(v))) yield { n: String(v), inRange: true };
  }
  for (let v = s.out + 1; ; v++) {
    // The whole range is now taken, including numbers reserved by this batch.
    if (R && v >= R.from && v <= R.to) v = R.to + 1;
    if (!taken(T, String(v))) yield { n: String(v), inRange: !R };
  }
}

export function checkDesignPoint(table, spec = {}, range = null) {
  const errors = {};
  const x = numberOf(spec.x), y = numberOf(spec.y);
  if (!Number.isFinite(x) || Math.abs(x) >= LIMIT_XY || !Number.isFinite(y) || Math.abs(y) >= LIMIT_XY) errors.xy = t('pt.edit.coord');
  let z = null;
  if (spec.z !== null && spec.z !== undefined && String(spec.z).trim() !== '') {
    z = numberOf(spec.z);
    if (!Number.isFinite(z) || Math.abs(z) >= LIMIT_Z) errors.z = t('pt.edit.z');
  }
  const d = String(spec.d ?? '').replace(CTRL, ' ').trim();
  if (d.length > 200) errors.d = t('pt.edit.d.long');
  let n = String(spec.n ?? '').replace(CTRL, '').trim();
  if (!n) n = nextNumber(table, { range }).n;
  else if (n.length > 40) errors.n = t('pt.edit.n.long');
  else if (taken(table, n)) errors.n = t('pt.edit.n.taken', { n });
  if (Object.keys(errors).length) return { ok: false, errors, message: Object.values(errors)[0] };
  return { ok: true, point: { n, x, y, z, d, blk: designBlk() }, errors: {}, message: '' };
}

export function addDesignPoint(project, spec, { label } = {}) {
  const r = checkDesignPoint(project.pointTable, spec, project.state.designRange || null);
  if (!r.ok) return r;
  project.editPointTable(label || t('dp.undo.add', { n: r.point.n }), (ed) => { ed.add([r.point]); });
  return r;
}

export function designPoints(project) {
  return project.memo('dp:list', String(project.pointsVersion), () => {
    const T = project.pointTable, out = [];
    let i = 0;
    for (const b of T.blocks) {
      if (b.bk) for (const [k, v] of b.bk) if (v && v.src === 'design') out.push({ at: i + k, p: T.rowGet(b, k) });
      if (b.irr) for (const [k, o] of b.irr) if (isDesign(o) && !(b.bk && b.bk.has(k))) out.push({ at: i + k, p: { ...o } });
      i += b.n;
    }
    return out.sort((a, b) => a.at - b.at).map((e) => e.p);
  });
}

export function setSource(project, names, source, { label } = {}) {
  const want = new Set([...names].map(String));
  if (!want.size || (source !== 'design' && source !== 'survey')) return 0;
  let n = 0;
  project.editPointTable(label || t(source === 'design' ? 'dp.undo.make' : 'dp.undo.unmake'), (ed) => {
    const T = ed.table;
    for (const i of T.indexesWhereName((nm) => want.has(nm))) {
      const p = T.get(i);
      if (sourceOf(p) === source) continue;
      const q = { ...p };
      if (source === 'design') q.blk = designBlk();   // the design mark replaces a reading (0.13, test-civilcraft-area-method)
      else if (p.blk && p.blk.name !== undefined) { /* a block point keeps its block */ }
      else if (Number.isFinite(p.blk?.v)) q.blk = { v: p.blk.v };   // a reading typed on a design point stays; the mark goes
      else delete q.blk;
      ed.set(i, q); n++;
    }
    if (!n) return false;
  });
  return n;
}
