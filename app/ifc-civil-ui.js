/* SPDX-License-Identifier: Apache-2.0 */
/**
 * ifc-civil-ui.js — 0.7.1 71.24: Export › IFC (the dialog in ui.inc, [data-ifc]) and opening an .ifc file ([data-ifc-in]). Loaded on
 * first use by civilcraft.js; the work is DOM-free in ifc-civil-model.js (what is written), ifc-civil.js (the writer, three schemas)
 * and ifc-civil-read.js (the reader, through cc-ifc).
 *
 *   installIfc(ctx) → { exportDialog(), importFile(file), showImport(r, file, { notes, block, asNew }) (also LandXML: files-ui.js) }
 *   ctx = { root, project(), setProject(p), say, busy, download(bytes, name, type), fileStem(), refresh(), fitAll(), refocus(),
 *           species() (the Landscape plant list), confirmDiscard(), crsOffer?(cs, file, project) (offers an imported file's coordinate system) }
 *
 * The export dialog: a schema choice (IFC 4.3 ADD2 first and the default; the last one picked is remembered in this browser),
 * what the file will hold (counted from the project) and what the chosen schema leaves out (SCHEMA_INFO losses), a note when the
 * project has no coordinate system. The import dialog: what the file holds, which surface becomes the existing ground (none by
 * default when the project already has one), whether the rest shows in 3D as reference.
 */

import { civilIfcModel, modelEmpty } from './ifc-civil-model.js';
import { writeCivilIfc, fileOrigin, SCHEMAS, SCHEMA_INFO } from './ifc-civil.js';
import { readCivilIfc, applyIfcImport, sameTin, groundTin } from './ifc-civil-read.js';
import { footOf, footMismatch, footWarning } from './units.js';
import { Project, cleanGroundSurfaceName, MAX_MORE_PROFILES } from './project.js';
import { MAX_EXTRA } from './extra-surfaces.js';
import { t } from './i18n.js';

const KEY = 'civilcraft.ifcSchema';
const quoted = (names) => names.map((n) => `"${n}"`).join(', ');

export function installIfc(ctx) {
  const dlg = ctx.root.querySelector('[data-ifc]'), inDlg = ctx.root.querySelector('[data-ifc-in]');
  const $ = (d, s) => d.querySelector(s);
  let model = null;

  function summary(m) {
    const net = m.network;
    return t('ifc.summary', { al: m.alignments.length, roads: m.corridors.length, surf: m.surfaces.length, pads: m.pads.length, walls: m.pads.reduce((n, p) => n + p.walls.length, 0),
      pipes: net?.pipes.length || 0, structs: net?.structures.length || 0, parcels: m.parcels.length, ls: m.landscape.length, masses: m.masses.length });
  }
  function showSchema() {
    const sc = $(dlg, '[data-ifc-schema]').value, list = $(dlg, '[data-ifc-losses]');
    list.replaceChildren(...SCHEMA_INFO[sc].losses.map((k) => Object.assign(document.createElement('li'), { textContent: t(k) })));
    try { localStorage.setItem(KEY, sc); } catch { /* storage blocked */ }
  }

  function exportDialog() {
    const p = ctx.project();
    model = civilIfcModel(p, { species: ctx.species?.() || null });
    const empty = modelEmpty(model);
    $(dlg, '[data-ifc-summary]').textContent = empty ? t('cv.export.none') : summary(model);
    const notes = [];
    if (!p.state.crs && !empty) notes.push(t('ifc.nocrs'));
    if (model.notes.includes('standin')) notes.push(t('ifc.standin'));
    $(dlg, '[data-ifc-notes]').replaceChildren(...notes.map((n) => Object.assign(document.createElement('p'), { className: 'cv-note', textContent: n })));
    const sel = $(dlg, '[data-ifc-schema]');
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch { /* storage blocked */ }
    sel.value = SCHEMAS.includes(saved) ? saved : 'IFC4X3_ADD2';
    showSchema();
    $(dlg, '[data-ifc-go]').disabled = empty;
    dlg.showModal();
    sel.focus();
  }

  /** `asked` = the schema given by a caller that has no dialog up (the export set's entry, exportNow); else the dialog's choice. */
  async function write(asked = null) {
    const p = ctx.project(), schema = SCHEMAS.includes(asked) ? asked : $(dlg, '[data-ifc-schema]').value;
    if (dlg.open) dlg.close();
    if (!model || modelEmpty(model)) { ctx.say(t('cv.export.none')); return; }
    ctx.busy(t('ifc.busy'));
    try {
      // latitude and longitude of the file's origin (IfcSite RefLatitude / RefLongitude) when the project has a coordinate system
      const origin = fileOrigin(model);
      if (p.state.crs) { try { const { frame } = await import('./crs.js'); [model.lon, model.lat] = frame(p.state.crs).toLonLat(origin.x, origin.y); } catch { model.lat = model.lon = null; } }   // frame: a local (ground) system too
      const r = writeCivilIfc(model, { schema, origin, seed: p.state.name || 'site' });
      const name = ctx.fileStem() + '-ifc' + SCHEMA_INFO[schema].file + '.ifc';   // i18n-ignore: a file name ending
      ctx.download(new TextEncoder().encode(r.text), name, 'application/x-step');
      const fm = footMismatch(p.state);   // Slice 2
      ctx.say(t('ifc.done', { file: name, schema: $(dlg, `[data-ifc-schema] option[value="${schema}"]`).textContent, n: r.counts.elements }) + (fm ? ' ' + footWarning(fm) : ''));
    } catch (err) { ctx.say(t('ifc.failed', { why: err.message })); } finally { ctx.busy(null); }
  }

  let pending = null;
  async function importFile(file) {
    ctx.busy(t('cad.ui.reading', { file: file.name }));
    let r, bytes, crs;
    try {
      const p = ctx.project(), fresh = !p.points.length && !p.state.alignments.length && !p.state.surface.tin && !p.state.pads.length && !p.extraList().length;
      bytes = new Uint8Array(await file.arrayBuffer()); crs = fresh ? null : p.state.crs;
      r = readCivilIfc(bytes, fresh ? {} : { units: p.state.units, foot: footOf(p.state.units, p.state.crs, p.state.foot) });   // foot: Slice 2
      r.fresh = fresh;
    } catch (err) { ctx.say(t('ifc.in.failed', { file: file.name, why: err.message })); return; } finally { ctx.busy(null); }
    if (!r.alignments.length && !r.surfaces.length && !r.refs.length) { ctx.say(t('ifc.in.none', { file: file.name }) + (r.notes.length ? ' ' + r.notes.join(' ') : '')); return; }
    // CivilCraft's file in ground coordinates (read back as such) into a project in grid coordinates: as LandXML, it opens as a new project
    if (crs && !crs.local && r.georef?.local) {
      const asNew = () => { const n = readCivilIfc(bytes); n.fresh = true; showImport(n, file.name); };
      return showImport(r, file.name, { block: t('lx.in.crs.ground', { file: file.name, crs: crs.name }), asNew });
    }
    showImport(r, file.name);
  }

  /** The import dialog for a read file: an IFC (importFile) or a LandXML opened into a project with work (files-ui.js: r.lx =
   *  { linearUnit, cs }, its surfaces and alignments already in project units). `block`: why it cannot go into this project (Import
   *  is off); `asNew` opens the file as a new project. `validate` can give a refusal reason when Import is clicked. */
  function showImport(r, file, { notes: more = [], block = '', asNew = null, validate = null } = {}) {
    pending = { r, file, asNew, validate };
    $(inDlg, '[data-ifc-in-file]').textContent = file;
    $(inDlg, '[data-ifc-in-found]').textContent = r.lx ? t('lx.in.found', { al: r.alignments.length, surf: r.surfaces.length }) : t('ifc.in.found', { al: r.alignments.length, surf: r.surfaces.length, refs: r.refs.length, schema: r.schema });
    const sel = $(inDlg, '[data-ifc-in-eg]'), hasEg = !!ctx.project().eg().surface && !r.fresh;
    sel.replaceChildren(Object.assign(document.createElement('option'), { value: '-1', textContent: t('ifc.in.eg.none') }),
      ...r.surfaces.map((s, i) => Object.assign(document.createElement('option'), { value: String(i), textContent: t('ifc.in.eg.opt', { name: s.name, n: s.faces.length }) })));
    const egi = r.surfaces.findIndex((s) => s.kind === 'eg');
    sel.value = hasEg || !r.surfaces.length ? '-1' : String(egi >= 0 ? egi : 0);
    $(inDlg, '[data-ifc-in-refs]').checked = true;
    $(inDlg, '[data-ifc-in-refsbox]').hidden = !!r.lx;   // a LandXML file has no other elements
    // the project's existing ground never updates from a file of the same name: said here, where it can be chosen
    const p = ctx.project(), egName = p.state.surface.name, egKey = cleanGroundSurfaceName(egName);
    const egFile = hasEg ? r.surfaces.find((s) => s.faces.length && cleanGroundSurfaceName(s.name) === egKey) : null;
    const notes = [...(block ? [block] : []), ...(egFile && !sameTin(egFile, groundTin(p)) ? [t('ifc.in.eg.differs', { name: egName })] : []), ...more, ...r.notes];
    $(inDlg, '[data-ifc-in-notes]').replaceChildren(...notes.slice(0, 12).map((n) => Object.assign(document.createElement('li'), { textContent: n })));
    $(inDlg, '[data-ifc-in-ok]').disabled = !!block;
    $(inDlg, '[data-ifc-in-new]').hidden = !asNew;
    inDlg.showModal();
    $(inDlg, block ? '[data-ifc-in-new]' : '[data-ifc-in-ok]').focus();
  }

  async function apply() {
    const { r, file, validate } = pending || {};
    inDlg.close();
    if (!r) return;
    const problem = validate?.();
    if (problem) { ctx.say(problem); return; }
    if (r.fresh) {
      if (!(await ctx.confirmDiscard())) return;
      const np = new Project();
      np.state.units = r.units;
      if (r.units === 'ft' && r.foot) np.state.foot = r.foot;   // Slice 2: the file's foot
      np.state.name = file.replace(/\.[^.]+$/, '').slice(0, 120);
      ctx.setProject(np);
    }
    const p = ctx.project();
    const previousTins = new Set([p.state.surface.tin, ...p.xtins.values()]);
    const res = applyIfcImport(p, r, { eg: Number($(inDlg, '[data-ifc-in-eg]').value), refs: !r.lx && $(inDlg, '[data-ifc-in-refs]').checked, file, ...(r.lx ? { label: t('lx.in.undo', { file }), from: null } : {}) });
    const crsName = r.georef?.crs?.trim();
    const epsg = crsName?.match(/^(?:EPSG\s*:\s*|urn:(?:x-)?ogc:def:crs:EPSG:[^:]*:|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]*\/)?(\d{3,6})(?=$|[\s(])/i);
    if (res.kept || res.eg || res.updated.length) {
      // mapped: a map conversion placed the file (not a CivilCraft file read back in its ground coordinates); IFC2x3's name-only georef is
      // placed by CadCraft_Site; a LandXML file's lengths were
      // converted to the project's unit (files-ui.js), so its basis is that unit, not the file's
      const basis = r.lx ? { generation: p.documentGeneration, convertedUnit: footOf(p.state.units, p.state.crs, p.state.foot), coordinateSystem: r.lx.cs } : {
        generation: p.documentGeneration, mapped: r.georef?.eastings !== undefined && !r.georef.local, convertedUnit: r.units === 'm' ? 'm' : r.foot,
        geodeticDatum: r.georef?.geodeticDatum,
        projection: r.georef?.projection, zone: r.georef?.zone,
        coordinateSystem: crsName ? { name: crsName, epsgCode: epsg ? Number(epsg[1]) : null } : null,
      };
      const sources = (p.tinVolumeSources ||= new WeakMap());
      for (const tin of [p.state.surface.tin, ...p.xtins.values()]) if (tin && !previousTins.has(tin)) sources.set(tin, basis);
    }
    if (r.fresh) { p.undoStack = []; p.saved = p.version; }
    ctx.refresh(); ctx.fitAll();
    ctx.say((r.lx ? t('lx.in.done', { file, al: res.alignments.length, eg: res.eg ? t('ifc.in.done.eg') : '' }) : t('ifc.in.done', { file, al: res.alignments.length, eg: res.eg ? t('ifc.in.done.eg') : '', refs: res.refs }))
      + (res.kept ? ' ' + t('ifc.in.kept', { n: res.kept }) : '') + (res.left ? ' ' + t('ifc.in.kept.full', { n: res.left, max: MAX_EXTRA }) : '') + (res.dup ? ' ' + t('ifc.in.kept.dup', { n: res.dup }) : '')   // the other surfaces, kept as the project's own
      + (res.updated.length ? ' ' + t('ifc.in.updated', { names: quoted(res.updated) }) : '') + (res.families ? ' ' + t('ifc.in.families', { n: res.families, count: res.families }) : '')   // same name, other geometry
      + (res.ambiguous.length ? ' ' + t('ifc.in.ambiguous', { names: quoted(res.ambiguous) }) : '')
      + (res.same.length ? ' ' + t('ifc.in.same', { names: quoted(res.same) }) : '') + (res.egDiff ? ' ' + t('ifc.in.egdiff', { name: res.egDiff }) : '')
      + (res.graded.length ? ' ' + t('ifc.in.graded', { names: quoted(res.graded) }) : '') + (res.live.length ? ' ' + t('ifc.in.live', { names: quoted(res.live) }) : '') + (res.big?.length ? ' ' + t('ifc.in.big', { names: quoted(res.big) }) : '')
      + (res.alMoved.length ? ' ' + t('in.al.moved', { names: quoted(res.alMoved) }) : '') + (res.alProfiles.length ? ' ' + t('in.al.profile', { names: quoted(res.alProfiles) }) : '')   // option B: same-name alignments
      + (res.alFull.length ? ' ' + t('in.al.full', { names: quoted(res.alFull), max: MAX_MORE_PROFILES }) : '') + (res.alSame.length ? ' ' + t('in.al.same', { names: quoted(res.alSame) }) : '')
      + (r.georef?.crs ? ' ' + t('ifc.in.crs', { crs: r.georef.crs }) : ''));
    // the file's coordinate system is offered for the project, as LandXML open does
    if (crsName) ctx.crsOffer?.({ name: crsName, epsgCode: epsg ? Number(epsg[1]) : null, ogcWktCode: null, desc: '', local: r.georef.local || null }, file, p);   // local: its ground system
    else if (r.lx?.cs) ctx.crsOffer?.(r.lx.cs, file, p);   // only asks when the project has no system: another was refused (files-ui.js)
    pending = null;
  }

  dlg.addEventListener('change', (e) => { if (e.target.closest('[data-ifc-schema]')) showSchema(); });
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) dlg.close();
    else if (e.target.closest('[data-ifc-go]')) write();
    else if (e.target.closest('[data-ifc-open]')) { dlg.close(); ctx.openPicker?.(); }
  });
  dlg.addEventListener('close', () => ctx.refocus());
  inDlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { pending = null; inDlg.close(); } else if (e.target.closest('[data-ifc-in-ok]')) apply();
    else if (e.target.closest('[data-ifc-in-new]')) { const go = pending?.asNew; pending = null; inDlg.close(); go?.(); }
  });
  inDlg.addEventListener('close', () => { if (!inDlg.open) pending = null; ctx.refocus(); });
  /** The project as IFC without the dialog: the schema asked for, else the one last chosen here, else IFC 4.3. Same writer and download as the dialog's button. */
  async function exportNow(schema = null) {
    model = civilIfcModel(ctx.project(), { species: ctx.species?.() || null });
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch { /* storage blocked */ }
    return write(SCHEMAS.includes(schema) ? schema : SCHEMAS.includes(saved) ? saved : 'IFC4X3_ADD2');
  }
  return { exportDialog, exportNow, importFile, showImport };
}
