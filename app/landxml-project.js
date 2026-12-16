/* SPDX-License-Identifier: Apache-2.0 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { t } from './i18n.js';
import { cleanLandXmlSource, writeLandXmlChunks, writeLandXmlLines } from './landxml.js';
import { LANDXML_FOOT, METRES_PER } from './units.js';
import { landXmlProjectInput } from './landxml-input.js';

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
    const options = landXmlProjectInput(project, { includeWater: true });
    if (sameLinearUnit(ground, options)) ground.fingerprint = sourceFingerprint(ground, options);
  }
  return source;
}

/** Both exports use the same provenance check. The assistant omits the menu's water network. */
export function projectLandXml(project, { includeWater = false, date } = {}) {
  const options = landXmlProjectInput(project, { includeWater });
  const ground = project.state.landXmlSource?.ground;
  let sourceCoordinates = null, warning = '';
  if (ground) {
    if (ground.fingerprint && sameLinearUnit(ground, options)) {
      const complete = !includeWater && project.state.water?.pipes?.length ? landXmlProjectInput(project, { includeWater: true }) : options;
      if (sourceFingerprint(ground, complete) === ground.fingerprint) sourceCoordinates = ground.coordinateSystem;
    }
    if (!sourceCoordinates) warning = t('cv.lx.source.exportFrame');
    else if (options.crs) warning = t('cv.lx.source.exportLabel');
  }
  // A CRS assignment alone cannot establish the placement of ground-source geometry.
  return { xml: writeLandXmlChunks({ ...options, crs: ground ? null : options.crs, date, sourceCoordinates }), surfaces: options.surfaces.length, warning };
}
