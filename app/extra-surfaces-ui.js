/* SPDX-License-Identifier: Apache-2.0 */
/**
 * extra-surfaces-ui.js — the "Extra surfaces" block under the Surface section (civilcraft#6). The list of extra TIN surfaces a project holds:
 * per row its name, size, Show in 3D, Rename, Use as existing ground, Remove. Words come from lang/en.json (xs.*). Redrawn by the page's refresh.
 *
 *   renderExtraSurfaces(host, project, say)
 */
import { t } from './i18n.js';

export function renderExtraSurfaces(host, project, say) {
  const list = project.extraList(), doc = host.ownerDocument;
  if (!list.length) { host.replaceChildren(); host.hidden = true; return; }
  host.hidden = false;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(doc.createElement(tag), props); e.append(...kids); return e; };
  const link = (label, fn) => el('button', { type: 'button', className: 'cv-linkbtn', onclick: fn }, label);
  host.replaceChildren(
    el('h3', { className: 'cv-subh' }, t('xs.h')),
    el('p', { className: 'cv-note' }, t('xs.note'), ...(list.some((m) => m.gradingFamily) ? [' ', t('fl.family.surfaces.note')] : [])),
    ...list.map((m) => {
      const show = el('input', { type: 'checkbox', checked: m.show !== false, onchange: () => project.showExtraSurface(m.id, show.checked) });
      const row = el('div', { className: 'cv-xs-row' });
      row.setAttribute('data-xs', m.id);
      row.append(
        el('div', {}, el('strong', {}, m.name), ' ', el('span', { className: 'cv-unit' }, t('xs.row.info', { points: m.nPts.toLocaleString('en-US'), tris: m.nTris.toLocaleString('en-US') })), ...(m.desc ? [' ', el('span', { className: 'cv-note' }, m.desc)] : [])),
        el('label', { className: 'cv-check' }, show, ' ', t('xs.show')),
        el('div', { className: 'cv-links' },
          ...(m.gradingFamily ? [] : [link(t('xs.ground'), () => useAsGround(m.id))]),
          link(t('xs.rename'), () => { const v = doc.defaultView.prompt(t('xs.rename.prompt'), m.name); if (v) project.renameExtraSurface(m.id, v); }),
          link(t('xs.remove'), () => { if (project.removeExtraSurface(m.id)) say(t('xs.say.removed', { name: m.name })); })));
      return row;
    }));

  function useAsGround(id) {   // fork #29: what moved with the swap
    const r = project.useExtraAsGround(id), n = r.families;
    if (r.problem) { if (r.problem !== 'none') say(t('cv.surf.use.' + r.problem)); return; }
    say([t(r.was ? 'cv.surf.use.done' : 'cv.surf.use.done.new', { name: r.name, was: r.was }), n ? t('cv.surf.use.families', { n, count: n.toLocaleString('en-US') }) : '',
      r.lines ? t('cv.surf.use.lines', { name: r.name }) : ''].filter(Boolean).join(' '));
  }
}
