/* SPDX-License-Identifier: Apache-2.0 */
/**
 * terrain-objects.js — terrains made of design objects (0.13 FX.778, suggestion #2408 recommendation 2). No DOM; the Node test
 * drives it (bin/test-civilcraft-terrains-1203.mjs).
 *
 * A terrain may be fed by design objects as well as by feature lines: `terrain.objects = [{ kind, id }]` with kind
 *   'pad' | 'corridor' | 'feature' (a closed design line) | 'group' (a feature group).
 * The terrain then holds the object's OWN graded surface (its top, its slopes, its daylight line, worked out against the
 * existing ground exactly as the proposed surface does it) and follows every edit of the object: nothing is copied.
 *
 *   state.proposedFrom = 'terrains' | (absent)
 *     absent       the proposed surface is made of the design objects, as in every older project; a terrain made of objects only
 *                  is not laid in a second time (its objects already are), it is there to be shown, filtered and exported.
 *     'terrains'   the proposed surface is made of the terrains that are on and nothing else: an object that is in no terrain is
 *                  not in the proposed surface (the objects still compute their own sections, daylight and quantities).
 *
 *   cleanObjects(list) → [{ kind, id }]                       (untrusted: the project file)
 *   installTerrainObjects(Project) adds
 *     p.designObjects() → [{ kind, id, name }]                every object a terrain can be made of, in grading order
 *     p.objectPart(kind, id) → a terrain-shaped build { surface, outer, holes, data, stats, counts, problems, notes, object }
 *     p.terrainsOfObject(kind, id) → [terrain]                the terrains that hold the object
 *     p.proposedFromTerrains() → bool
 *     p.objectsOutsideTerrains() → [{ kind, id, name }]       with proposedFrom 'terrains': the objects no terrain holds
 *     p.joinedBuild(tn, lines) → the terrain's build when it has objects (parts joined)
 */

import { t } from './i18n.js';
import { padPatch } from './grading.js';
import { buildSurface, surfaceFromFaces, convexHull, pointInPoly } from './tin.js';
import { union, unionAll, difference, ringArea, area as polyMultiArea } from './gis-poly.js';

export const OBJECT_KINDS = ['pad', 'corridor', 'feature', 'group'];
export const MAX_OBJECTS = 50;
const KEY = { pad: /^[A-Za-z]{1,8}\d{1,16}$/, corridor: /^[A-Za-z]{1,8}\d{1,16}$/, feature: /^f\d{1,16}$/, group: /^fg\d{1,16}$/ };

export function cleanObjects(a, max = MAX_OBJECTS) {
  const seen = new Set(), out = [];
  for (const o of Array.isArray(a) ? a.slice(0, max * 2) : []) {
    if (!o || typeof o !== 'object' || !OBJECT_KINDS.includes(o.kind)) continue;
    const id = String(o.id ?? '');
    if (!KEY[o.kind].test(id) || seen.has(o.kind + ':' + id)) continue;
    seen.add(o.kind + ':' + id);
    out.push({ kind: o.kind, id });
    if (out.length >= max) break;
  }
  return out;
}

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const failed = (obj, ...problems) => ({ surface: null, problems, notes: [], outer: null, holes: [], stats: null, counts: { features: 0, points: 0 }, data: { breaklines: [], points: [] }, object: obj });

const closed = (ring) => { const r = ring.map((p) => [p.x, p.y]); r.push([r[0][0], r[0][1]]); return r; };
/** A part's plan footprint (gis-poly multipolygon): its outer edge less its interior boundaries (inside those the surface below stays, terrains.js piecePatch). */
const footprint = (P) => difference([[closed(P.outer)]], (P.holes || []).filter((h) => h.length >= 3).map((h) => [closed(h)]));
/** A surface's faces with the rings cut out exactly (terrains.js: interior boundaries, which a construction line need not constrain). */
export const facesOutsideRings = (F, rings, notes) => facesOutside(F, unionAll(rings.filter((h) => h.length >= 3).map((h) => [[closed(h)]])), notes);
const boxOf = (m) => { const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }; for (const poly of m) for (const [x, y] of poly[0]) { b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x); b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y); } return b; };

/**
 * A surface's faces less what `cover` (a gis-poly multipolygon) takes: a face clear of it stays as it is, a face under it goes, a face its
 * edge crosses is cut and what is left triangulated again on that face's own plane (so the surface is unchanged there, only smaller).
 * shortcut: one polygon boolean per face that meets the cover's box; fine for a few hundred thousand faces, a spatial index if parts grow past that.
 */
function facesOutside(F, cover, notes) {
  const pts = F.pts.slice(), faces = [], box = boxOf(cover);
  for (const f of F.faces) {
    const [a, b, c] = f.map((i) => F.pts[i]);
    if (Math.max(a.x, b.x, c.x) < box.minX || Math.min(a.x, b.x, c.x) > box.maxX || Math.max(a.y, b.y, c.y) < box.minY || Math.min(a.y, b.y, c.y) > box.maxY) { faces.push(f); continue; }
    const tri = [[[a.x, a.y], [b.x, b.y], [c.x, c.y], [a.x, a.y]]], whole = Math.abs(ringArea(tri[0]));
    let left;
    try { left = difference([tri], cover); } catch { faces.push(f); continue; }
    const kept = polyMultiArea(left);
    if (kept >= whole * (1 - 1e-9)) { faces.push(f); continue; }
    if (!(kept > whole * 1e-9)) continue;
    // the face's plane: z = a.z + gx (x − a.x) + gy (y − a.y)
    const d = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    const gx = ((b.z - a.z) * (c.y - a.y) - (c.z - a.z) * (b.y - a.y)) / d, gy = ((c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x)) / d;
    for (const poly of left) {
      const rings = poly.map((r) => r.slice(0, -1).map(([x, y]) => ({ x, y, z: a.z + gx * (x - a.x) + gy * (y - a.y) }))).filter((r) => r.length >= 3);
      if (!rings.length) continue;
      const r = buildSurface({ points: rings.flat(), breaklines: rings.map((g) => ({ name: 'cut', pts: [...g, g[0]] })), boundary: rings[0] });
      if (!r.surface) { notes.push(...r.report.errors); continue; }
      const G = r.surface.toFaces(), off = pts.length;
      for (const q of G.pts) pts.push(q);
      for (const g of G.faces) {
        const cx = (G.pts[g[0]].x + G.pts[g[1]].x + G.pts[g[2]].x) / 3, cy = (G.pts[g[0]].y + G.pts[g[1]].y + G.pts[g[2]].y) / 3;
        if (!rings.slice(1).some((h) => pointInPoly(cx, cy, h))) faces.push([g[0] + off, g[1] + off, g[2] + off]);
      }
    }
  }
  return { pts, faces };
}

/** The parts of a terrain joined into one build: one surface for contours, 3D, figures and export; `parts` keep each piece for laying in. */
export function joinParts(parts, problems, notes) {
  if (!parts.length) return { ...failed(null, ...(problems.length ? problems : [t('tn.err.empty')])), notes, parts: [] };
  let surface = parts[0].surface;
  if (parts.length > 1) {
    // where parts overlap the later one is on top, as the proposed surface lays them in (terrains.js terrainItem): each part gives up what a later part covers
    const pts = [], faces = [];
    let cover = [];
    for (let i = parts.length - 1; i >= 0; i--) {
      const P = parts[i], F = cover.length ? facesOutside(P.surface.toFaces(), cover, notes) : P.surface.toFaces(), off = pts.length;
      for (const q of F.pts) pts.push(q);
      for (const f of F.faces) faces.push([f[0] + off, f[1] + off, f[2] + off]);
      if (i) { try { cover = union(cover, footprint(P)); } catch { /* the earlier parts then keep what this one covers */ } }
    }
    const r = surfaceFromFaces({ pts, faces });
    if (r.surface) surface = r.surface; else notes.push(...r.report.errors);
  }
  const s = surface.stats();
  const outer = parts.length === 1 ? parts[0].outer : convexHull(parts.flatMap((P) => P.outer.map((p) => ({ x: p.x, y: p.y })))).map((p) => ({ x: p.x, y: p.y, z: surface.elevationAt(p.x, p.y, 1e-6) ?? 0 }));
  return {
    surface, problems: [], notes: [...notes, ...parts.flatMap((P) => P.notes || [])], outer, holes: parts.length === 1 ? parts[0].holes : [],
    stats: { points: s.points, triangles: s.triangles, minZ: s.minZ, maxZ: s.maxZ, area2d: s.area2d, area3d: s.area3d },
    counts: { features: parts.reduce((n, P) => n + (P.counts?.features || 0), 0), points: parts.reduce((n, P) => n + (P.counts?.points || 0), 0) },
    data: { breaklines: parts.flatMap((P) => P.data.breaklines), points: parts.flatMap((P) => P.data.points || []) },
    parts,
  };
}

/** 0.13 FX.799: an object that a clip boundary cuts: one part per piece left (the part is its piece's own surface, with the cut-out holes open). */
function clippedPart(obj, pt, t) {
  if (pt.problems?.length) return failed(obj, ...pt.problems);
  if (!pt.region || pt.region.length < 3) return failed(obj, t('tn.obj.clipped', { name: obj.name }));
  const parts = [], notes = [];
  for (const piece of [pt, ...(pt.more || [])]) {
    const rings = piece.rings && piece.rings.length ? piece.rings : [piece.region], outer = rings[0], holes = rings.slice(1);
    const points = piece.points || [], breaklines = (piece.breaklines || []).filter((b) => b.pts && b.pts.length >= 2 && b.name !== 'clip-ground');
    const r = buildSurface({ points, breaklines, boundary: outer.map((p) => ({ x: p.x, y: p.y })) });
    if (!r.surface) { notes.push(...(r.report.errors.length ? r.report.errors : [t('tn.err.flat')])); continue; }
    let sf = r.surface;
    if (holes.length) {
      const F = sf.toFaces(), inHole = (x, y) => holes.some((h) => pointInPoly(x, y, h));
      const faces = F.faces.filter(([a, b, c]) => !inHole((F.pts[a].x + F.pts[b].x + F.pts[c].x) / 3, (F.pts[a].y + F.pts[b].y + F.pts[c].y) / 3));
      const s2 = faces.length ? surfaceFromFaces({ pts: F.pts, faces }) : null;
      if (!s2 || !s2.surface) { notes.push(t('tn.err.holes')); continue; }
      sf = s2.surface;
    }
    const st = sf.stats(), zz = (p) => (fin(p.z) ? p.z : (sf.elevationAt(p.x, p.y, 1e-6) ?? 0));
    parts.push({ surface: sf, problems: [], notes: r.report.notes || [], outer: outer.map((p) => ({ x: p.x, y: p.y, z: zz(p) })), holes: holes.map((h) => h.map((p) => ({ x: p.x, y: p.y, z: zz(p) }))),
      stats: { points: st.points, triangles: st.triangles, minZ: st.minZ, maxZ: st.maxZ, area2d: st.area2d, area3d: st.area3d },
      counts: { features: breaklines.length, points: points.length }, data: { breaklines: breaklines.map((b) => ({ name: b.name, pts: b.pts })), points: [] }, object: obj });
  }
  if (!parts.length) return failed(obj, ...(notes.length ? notes : [t('tn.err.flat')]));
  const B = joinParts(parts, [], []);
  return { ...B, object: obj, clipped: true };
}

export function installTerrainObjects(Project) {
  Project.prototype.proposedFromTerrains = function () { return this.state.proposedFrom === 'terrains'; };

  /** Every design object a terrain can be made of, in the order they are graded. */
  Project.prototype.designObjects = function () {
    const s = this.state, out = [];
    for (const e of this.corridorEntries()) out.push({ kind: 'corridor', id: e.key, alignment: e.a.id, name: e.main ? e.a.name : e.a.name + ' · ' + (e.c.name || e.key) });
    for (const f of s.features || []) if (f.closed && f.use === 'design') out.push({ kind: 'feature', id: f.id, name: f.name });
    for (const p of s.pads || []) if (p.pts.length >= 3) out.push({ kind: 'pad', id: p.id, name: p.name });
    for (const g of s.featureGroups || []) out.push({ kind: 'group', id: g.id, name: g.name });
    return out;
  };

  /** An object's own graded surface, as a terrain-shaped build (memo per object; follows the object's edits). */
  Project.prototype.objectPart = function (kind, id) {
    const key = JSON.stringify([this.surfaceDeps(), this.gradeDeps()]);
    return this.memo('objpart:' + kind + ':' + id, key, () => {
      const obj = this.designObjects().find((o) => o.kind === kind && o.id === id);
      if (!obj) return { ...failed({ kind, id, name: id }, t('tn.obj.gone', { id })), gone: true };
      const eg = this.eg().surface;
      const clipped = this.mergeItems(kind === 'group' ? this.groupItems() : this.designItems()).find((x) => x.id === id && x.kind === kind);   // 0.13 FX.799: the object's clip boundaries
      if (kind === 'group' && !(clipped && clipped.clipPatch && eg)) {
        const g = (this.state.featureGroups || []).find((x) => x.id === id), B = this.groupBuilt(g);
        return { ...B, object: obj, notes: B.notes || [] };
      }
      if (!eg) return failed(obj, t('tn.obj.noground', { name: obj.name }));
      if (kind === 'group') {
        let pt;
        try { pt = clipped.patch(eg); } catch (e) { return failed(obj, t('tn.obj.fail', { name: obj.name })); }
        return clippedPart(obj, pt.problems?.length ? pt : clipped.clipPatch(eg, pt), t);
      }
      const items = this.designItems(), idx = items.findIndex((x) => x.id === id && x.kind === kind);
      if (idx < 0) return failed(obj, t('tn.obj.gone', { id }));
      for (let i = 0; i < idx; i++) if (items[i].kind === 'corridor' && items[i].patch) { try { items[i].patch(eg); } catch { /* an earlier corridor that fails only leaves this one without its targets */ } }   // fills the corridors' lines this one may target
      const item = items[idx];
      let pt;
      try { pt = item.patch ? item.patch(eg) : padPatch(eg, item); } catch (e) { return failed(obj, t('tn.obj.fail', { name: obj.name })); }
      if (pt.problems?.length || !pt.region || pt.region.length < 3) return failed(obj, ...(pt.problems?.length ? pt.problems : [t('tn.obj.nosurface', { name: obj.name })]));
      if (clipped && clipped.clipPatch && !pt.overlay) return clippedPart(obj, clipped.clipPatch(eg, pt), t);   // FX.799: the cut-out stays cut
      if ((pt.more || []).length) return clippedPart(obj, pt, t);   // pieces (a corridor's junction corners): each in its own outline, as grading lays them
      const points = pt.points || [], breaklines = (pt.breaklines || []).filter((b) => b.pts && b.pts.length >= 2);
      const region = pt.region.map((p) => ({ x: p.x, y: p.y }));
      const r = buildSurface({ points, breaklines, boundary: region });
      if (!r.surface) return failed(obj, ...(r.report.errors.length ? r.report.errors : [t('tn.err.flat')]));
      const sf = r.surface, st = sf.stats();
      const outer = pt.region.map((p) => ({ x: p.x, y: p.y, z: fin(p.z) ? p.z : (sf.elevationAt(p.x, p.y, 1e-6) ?? 0) }));
      return { surface: sf, problems: [], notes: r.report.notes || [], outer, holes: [], stats: { points: st.points, triangles: st.triangles, minZ: st.minZ, maxZ: st.maxZ, area2d: st.area2d, area3d: st.area3d },
        counts: { features: breaklines.length, points: points.length }, data: { breaklines: breaklines.map((b) => ({ name: b.name, pts: b.pts })), points: [] }, object: obj };
    });
  };

  /** The build of a terrain made partly or wholly of objects: its own lines (when it has any) and each object, as parts. */
  Project.prototype.joinedBuild = function (tn, linesBuild) {
    const parts = [], problems = [], notes = [];
    if (linesBuild) { if (linesBuild.surface) parts.push({ ...linesBuild, isLines: true }); else if (linesBuild.counts.features || linesBuild.counts.points || tn.boundary) problems.push(...linesBuild.problems); notes.push(...linesBuild.notes); }
    for (const o of tn.objects || []) {
      const P = this.objectPart(o.kind, o.id);
      if (P.surface) parts.push(...(P.parts && P.parts.length > 1 && P.clipped ? P.parts : [P]));
      else if (P.gone) notes.push(P.problems[0]);
      else problems.push(...P.problems.map((w) => (P.object?.name ? P.object.name + ': ' : '') + w));
    }
    if (!parts.length) { const B = joinParts([], problems, notes); return { ...B, problems: problems.length ? problems : B.problems }; }
    if (problems.length) notes.push(...problems);
    return joinParts(parts, [], notes);
  };

  Project.prototype.terrainsOfObject = function (kind, id) {
    return (this.state.terrains || []).filter((tn) => (tn.objects || []).some((o) => o.kind === kind && o.id === id));
  };

  /** With proposedFrom 'terrains': the objects that are in no terrain that is on (so not in the proposed surface). */
  Project.prototype.objectsOutsideTerrains = function () {
    if (!this.proposedFromTerrains()) return [];
    const held = new Set((this.state.terrains || []).filter((tn) => tn.on !== false && (!tn.use || tn.use === 'design')).flatMap((tn) => (tn.objects || []).map((o) => o.kind + ':' + o.id)));
    return this.designObjects().filter((o) => !held.has(o.kind + ':' + o.id));
  };
}
