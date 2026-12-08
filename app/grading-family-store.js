/* SPDX-License-Identifier: Apache-2.0 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { t } from './i18n.js';
import { FEATURE_DEFAULTS } from './featureline.js';
import { compareTinVolumes } from './grading.js';
import { surfaceFromFaces } from './tin.js';
import { buildGradingFamily, cleanGradingRecipe, gradingParentProblem, MAX_GRADING_STEPS } from './grading-family.js';

const featureId = (id) => typeof id === 'string' && /^f\d{1,16}$/.test(id);
// A parent can carry an older feature ID accepted by the native reader. Generated lines use f-prefixed IDs.
const parentId = (id) => typeof id === 'string' && /^[a-z]+\d+$/.test(id);
const tinId = (id) => typeof id === 'string' && /^ts\d{1,16}$/.test(id);
const cleanClaim = (x, accepts) => x && accepts(x.id) && typeof x.digest === 'string' && /^[0-9a-f]{64}$/.test(x.digest)
  ? { id: x.id, digest: x.digest } : null;
const lineClaims = (run) => run ? [...run.offsets, ...(run.daylight ? [run.daylight] : [])] : [];

export function cleanGradingFamilies(input, limit) {
  const families = [], seen = new Set();
  for (const x of (Array.isArray(input) ? input.slice(0, limit) : [])) {
    if (!x || x.v !== 1 || !parentId(x.id) || seen.has(x.id)) continue;
    const recipe = cleanGradingRecipe(x.recipe);
    if (!recipe) continue;
    let run = null;
    if (x.run != null) {
      const applied = cleanGradingRecipe(x.run.recipe), surface = cleanClaim(x.run.surface, tinId);
      const offsets = Array.isArray(x.run.offsets) && x.run.offsets.length <= MAX_GRADING_STEPS
        ? Array.from(x.run.offsets, (line) => cleanClaim(line, featureId)) : [];
      const daylight = cleanClaim(x.run.daylight, featureId);
      if (!applied || !surface || offsets.length !== applied.steps.length || offsets.some((line) => !line)
        || (x.run.daylight != null && !daylight)) continue;
      run = { recipe: applied, surface, offsets, daylight };
    }
    families.push({ v: 1, id: x.id, recipe, run });
    seen.add(x.id);
  }
  return families;
}

export function isGradingOutput(state, id) {
  return (state.gradingFamilies || []).some(({ run }) => lineClaims(run).some((line) => line.id === id));
}

export function replaceGradingFamily(state, family) {
  const families = state.gradingFamilies || [];
  const index = families.findIndex((f) => f.id === family.id);
  if (index === -1) state.gradingFamilies = [...families, family];
  else state.gradingFamilies = families.map((f, i) => i === index ? family : f);
}

const textEncoder = new TextEncoder();
function outputDigest({ id, ...output }) {
  // Native reopen cleans object keys into its own order. The signature follows fields, not insertion order.
  const text = JSON.stringify(output, (key, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
  return bytesToHex(sha256(textEncoder.encode(text)));
}

const claim = (x) => ({ id: x.id, digest: outputDigest(x) });
const nameKey = (name) => name.trim().normalize('NFC').toLowerCase();
const proposalPreviews = new WeakMap();
const failedPreview = (problem) => ({ problem, offsets: [], ties: [], tin: null });

export function previewGradingFamily(project, id, input, maxSurfaces, maxFeatures) {
  if (project.studioLiveBound) return failedPreview('live');
  const state = project.state;
  const recipe = cleanGradingRecipe(input);
  const parents = state.features.filter((f) => f.id === id);
  const parent = parents.length === 1 && !isGradingOutput(state, id) ? parents[0] : null;
  const parentProblem = gradingParentProblem(parent, input);
  const token = { project, id, recipe, version: project.version, generation: project.documentGeneration };
  let preview;
  if (!recipe || parentProblem) preview = failedPreview(parentProblem || 'numbers');
  else {
    const ground = recipe.targetId === 'eg' ? project.eg()
      : !state.moreSurfaces?.find((x) => x.id === recipe.targetId)?.gradingFamily
        ? project.otherSurfaces(recipe.targetId)[0] : null;
    preview = buildGradingFamily(parent, recipe, ground?.rebuilding ? null : ground?.surface);
    if (!preview.problem) {
      const old = project.gradingFamily(id)?.run;
      const daylight = preview.ties.some((tie) => tie.kind !== 'flat');
      token.plan = checkOutputs(state, id, recipe, old, daylight, maxSurfaces, maxFeatures);
      if (token.plan.problem) preview.problem = token.plan.problem;
      else if (recipe.startTaper || recipe.endTaper) {
        token.takeoffProblem = 'measuring';
        preview.takeoff = (active = () => true) => measureTaper(preview, ground.surface, token, active);
      }
    }
  }
  proposalPreviews.set(preview, token);
  return freezePreview(preview);
}

const currentPreview = ({ project, version, generation }) =>
  version === project.version && generation === project.documentGeneration;

async function measureTaper(preview, ground, token, active) {
  const current = () => active() && currentPreview(token) && !token.project.studioLiveBound;
  const pause = async () => { await new Promise((resume) => setTimeout(resume, 0)); return current(); };
  if (!await pause()) return { problem: 'stale' };

  let proposed, result;
  try {
    proposed = surfaceFromFaces(preview.tin).surface;
    if (proposed?.nT === preview.tin.faces.length) result = await compareTinVolumes(ground, proposed, pause);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  if (!current()) return { problem: 'stale' };
  // Ground outside the proposed strip is expected. Coverage inside it must be complete.
  const complete = result?.status === 'ok' && result.coveredArea >= proposed.stats().area2d * (1 - 1e-9);
  token.takeoffProblem = complete ? null : 'taper-volume';
  return complete ? { ...result, problem: null } : { problem: token.takeoffProblem };
}

function freezePreview(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezePreview);
    Object.freeze(value);
  }
  return value;
}

function checkOutputs(state, parentId, recipe, run, daylight, maxSurfaces, maxFeatures) {
  const surfaces = state.moreSurfaces || [], lines = state.features;
  const claims = lineClaims(run);
  const ids = new Set(claims.map((line) => line.id));
  if (ids.has(parentId) || ids.size !== claims.length) return { problem: 'owned' };
  const otherRuns = (state.gradingFamilies || []).filter((f) => f.id !== parentId).map((f) => f.run).filter(Boolean);
  const existingLines = lines.filter((f) => ids.has(f.id));
  if (new Set(existingLines.map((f) => f.id)).size !== existingLines.length
    || otherRuns.some((r) => r.surface.id === run?.surface.id || lineClaims(r).some((line) => ids.has(line.id)))) return { problem: 'owned' };
  for (const line of existingLines) {
    if (outputDigest(line) !== claims.find((x) => x.id === line.id).digest) return { problem: 'owned' };
  }
  const surface = surfaces.find((x) => x.id === run?.surface.id);
  if (surface && (!surface.gradingFamily || outputDigest(surface) !== run.surface.digest
    || surfaces.filter((x) => x.id === surface.id).length !== 1)) return { problem: 'owned' };
  const name = nameKey(recipe.name);
  if (nameKey(state.surface.name) === name || surfaces.some((x) => x !== surface && nameKey(x.name) === name)) return { problem: 'name' };
  const families = state.gradingFamilies || [];
  if ((families.length >= maxFeatures && !families.some((f) => f.id === parentId))
    || surfaces.length + (surface ? 0 : 1) > maxSurfaces
    || lines.length - existingLines.length + recipe.steps.length + (daylight ? 1 : 0) > maxFeatures) return { problem: 'limit' };
  return { problem: null, run, ids, surface, daylight };
}

export function applyGradingFamily(project, preview) {
  if (project.studioLiveBound) return { problem: 'live' };
  const token = proposalPreviews.get(preview);
  if (!token || token.project !== project || !currentPreview(token)) return { problem: 'stale' };
  if (preview.problem || token.takeoffProblem) return { problem: preview.problem || token.takeoffProblem };
  const { id, recipe, plan } = token;
  const { run, ids, surface, daylight } = plan;
  const changed = project.change(t('fl.family.apply.undo'), (state) => {
    const taken = new Set([...state.features, ...(state.moreSurfaces || [])].map((x) => x.id));
    for (const family of state.gradingFamilies || []) {
      if (!family.run) continue;
      taken.add(family.run.surface.id);
      for (const line of lineClaims(family.run)) taken.add(line.id);
    }
    const fresh = (prefix) => {
      let next = project.nextId(prefix);
      while (taken.has(next)) next = project.nextId(prefix);
      taken.add(next);
      return next;
    };
    const { cut, fill } = FEATURE_DEFAULTS(state.units);
    const feature = (previous, name, pts) => ({
      id: previous?.id || fresh('f'), name, pts: structuredClone(pts), closed: false, use: 'off', daylight: false, cut, fill,
    });
    const previousName = (ref) => recipe.name === run?.recipe.name && state.features.find((line) => line.id === ref?.id)?.name;
    const offsets = preview.offsets.map((pts, i) => {
      const ref = run?.offsets[i];
      return feature(ref, previousName(ref) || t('fl.family.offset.name', { name: recipe.name.slice(0, 90), n: i + 1 }), pts);
    });
    const last = daylight ? feature(run?.daylight, previousName(run?.daylight)
      || t('fl.family.daylight.name', { name: recipe.name.slice(0, 90) }), preview.ties.map((tie) => tie.point)) : null;
    const proposal = { id: run?.surface.id || fresh('ts'), name: recipe.name, gradingFamily: true, tin: structuredClone(preview.tin) };
    const replacements = new Map([...offsets, ...(last ? [last] : [])].map((line) => [line.id, line]));
    state.features = state.features.flatMap((line) => {
      if (!ids.has(line.id)) return [line];
      const updated = replacements.get(line.id);
      replacements.delete(line.id);
      return updated ? [updated] : [];
    });
    state.features.push(...replacements.values());
    state.moreSurfaces = surface ? state.moreSurfaces.map((x) => x === surface ? proposal : x) : [...(state.moreSurfaces || []), proposal];
    replaceGradingFamily(state, { v: 1, id, recipe, run: { recipe, surface: claim(proposal), offsets: offsets.map(claim), daylight: last ? claim(last) : null } });
  });
  return { problem: null, changed };
}
