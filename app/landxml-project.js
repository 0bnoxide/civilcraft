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

  const alignments = s.alignments.map((a) => ({
    name: a.name, alignment: project.alignment(a), eg: eg ? { name: s.surface.name || t('surface.eg'), pts: project.egProfile(a) } : null,
    profile: a.pvis.length >= 2 ? { name: project.designProfileName(a), profile: project.designProfile(a) } : null, more: project.otherProfiles(a),
    cant: a.rail?.on ? { plan: project.railPlan(a), rail: project.railAsm(a).rail.speed } : null,
  }));
  return { name: s.name, units: s.units, foot: s.foot, crs: s.crs, points: project.points, surfaces, alignments, networks, features: s.features || [] };
}

const encoder = new TextEncoder();
const basisDate = new Date(2000, 0, 1);

/** Compare the coordinates and features the writer will actually export, without retaining another XML document. */
function geometryDigest(options) {
  const hash = sha256.create();
  let part = '';
  const flush = () => { hash.update(encoder.encode(part)); part = ''; };
  writeLandXmlLines({ ...options, name: '', date: basisDate, crs: null }, { push(line) {
    part += line + '\n';
    if (part.length >= 65536) flush();
  } });
  flush();
  return bytesToHex(hash.digest());
}

function sameLinearUnit(source, project) {
  const s = project.state;
  const written = s.units === 'm' ? 'meter' : LANDXML_FOOT[footOf(s.units, s.crs, s.foot)];
  return source.linearUnit && METRES_PER[source.linearUnit] === METRES_PER[written];
}

export function landXmlGroundSource(project, coordinateSystem, linearUnit, file) {
  const coordinates = coordinateSystem.invalid ? null : { ...coordinateSystem, desc: coordinateSystem.ground };
  const source = cleanLandXmlSource({ ...project.state.landXmlSource, file, ground: { coordinateSystem: coordinates, linearUnit } });
  if (source.ground.coordinateSystem && sameLinearUnit(source.ground, project)) {
    source.ground.geometry = geometryDigest(landXmlProjectOptions(project, true));
  }
  return source;
}

/** Both exports use the same provenance check. The assistant omits the menu's water network. */
export function projectLandXml(project, { includeWater = false, date } = {}) {
  const options = landXmlProjectOptions(project, includeWater);
  const ground = project.state.landXmlSource?.ground;
  let sourceCoordinates = null, warning = '';
  if (ground && !options.crs) {
    if (ground.geometry && sameLinearUnit(ground, project)) {
      const complete = !includeWater && project.state.water?.pipes?.length ? landXmlProjectOptions(project, true) : options;
      if (geometryDigest(complete) === ground.geometry) sourceCoordinates = ground.coordinateSystem;
    }
    if (!sourceCoordinates) warning = t('cv.lx.source.exportFrame');
  }
  return { xml: writeLandXmlChunks({ ...options, date, sourceCoordinates }), surfaces: options.surfaces.length, warning };
}
