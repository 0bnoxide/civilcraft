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
 *   The release option surfaces and result extra are aliases for keep and kept. An explicit keep takes precedence.
 *   applyIfcImport(project, r, { eg, refs, keep, file, label, from }) → { alignments, eg, kept, left, dup, refs, updated, same, ambiguous, egDiff, graded, live, big,
 *     families, alMoved, alProfiles, alSame, alFull }   one undo step (setTin when a TIN becomes the existing ground); `eg` = the index in r.surfaces to use as the existing
 *     ground, or -1 (none); the other surfaces are kept as the project's extra surfaces (extra-surfaces.js, as a LandXML file's are:
 *     named, saved and exported, not used for design; up to MAX_EXTRA in the project) unless `keep` is false. One whose name
 *     the project already has is compared by geometry (sameTin) when there is one match on each side (else `ambiguous`, left as it is):
 *     unchanged (`same`) it is skipped; changed, the project's surface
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
import { FOOT_M, footOf } from './units.js';
import { cleanTinVerticalSource } from './landxml.js';
import { MAX_EXTRA, MAX_EXTRA_POINTS, MAX_TOTAL_POINTS, cleanTin, cleanSurfaceExtras, extraName } from './extra-surfaces.js';
import { cleanGroundSurfaceName } from './project.js';
import { hash64Parts } from './ifc-native.js';
import { buildAlignment, cleanEquations } from './alignment.js';   // 0.7.1 71.26 / B: rail transitions
import { railDefaults, cleanRail } from './rail.js';
import { activeId, addProfile, cleanProfileKeys, cleanProfileName, MAX_MIGRATED_ALTERNATES, uniqueName } from './profiles.js';
import { MAX_MORE_PROFILES } from './project.js';
import { buildProfile, distinctProfileStations } from './profile.js';
import { verticalSegments } from './ifc-civil-model.js';
import { readFrame, readAlignments, readPviRows, readPviTable, segEnd, KIND_OF, layoutToPis as layoutToPisX, layoutToPvis as layoutToPvisX } from './ifc/align-read.js';   // 2026-11: the alignment reader is shared (lib/ifc)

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
function fullProfiles(fr, list, rowAt) {   // rowAt(start) → a table row (file units) → project units
  const { g, P } = fr, byGid = new Map();
  for (const [id, sets] of P) if (sets.CadCraft_Alignment?.PVIs != null) byGid.set(g.str(g.a(id, 'GlobalId')), sets.CadCraft_Alignment.PVIs);
  for (const a of list) {
    const txt = a.from === 'layout' && a.gid ? byGid.get(a.gid) : null;
    if (txt == null || txt === '') continue;
    const tab = readPviTable(txt, rowAt(a.start));
    if (!tab.length || !distinctProfileStations(tab)) {
      // The layout may be clipped. It cannot stand in for a damaged full profile.
      a.pvis = [];
      continue;
    }
    const full = buildProfile(tab);
    if (!full.ok) continue;
    if (a.pvis.length >= 2) {
      const lay = buildProfile(a.pvis);
      if (!lay.ok) continue;
      const lo = Math.max(lay.start, full.start), hi = Math.min(lay.end, full.end);
      if (!(hi - lo > 1e-9)) continue;
      let worst = 0;
      for (let i = 0; i <= 64; i++) { const s = lo + (hi - lo) * i / 64, u = lay.elevationAt(s), v = full.elevationAt(s); worst = Math.max(worst, u === null || v === null ? Infinity : Math.abs(u - v)); }
      if (!(worst <= 0.01)) {
        // The writer approximates circles with parabolas in the 4.3 layout. Trust the exact
        // table only when replaying that approximation reproduces the received layout.
        if (!full.curves.some((c) => c.circ)) continue;
        const segments = verticalSegments(full, buildAlignment(a));
        const expected = layoutToPvis(segments?.map((s) => ({ ...s, d0: s.sta - a.start })), a.start).pvis;
        if (expected.length !== a.pvis.length || !expected.every((p, i) =>
          ['sta', 'z', 'L'].every((k) => Math.abs(p[k] - a.pvis[i][k]) < 1e-5))) continue;
      }
    }
    a.pvis = tab;
  }
}

// Within the matched alignment, a revision's source name and role can carry across file formats.
function mergeImportedProfiles(old, incoming, geometryKey, maxProfiles) {
  const profileKeys = new Map();
  const profKey = (pvis) => {
    if (!profileKeys.has(pvis)) profileKeys.set(pvis, geometryKey(pvis));
    return profileKeys.get(pvis);
  };
  const defaultName = t('prof.default'), fallback = cleanProfileName(t('cv.lx.design', { name: old.name })).trimEnd();
  const cleanName = (name) => cleanProfileName(name).trimEnd() || fallback;
  const nameKey = (name) => cleanName(name).toLowerCase();
  const sourceKey = (source) => source ? JSON.stringify([nameKey(source.name), source.primary]) : null;
  const legacyKey = (name) => name ? sourceKey({ name, primary: true }) : null;
  const sourceKeys = (p) => [sourceKey(p.ifcSource), legacyKey(p.lxSourceName)];
  const ownsSource = (p, key) => sourceKeys(p).includes(key);
  const alignment = { ...old };
  let changed = false, full = false;
  if (old.moreProfiles?.length) {
    Object.assign(alignment, cleanProfileKeys(old, (p) => p, defaultName));
    delete alignment.moreProfiles;
    changed = true;
  } else if (old.profiles) alignment.profiles = [...old.profiles];

  // Generated LandXML display names must not turn a repeated file label into an explicit edit.
  const rows = incoming.fileProfiles || [{ name: incoming.profName, pvis: incoming.pvis }, ...(incoming.profiles || incoming.moreProfiles || [])];
  const profiles = [];
  for (const [i, p] of rows.entries()) {
    if (!(p.pvis?.length >= 2)) continue;
    const source = { name: cleanName(p.name), primary: i === 0 };
    profiles.push({ source, key: sourceKey(source), pvis: p.pvis, geometry: profKey(p.pvis) });
  }
  const omitted = incoming.omittedProfileNames || [];
  const alternateLabels = [...rows.slice(1).map((p) => p.name), ...omitted.filter((name) => name !== null)];
  const fileLabels = rows[0]?.name || rows[0]?.pvis?.length >= 2 ? [rows[0].name, ...alternateLabels] : alternateLabels;
  const labelCounts = new Map();
  for (const name of fileLabels) {
    const label = nameKey(name);
    labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
  }
  // An omitted or repeated label still protects its saved grade from an inferred revision.
  const protectedLabels = new Set(alternateLabels.map(nameKey));
  const canInfer = !omitted.length && labelCounts.size === fileLabels.length;
  // An unidentified skipped row can share any of the retained labels.
  const unnamedOmission = omitted.includes(null);
  const uniqueInFile = (name) => !unnamedOmission && labelCounts.get(nameKey(name)) === 1;
  const namedAlternates = new Map(profiles.filter((p) => !p.source.primary && uniqueInFile(p.source.name)).map((p) => [nameKey(p.source.name), p]));
  const saved = alignment.profiles || [];
  const uniqueSavedName = (p) => saved.filter((q) => nameKey(q.name) === nameKey(p.name)).length === 1;
  const reserved = new Map();
  for (const p of saved) {
    const named = namedAlternates.get(nameKey(p.name));
    if (named && uniqueSavedName(p)) reserved.set(p.id, named);
  }
  const claims = new Map();
  for (const input of profiles) {
    const { source, key, pvis, geometry } = input;
    if (source.primary && alignment.pvis.length < 2) {
      alignment.pvis = pvis;
      if (incoming.profName) alignment.profName = uniqueName(alignment, source.name, defaultName, activeId(alignment));
      changed = true;
      continue;
    }
    const others = alignment.profiles || [];
    const active = { name: alignment.profName, pvis: alignment.pvis, ifcSource: alignment.profIfcSource, lxSourceName: alignment.profLxSourceName };
    const named = others.find((p) => reserved.get(p.id) === input);
    const available = others.filter((p) => !protectedLabels.has(nameKey(p.name)));
    const matches = available.filter((p) => ownsSource(p, key));
    const owner = matches[0];
    // An older save can carry two source claims. A claim for its own displayed alternate name adds no competing lineage.
    const canRevise = canInfer && !ownsSource(active, key) && matches.length <= 1 &&
      (!owner || !sourceKeys(owner).some((k) => k && k !== key && k !== sourceKey({ name: owner.name, primary: false })));
    const legacy = available.find((p) => !p.ifcSource && !p.lxSourceName && p.name === source.name && uniqueSavedName(p));
    const target = named || (canRevise ? owner || legacy : null);
    if (target) {
      const editedGeometry = profKey(target.pvis) !== geometry;
      if (!named && (editedGeometry || ownsSource(target, key))) claims.set(key, { id: target.id, primary: source.primary });
      if (editedGeometry) {
        const edited = { ...target, pvis };
        if (!named || !(target.ifcSource || target.lxSourceName)) {
          edited.ifcSource = source;
          delete edited.lxSourceName;
        }
        others[others.indexOf(target)] = edited;
        changed = true;
      }
      continue;
    }
    if (source.primary && !alignment.profName && profKey(active.pvis) === geometry) continue;
    const untouched = others.filter((p) => !reserved.has(p.id));
    if ([active, ...untouched].some((p) => (nameKey(p.name) === nameKey(source.name) || ownsSource(p, key)) && profKey(p.pvis) === geometry)) continue;
    // A migrated grade can have this geometry under a suffixed name with no source to match.
    if (nameKey(active.name) === nameKey(source.name) && untouched.some((p) => !p.ifcSource && !p.lxSourceName && profKey(p.pvis) === geometry)) continue;
    // Leave the other supplied names available for their own rows.
    const otherNames = fileLabels.filter((name) => nameKey(name) !== nameKey(source.name)).map((name) => ({ name }));
    const name = uniqueName({ ...alignment, profiles: [...others, ...otherNames] }, source.name, defaultName);
    if (!addProfile(alignment, { name, defaultName, base: pvis, maxProfiles })) {
      full = true;
      continue;
    }
    const added = alignment.profiles.at(-1);
    added.ifcSource = source;
    if (canInfer) claims.set(key, { id: added.id, primary: source.primary });
    changed = true;
  }
  // A full exchange can distinguish a source revision from its explicitly named predecessor.
  // Retire only proven stale claims as part of an actual edit, so replaying an identical file stays a no-op.
  if (changed) for (const [key, claim] of claims) {
    for (const [i, p] of (alignment.profiles || []).entries()) {
      if (p.id === claim.id || !ownsSource(p, key)) continue;
      const explicit = reserved.get(p.id);
      if (!explicit && !claim.primary) continue;
      const previous = { ...p };
      if (explicit) {
        previous.ifcSource = explicit.source;
        delete previous.lxSourceName;
      } else {
        if (sourceKey(p.ifcSource) === key) delete previous.ifcSource;
        if (legacyKey(p.lxSourceName) === key) delete previous.lxSourceName;
      }
      alignment.profiles[i] = previous;
    }
    if (sourceKey(alignment.profIfcSource) === key) delete alignment.profIfcSource;
    if (legacyKey(alignment.profLxSourceName) === key) delete alignment.profLxSourceName;
  }
  return { alignment, changed, full };
}

export function readCivilIfc(bytes, { units = null, foot = null, maxRefTriangles = 2_000_000 } = {}) {
  const f = IfcFile.open(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const fr = readFrame(f, units), { g, P, N, raw, geo, fileUnit, pu } = fr, notes = [];
  // Slice 2: which foot. A feet project's own (foot: units.js footOf); a fresh one takes the file's, international or US survey
  const fileFoot = Math.abs(fileUnit - FOOT_M.ft) < 1e-12 ? 'ft' : Math.abs(fileUnit - FOOT_M.ftUS) < 1e-12 ? 'ftUS' : null;
  const pf = pu === 'm' ? null : units ? (foot === 'ft' ? 'ft' : 'ftUS') : fileFoot || 'ftUS';
  const projectUnit = pf ? FOOT_M[pf] : 1;
  const k = fileUnit / projectUnit;   // file units → CivilCraft project units
  if (pf && fileFoot && fileFoot !== pf) notes.push(t('ifc.in.foot', { file: t('units.foot.' + fileFoot), project: t('units.foot.' + pf) }));
  // the file's local coordinates → project coordinates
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

  // ---- alignments: the shared reader (IFC 4.3 layouts, IFC 4x1 curves, CivilCraft's PI / PVI tables) in this frame (Slice 2: the
  // project's foot, the map's unit, heights scaled apart, a CivilCraft file's ground system), and CivilCraft's own fields on each
  Object.assign(fr, { k, LEN, rot, sc, toProject, zs, kz: mapToProject, gr: GR });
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
  // Slice 4: the other design profiles CivilCraft wrote in CadCraft_Alignment.MoreProfiles (whole PVI tables, in project units of the file)
  const byK = ([sta, z, L, R]) => ({ sta: sta * k, z: z * k, L: (L || 0) * k, ...(R ? { R: R * k } : {}) });   // a PVI table row (file units) → project units
  // an IFC 4.3 file's PVI tables in its layout's terms: stations along the map-scaled alignment, heights as vSegsOf reads them
  const onMap = (start) => ([sta, z, L, R]) => ({ sta: start + (sta - start / k) * LEN, z: (z * zs + (geo?.height || 0)) * mapToProject, L: (L || 0) * LEN, ...(R ? { R: R * LEN } : {}) });
  const skippedProfiles = new Set(), declaredPrimaries = new Set();
  const skipProfile = (a, name) => {
    (a.omittedProfileNames ||= []).push(cleanProfileName(name) || null);
    skippedProfiles.add(a);
  };
  const namePrimary = (a, name) => {
    if (name) a.profName = name;
    declaredPrimaries.add(a);
  };
  const morePset = (a, c, row) => {
    const table = c?.MoreProfiles;
    if (table == null || table === '') return [];
    let rows;
    try { rows = typeof table === 'string' ? JSON.parse(table) : null; } catch { rows = null; }
    if (!Array.isArray(rows)) {
      skipProfile(a);
      return [];
    }
    return rows.flatMap((x) => {
      const name = typeof x?.name === 'string' ? x.name.trim().slice(0, 120) : '';
      const pvis = readPviRows(x?.pvis, row);
      if (pvis.length && distinctProfileStations(pvis)) return [{ name: name || t('lx.def.profile'), pvis }];
      skipProfile(a, name);
      return [];
    });
  };
  const keepProfiles = (a, more, remainingNames = []) => {
    if (more.length > MAX_MIGRATED_ALTERNATES) {
      a.omittedProfileNames = [...(a.omittedProfileNames || []), ...more.slice(MAX_MIGRATED_ALTERNATES).map((p) => p.name), ...remainingNames];
      notes.push(t('in.al.full', { names: '"' + a.name + '"', max: MAX_MIGRATED_ALTERNATES }));
    }
    if (more.length) a.moreProfiles = more.slice(0, MAX_MIGRATED_ALTERNATES);
  };
  const referentAt = (r) => { const lp = g.ref(g.a(r, 'ObjectPlacement')), rp = lp !== null ? g.ref(g.a(lp, 'RelativePlacement')) : null, loc = rp !== null ? g.ref(g.a(rp, 'Location')) : null; return loc !== null ? g.num(g.a(loc, 'DistanceAlong'), null) : null; };
  const civil = (a, id) => {
    const c = P.get(id)?.CadCraft_Alignment;
    const psetName = typeof c?.ProfileName === 'string' ? c.ProfileName.trim().slice(0, 120) : '';
    const hasPviTable = c?.PVIs != null && c.PVIs !== '';
    if (a.from === 'pset') {
      if (psetName || hasPviTable) namePrimary(a, psetName);
      keepProfiles(a, morePset(a, c, byK));
      return;
    }
    if (a.from !== 'layout') return;
    const kids = N.get(id) || [], start = a.start;
    // Slice 1: station equations — a later STATION referent whose station isn't the one the stationing so far gives there
    const cand = [], eqs = [];
    for (const r of kids.filter((x) => g.t(x) === 'IFCREFERENT' && g.enm(g.a(x, 'PredefinedType')) === 'STATION')) {
      const ps = P.get(r)?.Pset_Stationing, d = referentAt(r);
      if (ps && fin(ps.Station) && fin(d) && d > 1e-9) cand.push({ internal: start + d * LEN, ahead: ps.Station * k, back: fin(ps.IncomingStation) ? ps.IncomingStation * k : undefined });
    }
    cand.sort((x, y) => x.internal - y.internal);
    for (const q of cand) {
      const last = eqs[eqs.length - 1], shown = last ? q.internal - last.internal + last.ahead : q.internal;
      if (Math.abs(q.ahead - shown) > 1e-6) eqs.push(q);
    }
    if (eqs.length) a.eqs = cleanEquations(eqs);
    // Slice 4: the design profile's name (its vertical layout's, else the one CivilCraft wrote) and the other design profiles: a
    // CivilCraft file's whole tables (its child layouts are clipped to the alignment), else the child alignments under their names
    const vert = kids.find((x) => g.t(x) === 'IFCALIGNMENTVERTICAL');
    const pn = ((vert !== undefined && g.str(g.a(vert, 'Name'))) || psetName).slice(0, 120);
    if (vert !== undefined || pn || hasPviTable) namePrimary(a, pn);
    const more = morePset(a, c, onMap(start)), remainingNames = [];
    if (!more.length && !skippedProfiles.has(a)) for (const ch of childrenOf.get(id) || []) {
      const lay = (N.get(ch) || []).find((x) => g.t(x) === 'IFCALIGNMENTVERTICAL');
      const name = (g.str(g.a(lay, 'Name')) || g.str(g.a(ch, 'Name')) || '').slice(0, 120);
      if (more.length > MAX_MIGRATED_ALTERNATES) {
        remainingNames.push(name.trim() ? name : null);
        continue;
      }
      const pv = layoutToPvis(vSegsOf(lay), start);
      if (pv.pvis.length >= 2 && distinctProfileStations(pv.pvis)) more.push({ name: name || t('lx.def.profile'), pvis: pv.pvis });
      else skipProfile(a, name);
    }
    keepProfiles(a, more, remainingNames);
  };
  const al = readAlignments(f, { t, frame: fr, hooks: { ...HOOKS, alignment: civil } });
  const children = [...childrenOf.values()].flat(), used = al.used;   // used: products read as alignments or surfaces (not repeated as reference elements)
  const childNotes = new Set(children.map((c) => t('ifc.in.al.child', { name: g.str(g.a(c, 'Name')) || '' })));
  for (const c of children) used.add(c);
  out.alignments = al.alignments; notes.push(...al.notes.filter((n) => !childNotes.has(n)));
  fullProfiles(fr, out.alignments, onMap);
  for (const a of out.alignments) {
    if (!distinctProfileStations(a.pvis)) a.pvis = [];
    if (a.pvis.length < 2 && declaredPrimaries.has(a)) {
      skipProfile(a, a.profName);
      delete a.profName;
    }
    if (skippedProfiles.has(a)) notes.push(t('in.al.profile.incomplete', { name: a.name }));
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
      const kind = ot === 'Extra surface' ? 'terrain' : /exist/i.test(ot) || /exist|eg\b|ground/i.test(name) ? 'eg' : /design|graded|proposed/i.test(ot + ' ' + name) ? 'design' : 'terrain';   // i18n-ignore: IFC object type read from the file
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

export function ifcCoordinateSystem(r) {
  const crsName = r.georef?.crs?.trim();
  const epsg = crsName?.match(/^(?:EPSG\s*:\s*|urn:(?:x-)?ogc:def:crs:EPSG:[^:]*:|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]*\/)?(\d{3,6})(?=$|[\s(])/i);
  return crsName ? { name: crsName, epsgCode: epsg ? Number(epsg[1]) : null } : null;
}

export function applyIfcImport(project, r, { eg = -1, refs = true, surfaces = true, keep = surfaces, file = 'file.ifc', label = t('ifc.in.undo'), from = 'ifc' } = {}) {
  const s = project.state, added = [];
  const sourceVertical = cleanTinVerticalSource(r.georef);
  // Record the basis on the new TINs before the change notifies volume panels. Undo restores the original objects.
  const generation = project.documentGeneration;
  const basis = r.lx ? { generation, convertedUnit: footOf(s.units, s.crs, s.foot), coordinateSystem: r.lx.cs } : {
    generation, mapped: r.georef?.eastings !== undefined && !r.georef.local, convertedUnit: r.units === 'm' ? 'm' : r.foot,
    geodeticDatum: r.georef?.geodeticDatum, projection: r.georef?.projection, zone: r.georef?.zone, coordinateSystem: ifcCoordinateSystem(r),
  };
  const remember = (tin) => (project.tinVolumeSources ||= new WeakMap()).set(tin, basis);
  const tinOf = ({ pts, faces }) => ({ pts, faces, ...(sourceVertical ? { sourceVertical } : {}) });
  // a surface's own fields besides its TIN (LandXML's carry breaklines and a boundary; IFC's only a description)
  const rest = (x) => ({ ...(x.desc ? { desc: x.desc.slice(0, 200) } : {}), ...(x.breaklines?.length ? { breaklines: x.breaklines.map((b) => ({ name: b.name.slice(0, 120), pts: b.pts })) } : {}), ...(x.boundary ? { boundary: x.boundary } : {}) });
  // the other surfaces kept as the project's own (named, saved and exported), as many as the project has room for; one whose
  // name the project already has (the same file opened again) is compared, not added twice
  const groundName = eg >= 0 ? r.surfaces[eg]?.name : s.surface.tin || project.eg().surface ? s.surface.name : null;   // the ground after the import
  const ground = groundName == null ? null : cleanGroundSurfaceName(groundName);
  const matchesGround = (surface) => ground !== null && cleanGroundSurfaceName(surface.name) === ground;
  const mine = new Map();   // saved name → its surface, or null when several have it
  for (const x of project.extraList()) if (!x.ref) mine.set(x.name, mine.has(x.name) ? null : x);   // 0.13: a surface referenced from another file is left alone
  const others = r.surfaces.filter((x, i) => i !== eg && x.faces.length), incoming = new Map();
  for (const x of keep ? others : []) if (!matchesGround(x)) { const nm = extraName(x.name); incoming.set(nm, (incoming.get(nm) || 0) + 1); }
  const fresh = [], updates = [], same = [], graded = [], live = [], ambiguous = new Set();
  let egDiff = null, dup = 0, groundSeen = false;
  for (const x of keep ? others : []) {
    if (matchesGround(x)) {
      if (groundSeen || eg >= 0) { dup++; continue; }
      groundSeen = true;
      if (sameTin(x, groundTin(project))) same.push(ground);
      else egDiff = ground;   // the existing ground never changes here: the import dialog offers the file's
      continue;
    }
    const nm = extraName(x.name), old = mine.get(nm);
    if (old === undefined) { fresh.push(x); continue; }
    if (old === null || incoming.get(nm) > 1) { ambiguous.add(nm); continue; }   // which saved TIN a file's surface replaces is not clear
    if (sameTin(x, project.xtins.get(old.id))) same.push(nm);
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
  const ifcProfiles = !r.lx && from === 'ifc';
  const maxProfiles = 1 + (ifcProfiles ? MAX_MIGRATED_ALTERNATES : MAX_MORE_PROFILES);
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
    const moved = planKey(a) !== planKey(old) || a.pis.some((q, j) => q.cant !== undefined && round(0, q.cant) !== round(0, old.pis[j].cant));   // the cant the file gives too
    const { alignment, changed, full } = mergeImportedProfiles(old, a, profKey, maxProfiles);
    if (full) alFull.push(nm);
    if (moved || changed) alChanged.push({ a, old, moved, prof: changed, alignment });
    else if (!full) alSame.push(nm);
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
        remember(tin);
        for (const v of st.volSurfaces || []) {
          if (v.base === old.id) v.base = id;
          if (v.comp === old.id) v.comp = id;
        }
        st.surfaces = st.surfaces.map((y) => y.id === old.id ? { id, name: y.name, ...(y.from ? { from: y.from } : {}), show: y.show, nPts: tin.pts.length, nTris: tin.faces.length, ...cleanSurfaceExtras(x) } : y);
        for (const f of st.gradingFamilies || []) if (f.recipe.targetId === old.id) f.recipe = { ...f.recipe, targetId: id };
      }
      project.setExtraTins(map);
    }
    if (kept.length) {
      const items = kept.map((x) => ({ name: x.name, pts: x.pts, faces: x.faces, sourceVertical, from, desc: x.desc, breaklines: x.breaklines, boundary: x.boundary }));
      const staged = project.stageExtras(st, items);
      for (const id of staged.ids) remember(project.xtins.get(id));
      taken = staged.taken.map((it) => kept[items.indexOf(it)]);
    }
    addAlignments(st);
  };
  const addAlignments = (st) => {
    for (const { a, old, moved, alignment: b } of alChanged) {
      const i = st.alignments.findIndex((x) => x.id === old.id);
      if (moved) {   // the plan in place, same id: corridors, sample lines, rail and superelevation stay on it
        b.start = a.start;
        b.pis = a.pis.map((q, j) => b.pis.length === a.pis.length && b.pis[j].cant !== undefined && q.cant === undefined ? { ...q, cant: b.pis[j].cant } : q);
        if (a.eqs?.length) b.eqs = a.eqs; else delete b.eqs;
      }
      st.alignments[i] = b;
    }
    for (const a of alNew) {
      const id = project.nextId('a');
      const b = { id, name: a.name.slice(0, 120), start: a.start, pis: a.pis, pvis: a.pvis, ...(a.design ? { design: a.design } : {}), ...(a.rail ? { rail: a.rail } : {}), ...(a.eqs?.length ? { eqs: a.eqs } : {}),
        ...(a.profName && a.pvis.length >= 2 ? { profName: ifcProfiles ? cleanProfileName(a.profName).trimEnd() : a.profName } : {}) };
      if (ifcProfiles) st.alignments.push(mergeImportedProfiles(b, { ...a, pvis: [] }, profKey, maxProfiles).alignment);
      else if (a.moreProfiles?.length) st.alignments.push({ ...b, ...cleanProfileKeys(a, (p) => p, t('prof.default')) });
      else {
        const saved = { ...a, id };
        delete saved.fileProfiles;
        delete saved.omittedProfileNames;
        st.alignments.push(saved);
      }
      added.push(id);
    }
    if (!s.alignments.length && !project.points.length && st.name === t('project.untitled')) st.name = file.replace(/\.[^.]+$/, '').slice(0, 120);
  };
  const surf = eg >= 0 ? r.surfaces[eg] : null;
  const newGround = surf && { ...tinOf(surf), ...(from ? { from } : {}) };
  if (newGround) remember(newGround);
  if (surf) project.setTin(label, newGround, (st) => {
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
  return { alignments: added, eg: !!surf, kept: taken.length, extra: taken.length, left: fresh.length - taken.length, dup, refs: list.length,
    updated: updates.map(({ old }) => old.name), same, ambiguous: [...ambiguous], egDiff, graded, live, big, families,
    alMoved: alChanged.filter((x) => x.moved).map(({ old }) => old.name), alProfiles: alChanged.filter((x) => x.prof).map(({ old }) => old.name), alSame, alFull };
}
