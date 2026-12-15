/* SPDX-License-Identifier: Apache-2.0 */
import { t } from './i18n.js';
import { FOOT_M, METRES_PER, footOf, footMismatch, footWarning } from './units.js';
import { catalogLoaded, loadCatalog, crsProblem, crsFromLandXml, sameGridCrs } from './crs.js';

/** Use the project basis and declarations available for the two selected TINs. */
export function tinComparisonProblem(project, tins) {
  const s = project.state, unit = footOf(s.units, s.crs, s.foot);
  const problem = (crs) => {
    const mismatch = footMismatch({ ...s, crs });
    return crsProblem(crs, s.units) || (mismatch ? footWarning(mismatch) : null);
  };
  const issue = problem(s.crs);
  if (issue) return issue;
  const basisName = (value) => value?.trim().toLowerCase().replace(/\s+/g, ' ') || '';
  const [baseDatum, comparisonDatum] = tins.map((tin) => {
    const source = tin?.sourceVertical;
    return basisName(source?.verticalDatum || source?.verticalCoordinateSystemName).replace(/\s+height(?:\s.*)?$/, '');
  });
  if (baseDatum && comparisonDatum && baseDatum !== comparisonDatum) return t('cv.tin.verticaldatum');

  const bases = tins.map((tin) => project.tinVolumeSources?.get(tin));
  const sources = new Set(bases.filter((source) => source?.generation === project.documentGeneration));
  const sameSource = bases[0] === bases[1];
  let reference = s.crs, unresolved = '';
  let horizontalDatum = '', horizontalProjection = '', zone = '';
  for (const source of sources) {
    const geodetic = basisName(source.geodeticDatum), projection = basisName(source.projection), mapZone = basisName(source.zone);
    if (projection && horizontalProjection && projection !== horizontalProjection) return t('cv.tin.mixedcrs');
    if (mapZone && zone && mapZone !== zone) return t('cv.tin.mixedcrs');
    horizontalProjection ||= projection;
    zone ||= mapZone;
    if (horizontalDatum && geodetic && horizontalDatum !== geodetic) return t('cv.tin.geodeticdatum');
    horizontalDatum ||= geodetic;
    if (source.linearUnit && METRES_PER[source.linearUnit] !== (unit === 'm' ? 1 : FOOT_M[unit])) {
      return t('cv.tin.sourceunit', { unit: source.linearUnit });
    }
    if (source.convertedUnit && source.convertedUnit !== unit) return t('cv.tin.convertedunit');
    const local = s.crs?.local;
    if (source.mapped && local && (local.scale !== 1 || local.rotation !== 0 || local.from.some((n, i) => n !== local.to[i]))) {
      return t('cv.tin.localcrs');
    }
    const cs = source.coordinateSystem;
    if (!cs) continue;
    try {
      if (!catalogLoaded()) return t('cv.tin.sourcecrs');
      const { crs, why } = crsFromLandXml(cs);
      if (!crs) {
        if (cs.epsgCode || cs.ogcWktCode) return why;
        const label = basisName(cs.name);
        if ((unresolved && unresolved !== label) || (reference && !sameSource && basisName(reference.name) !== label)) {
          return t('cv.tin.sourcecrs');
        }
        unresolved ||= label;
        continue;
      }
      if (unresolved && basisName(crs.name) !== unresolved) return t('cv.tin.sourcecrs');
      const mismatch = source.convertedUnit ? crsProblem(crs, crs.unit === 'm' ? 'm' : 'ft') : problem(crs);
      if (mismatch) return mismatch;
      if (reference && !sameGridCrs(reference, crs)) {
        return t('cv.tin.mixedcrs');
      }
      reference ||= crs;
    } catch {
      return t('cv.tin.sourcecrs');
    }
  }
  return null;
}

// The panel and saved rows calculate synchronously. Recheck the current selections once the catalog arrives.
const pending = new WeakSet();
export function refreshTinCatalog(project) {
  if (!project.tinVolumeSources || catalogLoaded() || pending.has(project)) return;
  const generation = project.documentGeneration;
  pending.add(project);
  loadCatalog().then(() => {
    if (generation === project.documentGeneration) project.emit('rebuild');
  }, () => { /* leave the source error visible */ }).finally(() => pending.delete(project));
}
