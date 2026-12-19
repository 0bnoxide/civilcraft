/* SPDX-License-Identifier: Apache-2.0 */
/**
 * gis-drawing.js — an import's placemarks as the DRAWING's own objects (FX.1212). No DOM; the Node test drives it.
 *
 * The imported GIS layers stay as they are (they keep the file's folders and attributes). With "Put them in the drawing" the same geometry,
 * already in the project's coordinates, also becomes: a survey point for every point placemark (description = its name, else its folder) and a
 * drawn polyline (a feature line with shape 'polyline', construction, never graded: the same object the Polyline tool makes, so Select, grips,
 * Measure, Properties and GIS › Export treat it like any drawn line) for every line, polygon outline and ring. A ring that ends where it
 * starts, and every polygon outline, is a closed polyline. Heights are kept (a point without one has none; a line without one is at 0).
 * No second copy of the geometry code: the geometry is the layers' own, the object is drawing.js' and featureline.js'.
 *
 *   drawingFromLayers(layers, { units, existing, existingLines, nextId }) → { points, lines, notes }
 *     points  [{ n, x, y, z, d }] numbered after `existing` (the project's points) so no number clashes
 *     lines   [{ id, name, pts: [{x,y,z}], closed, use: 'off', construction: true, shape: 'polyline', daylight: false, cut, fill }]
 *     nextId  () → a new feature line id ('f<n>', history/ids.js takeNumber)
 */
import { FEATURE_DEFAULTS, MAX_VERTICES } from './featureline.js';
import { MAX_FEATURES, MAX_POINTS } from './project.js';
import { renumber } from './clip.js';
import { t } from './i18n.js';

export const MAX_DRAWN_LINES = MAX_FEATURES;
export const MAX_DRAWN_POINTS = 200000;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export function drawingFromLayers(layers, { units = 'ft', existing = [], existingLines = 0, nextId } = {}) {
  const pts = [], lines = [], notes = [];
  const def = FEATURE_DEFAULTS(units);
  // Only make drawing copies that can survive a native save and reopen.
  const lineLimit = Math.max(0, MAX_DRAWN_LINES - existingLines);
  const pointLimit = Math.max(0, Math.min(MAX_DRAWN_POINTS, MAX_POINTS - existing.length));
  let cutLines = 0, longLines = 0, cutPts = 0, holes = 0;
  const nameOf = (l, f, i) => clean(f.p?.name, 120) || clean(l.name, 100) + ' ' + (i + 1);
  const addLine = (l, f, i, ring, closedHint, suffix = '') => {
    if (lines.length >= lineLimit) { cutLines++; return; }
    const repeated = ring.length >= 3 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1];
    const closed = !!closedHint || repeated, count = ring.length - (repeated ? 1 : 0);
    if (count < (closed ? 3 : 2)) return;
    if (count > MAX_VERTICES) { longLines++; return; }
    const c = (repeated ? ring.slice(0, -1) : ring).map((p) => ({ x: p[0], y: p[1], z: fin(p[2]) ? p[2] : 0 }));
    lines.push({ id: nextId(), name: (nameOf(l, f, i) + suffix).slice(0, 120), pts: c, closed, use: 'off', construction: true, shape: 'polyline', daylight: false, cut: def.cut, fill: def.fill });
  };
  for (const l of layers) {
    l.features.forEach((f, i) => {
      const g = f.g;
      if (!g) return;
      if (g.t === 'pt') {
        if (pts.length >= pointLimit) { cutPts++; return; }
        pts.push({ n: '0', x: g.c[0], y: g.c[1], z: fin(g.c[2]) ? g.c[2] : null, d: clean(f.p?.name, 200) || clean(l.name, 200) });
      } else if (g.t === 'ln') for (const r of g.c) addLine(l, f, i, r, false);
      else if (g.t === 'pg') for (const poly of g.c) { addLine(l, f, i, poly[0], true); poly.slice(1).forEach((h, k) => { const before = lines.length; addLine(l, f, i, h, true, ' (hole ' + (k + 1) + ')'); if (lines.length > before) holes++; }); }
    });
  }
  if (cutLines) notes.push(t('gdraw.cut.lines', { n: cutLines.toLocaleString('en-US'), max: lineLimit.toLocaleString('en-US') }));
  if (longLines) notes.push(t('gdraw.cut.vertices', { n: longLines.toLocaleString('en-US'), max: MAX_VERTICES.toLocaleString('en-US') }));
  if (cutPts) notes.push(t('gdraw.cut.pts', { n: cutPts.toLocaleString('en-US'), max: pointLimit.toLocaleString('en-US') }));
  if (holes) notes.push(t('gdraw.holes2', { n: holes }));   // a hole is drawn as its own closed polyline
  const points = pts.length ? renumber(pts, existing, { mode: 'always' }).points : pts;
  return { points, lines, notes };
}
