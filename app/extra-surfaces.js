/* SPDX-License-Identifier: Apache-2.0 */
/**
 * extra-surfaces.js — more than one TIN surface in a project (civilcraft#6). No DOM; bin/test-civilcraft-extra-surfaces.mjs drives it.
 *
 * A project has one existing ground (state.surface: built from the points, or a TIN that came from a LandXML / IFC / grid) and may hold
 * any number of EXTRA named TIN surfaces beside it (a stripped surface, a stockpile, a survey of another date):
 *
 *   state.surfaces = [{ id 'sf<n>', name, from?: 'landxml' | 'ifc' | 'grid', show: bool, nPts, nTris, desc?, breaklines?, boundary?,
 *                       gradingFamily? }]   the list (this is what undo / history sees); desc / breaklines / boundary: what a LandXML or IFC
 *                       file gave the surface (fork Slice 3); gradingFamily: a grading family's proposal surface (grading-family-store.js)
 *   project.xtins  = Map id → { pts: [{x, y, z}], faces: [[a, b, c]], sourceVertical? }                 the triangles (big: kept out of the history,
 *                    like state.surface.tin; replaced, never changed in place, so an undo step keeps the Map it came from)
 *   project file   `surfaces: [{ id, name, from?, show?, desc?, breaklines?, boundary?, gradingFamily?, tin: { pts, faces, sourceVertical? } }]` (only when there are some: older files stay byte-identical;
 *                    older builds ignore the key)
 *
 *   MAX_EXTRA surfaces, MAX_EXTRA_POINTS points in one, MAX_TOTAL_POINTS in all (the file's own limits for the ground are 5 million / 10 million
 *   triangles; what is over is left out and said).
 *
 *   cleanExtraList(list, nextId) → { items: [{ meta, tin }], dropped }       (untrusted: the project file)
 *   installExtraSurfaces(Project) adds:
 *     p.extraList()                     the state's list (never null)
 *     p.addExtraSurfaces(label, items, fn?) → [ids]   items [{ name, pts, faces, from? }]; ONE undo step (fn(state) may change more in it)
 *     p.removeExtraSurface(id) · p.renameExtraSurface(id, name) · p.showExtraSurface(id, on)
 *     p.useExtraAsGround(id)            the extra becomes the existing ground; the old ground is kept as an extra (one undo step)
 *                                       → { name, was, families, lines } | { problem: 'live' | 'rebuilding' | 'toobig' | 'toomany' | 'none' }
 *     p.otherSurfaces(id?) → [{ id, name, desc, surface, breaklines, boundary }]   every extra (or one) with its built Surface
 *     p.extraBuilt(id) → { surface | null, report }     the Surface of a TIN (memoised on the TIN)
 *     p.extraViews3d() → [{ id, name, surface, contours }]      the ones shown in the 3D scene
 *     p.extraForExport() → [{ id, name, from, surface, pts, faces }]    for the LandXML / IFC writers (every extra with a good surface)
 *     p.extraJSON() → the file's `surfaces` array
 *     p.setExtraTins(map)               (used by the undo step and fromJSON)
 */

import { t } from './i18n.js';
import { surfaceFromFaces } from './tin.js';
import { editTin } from './surface-edit.js';
import { cleanText } from './project-rows.js';
import { cleanTinVerticalSource } from './landxml.js';

export const MAX_EXTRA = 24;
export const MAX_EXTRA_POINTS = 5e6;
export const MAX_TOTAL_POINTS = 1e7;
const FROMS = ['landxml', 'ifc', 'grid'];
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** A TIN from the file (untrusted) → { pts, faces } | null (needs 3 points and one triangle whose corners are all in the list). */
export function cleanTin(o, maxPts = MAX_EXTRA_POINTS) {
  if (!o || !Array.isArray(o.pts) || !Array.isArray(o.faces)) return null;
  const pts = [];
  for (const q of o.pts.slice(0, maxPts)) { if (!(q && fin(q.x) && fin(q.y) && fin(q.z))) return null; pts.push({ x: q.x, y: q.y, z: q.z }); }   // a hole in the list moves every index after it: refuse
  const faces = o.faces.slice(0, 1e7).filter((f) => Array.isArray(f) && f.length === 3 && f.every((i) => Number.isInteger(i) && i >= 0 && i < pts.length)).map((f) => [f[0], f[1], f[2]]);
  const sourceVertical = cleanTinVerticalSource(o.sourceVertical);   // fork #30: the vertical datum the file stated
  return pts.length >= 3 && faces.length ? { pts, faces, ...(sourceVertical ? { sourceVertical } : {}) } : null;
}

/** What a surface carries besides its TIN (untrusted: the project file or a reader) → { desc?, breaklines?, boundary? } (fork Slice 3). */
export function cleanSurfaceExtras(x) {
  const xy = (q) => (q && fin(q.x) && fin(q.y) ? { x: q.x, y: q.y } : null), xyz = (q) => (xy(q) && fin(q.z) ? { ...xy(q), z: q.z } : null);
  const list = (a, f, max) => (Array.isArray(a) ? a.slice(0, max).map(f).filter(Boolean) : []);
  const desc = typeof x.desc === 'string' ? cleanText(x.desc, 200).trim() : '';
  const bl = list(x.breaklines, (b) => { const q = list(b?.pts, xyz, 1e6); return q.length >= 2 ? { name: cleanText(b.name, 120), pts: q } : null; }, 1e5), bd = list(x.boundary, xy, 1e6);
  return { ...(desc ? { desc } : {}), ...(bl.length ? { breaklines: bl } : {}), ...(bd.length >= 3 ? { boundary: bd } : {}) };
}

/** A read surface (LandXML: points may be null = a point the file lists without a height) → { pts, faces } with no holes in the list. */
export function compactTin({ pts, faces }) {
  const at = new Int32Array(pts.length).fill(-1), out = [];
  pts.forEach((q, i) => { if (q && fin(q.x) && fin(q.y) && fin(q.z)) { at[i] = out.length; out.push({ x: q.x, y: q.y, z: q.z }); } });
  const fs = [];
  for (const f of faces) { const a = at[f[0]], b = at[f[1]], c = at[f[2]]; if (a >= 0 && b >= 0 && c >= 0) fs.push([a, b, c]); }
  return { pts: out, faces: fs };
}

/** The name an extra surface is saved under (fork #36: IFC re-import matches by it). */
export const extraName = (name) => cleanText(name, 120).trim() || t('xs.name.default');

/** 0.13 FX.803: a surface that came from another project file along with a referenced alignment: { file, name, at, role: 'ground' | 'extra' } (untrusted). */
export function cleanSurfaceRef(r) {
  if (!r || typeof r !== 'object') return null;
  const s = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, n) : '');
  const file = s(r.file, 200), name = s(r.name, 120);
  if (!file && !name) return null;
  const sig = s(r.sig, 16);
  return { file, name, at: s(r.at, 40), role: r.role === 'extra' ? 'extra' : 'ground', ...(/^[0-9a-f]{1,16}$/.test(sig) ? { sig } : {}) };
}

/** The project file's `surfaces` → the list and the Map's entries. `nextId()` hands out an id when one is missing or repeated. */
export function cleanExtraList(list, nextId) {
  const items = [], seen = new Set();
  let dropped = 0, total = 0;
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== 'object') continue;
    if (items.length >= MAX_EXTRA) { dropped++; continue; }
    const tin = cleanTin(x.tin);
    if (!tin) { dropped++; continue; }
    if (total + tin.pts.length > MAX_TOTAL_POINTS) { dropped++; continue; }
    total += tin.pts.length;
    let id = /^sf\d{1,16}$/.test(String(x.id)) ? String(x.id) : '';
    if (!id || seen.has(id)) { do id = nextId(); while (seen.has(id)); }
    seen.add(id);
    const name = extraName(x.name);
    const ref = cleanSurfaceRef(x.ref);
    items.push({ meta: { id, name, ...(FROMS.includes(x.from) ? { from: x.from } : {}), ...(ref ? { ref } : {}), show: x.show !== false, nPts: tin.pts.length, nTris: tin.faces.length, ...cleanSurfaceExtras(x), ...(x.gradingFamily === true ? { gradingFamily: true } : {}) }, tin });
  }
  return { items, dropped };
}

// Undo and redo restore the exact extra TIN maps. Associate the two maps weakly so a draft
// can follow a switch in either direction without keeping any discarded terrain alive.
const groundSwaps = new WeakMap();
export function groundSwapKeys(before, after) {
  if (before === after) return null;
  const forward = groundSwaps.get(after)?.get(before);
  if (forward) return forward;
  const reverse = groundSwaps.get(before)?.get(after);
  return reverse && new Map([...reverse].map(([from, to]) => [to, from]));
}

export function installExtraSurfaces(Project) {
  const P = Project.prototype;
  const tinOf = new WeakMap();   // a TIN → its built Surface (the TIN is replaced, never changed, so this never goes stale)

  Object.defineProperty(P, 'xtins', { configurable: true, get() { return this._xtins || (this._xtins = new Map()); } });
  P.setExtraTins = function (map) { this._xtins = map; this.cache.clear(); };
  P.extraList = function () { return this.state.surfaces || []; };   // FX.672: a read never writes the state (it did, outside any undo step, and the next step's history hint missed o:surfaces)
  const total = (p) => p.extraList().reduce((n, m) => n + m.nPts, 0);

  /** One undo step over the list (state) and the Map (kept as it was). `fn(state, map)` edits the list and returns the Map that replaces it. */
  function step(p, label, fn) {
    const xt0 = p.xtins;
    fn(p.state, p.xtins);
    p.pushStep(p.stepOf(label, p.h.capture(p.state), { xt: xt0 }));
    p.touch('change');
  }

  /** Inside an edit of the state (`st`): add the items that fit (MAX_EXTRA, the point limits, a TIN with a valid triangle). → { ids, taken: [the items kept] }. The caller records the step (setTin / addExtraSurfaces do). */
  P.stageExtras = function (st, items) {
    const list = st.surfaces || (st.surfaces = []), ids = [], taken = [], map = new Map(this.xtins);
    let pts = total(this);
    for (const it of items || []) {
      if (list.length >= MAX_EXTRA) break;
      if (!it || !Array.isArray(it.pts) || it.pts.length > MAX_EXTRA_POINTS) continue;   // too big for one extra: left out, never cut short (cleanTin would keep its first 5 million)
      const tin = cleanTin({ pts: it.pts, faces: it.faces, sourceVertical: it.sourceVertical });
      if (!tin || pts + tin.pts.length > MAX_TOTAL_POINTS) continue;
      pts += tin.pts.length;
      const id = this.nextId('sf');
      const ref = cleanSurfaceRef(it.ref);
      list.push({ id, name: extraName(it.name), ...(FROMS.includes(it.from) ? { from: it.from } : {}), ...(ref ? { ref } : {}), show: true, nPts: tin.pts.length, nTris: tin.faces.length, ...cleanSurfaceExtras(it) });
      map.set(id, tin); ids.push(id); taken.push(it);
    }
    if (!list.length) delete st.surfaces;
    this.setExtraTins(map);
    return { ids, taken };
  };

  /** items [{ name, pts, faces, from? }] → the ids added; ONE undo step (fn(state) may change more in it). `ids.taken` = the items that were kept. */
  P.addExtraSurfaces = function (label, items, fn = null) {
    let r = { ids: [], taken: [] };
    step(this, label, (st) => { if (fn) fn(st); r = this.stageExtras(st, items); });
    const ids = r.ids; ids.taken = r.taken;
    return ids;
  };

  /** 0.13 FX.803: the surfaces brought along from a source file (`ref.file` = `file`) are replaced by `items` (each with a `ref`), in ONE undo step
   *  with whatever `fn(state)` changes (the alignment copy). Returns the ids added. */
  P.replaceRefSurfaces = function (label, file, items, fn = null) {
    let r = { ids: [], taken: [] };
    step(this, label, (st) => {
      if (fn) fn(st);
      const gone = (st.surfaces || []).filter((m) => m.ref && m.ref.file === file), drop = new Set(gone.map((m) => m.id));
      if (drop.size) { st.surfaces = st.surfaces.filter((m) => !drop.has(m.id)); const map = new Map(this.xtins); for (const id of drop) map.delete(id); this.setExtraTins(map); }
      r = this.stageExtras(st, items);
      // a surface the source still has keeps its id here (same role and name), so what names it (a grading family's target) still finds it
      const used = new Set(), map = new Map(this.xtins);
      r.ids = r.ids.map((id) => {
        const m = st.surfaces.find((x) => x.id === id), o = gone.find((g) => !used.has(g.id) && g.ref.role === m.ref?.role && g.ref.name === m.ref?.name);
        if (!o) return id;
        used.add(o.id); m.id = o.id; map.set(o.id, map.get(id)); map.delete(id);
        return o.id;
      });
      if (used.size) this.setExtraTins(map);
    });
    return r.ids;
  };
  /** 0.13 FX.803: the id of the surface that stands in for this file's own ground (a referenced ground), or null. */
  P.refGroundId = function () { return (this.state.surfaces || []).find((m) => m.ref?.role === 'ground' && this.xtins.has(m.id))?.id || null; };
  P.refSurfaces = function () { return (this.state.surfaces || []).filter((m) => m.ref); };

  P.removeExtraSurface = function (id) {
    const m = this.extraList().find((x) => x.id === id), name = m?.name || '', has = this.xtins.has(id);   // without its TIN here: a Studio Live participant's copy (the metadata alone)
    if (!m) return false;
    if (has) (this._goneTins ||= new Map()).set(id, { tin: this.xtins.get(id), nPts: m.nPts, nTris: m.nTris });   // Studio Live's undo brings back only the metadata (restore() takes the TIN from here)
    return this.change(t('xs.undo.remove', { name }), (st) => { st.surfaces = (st.surfaces || []).filter((x) => x.id !== id); if (!st.surfaces.length) delete st.surfaces; if (has) { const map = new Map(this.xtins); map.delete(id); this.setExtraTins(map); } });   // change(): Studio Live sends it (fork Slice 3)
  };
  P.renameExtraSurface = function (id, name) {
    const nm = cleanText(name, 120).trim();
    if (!nm || !this.extraList().some((m) => m.id === id)) return false;
    return this.change(t('xs.undo.rename'), (st) => { st.surfaces.find((m) => m.id === id).name = nm; });
  };
  P.showExtraSurface = function (id, on) {
    if (!this.extraList().some((m) => m.id === id)) return false;
    return this.change(t('xs.undo.show'), (st) => { st.surfaces.find((m) => m.id === id).show = !!on; });
  };

  /** Fork #29 kept: refused in Studio Live (live.js rebuilds every window's ground from the points) and while a big ground rebuilds; a grading
   *  family's own surface is not offered. The grading families aimed at the extra now aim at the ground; its breaklines and boundary go
   *  with it (when the ground was built from the points those stay with the points, and a copy goes with the old ground's TIN). */
  P.useExtraAsGround = function (id) {
    if (this.studioLiveBound) return { problem: 'live' };
    const tin = this.xtins.get(id), meta = this.extraList().find((m) => m.id === id);
    if (!tin || !meta || meta.gradingFamily) return { problem: 'none' };
    const g = this.eg();
    if (g.rebuilding) return { problem: 'rebuilding' };
    // the ground now: its TIN, or the surface built from its points (a TIN of that one, kept as an extra; the points stay in the project)
    const sf0 = this.state.surface, was = sf0.tin, fromPts = !was, wasName = sf0.name || t('surface.eg');
    let old = was ? { pts: was.pts, faces: was.faces, from: was.from, sourceVertical: was.sourceVertical } : null;
    // Extras store finished faces. Apply the old TIN's edits before the swap, without baking in project terrain layers.
    if (was && sf0.edits?.length) {
      const edited = editTin(surfaceFromFaces(was), sf0.edits);
      if (edited.report.edits.some((e) => e.state === 'applied')) Object.assign(old, edited.surface.toFaces());
    }
    if (!old && g.surface) old = g.surface.toFaces();
    const kept = !!(old && cleanTin(old));
    // the old ground joins the extras: over one extra's point limit cleanTin would cut it short; over the extras' total it would be dropped the next time the project opens
    if (old && old.pts.length > MAX_EXTRA_POINTS) return { problem: 'toobig' };
    if (kept && total(this) - (meta.nPts || 0) + old.pts.length > MAX_TOTAL_POINTS) return { problem: 'toomany' };
    const families = (this.state.gradingFamilies || []).filter((f) => f.run?.recipe.targetId === 'eg').length;
    const lines = fromPts && !!(meta.breaklines?.length || meta.boundary);
    const xt0 = this.xtins;
    const next = { pts: tin.pts, faces: tin.faces, ...(meta.from === 'grid' || meta.from === 'ifc' ? { from: meta.from } : {}), ...(tin.sourceVertical ? { sourceVertical: tin.sourceVertical } : {}) };
    const demoted = kept ? cleanTin(old) : null, src = this.tinVolumeSources;   // fork #24: each TIN keeps its import basis for the cut and fill compare
    if (src) { if (src.has(tin)) src.set(next, src.get(tin)); if (was && src.has(was)) src.set(demoted, src.get(was)); }
    this.setTin(t('xs.undo.ground', { name: meta.name }), next, (st) => {
      const map = new Map(xt0), sf = st.surface;
      map.delete(id);
      const list = (st.surfaces || []).filter((m) => m.id !== id);
      const nid = kept ? this.nextId('sf') : null;
      if (nid) {
        list.push({ id: nid, name: wasName, ...(FROMS.includes(old.from) ? { from: old.from } : {}), show: true, nPts: old.pts.length, nTris: old.faces.length,
          ...(sf.desc ? { desc: sf.desc } : {}), ...(sf.breaklines?.length ? { breaklines: structuredClone(sf.breaklines) } : {}), ...(sf.boundary ? { boundary: structuredClone(sf.boundary) } : {}) });
        map.set(nid, demoted);
      }
      // Keep the same surfaces in the same order so the sign of fill minus cut stays correct.
      const moved = new Map([[id, 'eg']]);
      if (nid) moved.set('eg', nid);
      groundSwaps.set(map, new WeakMap([[xt0, moved]]));
      for (const v of st.volSurfaces || []) {
        const base = moved.get(v.base) ?? v.base, comp = moved.get(v.comp) ?? v.comp;
        if (base === comp) continue;   // no previous ground: leave a missing pair unresolved
        v.base = base;
        v.comp = comp;
      }
      if (list.length) st.surfaces = list; else delete st.surfaces;
      delete sf.edits;   // the promoted TIN must not inherit the old ground's deletions or flips
      sf.name = meta.name;
      if (meta.desc) sf.desc = meta.desc; else delete sf.desc;
      if (!fromPts) { sf.breaklines = meta.breaklines || []; sf.boundary = meta.boundary || null; }
      for (const f of st.gradingFamilies || []) if (f.recipe.targetId === id) f.recipe = { ...f.recipe, targetId: 'eg' };
      this.setExtraTins(map);
    });
    return { name: meta.name, was: kept ? wasName : null, families, lines };
  };

  P.extraBuilt = function (id) {
    const tin = this.xtins.get(id);
    if (!tin) return { surface: null, report: { notes: [], errors: [] } };
    let b = tinOf.get(tin);
    if (!b) { b = surfaceFromFaces(tin); tinOf.set(tin, b); }
    return b;
  };
  P.extraViews3d = function () {
    const d = this.state.display;
    return this.extraList().filter((m) => m.show !== false).map((m) => ({ id: m.id, name: m.name, surface: this.extraBuilt(m.id).surface })).filter((x) => x.surface)
      .map((x) => ({ ...x, contours: this.memo('xscontours:' + x.id, this.xtins.get(x.id).pts.length + '|' + d.interval + '|' + (d.smooth || ''), () => this.contoursOf(x.surface)) }));
  };
  P.extraForExport = function () {
    return this.otherSurfaces().filter((x) => x.surface).map((x) => ({ ...x, ...x.surface.toFaces() }));
  };
  P.otherSurfaces = function (id = null) {
    return this.extraList().filter((m) => id === null || m.id === id).map((m) => ({ id: m.id, name: m.name, from: m.from, desc: m.desc || '', surface: this.extraBuilt(m.id).surface, breaklines: m.breaklines || [], boundary: m.boundary || null }));
  };
  P.extraJSON = function () {
    return this.extraList().filter((m) => this.xtins.has(m.id)).map(({ show, nPts, nTris, ...m }) => ({ ...m, ...(show === false ? { show: false } : {}), tin: this.xtins.get(m.id) }));
  };
}
