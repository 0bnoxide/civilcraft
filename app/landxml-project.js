/* SPDX-License-Identifier: Apache-2.0 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { t } from './i18n.js';
import { cleanLandXmlSource, writeLandXmlChunks, writeLandXmlLines } from './landxml.js';
import { footOf, LANDXML_FOOT, METRES_PER } from './units.js';
import { cleanWater } from './water.js';
import { waterNetwork } from './water-objects.js';

function landXmlProjectOptions(project, includeWater) {
  const s = project.state, eg = project.eg().surface, graded = project.graded().surface;
  const surfaces = [];
  if (eg) surfaces.push({ name: s.surface.name || t('surface.eg'), desc: s.surface.desc || t('surface.eg'), surface: eg, breaklines: project.egBreaklines(), boundary: s.surface.boundary });
  for (const x of project.otherSurfaces()) if (x.surface) surfaces.push({ name: x.name, desc: x.desc, surface: x.surface, breaklines: x.breaklines, boundary: x.boundary });
  if (graded) surfaces.push({ name: t('cv.lx.proposed'), desc: t('cv.lx.proposed.desc', { n: s.pads.length }), surface: graded });

  const networks = [];
  if (includeWater && s.water?.pipes?.length) networks.push(waterNetwork(cleanWater(s.water, s.units), s.units, { zAt: (x, y) => {
    const z = (graded || eg)?.elevationAt(x, y);
    return Number.isFinite(z) ? z : null;
  } }));
  if (s.network) networks.push({ ...s.network, structures: s.network.structures.map((x) => {
    const i = project.networkCheck().structs.get(x.id);
    return { ...x, rimShown: i?.rim ?? null, sump: i?.sump ?? null };
  }) });

  const alignments = s.alignments.filter((a) => !a.construction).map((a) => ({   // 0.13 FX.800: a construction alignment stays in, as construction lines do
    name: a.name, alignment: project.alignment(a), eg: eg ? { name: s.surface.name || t('surface.eg'), pts: project.egProfile(a) } : null,
    profile: a.pvis.length >= 2 ? { name: project.designProfileName(a), profile: project.designProfile(a) } : null, more: project.otherProfiles(a),
    cant: a.rail?.on ? { plan: project.railPlan(a), rail: a.rail, speed: project.railAsm(a).rail.speed } : null,
  }));
  const foot = footOf(s.units, s.crs, s.foot);
  return { name: s.name, units: s.units, foot, crs: s.crs, points: project.points, surfaces, alignments, networks, features: (s.features || []).filter((f) => !f.construction) };   // 0.13 FX.800: construction elements are design aids, never sent out
}

const encoder = new TextEncoder();
const basisDate = new Date(2000, 0, 1);

/** Bind the source declaration to the writer's geometry, without retaining another XML document. */
function sourceFingerprint(source, options) {
  const hash = sha256.create();
  hash.update(encoder.encode(JSON.stringify([source.coordinateSystem, source.linearUnit]) + '\n'));
  let part = '';
  const flush = () => { hash.update(encoder.encode(part)); part = ''; };
  const surfaces = options.surfaces.map((surface) => ({ ...surface, name: '', desc: '' }));
  const alignments = options.alignments.map((a) => ({ ...a, eg: a.eg && { ...a.eg, name: '' } }));
  // Keep the original header bytes so saved ground fingerprints survive the TIN elevationUnit declaration.
  writeLandXmlLines({ ...options, name: '', date: basisDate, crs: null, surfaces, alignments, forFingerprint: true }, { push(line) {
    part += line + '\n';
    if (part.length >= 65536) flush();
  } });
  flush();
  return bytesToHex(hash.digest());
}

function sameLinearUnit(source, options) {
  const written = options.units === 'm' ? 'meter' : LANDXML_FOOT[options.foot];
  return source.linearUnit && METRES_PER[source.linearUnit] === METRES_PER[written];
}

export async function landXmlGroundSource(project, coordinateSystem, linearUnit, file) {
  const at = coordinateSystem.desc?.indexOf(coordinateSystem.ground) ?? -1, note = at > 0 ? coordinateSystem.desc.slice(0, at).trim() : '';   // the file's own text before the ground declaration
  const coordinates = coordinateSystem.invalid ? null : { ...coordinateSystem, desc: coordinateSystem.ground, ...(note ? { note } : {}) };
  const source = cleanLandXmlSource({ ...project.state.landXmlSource, file, ground: { coordinateSystem: coordinates, linearUnit } });
  const ground = source.ground;
  if (!ground.coordinateSystem) return source;
  try {
    const [{ crsFromLandXmlForOpen }, { loadCatalog, crsProblem }] = await Promise.all([import('./gis-read.js'), import('./crs.js')]);
    await loadCatalog();
    const { crs } = crsFromLandXmlForOpen(ground.coordinateSystem);
    if (!crs || crsProblem(crs, project.state.units)) ground.coordinateSystem = null;
  } catch { ground.coordinateSystem = null; }
  if (ground.coordinateSystem && ground.linearUnit) {
    const options = landXmlProjectOptions(project, true);
    if (sameLinearUnit(ground, options)) ground.fingerprint = sourceFingerprint(ground, options);
  }
  return source;
}

/** Both exports use the same provenance check. The assistant omits the menu's water network. */
export function projectLandXml(project, { includeWater = false, date } = {}) {
  const options = landXmlProjectOptions(project, includeWater);
  const ground = project.state.landXmlSource?.ground;
  let sourceCoordinates = null, warning = '';
  if (ground) {
    if (ground.fingerprint && sameLinearUnit(ground, options)) {
      const complete = !includeWater && project.state.water?.pipes?.length ? landXmlProjectOptions(project, true) : options;
      if (sourceFingerprint(ground, complete) === ground.fingerprint) sourceCoordinates = ground.coordinateSystem;
    }
    if (!sourceCoordinates) warning = t('cv.lx.source.exportFrame');
    else if (options.crs) warning = t('cv.lx.source.exportLabel');
  }
  // A CRS assignment alone cannot establish the placement of ground-source geometry.
  return { xml: writeLandXmlChunks({ ...options, crs: ground ? null : options.crs, date, sourceCoordinates }), surfaces: options.surfaces.length, warning };
}
