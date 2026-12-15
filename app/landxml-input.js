/* SPDX-License-Identifier: Apache-2.0 */
import { t } from './i18n.js';
import { activeId, uniqueName } from './profiles.js';
import { footOf } from './units.js';
import { cleanWater } from './water.js';
import { waterNetwork } from './water-objects.js';

/** The same project data feeds the menu's chunked export and the assistant's text export. */
export function landXmlProjectInput(project, { includeWater = false } = {}) {
  const s = project.state, ground = project.eg().surface, graded = project.graded().surface;
  const groundName = s.surface.name || t('surface.eg');
  const surfaces = [];
  if (ground) surfaces.push({ name: groundName, desc: s.surface.desc || t('surface.eg'), surface: ground, breaklines: project.egBreaklines(), boundary: s.surface.boundary });
  for (const x of project.otherSurfaces()) if (x.surface) surfaces.push({ name: x.name, desc: x.desc, surface: x.surface, breaklines: x.breaklines, boundary: x.boundary });
  if (graded) surfaces.push({ name: t('cv.lx.proposed'), desc: t('cv.lx.proposed.desc', { n: s.pads.length }), surface: graded });

  const alignments = s.alignments.filter((a) => !a.construction).map((a) => {
    const title = project.designProfileName(a);
    const name = !a.profName && a.profiles?.length ? uniqueName(a, title, t('prof.default'), activeId(a)) : title;
    const profiles = a.profiles?.length ? project.profileSet(a)
      .map((p) => ({ name: p.active ? name : p.name, active: p.active, profile: p.profile }))
      .filter((p) => p.profile.pvis.length)
      .sort((p, q) => Number(q.active) - Number(p.active)) : null;
    return {
      name: a.name,
      alignment: project.alignment(a),
      eg: ground ? { name: groundName, pts: project.egProfile(a) } : null,
      profile: a.pvis.length >= 2 ? { name, profile: project.designProfile(a) } : null,
      profiles, more: profiles ? null : project.otherProfiles(a),
      cant: a.rail?.on ? { plan: project.railPlan(a), rail: a.rail, speed: project.railAsm(a).rail.speed } : null,
    };
  });

  const networks = [];
  if (includeWater && s.water?.pipes?.length) {
    const surface = graded || ground;
    const zAt = (x, y) => { const z = surface?.elevationAt(x, y); return Number.isFinite(z) ? z : null; };
    networks.push(waterNetwork(cleanWater(s.water, s.units), s.units, { zAt }));
  }
  if (s.network) {
    const check = project.networkCheck();
    const structures = s.network.structures.map((x) => {
      const i = check.structs.get(x.id);
      return { ...x, rimShown: i?.rim ?? null, sump: i?.sump ?? null };
    });
    networks.push({ ...s.network, structures });
  }
  return {
    name: s.name, units: s.units, foot: footOf(s.units, s.crs, s.foot), points: project.points, surfaces, crs: s.crs, alignments, networks,
    features: (s.features || []).filter((f) => !f.construction),
  };
}
