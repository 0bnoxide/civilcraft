/* SPDX-License-Identifier: Apache-2.0 */
import { planLength, planStationTolerance, samples } from './feature-grade.js';
import { cutSection } from './terrain-section.js';
import { cleanText } from './project-rows.js';

export const MAX_GRADING_STEPS = 8;
const MAX_STATIONS = 512;
export const MAX_GRADING_TIN_POINTS = MAX_STATIONS * (MAX_GRADING_STEPS + 2);
export const MAX_GRADING_TIN_FACES = (MAX_STATIONS - 1) * (MAX_GRADING_STEPS + 1) * 2;
const XY_EPS = 1e-8;
const Z_EPS = 1e-8;
const planTolerance = ({ x, y }) => Math.max(XY_EPS, Math.max(Math.abs(x), Math.abs(y)) * 4 * Number.EPSILON);
const xyz = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
  && Math.abs(p.x) < 1e9 && Math.abs(p.y) < 1e9 && Math.abs(p.z) < 1e6;
const positive = (x) => Number.isFinite(x) && x > 0;
const familyTargetId = (id) => id === 'eg' || /^ts\d+$/.test(id);

function validRange({ from, to }, length = Infinity) {
  return (from == null || (Number.isFinite(from) && from >= 0))
    && (to == null || (Number.isFinite(to) && to <= length + planStationTolerance(length)))
    && Math.min(to ?? length, length) - (from ?? 0) > XY_EPS;
}

function validTaperLengths({ startTaper, endTaper }) {
  return [startTaper, endTaper].every((length) => length == null || length === 0 || (positive(length) && length > XY_EPS));
}

const tapersFit = ({ startTaper, endTaper }, from, to) =>
  (startTaper ?? 0) + (endTaper ?? 0) <= (to - from) + planStationTolerance(to);

export function cleanGradingRecipe(input) {
  if (!input || typeof input.name !== 'string') return null;
  const { targetId, side, steps, cut, fill, from, to, startTaper, endTaper } = input;
  const name = cleanText(input.name, 120).trim();
  if (!name || typeof targetId !== 'string' || !familyTargetId(targetId) || (side !== 1 && side !== -1)
    || !positive(cut) || !positive(fill) || !Array.isArray(steps) || !steps.length || steps.length > MAX_GRADING_STEPS
    || !validRange(input) || !validTaperLengths(input)) return null;
  for (const step of steps) {
    if (!step || !positive(step.width) || step.width <= XY_EPS
      || (step.mode !== 'slope' && step.mode !== 'delta') || !Number.isFinite(step.value)) return null;
  }
  return { name, targetId, side, steps: steps.map(({ width, mode, value }) => ({ width, mode, value })), cut, fill,
    ...(from == null ? {} : { from }), ...(to == null ? {} : { to }),
    ...(startTaper ? { startTaper } : {}), ...(endTaper ? { endTaper } : {}) };
}

export function gradingParentProblem(parent, input) {
  if (!Array.isArray(parent?.pts) || parent.closed || parent.pts.length < 2 || parent.pts.some((p) => !xyz(p) || p.b)) return 'parent';
  const hasRange = input?.from != null || input?.to != null;
  if (!hasRange && parent.pts.length > MAX_STATIONS) return 'stations';
  if (parent.pts.some((p, i, pts) => i && Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) <= XY_EPS)) return 'fold';
  if (!validTaperLengths(input ?? {})) return 'taper';
  const tapered = input?.startTaper > 0 || input?.endTaper > 0;
  if (hasRange || tapered) {
    const length = planLength(parent, { precise: true });
    if (hasRange && !validRange(input, length)) return 'range';
    if (tapered && !tapersFit(input, input.from ?? 0, Math.min(input.to ?? length, length))) return 'taper';
  }
  return null;
}

const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const sameXY = (a, b) => a.x === b.x && a.y === b.y;
const lerp = (a, b, t) => a + (b - a) * t;
const sameElevation = (a, b, tolerance = Z_EPS) => Number.isFinite(a) && Math.abs(a - b) <= tolerance;

const interpolateStation = (a, b, u) => ({ d: lerp(a.d, b.d, u), x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u),
  z: lerp(a.z, b.z, u), dx: lerp(a.dx, b.dx, u), dy: lerp(a.dy, b.dy, u) });

function insertShoulder(vertices, d) {
  const index = vertices.findIndex((v) => v.d >= d);
  const b = vertices[index], tol = planStationTolerance(d);
  if (index === 0 || b.d - d <= tol) return b.d;
  const a = vertices[index - 1];
  if (d - a.d <= tol) return a.d;
  vertices.splice(index, 0, { ...interpolateStation(a, b, (d - a.d) / (b.d - a.d)), d });
  return d;
}

export function buildGradingFamily(parent, recipe, ground) {
  const result = { problem: gradingParentProblem(parent, recipe), offsets: [], ties: [], tin: null };
  if (result.problem) return result;
  const { from, to, startTaper, endTaper } = recipe;
  const hasRange = from != null || to != null, tapered = !!(startTaper || endTaper);
  const vertices = samples(parent, { from, to, precise: hasRange || tapered }).map(({ d, x, y, z, nx, ny, m, sharp }) =>
    ({ d, x, y, z, dx: recipe.side * nx * m, dy: recipe.side * ny * m, sharp }));
  if (vertices.length < 2) return { ...result, problem: hasRange ? 'range' : 'fold' };
  if ((!hasRange && vertices.length !== parent.pts.length) || vertices.some((v) => v.sharp)) return { ...result, problem: 'fold' };

  const start = vertices[0].d, end = vertices.at(-1).d;
  let fullStart = start, fullEnd = end;
  if (tapered) {
    if (!tapersFit(recipe, start, end)) return { ...result, problem: 'taper' };
    // Retain the full-width sections exactly, even between the ordinary stations.
    if (startTaper) fullStart = insertShoulder(vertices, Math.min(end, start + startTaper));
    if (endTaper) fullEnd = insertShoulder(vertices, Math.max(fullStart, end - endTaper));
    if ((startTaper && fullStart === start) || (endTaper && fullEnd === end)) return { ...result, problem: 'taper' };
  }
  const stations = [vertices[0]];
  // shortcut: fixed spacing at 1/40 of the modeled span. Add spacing controls when families need denser ties.
  const spacing = (end - start) / 40;
  for (let i = 1; i < vertices.length; i++) {
    const a = vertices[i - 1], b = vertices[i];
    const count = Math.max(1, Math.ceil((b.d - a.d) / spacing - 1e-9));
    if (stations.length + count > MAX_STATIONS) return { ...result, problem: 'stations' };
    // Interpolate between mitres so the inner offsets follow the segment without doubling back at each sample.
    for (let j = 1; j < count; j++) stations.push(interpolateStation(a, b, j / count));
    stations.push(b);
  }
  const parentLine = stations.map(({ x, y, z }) => ({ x, y, z }));
  const scales = tapered ? stations.map(({ d }) => Math.min(1,
    startTaper ? (d - start) / (fullStart - start) : 1, endTaper ? (end - d) / (end - fullEnd) : 1)) : [];
  let width = 0, rise = 0;
  for (const step of recipe.steps) {
    width += step.width;
    rise += step.mode === 'delta' ? step.value : step.width * (step.value / 100);
    const offset = stations.map((s, i) => {
      const scale = scales[i] ?? 1;
      return scale === 0 ? parentLine[i] : { x: s.x + s.dx * width * scale, y: s.y + s.dy * width * scale, z: s.z + rise * scale };
    });
    if (!offset.every(xyz)) return { ...result, problem: 'numbers' };
    result.offsets.push(offset);
  }
  if (!ground) return { ...result, problem: 'surface' };

  const outer = result.offsets.at(-1);
  result.ties = stations.map((s, i) => {
    const origin = outer[i];
    if (scales[i] !== 0) return tieAt(ground, origin, s, recipe);
    const onGround = sameElevation(ground.elevationAt(origin.x, origin.y, planTolerance(origin)), origin.z);
    return { station: s.d, origin, point: onGround ? origin : null, kind: onGround ? 'flat' : 'taper-ground' };
  });
  if (result.ties.some((tie) => tie.kind === 'taper-ground')) return { ...result, problem: 'taper-ground' };
  if (result.ties.some((tie) => !tie.point)) return { ...result, problem: 'ties' };
  const daylight = result.ties.map((tie) => tie.point);
  const mesh = stripTin([parentLine, ...result.offsets, daylight], recipe.side);
  if (!mesh) return { ...result, problem: 'fold' };
  if (!mesh.faces.every((face) => coveredByGround(ground, face.map((i) => mesh.pts[i])))) return { ...result, problem: 'coverage' };
  result.tin = mesh;
  return result;
}

function tieAt(ground, origin, station, { cut, fill }) {
  const { x, y, z } = origin, { d, dx, dy } = station;
  const miss = { station: d, origin, point: null, kind: 'coverage' };
  const tol = planTolerance(origin);
  const zg = ground.elevationAt(x, y, tol);
  if (!Number.isFinite(zg)) return miss;
  if (Math.abs(zg - z) <= Z_EPS) return { station: d, origin, point: origin, kind: 'flat' };

  const kind = zg > z ? 'cut' : 'fill';
  const norm = Math.hypot(dx, dy), ux = dx / norm, uy = dy / norm;
  const grade = (kind === 'cut' ? 1 / cut : -1 / fill) / norm;
  if (!Number.isFinite(grade) || grade === 0) return { ...miss, kind: 'slope' };
  const bounds = ground.bounds;
  const exit = (p, u, lo, hi) => u > 0 ? (hi - p) / u : u < 0 ? (lo - p) / u : Infinity;
  const far = Math.min(exit(x, ux, bounds.minX, bounds.maxX), exit(y, uy, bounds.minY, bounds.maxY));
  if (!(far > XY_EPS)) return miss;

  const end = { x: x + far * ux, y: y + far * uy };
  // Keep local crossings distinct even when the bounding box puts this ray's far end well beyond the tie.
  const run = cutSection(ground, [origin, end], { mergeTolerance: tol }).runs[0];
  if (!run || run[0].d !== 0) return miss;
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1], b = run[i];
    // Two interior readings verify the affine interval. Edge heights alone can hide NoData or mix overlapping sheets.
    const precision = Math.max(tol, planTolerance({ x: a.x - ground.ox, y: a.y - ground.oy }));
    const verticalTolerance = Z_EPS + precision * Math.abs((b.z - a.z) / (b.d - a.d));
    const gradeAgrees = (u) => sameElevation(ground.elevationAt(lerp(a.x, b.x, u), lerp(a.y, b.y, u), tol), lerp(a.z, b.z, u), verticalTolerance);
    if (!gradeAgrees(0.25) || !gradeAgrees(0.75)) return miss;
    const f0 = z + grade * a.d - a.z, f1 = z + grade * b.d - b.z;
    if (!Number.isFinite(f0) || !Number.isFinite(f1)) return { ...miss, kind: 'slope' };
    if (Math.abs(f1) <= Z_EPS || Math.sign(f0) !== Math.sign(f1)) {
      const u = Math.abs(f1) <= Z_EPS ? 1 : f0 / (f0 - f1);
      const point = { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), z: lerp(a.z, b.z, u) };
      if (!xyz(point) || Math.hypot(point.x - x, point.y - y) <= Math.max(tol, planTolerance(point))) return { ...miss, kind: 'slope' };
      const height = ground.elevationAt(point.x, point.y, tol);
      if (!sameElevation(height, point.z, verticalTolerance)) return miss;
      point.z = height;
      return { station: d, origin, point, kind };
    }
  }
  return miss;
}

function stripTin(lines, side) {
  const pts = [], faces = [];
  const grid = [];
  for (const [band, line] of lines.entries()) grid.push(line.map((p, i) => {
    if (p === lines[band - 1]?.[i]) return grid[band - 1][i];
    pts.push(p);
    return pts.length - 1;
  }));
  const addFace = (a, b, c) => {
    if (a === b || a === c || b === c) return true;   // a taper tip or an exact zero-width tie
    if (cross(pts[a], pts[b], pts[c]) * side >= 0) return false;
    faces.push(side === 1 ? [a, c, b] : [a, b, c]);
    return true;
  };
  for (let band = 1; band < grid.length; band++) {
    const inner = grid[band - 1], outer = grid[band];
    for (let i = 1; i < outer.length; i++) {
      if (!addFace(inner[i - 1], inner[i], outer[i]) || !addFace(inner[i - 1], outer[i], outer[i - 1])) return null;
    }
  }
  // Consistent face winding plus a simple boundary prevents both local folds and overlaps across non-adjacent strips.
  const inner = lines[0], outer = lines.at(-1);
  const first = inner[0] === outer[0] ? 1 : 0, last = inner.at(-1) === outer.at(-1) ? -1 : outer.length;
  const boundary = [...inner, ...outer.slice(first, last).reverse()];
  return simpleRing(boundary) ? { pts, faces } : null;
}

function simpleRing(ring) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (sameXY(a, b)) return false;
    const next = ring[(i + 2) % ring.length];
    if (cross(a, b, next) === 0 && (a.x - b.x) * (next.x - b.x) + (a.y - b.y) * (next.y - b.y) > 0) return false;
    for (let j = i + 2; j < ring.length; j++) {
      if (!i && j === ring.length - 1) continue;
      const c = ring[j], d = ring[(j + 1) % ring.length];
      if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
        || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue;
      if (Math.sign(cross(a, b, c)) * Math.sign(cross(a, b, d)) <= 0
        && Math.sign(cross(c, d, a)) * Math.sign(cross(c, d, b)) <= 0) return false;
    }
  }
  return true;
}

function coveredByGround(ground, face) {
  const tol = Math.max(...face.map(planTolerance));
  const center = { x: (face[0].x + face[1].x + face[2].x) / 3, y: (face[0].y + face[1].y + face[2].y) / 3 };
  if (![...face, center].every((p) => Number.isFinite(ground.elevationAt(p.x, p.y, tol)))) return false;

  const { X, Y, Z, tris, ox, oy } = ground, { b, cw, ch, nx, ny, start, items } = ground.grid();
  const local = face.map((p) => ({ x: p.x - ox, y: p.y - oy }));
  const ix = (x) => Math.min(nx - 1, Math.max(0, Math.floor((x - b.minX) / cw)));
  const iy = (y) => Math.min(ny - 1, Math.max(0, Math.floor((y - b.minY) / ch)));
  const xs = local.map((p) => p.x), ys = local.map((p) => p.y);
  const i0 = ix(Math.min(...xs)), i1 = ix(Math.max(...xs)), j0 = iy(Math.min(...ys)), j1 = iy(Math.max(...ys));
  const edges = new Map(), seen = new Set();
  const margin = local.map((p, i) => {
    const q = local[(i + 1) % 3];
    return tol * Math.hypot(q.x - p.x, q.y - p.y);
  });
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const cell = j * nx + i;
    for (let k = start[cell]; k < start[cell + 1]; k++) {
      const t = items[k];
      if (seen.has(t)) continue;
      seen.add(t);
      const tri = [tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]].map((v) => ({ x: X[v], y: Y[v], z: Z[v] }));
      for (let e = 0; e < 3; e++) {
        const p = tri[e], q = tri[(e + 1) % 3];
        const range = edgeInsideFace(p, q, local, margin);
        if (!range) continue;
        const forward = p.x < q.x || (p.x === q.x && p.y < q.y);
        const a = forward ? p : q, b = forward ? q : p;
        const key = [a.x, a.y, a.z, b.x, b.y, b.z].join(',');
        const direction = forward ? 1 : 2, existing = edges.get(key);
        if (existing) existing.directions |= direction;
        else edges.set(key, { p, q, range, directions: direction });
      }
    }
  }
  // A NoData boundary has an edge without a neighbor on its other side, even beside repeated triangles.
  const unmatched = [...edges.values()].filter((edge) => edge.directions !== 3);
  return unmatched.every((edge) => hasOppositeCoverage(edge, unmatched, tol));
}

function edgeInsideFace(p, q, face, margin) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 3; i++) {
    const a = face[i], b = face[(i + 1) % 3];
    const dp = cross(a, b, p) - margin[i], dq = cross(a, b, q) - margin[i];
    if (dp <= 0 && dq <= 0) return null;
    if (dp <= 0) lo = Math.max(lo, dp / (dp - dq));
    if (dq <= 0) hi = Math.min(hi, dp / (dp - dq));
  }
  return lo < hi ? [lo, hi] : null;
}

function hasOppositeCoverage({ p, q, range }, edges, tol) {
  const length = Math.hypot(q.x - p.x, q.y - p.y);
  const ux = (q.x - p.x) / length, uy = (q.y - p.y) / length;
  const along = (v) => (v.x - p.x) * ux + (v.y - p.y) * uy;
  const onLine = (v) => Math.abs((v.y - p.y) * ux - (v.x - p.x) * uy) <= tol;
  const start = range[0] * length, end = range[1] * length;
  const shared = [];
  for (const { p: a, q: b } of edges) {
    const hi = along(a), lo = along(b);
    if (lo >= hi || hi <= start || lo >= end || !onLine(a) || !onLine(b)) continue;
    if (sameElevation(a.z, lerp(p.z, q.z, hi / length)) && sameElevation(b.z, lerp(p.z, q.z, lo / length))) shared.push([lo, hi]);
  }
  // Continuous meshes may split one side of a shared edge at intermediate vertices.
  shared.sort((a, b) => a[0] - b[0]);
  let covered = start;
  for (const [lo, hi] of shared) {
    if (lo > covered + tol) return false;
    covered = Math.max(covered, hi);
    if (covered >= end - tol) return true;
  }
  return false;
}
