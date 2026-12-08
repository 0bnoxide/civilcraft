/* SPDX-License-Identifier: Apache-2.0 */
/**
 * ifc-civil-read.js — 0.7.1 71.24: an IFC file into CivilCraft through cc-ifc (./ifc/, the shared reader BimCraft and DetailCraft use).
 * DOM-free; the Node test drives it exactly as the page does.
 *
 *   readCivilIfc(bytes, { units, foot, maxRefTriangles }) → {
 *     schema, fileUnit (metres per file unit), units ('m' | 'ft': the project's, or the file's when none is given),
 *     foot ('ft' | 'ftUS' | null: Slice 2, the project's foot as given, or the file's when no units are given),
 *     georef: { crs, geodeticDatum, verticalDatum, projection, zone, eastings, northings, height, rotation, scale, local } | { crs, local } (IFC2x3: ePSet_ProjectedCRS on the site, name only) | null,
 *       local: a CivilCraft file's ground (or local) system, crs.js shape in project units, else null
 *     alignments: [{ name, start, pis: [{x, y, r, ls1?, ls2?}], pvis: [{sta, z, L}], from, notes, design, gid (its GlobalId),
 *                    profName? (Slice 4: the design profile's name), moreProfiles?: [{ name, pvis }] (its other design profiles: IFC 4.3
 *                    child alignments, or CivilCraft's own CadCraft_Alignment.MoreProfiles) }],
 *     surfaces: [{ id, name, kind 'eg' | 'design' | 'terrain', pts: [{x, y, z}], faces: [[a, b, c]], desc? (its Description) }],
 *     refs: [{ id, name, cls, positions: Float64Array (project coordinates), indices: Uint32Array }],
 *     counts, notes: [text] }
 *   layoutToPis(h) → { pis, notes } · layoutToPvis(v, start) → { pvis, notes }   (exported for the test)
 *   applyIfcImport(project, r, { eg, refs, keep, file, label, from }) → { alignments, eg, kept, left, dup, refs, updated, same, egDiff, graded, live, big,
 *     families, alMoved, alProfiles, alSame, alFull }   one undo step (setTin when a TIN becomes the existing ground); `eg` = the index in r.surfaces to use as the existing
 *     ground, or -1 (none); the other surfaces are kept as the project's extra surfaces (extra-surfaces.js, as a LandXML file's are:
 *     named, saved and exported, not used for design; up to MAX_EXTRA in the project) unless `keep` is false. One whose name
 *     the project already has is compared by geometry (sameTin): unchanged (`same`) it is skipped; changed, the project's surface
 *     takes its TIN and description (`updated`, a new id; grading families aimed at it follow, `families` = those run on the old
 *     version), except the existing ground (`egDiff`: never updated here), a grading family's output (`graded`) and in Studio Live
 *     (`live`). `dup` = a name the file holds twice. With `refs`, the other surfaces not kept and the elements become project.ifcRefs
 *     (shown in 3D as reference, kept while the project is open, not saved in the project file). An alignment whose name the project
 *     has is compared too (start, PIs, station equations, design profile): unchanged (`alSame`) it is skipped; changed, its plan is
 *     updated in place, same id, so its corridors, sample lines, rail and superelevation stay (`alMoved`: their stations may move),
 *     and a new design profile goes in as an other profile (`alProfiles`; `alFull` = no room). `from`: the existing ground's tin.from.
 *     LandXML opened into a project with work (files-ui.js) comes through here too, its surfaces carrying breaklines and a boundary
 *   sameTin(a, b) → whether two TINs ({ pts, faces }) have the same triangles, corners rounded to 0.001 project units
 *
 * Where the alignments come from, best first:
 *   IFC 4.3: IfcAlignment > IfcAlignmentHorizontal / IfcAlignmentVertical segments (the layout, "business logic"), the start station
 *     from the IfcReferent with Pset_Stationing at distance 0 (else 0); a CivilCraft file's design profile from its pset's PVI table,
 *     as its layout is clipped to the alignment. IFC 4x1: IfcAlignmentCurve with IfcAlignment2DHorizontal
 *     (line, circular arc, clothoid transition segments) and IfcAlignment2DVertical. CivilCraft's own IFC4 / IFC2x3 files: the PI and
 *     PVI tables of pset CadCraft_Alignment. A layout CivilCraft's PI model cannot hold (compound curves, spirals between two arcs,
 *     an alignment that starts or ends in a curve, spirals other than the clothoid) is not made into an alignment; it is said in the
 *     notes and its geometry stays a reference element.
 *   PIs come back as the crossing of the tangents before and after each curve (radius = the arc's, ls1 / ls2 = the spirals'); PVIs as
 *     the crossing of the grades (a parabolic arc's length = the vertical curve's L; a circular vertical arc is taken as a parabola of
 *     the same length and grades, noted).
 * Coordinates: the file's local coordinates through its IfcMapConversion (eastings, northings, rotation, scale) — the grid
 * coordinates of the file's map system — else, for a CivilCraft file without a coordinate system or in a ground (or local) system,
 * plus its CadCraft_Site origin (the project's own coordinates);
 * lengths converted from the file's unit to the project's.
 */

import { IfcFile } from './ifc/model.js';
import { Geometry } from './ifc/geometry.js';
import { t } from './i18n.js';
import { FOOT_M } from './units.js';
import { cleanTinVerticalSource } from './landxml.js';
import { MAX_EXTRA, MAX_EXTRA_POINTS, MAX_TOTAL_POINTS, cleanTin, cleanSurfaceExtras } from './extra-surfaces.js';
import { hash64Parts } from './ifc-native.js';
import { transitionShape, transitionAt, cubicParamFor, buildAlignment, cleanEquations } from './alignment.js';   // 0.7.1 71.26 / B: rail transitions
import { railDefaults, cleanRail } from './rail.js';
import { MAX_MORE_PROFILES } from './project.js';   // Slice 4

export { segEnd, KIND_OF };
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
/** CivilCraft's notes come through its translations. */
export const layoutToPis = (h) => layoutToPisX(h, t);
export const layoutToPvis = (v, start = 0) => layoutToPvisX(v, start, t);

// the rail arithmetic stays here (it needs alignment.js / rail.js): the hooks readAlignments calls for a railway
const HOOKS = {
  cant({ pis, start, cant, own, pu }) {
    // 0.7.1 71.26 / B: a railway — each curve's applied cant from the constant cant over its middle (the outer rail's height over the
    // inner one, mm), the rail settings CivilCraft wrote (CadCraft_Alignment.RailSettings), else the defaults with the file's rail head distance
    const al = buildAlignment({ pis, start });
    for (const c of al.curves || []) {
      const mid = (c.sc + c.cs) / 2 - start, sg = cant.segs.find((q) => q.type === 'CONSTANTCANT' && q.d0 <= mid + 1e-6 && mid <= q.d0 + q.len + 1e-6);
      if (sg) { const E = c.ccw ? sg.sr - sg.sl : sg.sl - sg.sr; if (Math.abs(E) > 1e-6) pis[c.piIndex].cant = Math.round(E * 1000) / 1000; }
    }
    return cleanRail(own || { ...railDefaults(pu), base: Math.round(cant.base * 1000) / 1000 }, pu);
  },
  rail: (raw, pu) => cleanRail(raw, pu),
};

// ---------------------------------------------------------------------------- reading

/**
 * civilcraft#7: an IFC 4.3 alignment's vertical layout is clipped to the stretch the horizontal alignment covers, so a design profile
 * that runs before the start or past the end would come back clipped. CivilCraft also writes the whole PVI table in pset CadCraft_Alignment
 * (as IFC4 / IFC2x3 do); when that table gives the same profile as the layout over the stretch the layout covers (within 1 cm), the table
 * is the profile that comes back. An edited file (the layout and the table disagree) keeps what the layout says.
 */
function fullProfiles(fr, list) {
  const { g, P, k } = fr, byGid = new Map();
  for (const [id, sets] of P) if (typeof sets.CadCraft_Alignment?.PVIs === 'string') byGid.set(g.str(g.a(id, 'GlobalId')), sets.CadCraft_Alignment.PVIs);
  for (const a of list) {
    const txt = a.from === 'layout' && a.gid ? byGid.get(a.gid) : null;
    if (!txt) continue;
    const num = (q) => q.split(',').map(Number);
    const tab = txt.split(';').filter(Boolean).map(num).map(([sta, z, L]) => ({ sta: sta * k, z: z * k, L: (L || 0) * k }));
    if (tab.length < 2 || tab.some((q) => !fin(q.sta) || !fin(q.z) || !fin(q.L))) continue;
    const full = buildProfile(tab);
    if (!full.ok) continue;
    if (a.pvis.length >= 2) {
      const lay = buildProfile(a.pvis);
      if (!lay.ok) continue;
      const lo = Math.max(lay.start, full.start), hi = Math.min(lay.end, full.end);
      if (!(hi - lo > 1e-9)) continue;
      let worst = 0;
      for (let i = 0; i <= 64; i++) { const s = lo + (hi - lo) * i / 64, u = lay.elevationAt(s), v = full.elevationAt(s); worst = Math.max(worst, u === null || v === null ? Infinity : Math.abs(u - v)); }
      if (!(worst <= 0.01)) continue;
    }
    a.pvis = tab;
  }
}

export function readCivilIfc(bytes, { units = null, foot = null, maxRefTriangles = 2_000_000 } = {}) {
  const f = IfcFile.open(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const g = new GeoCtx(f), notes = [];
  const fileUnit = g.lengthUnit, pu = units || (Math.abs(fileUnit - 1) < 1e-9 ? 'm' : 'ft');
  // Slice 2: which foot. A feet project's own (foot: units.js footOf); a fresh one takes the file's, international or US survey
  const fileFoot = Math.abs(fileUnit - FOOT_M.ft) < 1e-12 ? 'ft' : Math.abs(fileUnit - FOOT_M.ftUS) < 1e-12 ? 'ftUS' : null;
  const pf = pu === 'm' ? null : units ? (foot === 'ft' ? 'ft' : 'ftUS') : fileFoot || 'ftUS';
  const projectUnit = pf ? FOOT_M[pf] : M_PER[pu];
  const k = fileUnit / projectUnit;   // file units → CivilCraft project units
  if (pf && fileFoot && fileFoot !== pf) notes.push(t('ifc.in.foot', { file: t('units.foot.' + fileFoot), project: t('units.foot.' + pf) }));
  const P = props(f, g), N = nests(f, g), raw = String(f.fileSchema || '').toUpperCase();
  // the file's local coordinates → project coordinates
  const geo = g.georef();
  // The map conversion matrix already applies the model-to-map scale. Its result is in the target map unit.
  const mapToProject = (geo?.mapUnit ?? fileUnit) / projectUnit;
  let toProject, rot = 0, sc = 1, zs = 1, siteCrs = null;
  const site = f.ofType('IFCSITE')[0], cc = site !== undefined ? P.get(site)?.CadCraft_Site : null, own = cc?.Source === 'CivilCraft';
  const ox = fin(cc?.OriginEasting) ? cc.OriginEasting : 0, oy = fin(cc?.OriginNorthing) ? cc.OriginNorthing : 0;
  const fromOrigin = (x, y, z = 0) => [(x + ox) * k, (y + oy) * k, z * k];
  if (geo) {
    rot = geo.rotation; sc = geo.scale || 1; zs = geo.zScale ?? sc;
    // CivilCraft wrote a ground system's horizontal factor as IfcMapConversion.Scale (IFC4, and IFC 4.3 before
    // IfcMapConversionScaled): its heights are true elevations, so Scale does not apply to them
    if (own && !f.ofType('IFCMAPCONVERSIONSCALED').length && zs === sc && Math.abs(sc - 1) > 1e-12) zs = 1;
    const M = [...geo.matrix];
    M[10] = zs;
    toProject = (x, y, z = 0) => [
      (M[0] * x + M[4] * y + M[8] * z + M[12]) * mapToProject,
      (M[1] * x + M[5] * y + M[9] * z + M[13]) * mapToProject,
      (M[2] * x + M[6] * y + M[10] * z + M[14]) * mapToProject,
    ];
  } else {
    siteCrs = site !== undefined ? P.get(site)?.ePSet_ProjectedCRS?.Name || null : null;   // IFC2x3 has no IfcProjectedCRS
    toProject = fromOrigin;
  }
  // CivilCraft's own file in a ground (or local) system: read back in the project's ground coordinates (the file's local ones plus
  // CadCraft_Site's origin), the system offered as the file's (georef.local, crs.js shape): as set (CadCraft_Site.GroundSystem), else
  // from the map conversion (IFC2x3: ePSet_MapConversion), its base the origin
  let local = null;
  if (own && fin(cc.OriginEasting) && fin(cc.OriginNorthing)) {
    let gs = null;
    try { gs = JSON.parse(typeof cc.GroundSystem === 'string' ? cc.GroundSystem : 'null'); } catch { gs = null; }
    const mc = geo ? { e: geo.eastings * mapToProject, n: geo.northings * mapToProject, s: sc, r: rot } : (() => {
      const q = P.get(site)?.ePSet_MapConversion;
      return q && fin(q.Eastings) && fin(q.Northings) ? { e: q.Eastings * k, n: q.Northings * k, s: fin(q.Scale) && q.Scale > 0 ? q.Scale : 1, r: Math.atan2(fin(q.XAxisOrdinate) ? q.XAxisOrdinate : 0, fin(q.XAxisAbscissa) ? q.XAxisAbscissa : 1) } : null;
    })();
    if (gs && gs.scale > 0 && fin(gs.scale) && fin(gs.rotation) && [gs.from, gs.to].every((p) => Array.isArray(p) && fin(p[0]) && fin(p[1])))
      local = { scale: gs.scale, rotation: gs.rotation, from: [gs.from[0] * k, gs.from[1] * k], to: [gs.to[0] * k, gs.to[1] * k] };
    else if (mc && (Math.abs(mc.s - 1) > 1e-12 || Math.abs(mc.r) > 1e-12)) local = { scale: mc.s, rotation: (mc.r * 180) / Math.PI, from: [ox * k, oy * k], to: [mc.e, mc.n] };
  }
  const fileRot = rot, fileSc = sc;
  if (local && geo) {
    const map = toProject;
    toProject = (x, y, z = 0) => [...fromOrigin(x, y).slice(0, 2), map(x, y, z)[2]];   // heights as the map gives them
    rot = 0; sc = 1;   // lengths and directions in the local (ground) frame; a CivilCraft file's map unit is its length unit
  }
  const out = { schema: raw.startsWith('IFC4X1') ? 'IFC4X1' : f.schemaName, fileUnit, units: pu, foot: pf, georef: geo ? { crs: geo.crs?.name || '', geodeticDatum: geo.crs?.geodeticDatum || '', verticalDatum: geo.crs?.verticalDatum || '', projection: geo.crs?.projection || '', zone: geo.crs?.zone || '', eastings: geo.eastings, northings: geo.northings, height: geo.height, rotation: fileRot, scale: fileSc, local } : siteCrs ? { crs: String(siteCrs), local } : null, alignments: [], surfaces: [], refs: [], counts: { alignments: 0, surfaces: 0, refs: 0, triangles: 0 }, notes };
  const LEN = sc * mapToProject;   // a map-scaled local length → project units
  const GR = zs / sc;   // a grade on the map: heights and lengths may scale apart
  const used = new Set();   // products read as alignments or surfaces (not repeated as reference elements)

  // 0.7.1 71.24: the design speed and class CivilCraft wrote (CadCraft_Alignment)
  const designOf = (id) => {
    const c = P.get(id)?.CadCraft_Alignment;
    if (!c) return null;
    const speed = fin(c.DesignSpeedValue) ? c.DesignSpeedValue : null, unit = c.DesignSpeedUnit === 'mph' ? 'mph' : 'km/h', cls = typeof c.DesignClass === 'string' ? c.DesignClass : '';
    return speed !== null || cls ? { ...(speed !== null ? { speed } : {}), unit, ...(cls ? { cls } : {}) } : null;
  };
  const fromSegs = (name, h, v, start, from, id, cant = null, eqs = [], extra = {}) => {
    const r = layoutToPis(h);
    if (!r.pis) { notes.push(t('ifc.in.al.skip', { name, why: r.notes.join(' ') })); return; }
    const pv = layoutToPvis(v, start);
    // 0.7.1 71.26 / B: a railway — each curve's applied cant from the constant cant over its middle (the outer rail's height over the
    // inner one, mm), the rail settings CivilCraft wrote (CadCraft_Alignment.RailSettings), else the defaults with the file's rail head distance
    let rail = null;
    if (cant) {
      const al = buildAlignment({ pis: r.pis, start });
      for (const c of al.curves || []) {
        const mid = (c.sc + c.cs) / 2 - start, sg = cant.segs.find((q) => q.type === 'CONSTANTCANT' && q.d0 <= mid + 1e-6 && mid <= q.d0 + q.len + 1e-6);
        if (sg) { const E = c.ccw ? sg.sr - sg.sl : sg.sl - sg.sr; if (Math.abs(E) > 1e-6) r.pis[c.piIndex].cant = Math.round(E * 1000) / 1000; }
      }
      let own = null;
      try { own = JSON.parse(P.get(id)?.CadCraft_Alignment?.RailSettings || 'null'); } catch { own = null; }
      rail = cleanRail(own || { ...railDefaults(pu), base: Math.round(cant.base * 1000) / 1000 }, pu);
      if (!own) notes.push(t('ifc.in.al.rail', { name }));
    }
    out.alignments.push({ name, start, pis: r.pis, pvis: pv.pvis.length >= 2 ? pv.pvis : [], from, notes: [...r.notes, ...pv.notes], design: designOf(id), gid: g.str(g.a(id, 'GlobalId')), ...(rail ? { rail } : {}), ...(eqs.length ? { eqs: cleanEquations(eqs) } : {}), ...extra });
    used.add(id);
  };

  // ---- IFC 4.3: layouts
  const segsOf = (layout) => (N.get(layout) || []).map((s) => g.ref(g.a(s, 'DesignParameters'))).filter((x) => x !== null);
  const vSegsOf = (lay) => segsOf(lay).map((dp) => ({ type: g.enm(g.a(dp, 'PredefinedType')), d0: g.num(g.a(dp, 'StartDistAlong'), 0) * LEN, len: g.num(g.a(dp, 'HorizontalLength'), 0) * LEN, z0: (g.num(g.a(dp, 'StartHeight'), 0) * zs + (geo?.height || 0)) * mapToProject, g0: g.num(g.a(dp, 'StartGradient'), 0) * GR, g1: g.num(g.a(dp, 'EndGradient'), 0) * GR }));
  // Slice 4: child alignments (IFC 4.3 "reusing horizontal layout": an IfcAlignment aggregated to another, nesting only a vertical
  // layout) are the parent's other design profiles
  const childrenOf = new Map(), hasLayout = (al, tp) => (N.get(al) || []).some((x) => g.t(x) === tp);
  if (f.schemaName === 'IFC4X3') for (const rel of f.ofType('IFCRELAGGREGATES')) {
    const o = g.ref(g.a(rel, 'RelatingObject'));
    if (o === null || g.t(o) !== 'IFCALIGNMENT' || !hasLayout(o, 'IFCALIGNMENTHORIZONTAL')) continue;
    for (const c of g.refs(g.a(rel, 'RelatedObjects'))) if (g.t(c) === 'IFCALIGNMENT' && !hasLayout(c, 'IFCALIGNMENTHORIZONTAL') && hasLayout(c, 'IFCALIGNMENTVERTICAL')) {
      if (!childrenOf.has(o)) childrenOf.set(o, []);
      childrenOf.get(o).push(c);
    }
  }
  const isChild = new Set([...childrenOf.values()].flat());
  // Slice 4: the other design profiles CivilCraft wrote in CadCraft_Alignment.MoreProfiles (whole PVI tables, in project units of the file)
  const byK = ([sta, z, L]) => ({ sta: sta * k, z: z * k, L: (L || 0) * k });   // a PVI table row (file units) → project units
  const morePset = (c, row = byK) => {
    try {
      const mp = JSON.parse(typeof c?.MoreProfiles === 'string' ? c.MoreProfiles : '[]');
      return (Array.isArray(mp) ? mp : []).map((x) => ({ name: (typeof x?.name === 'string' ? x.name.trim().slice(0, 120) : '') || t('lx.def.profile'),
        pvis: (Array.isArray(x?.pvis) ? x.pvis : []).filter((q) => Array.isArray(q) && fin(+q[0]) && fin(+q[1])).map(([sta, z, L]) => row([+sta, +z, fin(+L) ? +L : 0])) }))
        .filter((x) => x.pvis.length >= 2).slice(0, MAX_MORE_PROFILES);
    } catch { return []; }
  };
  const pviTable = (c, row = byK) => (typeof c?.PVIs === 'string' ? c.PVIs : '').split(';').filter(Boolean).map((s) => row(s.split(',').map(Number)));
  if (f.schemaName === 'IFC4X3') for (const al of f.ofType('IFCALIGNMENT')) {
    const name = g.str(g.a(al, 'Name')) || t('ifc.in.al.name', { n: out.alignments.length + 1 });
    const kids = N.get(al) || [];
    if (!kids.some((x) => g.t(x) === 'IFCALIGNMENTHORIZONTAL')) {   // a child alignment (its own vertical) or an empty one
      if (kids.some((x) => g.t(x) === 'IFCALIGNMENTVERTICAL') && !isChild.has(al)) notes.push(t('ifc.in.al.child', { name }));
      continue;
    }
    let start = 0;
    for (const r of kids.filter((x) => g.t(x) === 'IFCREFERENT')) {
      const ps = P.get(r)?.Pset_Stationing, d = (() => { const lp = g.ref(g.a(r, 'ObjectPlacement')); const rp = lp !== null ? g.ref(g.a(lp, 'RelativePlacement')) : null; const loc = rp !== null ? g.ref(g.a(rp, 'Location')) : null; return loc !== null ? g.num(g.a(loc, 'DistanceAlong'), null) : null; })();
      if (ps && fin(ps.Station) && (d === null || Math.abs(d) < 1e-9)) { start = ps.Station * k; break; }
    }
    // Slice 1: station equations — a later STATION referent whose station isn't the one the stationing so far gives there
    const eqs = [];
    {
      const cand = [];
      for (const r of kids.filter((x) => g.t(x) === 'IFCREFERENT' && g.enm(g.a(x, 'PredefinedType')) === 'STATION')) {
        const ps = P.get(r)?.Pset_Stationing, lp = g.ref(g.a(r, 'ObjectPlacement')), rp = lp !== null ? g.ref(g.a(lp, 'RelativePlacement')) : null, loc = rp !== null ? g.ref(g.a(rp, 'Location')) : null, d = loc !== null ? g.num(g.a(loc, 'DistanceAlong'), null) : null;
        if (ps && fin(ps.Station) && fin(d) && d > 1e-9) cand.push({ internal: start + d * LEN, ahead: ps.Station * k, back: fin(ps.IncomingStation) ? ps.IncomingStation * k : undefined });
      }
      cand.sort((x, y) => x.internal - y.internal);
      for (const q of cand) {
        const last = eqs[eqs.length - 1], shown = last ? q.internal - last.internal + last.ahead : q.internal;
        if (Math.abs(q.ahead - shown) > 1e-6) eqs.push(q);
      }
    }
    const h = [], v = [];
    let cant = null, profName = '';
    for (const lay of kids) {
      if (g.t(lay) === 'IFCALIGNMENTHORIZONTAL') for (const dp of segsOf(lay)) {
        const sp = g.point(g.ref(g.a(dp, 'StartPoint'))), [x, y] = toProject(sp[0], sp[1], 0);
        const rr = (a) => { const r = g.num(g.a(dp, a), 0); return r * LEN; };
        h.push({ type: g.enm(g.a(dp, 'PredefinedType')), x, y, dir: g.num(g.a(dp, 'StartDirection'), 0) * g.angleUnit + rot, r0: rr('StartRadiusOfCurvature'), r1: rr('EndRadiusOfCurvature'), len: g.num(g.a(dp, 'SegmentLength'), 0) * LEN });
      }
      if (g.t(lay) === 'IFCALIGNMENTVERTICAL' && !v.length) { v.push(...vSegsOf(lay)); profName = g.str(g.a(lay, 'Name')) || ''; }
      if (g.t(lay) === 'IFCALIGNMENTCANT') {
        // 0.7.1 71.26 / B: the cant layout (rails' heights in the file's unit → mm) and the rail head distance (rail.js base, mm)
        const mm = fileUnit * 1000;
        cant = { base: g.num(g.a(lay, 'RailHeadDistance'), 0) * mm, segs: segsOf(lay).map((dp) => ({ type: g.enm(g.a(dp, 'PredefinedType')), d0: g.num(g.a(dp, 'StartDistAlong'), 0) * LEN, len: g.num(g.a(dp, 'HorizontalLength'), 0) * LEN,
          sl: g.num(g.a(dp, 'StartCantLeft'), 0) * mm, sr: g.num(g.a(dp, 'StartCantRight'), 0) * mm, el: g.num(g.a(dp, 'EndCantLeft'), g.num(g.a(dp, 'StartCantLeft'), 0)) * mm, er: g.num(g.a(dp, 'EndCantRight'), g.num(g.a(dp, 'StartCantRight'), 0)) * mm })) };
      }
    }
    // Slice 4: the other design profiles. A CivilCraft file's whole tables (its child layouts are clipped to the alignment, and a
    // profile wholly off it has none), else the child alignments, each under its vertical's name (else the child's)
    // CivilCraft's PVI tables in the layout's terms: stations along the map-scaled alignment, heights as vSegsOf reads them
    const onMap = ([sta, z, L]) => ({ sta: start + (sta - start / k) * LEN, z: (z * zs + (geo?.height || 0)) * mapToProject, L: (L || 0) * LEN });
    const cc = P.get(al)?.CadCraft_Alignment, own = morePset(cc, onMap), moreProfiles = own.length ? own : [];
    for (const c of childrenOf.get(al) || []) {
      const lay = (N.get(c) || []).find((x) => g.t(x) === 'IFCALIGNMENTVERTICAL'), pv = layoutToPvis(vSegsOf(lay), start);
      const pn = (g.str(g.a(lay, 'Name')) || g.str(g.a(c, 'Name')) || t('lx.def.profile')).slice(0, 120);
      if (!own.length && pv.pvis.length >= 2 && moreProfiles.length < MAX_MORE_PROFILES) moreProfiles.push({ name: pn, pvis: pv.pvis });
      used.add(c);
    }
    // a CivilCraft file's whole design profile too: its vertical layout is clipped to the alignment
    const pvis = pviTable(cc, onMap), whole = pvis.length >= 2 && pvis.every((q) => fin(q.sta) && fin(q.z) && fin(q.L));
    profName = (profName || (whole && typeof cc.ProfileName === 'string' ? cc.ProfileName.trim() : '')).slice(0, 120);
    fromSegs(name, h, v, start, 'layout', al, cant, eqs, { ...(whole ? { pvis } : {}), ...((v.length || whole) && profName ? { profName } : {}), ...(moreProfiles.length ? { moreProfiles } : {}) });
  }

  // ---- IFC 4x1: IfcAlignmentCurve (read by position: cc-ifc has no 4x1 table)
  if (raw.startsWith('IFC4X1')) for (const al of f.ofType('IFCALIGNMENT')) {
    const pa = f.params(al), name = (typeof pa[2] === 'string' && pa[2]) || t('ifc.in.al.name', { n: out.alignments.length + 1 });
    const curve = g.ref(pa[7]);
    if (curve === null || f.type(curve) !== 'IFCALIGNMENTCURVE') continue;
    const pc = f.params(curve), hz = g.ref(pc[0]), vt = g.ref(pc[1]);
    if (hz === null) continue;
    const ph = f.params(hz), start = (g.num(ph[0], 0) || 0) * k, h = [], v = [];
    for (const segId of g.refs(ph[1])) {
      const geomId = g.ref(f.params(segId)[3]), tp = f.type(geomId), q = f.params(geomId);
      const sp = g.point(g.ref(q[0])), [x, y] = toProject(sp[0], sp[1], 0), dir = g.num(q[1], 0) * g.angleUnit + rot, len = g.num(q[2], 0) * LEN;
      if (tp === 'IFCLINESEGMENT2D') h.push({ type: 'LINE', x, y, dir, r0: 0, r1: 0, len });
      else if (tp === 'IFCCIRCULARARCSEGMENT2D') { const r = g.num(q[3], 0) * LEN * (g.bool(q[4], true) ? 1 : -1); h.push({ type: 'CIRCULARARC', x, y, dir, r0: r, r1: r, len }); }
      else if (tp === 'IFCTRANSITIONCURVESEGMENT2D') {
        const kind = g.enm(q[7]), r0 = q[3] == null ? 0 : g.num(q[3], 0) * LEN * (g.bool(q[5], true) ? 1 : -1), r1 = q[4] == null ? 0 : g.num(q[4], 0) * LEN * (g.bool(q[6], true) ? 1 : -1);
        h.push({ type: kind === 'CLOTHOIDCURVE' ? 'CLOTHOID' : 'OTHER', x, y, dir, r0, r1, len });
      }
    }
    if (vt !== null) for (const segId of g.refs(f.params(vt)[0])) {
      const tp = f.type(segId), q = f.params(segId);
      const d0 = g.num(q[3], 0) * LEN - start, len = g.num(q[4], 0) * LEN, z0 = (g.num(q[5], 0) * sc + (geo?.height || 0)) * mapToProject, g0 = g.num(q[6], 0);
      if (tp === 'IFCALIGNMENT2DVERSEGLINE') v.push({ type: 'CONSTANTGRADIENT', d0, len, z0, g0, g1: g0 });
      else { const conv = g.bool(q[8], false), Rv = g.num(q[7], 1) * LEN; v.push({ type: tp === 'IFCALIGNMENT2DVERSEGPARABOLICARC' ? 'PARABOLICARC' : 'CIRCULARARC', d0, len, z0, g0, g1: g0 + (conv ? -1 : 1) * (len / Rv) }); }
    }
    fromSegs(name, h, v, start, 'layout-4x1', al);
  }

  // ---- CivilCraft's own IFC4 / IFC2x3: the PI / PVI tables
  for (const [id, sets] of P) {
    const c = sets.CadCraft_Alignment;
    if (!c || typeof c.PIs !== 'string' || used.has(id) || f.schemaName === 'IFC4X3') continue;
    const pis = c.PIs.split(';').filter(Boolean).map((row) => row.split(',')).map(([x, y, r, a, b, tr, ca]) => ({ x: +x * k, y: +y * k, r: (+r || 0) * k, ...(+a ? { ls1: +a * k } : {}), ...(+b ? { ls2: +b * k } : {}), ...(tr && tr !== 'clothoid' ? { tr } : {}), ...(+ca ? { cant: +ca } : {}) }));   // tr, cant: 71.26 / B
    const pvis = pviTable(c);
    if (pis.length < 2 || pis.some((p) => !fin(p.x) || !fin(p.y))) continue;
    let rail = null;
    try { rail = c.RailSettings ? cleanRail(JSON.parse(c.RailSettings), pu) : null; } catch { rail = null; }
    // Slice 4: the design profile's name and the other design profiles CivilCraft wrote
    const profName = typeof c.ProfileName === 'string' && pvis.length >= 2 ? c.ProfileName.trim().slice(0, 120) : '';
    const moreProfiles = morePset(c);
    out.alignments.push({ name: g.str(g.a(id, 'Name')) || t('ifc.in.al.name', { n: out.alignments.length + 1 }), start: (fin(c.StartStation) ? c.StartStation : 0) * k, pis, pvis: pvis.length >= 2 ? pvis : [], from: 'pset', notes: [], design: designOf(id), ...(rail ? { rail } : {}), ...(profName ? { profName } : {}), ...(moreProfiles.length ? { moreProfiles } : {}) });
    used.add(id);
  }
  out.counts.alignments = out.alignments.length;

  // ---- surfaces and reference elements (geometry through cc-ifc)
  const geom = new Geometry(f);
  // no openings are cut: a terrain keeps every triangle (IFC 4.3 earthworks cuts void the ground they are cut from) and reference
  // elements are for looking at; cutting needs manifold-3d, which CivilCraft does not load
  geom.voids = new Map();
  const skipTypes = new Set(['IFCALIGNMENT', 'IFCALIGNMENTSEGMENT', 'IFCALIGNMENTHORIZONTAL', 'IFCALIGNMENTVERTICAL', 'IFCALIGNMENTCANT', 'IFCREFERENT', 'IFCANNOTATION', 'IFCGRID']);
  let tris = 0, cut = 0;
  for (const pid of geom.products()) {
    const tp = f.type(pid);
    if (used.has(pid) || skipTypes.has(tp) || f.schema.isA(tp, 'IFCSPATIALSTRUCTUREELEMENT') && tp !== 'IFCSITE') continue;
    const name = g.str(g.a(pid, 'Name')) || f.schema.pretty(tp), ot = String(g.str(g.a(pid, 'ObjectType')) || ''), pre = g.enm(g.a(pid, 'PredefinedType'));
    let pieces;
    try { pieces = geom.pieces(pid); } catch { notes.push(t('ifc.in.geom', { name })); continue; }
    const pos = [], idx = [];
    for (const pc of pieces) {
      const m = geom.mesh(pc.geomId), T = pc.matrix;
      if (!m || m.isEmpty) continue;
      const base = pos.length / 3;
      for (let i = 0; i < m.pos.length; i += 3) {
        const x = m.pos[i], y = m.pos[i + 1], z = m.pos[i + 2];
        const w = [T[0] * x + T[4] * y + T[8] * z + T[12], T[1] * x + T[5] * y + T[9] * z + T[13], T[2] * x + T[6] * y + T[10] * z + T[14]];
        pos.push(...toProject(w[0], w[1], w[2]));
      }
      for (const i of m.idx) idx.push(base + i);
    }
    if (!idx.length) continue;
    const terrain = (tp === 'IFCGEOGRAPHICELEMENT' && pre === 'TERRAIN' && !/pad/i.test(ot)) || (tp === 'IFCSITE') || (tp === 'IFCBUILDINGELEMENTPROXY' && /terrain|ground|surface|\btin\b/i.test(ot) && !/pad/i.test(ot));
    if (terrain) {
      // weld the triangles' corners into one point list (a TIN keeps its shape exactly)
      const at = new Map(), pts = [], faces = [];
      const vid = (i) => { const key = pos[i * 3].toFixed(6) + ',' + pos[i * 3 + 1].toFixed(6) + ',' + pos[i * 3 + 2].toFixed(6); let j = at.get(key); if (j === undefined) { j = pts.length; pts.push({ x: pos[i * 3], y: pos[i * 3 + 1], z: pos[i * 3 + 2] }); at.set(key, j); } return j; };
      for (let i = 0; i < idx.length; i += 3) { const a = vid(idx[i]), b = vid(idx[i + 1]), c = vid(idx[i + 2]); if (a !== b && b !== c && a !== c) faces.push([a, b, c]); }
      const kind = /exist/i.test(ot) || /exist|eg\b|ground/i.test(name) ? 'eg' : /design|graded|proposed/i.test(ot + ' ' + name) ? 'design' : 'terrain';
      const desc = String(g.str(g.a(pid, 'Description')) || '').trim();   // the description CivilCraft writes for an other surface
      out.surfaces.push({ id: pid, name, kind, pts, faces, ...(desc ? { desc } : {}) });
      continue;
    }
    if (tris + idx.length / 3 > maxRefTriangles) { cut++; continue; }
    tris += idx.length / 3;
    out.refs.push({ id: pid, name, cls: f.schema.pretty(tp), positions: Float64Array.from(pos), indices: Uint32Array.from(idx) });
  }
  if (cut) notes.push(t('ifc.in.refs.cut', { n: cut }));
  out.counts.surfaces = out.surfaces.length; out.counts.refs = out.refs.length; out.counts.triangles = tris;
  for (const [text] of geom.notes) notes.push(text);
  return out;
}

// ---------------------------------------------------------------------------- into the project

/** The triangles of a TIN as one order-independent fingerprint: each corner rounded to 0.001 project units, each triangle's corners
 *  and the triangles sorted (an export and a read back of the same surface give the same value). */
function tinPrint({ pts, faces }) {
  const r = (v) => Math.round(v * 1000), tris = [];
  for (const f of faces) if (f[0] !== f[1] && f[1] !== f[2] && f[0] !== f[2]) tris.push(f.map((i) => r(pts[i].x) + ',' + r(pts[i].y) + ',' + r(pts[i].z)).sort().join(';') + '|');
  return tris.length + ':' + hash64Parts(tris.sort());
}
export const sameTin = (a, b) => !!a && !!b && tinPrint(a) === tinPrint(b);
/** The existing ground's triangles (built from the points: its TIN now), or null. */
export const groundTin = (project) => project.state.surface.tin || project.eg().surface?.toFaces() || null;

export function applyIfcImport(project, r, { eg = -1, refs = true, keep = true, file = 'file.ifc', label = t('ifc.in.undo'), from = 'ifc' } = {}) {
  const s = project.state, added = [];
  const sourceVertical = cleanTinVerticalSource(r.georef);
  const tinOf = ({ pts, faces }) => ({ pts, faces, ...(sourceVertical ? { sourceVertical } : {}) });
  // a surface's own fields besides its TIN (LandXML's carry breaklines and a boundary; IFC's only a description)
  const rest = (x) => ({ ...(x.desc ? { desc: x.desc.slice(0, 200) } : {}), ...(x.breaklines?.length ? { breaklines: x.breaklines.map((b) => ({ name: b.name.slice(0, 120), pts: b.pts })) } : {}), ...(x.boundary ? { boundary: x.boundary } : {}) });
  // the other surfaces kept as the project's own (named, saved and exported), as many as the project has room for; one whose
  // name the project already has (the same file opened again) is compared, not added twice
  const ground = eg >= 0 ? r.surfaces[eg]?.name.slice(0, 120) : s.surface.tin || project.eg().surface ? s.surface.name : null;   // the ground after the import
  const mine = new Map();
  for (const x of project.extraList()) if (!x.ref && !mine.has(x.name)) mine.set(x.name, x);   // 0.13: a surface referenced from another file is left alone
  const others = r.surfaces.filter((x, i) => i !== eg && x.faces.length), fresh = [], updates = [], same = [], graded = [], live = [], seen = new Set();
  let egDiff = null, dup = 0;
  for (const x of keep ? others : []) {
    const nm = x.name.slice(0, 120), old = mine.get(nm);
    if (nm !== ground && !old) { fresh.push(x); continue; }
    if (seen.has(nm) || (nm === ground && eg >= 0)) { dup++; continue; }
    seen.add(nm);
    if (sameTin(x, nm === ground ? groundTin(project) : project.xtins.get(old.id))) same.push(nm);
    else if (nm === ground) egDiff = nm;   // the existing ground never changes here: the import dialog offers the file's
    else if (old.gradingFamily) graded.push(nm);
    else if (project.studioLiveBound) live.push(nm);   // shortcut: Studio Live never sends a TIN, so other windows could not follow
    else updates.push({ x, old });
  }
  if (!keep) fresh.push(...others);
  // an update that would pass the point limits is not made (a reopen would drop a surface): said (`big`)
  const big = [];
  let pts = project.extraList().reduce((n, m) => n + m.nPts, 0);
  for (const u of [...updates]) {
    const n = u.x.pts.length;
    if (n > MAX_EXTRA_POINTS || pts - u.old.nPts + n > MAX_TOTAL_POINTS) { big.push(u.old.name); updates.splice(updates.indexOf(u), 1); } else pts += n - u.old.nPts;
  }
  // alignments: one whose name the project has is compared, not added twice; changed, it is updated in place
  const round = (k, v) => typeof v === 'number' ? Math.round(v * 1000) : v;
  const planKey = (a) => JSON.stringify([a.start, a.pis.map((q) => [q.x, q.y, q.r || 0, q.ls1 || 0, q.ls2 || 0, q.tr || '']), (a.eqs || []).map((q) => [q.internal, q.ahead, q.back ?? null])], round);
  const profKey = (pvis) => JSON.stringify((pvis || []).map((v) => [v.sta, v.z, v.L || 0, v.R || 0]), round);
  const myAl = new Map(), alNew = [], alChanged = [], alSame = [], alFull = [], alSeen = new Set();
  for (const a of s.alignments) if (!myAl.has(a.name)) myAl.set(a.name, a);
  for (const a of r.alignments) {
    const nm = a.name.slice(0, 120), old = myAl.get(nm);
    if (!old) { alNew.push(a); continue; }
    if (alSeen.has(nm)) continue;   // the file holds two of that name: the first is compared
    alSeen.add(nm);
    // a profile is compared with the one of its name (a revision imported before, else the design profile); a new name with any
    const have = new Set([old.pvis, ...(old.moreProfiles || []).map((x) => x.pvis)].map(profKey));
    const differs = (name, pvis) => {
      const nm = name.slice(0, 120), to = (old.moreProfiles || []).find((x) => x.name === nm)?.pvis || (nm === old.profName ? old.pvis : null);
      return to ? profKey(to) !== profKey(pvis) : !have.has(profKey(pvis));
    };
    const moved = planKey(a) !== planKey(old) || a.pis.some((q, j) => q.cant !== undefined && round(0, q.cant) !== round(0, old.pis[j].cant));   // the cant the file gives too
    const prof = a.pvis.length >= 2 && (old.pvis.length < 2 || differs(a.profName || t('cv.lx.design', { name: old.name }), a.pvis));
    const extra = (a.moreProfiles || []).filter((m) => m.pvis?.length >= 2 && differs(m.name || t('cv.lx.design', { name: old.name }), m.pvis));   // the file's other profiles, new or revised
    if (moved || prof || extra.length) alChanged.push({ a, old, moved, prof, extra }); else alSame.push(nm);
  }
  const families = (s.gradingFamilies || []).filter((f) => updates.some(({ old }) => f.run?.recipe.targetId === old.id)).length;
  const kept = keep ? fresh.slice(0, Math.max(0, MAX_EXTRA - project.extraList().length)) : [];
  let taken = kept;   // what stageExtras took (the point limits can leave some out)
  const change = (st) => {
    if (updates.length) {   // in its place under a new id (a family run on the old version still says so); the old breaklines and boundary go with the old TIN
      const map = new Map(project.xtins);
      for (const { x, old } of updates) {
        const tin = cleanTin(tinOf(x)), id = project.nextId('sf');
        if (!tin) continue;
        map.delete(old.id); map.set(id, tin);
        st.surfaces = st.surfaces.map((y) => y.id === old.id ? { id, name: y.name, ...(y.from ? { from: y.from } : {}), show: y.show, nPts: tin.pts.length, nTris: tin.faces.length, ...cleanSurfaceExtras(x) } : y);
        for (const f of st.gradingFamilies || []) if (f.recipe.targetId === old.id) f.recipe = { ...f.recipe, targetId: id };
      }
      project.setExtraTins(map);
    }
    if (kept.length) {
      const items = kept.map((x) => ({ name: x.name, pts: x.pts, faces: x.faces, sourceVertical, from, desc: x.desc, breaklines: x.breaklines, boundary: x.boundary }));
      taken = project.stageExtras(st, items).taken.map((it) => kept[items.indexOf(it)]);
    }
    addAlignments(st);
  };
  const addAlignments = (st) => {
    for (const { a, old, moved, prof, extra } of alChanged) {
      const i = st.alignments.findIndex((x) => x.id === old.id), b = { ...st.alignments[i] };
      if (moved) {   // the plan in place, same id: corridors, sample lines, rail and superelevation stay on it
        b.start = a.start;
        b.pis = a.pis.map((q, j) => b.pis.length === a.pis.length && b.pis[j].cant !== undefined && q.cant === undefined ? { ...q, cant: b.pis[j].cant } : q);
        if (a.eqs?.length) b.eqs = a.eqs; else delete b.eqs;
      }
      // the file's profiles beside the one designed with; a revision of one imported before (same name) replaces it
      const more = [...(b.moreProfiles || [])], put = (name, pvis) => {
        const nm = name.slice(0, 120), j = more.findIndex((x) => x.name === nm);
        if (j >= 0) more[j] = { name: nm, pvis }; else if (more.length < MAX_MORE_PROFILES) more.push({ name: nm, pvis }); else if (!alFull.includes(b.name)) alFull.push(b.name);
      };
      if (prof && b.pvis.length < 2) { b.pvis = a.pvis; if (a.profName) b.profName = a.profName.slice(0, 120); }
      else if (prof) put(a.profName || t('cv.lx.design', { name: b.name }), a.pvis);
      for (const m of extra) put(m.name || t('cv.lx.design', { name: b.name }), m.pvis);
      if (more.length) b.moreProfiles = more;
      st.alignments[i] = b;
    }
    for (const a of alNew) {
      const id = project.nextId('a');
      st.alignments.push({ id, name: a.name.slice(0, 120), start: a.start, pis: a.pis, pvis: a.pvis, ...(a.design ? { design: a.design } : {}), ...(a.rail ? { rail: a.rail } : {}), ...(a.eqs?.length ? { eqs: a.eqs } : {}),
        ...(a.profName && a.pvis.length >= 2 ? { profName: a.profName } : {}), ...(a.moreProfiles?.length ? { moreProfiles: a.moreProfiles } : {}) });   // Slice 4
      added.push(id);
    }
    if (!s.alignments.length && !project.points.length && st.name === t('project.untitled')) st.name = file.replace(/\.[^.]+$/, '').slice(0, 120);
  };
  const surf = eg >= 0 ? r.surfaces[eg] : null;
  if (surf) project.setTin(label, { ...tinOf(surf), ...(from ? { from } : {}) }, (st) => {
    st.surface.name = surf.name.slice(0, 120); if (surf.desc) st.surface.desc = surf.desc.slice(0, 200); else delete st.surface.desc;
    if (surf.breaklines) { st.surface.breaklines = rest(surf).breaklines || []; st.surface.boundary = surf.boundary || null; }
    change(st);
  });
  else if (alNew.length || alChanged.length || kept.length || updates.length) project.change(label, change);
  // the rest is shown as reference (outside the undo snapshots: meshes can be large; kept while the project is open)
  const list = [];
  if (refs) {
    r.surfaces.forEach((x, i) => {
      if (i === eg || taken.includes(x) || (keep && !fresh.includes(x))) return;   // the 3D view draws the project's own surfaces itself
      const pos = new Float64Array(x.pts.length * 3);
      x.pts.forEach((q, j) => { pos[j * 3] = q.x; pos[j * 3 + 1] = q.y; pos[j * 3 + 2] = q.z; });
      list.push({ id: 'ifc' + x.id, name: x.name, cls: 'surface', positions: pos, indices: Uint32Array.from(x.faces.flat()), file });
    });
    for (const x of r.refs) list.push({ ...x, id: 'ifc' + x.id, file });
  }
  project.ifcRefs = [...(project.ifcRefs || []).filter((x) => x.file !== file), ...list];
  if (list.length) project.touch('change');
  return { alignments: added, eg: !!surf, kept: taken.length, left: fresh.length - taken.length, dup, refs: list.length,
    updated: updates.map(({ old }) => old.name), same, egDiff, graded, live, big, families,
    alMoved: alChanged.filter((x) => x.moved).map(({ old }) => old.name), alProfiles: alChanged.filter((x) => x.prof || x.extra.length).map(({ old }) => old.name), alSame, alFull };
}
