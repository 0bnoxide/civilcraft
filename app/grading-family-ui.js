/* SPDX-License-Identifier: Apache-2.0 */
import { t } from './i18n.js';
import { MAX_GRADING_STEPS } from './grading-family.js';
import { FEATURE_DEFAULTS } from './featureline.js';
import { fixed, footOf, formatStation, unitOf, volumeText } from './units.js';
import { surfaceFromFaces } from './tin.js';

export function checkGradingFaceSlopes(tin, limitPercent) {
  if (!Array.isArray(tin?.pts) || !Array.isArray(tin.faces) || !tin.faces.length
    || tin.pts.some((p) => !p || ![p.x, p.y, p.z].every(Number.isFinite))) return null;
  for (const f of tin.faces) {
    if (!Array.isArray(f) || f.length !== 3 || ![f[0], f[1], f[2]].every(Number.isInteger)) return null;
  }
  const { surface } = surfaceFromFaces(tin);
  // If a face was dropped, its index in the analysis would no longer match the preview.
  if (!surface || surface.nT !== tin.faces.length) return null;

  const hasLimit = Number.isFinite(limitPercent) && limitPercent >= 0;
  const minimumExcess = hasLimit ? 1e-9 * Math.max(1, limitPercent) : Infinity;
  const aboveLimit = [];
  let maximum = 0;
  for (let i = 0; i < surface.nT; i++) {
    const percent = 100 * surface.slopeOf(i).slope;
    if (!Number.isFinite(percent)) return null;
    maximum = Math.max(maximum, percent);
    if (hasLimit && percent - limitPercent > minimumExcess) aboveLimit.push(i);
  }
  return { maximum, aboveLimit, invalidLimit: limitPercent != null && !hasLimit };
}

export function createGradingFamilyEditor({ el, project, units, row, redraw, say }) {
  let editor = null;
  const btn = (attr, label, fn, disabled = false) => el('button', {
    type: 'button', className: 'btn-line btn-sm-cc', [attr]: '', onclick: fn, disabled,
  }, label);
  const number = (id, value) => el('input', { type: 'number', step: 'any', id, className: 'cv-input', value });
  const optionalNumber = (input) => (input.value !== '' || input.validity.badInput) ? input.valueAsNumber : undefined;
  const select = (id, options, value) => {
    const control = el('select', { id, className: 'cv-select' }, options.map(([v, label]) => el('option', { value: v }, label)));
    control.value = String(value);
    return control;
  };
  const message = (result) => result.problem ? t('fl.family.err.' + result.problem) : null;
  const current = (p, e) => e && e.project === p && e.version === p.version && e.generation === p.documentGeneration;

  function block(parent) {
    const p = project(), saved = p.gradingFamily(parent.id);
    if (p.studioLiveBound || p.isGradingOutput(parent.id) || (!saved && (parent.closed || parent.pts.some((q) => q.b)))) return [];
    if (current(p, editor) && editor.id === parent.id) return editor.nodes;
    const e = editor = { project: p, id: parent.id, version: p.version, generation: p.documentGeneration, preview: null };
    const defaults = FEATURE_DEFAULTS(units()), unit = unitOf(units()).short;
    const recipe = saved?.recipe || {
      name: t('fl.family.proposal.name', { name: parent.name.slice(0, 90) }), targetId: 'eg', side: 1,
      steps: [{ width: defaults.offset, mode: 'slope', value: 0 }], cut: defaults.cut, fill: defaults.fill,
    };
    const name = el('input', { type: 'text', id: 'cv-fl-family-name', maxlength: '120', className: 'cv-input', value: recipe.name });
    const ground = [['eg', p.state.surface.name], ...(p.state.moreSurfaces || []).filter((s) => s.tin && !s.gradingFamily).map((s) => [s.id, s.name])];
    const targets = ground.map(([id, name]) => [id, ground.some(([other, label]) => other !== id && label === name)
      ? t(id === 'eg' ? 'fl.family.target.primary' : 'fl.family.target.duplicate', { name, id }) : name]);
    if (!targets.some(([id]) => id === recipe.targetId)) targets.push([recipe.targetId, t('fl.family.target.missing')]);
    const target = select('cv-fl-family-target', targets, recipe.targetId);
    const side = select('cv-fl-family-side', [[1, t('fl.family.side.right')], [-1, t('fl.family.side.left')]], recipe.side);
    const cut = number('cv-fl-family-cut', recipe.cut), fill = number('cv-fl-family-fill', recipe.fill);
    const from = number('cv-fl-family-from', recipe.from), to = number('cv-fl-family-to', recipe.to);
    const startTaper = number('cv-fl-family-start-taper', recipe.startTaper), endTaper = number('cv-fl-family-end-taper', recipe.endTaper);
    const faceLimit = number('cv-fl-family-face-limit');
    faceLimit.min = '0';
    const fields = recipe.steps.map(offsetFields);
    const steps = el('div', { 'data-fl-family-steps': '' });
    const report = el('p', { className: 'cv-note', 'data-fl-family-status': '', role: 'status' },
      saved?.run ? t('fl.family.last', { name: saved.run.recipe.name }) : '');
    const idleStatus = report.textContent;
    const faceReport = el('p', { className: 'cv-note', 'data-fl-family-face-status': '', role: 'status' });
    const invalidate = () => {
      e.preview = null;
      e.faceSlopes = null;
      apply.disabled = true;
      report.textContent = idleStatus;
      faceReport.textContent = '';
      redraw();
    };
    const updateFaceSlopes = () => {
      if (!e.preview || !current(project(), e)) return;
      const limit = optionalNumber(faceLimit);
      const slopes = e.faceSlopes = checkGradingFaceSlopes(e.preview.tin, limit);
      if (!slopes) {
        faceReport.textContent = t('fl.family.faces.unavailable');
        return;
      }
      const maximum = t('fl.family.faces.maximum', { slope: fixed(slopes.maximum, 3) });
      const comparison = slopes.invalidLimit ? t('fl.family.faces.invalid.limit') : limit == null ? ''
        : t('fl.family.faces.above', { n: slopes.aboveLimit.length, total: e.preview.tin.faces.length });
      faceReport.textContent = comparison ? maximum + ' ' + comparison : maximum;
    };
    const getRecipe = () => ({ name: name.value, targetId: target.value, side: Number(side.value), cut: cut.valueAsNumber,
      fill: fill.valueAsNumber, from: optionalNumber(from), to: optionalNumber(to),
      startTaper: optionalNumber(startTaper), endTaper: optionalNumber(endTaper),
      steps: fields.map((f) => ({ width: f.width.valueAsNumber, mode: f.mode.value, value: f.value.valueAsNumber })) });
    const add = btn('data-fl-family-add', t('fl.family.add'), () => {
      fields.push(offsetFields({ width: defaults.offset, mode: 'slope', value: 0 }));
      drawSteps();
      invalidate();
      fields.at(-1).width.focus();
    });
    const save = btn('data-fl-family-save', t('fl.family.save'), () => {
      if (!current(project(), e)) { say(t('fl.family.err.stale')); return; }
      const result = p.saveGradingFamily(parent.id, getRecipe());
      say(message(result) || t('fl.family.saved'));
    });
    const preview = btn('data-fl-family-preview', t('fl.family.preview'), async () => {
      if (!current(project(), e)) { say(t('fl.family.err.stale')); return; }
      const draft = getRecipe();
      const slopeNote = draft.startTaper > 0 || draft.endTaper > 0 ? ' ' + t('fl.family.taper.slope.note') : '';
      const result = e.preview = p.previewGradingFamily(parent.id, draft);
      updateFaceSlopes();
      const failed = result.ties.filter((tie) => !tie.point);
      const examples = failed.slice(0, 5).map((tie) => formatStation(tie.station, units())).join(', ');
      const status = failed.length && result.problem !== 'taper-ground' ? t('fl.family.tie.status', { n: failed.length, stations: examples })
        : message(result) || t('fl.family.ready', { from: fixed(result.ties[0].station, 3), to: fixed(result.ties.at(-1).station, 3), unit,
          n: result.ties.length, faces: result.tin.faces.length });
      apply.disabled = !!result.problem;
      report.textContent = status + slopeNote;
      if (result.takeoff) {
        apply.disabled = true;
        report.textContent = t('fl.family.err.measuring') + slopeNote;
        redraw();
        const active = () => editor === e && e.preview === result && current(project(), e);
        const quantity = await result.takeoff(active);
        if (!active()) return;
        const foot = footOf(units(), p.state.crs, p.state.foot);
        const quantityStatus = message(quantity) || status + ' ' + t('fl.family.taper.volumes', {
          cut: volumeText(quantity.cut, units(), 3, foot), fill: volumeText(quantity.fill, units(), 3, foot),
        });
        report.textContent = quantityStatus + slopeNote;
        apply.disabled = !!quantity.problem;
      }
      redraw();
    });
    const apply = btn('data-fl-family-apply', t('fl.family.apply'), () => {
      if (!current(project(), e)) { say(t('fl.family.err.stale')); return; }
      const result = p.applyGradingFamily(e.preview);
      if (result.problem) invalidate();
      say(message(result) || t(result.changed ? 'fl.family.applied' : 'fl.family.same'));
    }, true);
    function offsetFields(s) {
      const mode = select('', [['slope', t('fl.family.mode.slope')], ['delta', t('fl.family.mode.delta', { unit })]], s.mode);
      return { width: number('', s.width), mode, value: number('', s.value) };
    }
    function drawSteps() {
      add.disabled = fields.length >= MAX_GRADING_STEPS;
      steps.replaceChildren(...fields.map((f, i) => {
        const prefix = 'cv-fl-family-' + (i + 1);
        f.width.id = prefix + '-width';
        f.mode.id = prefix + '-mode';
        f.value.id = prefix + '-value';
        const move = (to) => {
          fields.splice(i, 1);
          fields.splice(to, 0, f);
          drawSteps();
          invalidate();
          f.width.focus();
        };
        const remove = () => {
          fields.splice(i, 1);
          drawSteps();
          invalidate();
          fields[Math.min(i, fields.length - 1)].width.focus();
        };
        return el('fieldset', { className: 'cv-family-step' }, el('legend', {}, t('fl.family.step', { n: i + 1 })),
          el('div', { className: 'cv-props' },
            ...row(t('fl.family.width', { unit }), f.width, f.width.id), ...row(t('fl.family.mode'), f.mode, f.mode.id),
            ...row(t('fl.family.value'), f.value, f.value.id)),
          el('div', { className: 'cv-actions' },
            btn('data-fl-family-up', t('fl.family.up'), () => move(i - 1), i === 0),
            btn('data-fl-family-down', t('fl.family.down'), () => move(i + 1), i === fields.length - 1),
            btn('data-fl-family-remove', t('fl.family.remove'), remove, fields.length === 1)));
      }));
    }
    drawSteps();
    const form = el('div', { 'data-fl-family': '', oninput: (event) => {
      if (event.target === faceLimit) {
        updateFaceSlopes();
        redraw();
      } else invalidate();
    } },
      el('div', { className: 'cv-props' }, ...row(t('fl.family.name'), name, name.id), ...row(t('fl.family.target'), target, target.id),
        ...row(t('fl.side'), side, side.id), ...row(t('fl.family.from', { unit }), from, from.id), ...row(t('fl.family.to', { unit }), to, to.id),
        ...row(t('fl.family.taper.start', { unit }), startTaper, startTaper.id), ...row(t('fl.family.taper.end', { unit }), endTaper, endTaper.id),
        ...row(t('fl.family.cut'), cut, cut.id), ...row(t('fl.family.fill'), fill, fill.id),
        ...row(t('fl.family.faces.limit'), faceLimit, faceLimit.id)),
      el('p', { className: 'cv-note' }, t('fl.family.note')), el('p', { className: 'cv-note' }, t('fl.family.taper.note')), steps,
      el('div', { className: 'cv-actions' }, add, save, preview, apply), report, faceReport);
    e.nodes = [el('h3', { className: 'cv-h3' }, t('fl.family.head')), form];
    return e.nodes;
  }

  function overlay(canvas, screen, colors, selection) {
    const e = editor;
    const p = project();
    if (p.studioLiveBound || !current(p, e) || selection?.kind !== 'feature' || selection.id !== e.id || !e.preview) return;
    const { offsets, ties, tin } = e.preview;
    const trace = (pts) => {
      let pen = false;
      for (const p of pts) {
        if (!p) { pen = false; continue; }
        const q = screen(p.x, p.y);
        if (pen) canvas.lineTo(q.x, q.y);
        else canvas.moveTo(q.x, q.y);
        pen = true;
      }
    };
    canvas.save();
    canvas.strokeStyle = colors.action;
    if (tin) {
      canvas.beginPath();
      for (const face of tin.faces) { trace(face.map((i) => tin.pts[i])); canvas.closePath(); }
      canvas.globalAlpha = 0.14;
      canvas.fillStyle = colors.action;
      canvas.fill();
      canvas.stroke();
      canvas.globalAlpha = 1;
      if (e.faceSlopes?.aboveLimit.length) {
        canvas.save();
        canvas.beginPath();
        for (const i of e.faceSlopes.aboveLimit) { trace(tin.faces[i].map((j) => tin.pts[j])); canvas.closePath(); }
        canvas.fillStyle = canvas.strokeStyle = colors.red || colors.action;
        canvas.globalAlpha = 0.45;
        canvas.fill();
        canvas.globalAlpha = 1;
        canvas.stroke();
        canvas.restore();
      }
    }
    canvas.setLineDash([5, 3]);
    canvas.lineWidth = 2;
    canvas.beginPath();
    offsets.forEach(trace);
    canvas.stroke();
    canvas.setLineDash([]);
    canvas.strokeStyle = colors.green || colors.action;
    canvas.beginPath();
    trace(ties.map((tie) => tie.point));
    canvas.stroke();
    canvas.strokeStyle = colors.red || colors.action;
    canvas.beginPath();
    for (const tie of ties) {
      if (tie.point) continue;
      const q = screen(tie.origin.x, tie.origin.y);
      canvas.moveTo(q.x - 4, q.y - 4); canvas.lineTo(q.x + 4, q.y + 4);
      canvas.moveTo(q.x - 4, q.y + 4); canvas.lineTo(q.x + 4, q.y - 4);
    }
    canvas.stroke();
    canvas.restore();
  }

  return { block, overlay };
}
