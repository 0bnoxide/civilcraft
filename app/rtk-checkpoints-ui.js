/* SPDX-License-Identifier: Apache-2.0 */
/** Read-only checkpoint comparison launched from Surface preflight. Nothing here imports survey points. */
import { t } from './i18n.js';
import { loadCatalog } from './crs.js';
import { footOf } from './units.js';
import { fillDl } from './ui-util.js';
import { download } from './util.js';
import { rtkCheckpointCsv } from './rtk-checkpoint-csv.js';

const tr = (key, vars) => t('cv.rtk.' + key, vars);
const keys = ['horizontalCrs', 'xyUnit', 'zUnit', 'verticalDatum'];
const units = ['m', 'ft', 'ftUS'];
const fieldName = key => key.split('.').map(part => tr(part)).join(' · ');

export function openRtkCheckpoints(ctx) {
  const { el } = ctx, project = ctx.project();
  const { state, version, pointsVersion, documentGeneration } = project;
  const { surface, crs } = state;
  const choices = [
    ...(surface.tin ? [{ id: 'eg', name: surface.name || t('surface.eg') }] : []),
    ...project.extraList().filter(m => project.xtins.has(m.id)),
    ...(state.terrains || []),
  ];
  const targetAt = id => id === 'eg' ? project.state.surface.tin : project.xtins.get(id) ?? project.state.terrains?.find(m => m.id === id);
  const id = key => 'cv-rtk-' + key;
  const input = (key, type, props = {}) => el('input', { id: id(key), type, className: 'cv-input', autocomplete: 'off', ...props });
  const select = (key, values, label) => el('select', { id: id(key), className: 'cv-select', 'aria-label': label },
    values.map(value => el('option', { value }, value || '—')));
  const field = (key, control) => [el('label', { for: id(key) }, tr(key)), control];
  const note = key => el('p', { className: 'cv-note' }, tr(key));
  const target = select('target', []);
  for (const m of choices) target.append(el('option', { value: m.id }, m.name + ' (' + m.id + ')'));
  const file = input('file', 'file', { accept: '.csv,text/csv', disabled: !choices.length });
  const format = select('format', ['auto', 'PENZ', 'PNEZ', 'PENZD', 'PNEZD']);
  format.options[0].textContent = tr('auto');
  const refs = {};
  const referenceRows = keys.map(key => el('tr', {}, el('th', { scope: 'row' }, tr(key)),
    ['surface', 'checkpoint'].map(side => {
      const label = fieldName(side + '.' + key), name = side + '-' + key;
      const control = key.endsWith('Unit') ? select(name, ['', ...units], label) :
        input(name, 'text', { 'aria-label': label, placeholder: key === 'horizontalCrs' ? 'EPSG' : '' });
      (refs[side] ||= {})[key] = control;
      return el('td', {}, control);
    })));
  const measure = key => ({
    amount: input(key, 'number', { min: 0, step: 'any' }),
    unit: select(key + 'Unit', ['', ...units, 'cm', 'mm'], tr('unit', { field: tr(key) })),
  });
  const resolution = measure('sourceResolution'), uncertainty = measure('uncertainty');
  const noData = input('noData', 'number', { step: 'any' });
  const sentinelLabel = el('label', { for: noData.id }, tr('noData'));
  const independent = el('input', { type: 'checkbox', id: id('independent'), disabled: true });
  const message = el('p', { id: id('message'), role: 'status', className: 'cv-report', hidden: true });
  const result = el('div', { id: id('result') });
  const run = el('button', { type: 'submit', id: id('run'), className: 'btn-plot btn-sm-cc', disabled: true }, tr('run'));
  const save = el('button', { type: 'button', id: id('download'), className: 'btn-line btn-sm-cc', disabled: true }, tr('download'));
  const close = el('button', { type: 'button', id: id('close'), className: 'btn-line btn-sm-cc', onclick: () => dlg.close() }, t('ui.close'));
  const dlg = el('dialog', { className: 'cv-dialog', 'aria-labelledby': id('title'), 'data-rtk-dialog': '' },
    el('form', { className: 'cv-dlg', onsubmit: compare },
      el('div', { className: 'cv-dlg-head' }, el('h2', { id: id('title'), className: 'cv-h' }, tr('title'))),
      el('div', { className: 'cv-dlg-body' }, note('scope'),
        surface.tin && project.existingTerrains().length ? note('stored') : null,
        el('div', { className: 'cv-props' }, field('target', target), field('file', file), field('format', format)),
        note('layout'),
        el('table', { className: 'cv-table' },
          el('thead', {}, el('tr', {}, ['reference', 'surface', 'checkpoint'].map(k => el('th', { scope: 'col' }, tr(k))))),
          el('tbody', {}, referenceRows)),
        note('basis'),
        el('details', {}, el('summary', {}, tr('optional')),
          el('div', { className: 'cv-props' },
            field('sourceResolution', el('div', { className: 'cv-row' }, resolution.amount, resolution.unit)),
            field('uncertainty', el('div', { className: 'cv-row' }, uncertainty.amount, uncertainty.unit)),
            sentinelLabel, noData)),
        el('label', { className: 'cv-check' }, independent, ' ', tr('independent')), message, result),
      el('div', { className: 'cv-dlg-foot' }, run, save, close)));

  let request = 0, selected, inputFile, payload, report;
  function clear() {
    report = null;
    save.disabled = true;
    result.replaceChildren();
    message.hidden = true;
    run.disabled = !payload || !independent.checked;
  }
  function show(text, error = false) {
    message.classList.toggle('is-error', error);
    message.textContent = text;
    message.hidden = false;
  }
  function diagnostic({ code, field, sourceLine }) {
    const where = sourceLine ? tr('line', { n: sourceLine }) : field && field !== 'residual' ? fieldName(field) : '';
    show([where, tr('error.' + (field === 'residual' ? field : code))].filter(Boolean).join(' · '), true);
  }
  function current() {
    if (!dlg.open) return false;
    if (ctx.project() === project && project.version === version && project.pointsVersion === pointsVersion &&
        project.documentGeneration === documentGeneration && targetAt(target.value) === selected) return true;
    clear();
    dlg.close();
    ctx.say(tr('error.stale'));
    return false;
  }
  function fillReference(side, values) {
    for (const key of keys) {
      const control = refs[side][key], value = values?.[key];
      const known = value != null && value !== '';
      if (control.tagName === 'SELECT') {
        control.querySelector('[data-unsupported]')?.remove();
        if (known && !units.includes(value)) control.append(el('option', { value, 'data-unsupported': '' }, value));
      }
      control.value = value ?? '';
      control.disabled = known || (side === 'checkpoint' && !payload);
    }
  }
  function choose() {
    selected = targetAt(target.value);
    const unit = state.units === 'm' || state.foot || crs ? footOf(state.units, crs, state.foot) : null;
    const v = selected?.sourceVertical;
    fillReference('surface', { horizontalCrs: crs?.code, xyUnit: unit, zUnit: unit,
      verticalDatum: v?.verticalDatum || v?.verticalCoordinateSystemName });
    resolution.amount.value = resolution.unit.value = '';
    if (!noData.disabled) noData.value = '';
    independent.checked = false;
    clear();
    if (inputFile && !payload) read();
  }
  async function read() {
    const token = ++request, owner = selected;
    payload = null;
    inputFile = file.files[0];
    independent.checked = false;
    independent.disabled = true;
    uncertainty.amount.value = uncertainty.unit.value = noData.value = '';
    noData.disabled = true;
    sentinelLabel.textContent = tr('noData');
    fillReference('checkpoint');
    clear();
    if (!inputFile || !current()) return;
    if (inputFile.size > 4 * 1024 * 1024) return show(tr('error.fileSize'), true);
    const active = () => token === request && owner === selected && current() && inputFile === file.files[0];
    show(tr('loading'));
    try {
      const [csv, core] = await Promise.all([inputFile.text(), import('./rtk-checkpoints.js'), loadCatalog()]);
      if (!active()) return;
      const parsed = core.parseCheckpointCsv(csv, format.value);
      if (parsed.diagnostics.length) return diagnostic(parsed.diagnostics[0]);
      if (parsed.rows.length > 20_000) return show(tr('error.rowCount'), true);
      payload = { csv, format: format.value, compare: core.runRtkCheckpoints };
      fillReference('checkpoint', parsed.reference);
      noData.value = parsed.noData ?? '';
      noData.disabled = parsed.noData != null;
      if (noData.disabled) sentinelLabel.textContent = tr('csvNoData');
      independent.disabled = false;
      show(tr('ready', { n: parsed.rows.length }));
    } catch {
      if (active()) show(tr('read'), true);
    }
  }
  const declared = side => Object.fromEntries(keys.filter(k => !refs[side][k].disabled).map(k => [k, refs[side][k].value.trim()]));
  function number(control) {
    if (control.value === '') return null;
    const n = control.valueAsNumber;
    return n === 0 && /[1-9]/.test(control.value.split(/[eE]/)[0]) ? NaN : n;
  }
  function compare(event) {
    event.preventDefault();
    clear();
    if (run.disabled || !current() || inputFile !== file.files[0] || format.value !== payload.format) return;
    try {
      const answer = payload.compare(project, {
        surfaceId: target.value, csv: payload.csv, format: payload.format, isCurrent: current,
        independenceConfirmed: independent.checked, surfaceReference: declared('surface'), checkpointReference: declared('checkpoint'),
        noData: noData.disabled ? null : number(noData), sourceResolution: number(resolution.amount), sourceResolutionUnit: resolution.unit.value || null,
        uncertainty: number(uncertainty.amount), uncertaintyUnit: uncertainty.unit.value || null,
      });
      if (!current()) return;
      if (!answer.report) return diagnostic(answer.diagnostics[0]);
      renderReport(el, result, answer.report);
      report = answer.report;
      save.disabled = false;
      result.scrollIntoView({ block: 'nearest' });
    } catch {
      show(tr('error.other'), true);
    }
  }
  choose();
  if (!choices.length) show(tr('error.unavailable'), true);
  target.addEventListener('change', choose);
  file.addEventListener('change', read);
  file.addEventListener('cancel', () => { file.value = ''; read(); });
  format.addEventListener('change', read);
  dlg.addEventListener('input', event => {
    if (event.target !== independent) independent.checked = false;
    clear();
  });
  save.addEventListener('click', () => {
    if (!current() || !report || !independent.checked || target.value !== report.surface.id ||
        inputFile !== file.files[0] || format.value !== payload.format) return clear();
    try {
      download(rtkCheckpointCsv(report), 'rtk-checkpoints.csv', 'text/csv;charset=utf-8');
    } catch (error) {
      save.disabled = error instanceof RangeError;
      show(tr(save.disabled ? 'error.exportSize' : 'error.download'), true);
      message.scrollIntoView({ block: 'nearest' });
    }
  });
  window.addEventListener('cc-addon-model-changed', current);
  dlg.addEventListener('close', () => {
    window.removeEventListener('cc-addon-model-changed', current);
    dlg.remove();
  });
  ctx.root.append(dlg);
  dlg.showModal();
}

function renderReport(el, out, report) {
  const { summary: s, rows, operatorDeclared, reference } = report, u = reference.zUnit;
  const display = v => v == null ? '—' : String(Number(v.toFixed(6)) || v);
  const length = v => v == null ? '—' : display(v) + ' ' + u;
  const stats = el('dl', { className: 'cv-vol' });
  fillDl(stats, [
    [tr('bias'), length(s.bias)], [tr('rmse'), length(s.rmse)],
    [tr('max'), s.maxAbsErrorId == null ? '—' : length(s.maxAbsError) + ' · ' + s.maxAbsErrorId],
    [tr('sd'), length(s.sampleStdDev)],
  ]);
  const body = el('tbody', { 'data-rtk-rows': '' });
  const more = el('button', { type: 'button', className: 'cv-linkbtn', onclick: append }, tr('more'));
  function append() {
    const start = body.rows.length;
    for (const row of rows.slice(start, start + 100)) {
      body.append(el('tr', {}, el('td', {}, row.id),
        [row.observedZ, row.surfaceZ, row.residual].map(v => el('td', { className: 'num' }, display(v))),
        el('td', {}, tr('row.' + row.status))));
    }
    more.hidden = body.rows.length >= rows.length;
  }
  append();
  out.replaceChildren(
    el('p', { className: 'cv-report', role: 'status' },
      el('strong', {}, report.surface.name || t('surface.eg'), ' (' + report.surface.id + ')'), ' · ', tr('counts', { n: s.pairedCount, total: s.inputCount, excluded: s.inputCount - s.pairedCount })),
    el('p', { className: 'cv-note' }, reference.horizontalCrs, ' · ', reference.verticalDatum, ' · ', tr('sign', { u })),
    s.pairedCount ? stats : el('p', {}, tr('empty')),
    ...(operatorDeclared?.length ? [el('p', { className: 'cv-note' }, tr('declared', { fields: operatorDeclared.map(fieldName).join(', ') }))] : []),
    el('div', { className: 'cv-table-wrap' }, el('table', { className: 'cv-table' },
      el('thead', {}, el('tr', {}, ['id', 'observed', 'sample', 'delta', 'status'].map((key, i) =>
        el('th', { scope: 'col', className: i > 0 && i < 4 ? 'num' : '' }, tr(key))))), body)), more);
}
