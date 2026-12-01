/* SPDX-License-Identifier: Apache-2.0 */

export const PREFLIGHT_LIMITS = Object.freeze({ slopeDegrees: 60, minPlanArea: 0.01 });

export function compareSurfaceEpsg(sourceText, project) {
  const text = sourceText.trim();
  const source = Number(/^(?:EPSG:\s*)?(\d{1,6})$/i.exec(text)?.[1]);
  if (!text) return { status: 'unknown-source' };
  if (!source) return { status: 'invalid-source' };
  if (!Number.isSafeInteger(project) || project < 1) return { status: 'unknown-project', source };
  return { status: source === project ? 'match' : 'mismatch', source, project };
}

const findingGroup = () => ({ count: 0, examples: [] });
function flag(group, index, value, x, y) {
  if (++group.count <= 8) group.examples.push({ index: index + 1, value, x, y });
}

/** Check the existing mesh in project coordinates. Only vertices referenced by a triangle are used. */
export function surfaceAudit(surface, { minElevation = null, maxElevation = null } = {}) {
  const { X, Y, Z, tris, nT, ox, oy } = surface;
  const elevation = findingGroup(), steep = findingGroup(), tiny = findingGroup();
  let unchecked = 0;
  if (minElevation !== null || maxElevation !== null) {
    const used = surface.usedVertices();
    for (let i = 0; i < used.length; i++) {
      if (!used[i]) continue;
      const z = Z[i], x = X[i] + ox, y = Y[i] + oy;
      if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(y)) unchecked++;
      else if (z < (minElevation ?? -Infinity) || z > (maxElevation ?? Infinity)) flag(elevation, i, z, x, y);
    }
  }
  const maxSlope = Math.tan(PREFLIGHT_LIMITS.slopeDegrees * Math.PI / 180) + 1e-12; // allow roundoff at the limit
  for (let i = 0; i < nT; i++) {
    const a = tris[3 * i], b = tris[3 * i + 1], c = tris[3 * i + 2];
    const area = Math.abs((X[b] - X[a]) * (Y[c] - Y[a]) - (Y[b] - Y[a]) * (X[c] - X[a])) / 2;
    const slope = surface.slopeOf(i).slope;
    if (!Number.isFinite(area) || !Number.isFinite(slope)) { unchecked++; continue; }
    const tooSteep = slope > maxSlope, tooSmall = area < PREFLIGHT_LIMITS.minPlanArea;
    if (tooSteep || tooSmall) {
      const x = (X[a] + X[b] + X[c]) / 3 + ox, y = (Y[a] + Y[b] + Y[c]) / 3 + oy;
      if (!Number.isFinite(x) || !Number.isFinite(y)) { unchecked++; continue; }
      if (tooSteep) flag(steep, i, Math.atan(slope) * 180 / Math.PI, x, y);
      if (tooSmall) flag(tiny, i, area, x, y);
    }
  }
  return { elevation, steep, tiny, unchecked };
}
