#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
/**
 * test-civilcraft-hydro.mjs — CivilCraft 0.4 V19 + V20: catchments and the rational method, pipe sizing by Manning, the
 * hydraulic and energy grade lines (hydro.js), DOM-free, in Node.
 *
 *   node bin/test-civilcraft-hydro.mjs [--build dev|x.y] [--verbose]
 *
 * By hand: 1 acre = a 208.71 ft square, 1 ha = 100 m square; i(10 min) = 60 / 20^0.75 = 6.3442 in/h; a 12" pipe at 1 %
 * with n 0.013 carries 1.486/0.013 · 0.7854 · 0.25^(2/3) · 0.1 = 3.5628 cfs full (the usual table value 3.56) at 4.536 ft/s;
 * normal depth gives back its own flow; flows summed down two pipes with the longest time of concentration; sizing picks
 * 15" for 5 cfs at 1 %; part-full pipes have their HGL at invert + normal depth; a tailwater above the outlet's crown
 * makes it flow full and the HGL rises by the friction slope; an HGL above a rim is flagged; metric Q = CiA/360.
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const BUILD = arg('--build') || 'dev';
const VERBOSE = process.argv.includes('--verbose');
const APP = path.join(REPO, 'public_html/assets/apps/civilcraft', BUILD);
const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
registerHooks({
  resolve(spec, ctx, next) {
    const m = manifest.imports?.[spec];
    if (m) return { url: pathToFileURL(path.join(REPO, 'public_html', m)).href, shortCircuit: true };
    return next(spec, ctx);
  },
});
const mod = (f) => import(pathToFileURL(path.join(APP, f)).href);
const I18N = await mod('i18n.js');
I18N.init({ strings: JSON.parse(fs.readFileSync(path.join(APP, 'lang/en.json'), 'utf8')) });
const HY = await mod('hydro.js');
const PJ = await mod('project.js');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; console.log('  FAIL ' + m); } };
const near = (a, b, tol, m) => ok(Number.isFinite(a) && Math.abs(a - b) <= tol, `${m} (${a} vs ${b}, ±${tol})`);
const section = (s) => console.log('\n== ' + s);
const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

section('areas, intensity, Manning');
{
  near(HY.catchmentArea(sq(0, 0, Math.sqrt(43560)), 'ft'), 1, 1e-12, '1 acre'); near(HY.catchmentArea(sq(0, 0, 100), 'm'), 1, 1e-12, '1 hectare');
  const h = HY.cleanHydro(null, 'ft');
  near(HY.idf(10, h), 60 / Math.pow(20, 0.75), 1e-12, 'i(10 min) = 60 / 20^0.75'); near(HY.idf(10, h), 6.3442, 1e-4, '= 6.3442 in/h');
  const m = HY.manningFull(1, 0.01, 0.013, 'ft');
  near(m.Q, 3.5628, 1e-4, '12" at 1 %, n 0.013: 3.5628 cfs full'); near(m.V, 4.5363, 1e-4, 'at 4.536 ft/s');
  near(HY.manningFull(0.3, 0.01, 0.013, 'm').Q, (1 / 0.013) * (Math.PI * 0.09 / 4) * Math.pow(0.075, 2 / 3) * 0.1, 1e-12, '300 mm at 1 %: k = 1 in metres');
  const yn = HY.normalDepth(1, 1, 0.01, 0.013, 'ft');
  const pf = HY.partFull(yn, 1);
  near((1.486 / 0.013) * pf.A * Math.pow(pf.A / pf.P, 2 / 3) * 0.1, 1, 1e-6, `normal depth ${yn.toFixed(4)} ft gives back 1 cfs`);
  ok(yn > 0.33 && yn < 0.4, 'about 0.36 D for 28 % of full capacity');
  ok(HY.normalDepth(4, 1, 0.01, 0.013, 'ft') === null, 'more than the pipe carries at its best depth (≈ 3.83 cfs): null');
  near(HY.partFull(0.5, 1).A, Math.PI / 8, 1e-12, 'half full: half the area');
  const c = HY.cleanCatchment({ id: 'k3', name: 'A\u0007', pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 'x', y: 1 }, { x: 1, y: 1 }, { x: 0, y: 1 }], C: 2, tc: -1, to: 's1' });
  ok(c && c.name === 'A' && c.pts.length === 4 && c.C === 0.5 && c.tc === 10 && c.to === 's1', 'untrusted catchment: bad point dropped, C and tc defaulted');
  ok(HY.cleanCatchment({ pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }) === null, 'two corners: no catchment');
}

// S1 → S2 → S3 (outlet), 200 ft apart, 1 % each; catchments: 1 ac C 0.5 tc 10 at S1, 2 ac C 0.8 tc 15 at S2
function net(dia1 = 12, dia2 = 15) {
  const A1 = Math.sqrt(43560), A2 = Math.sqrt(2 * 43560);
  return {
    name: 'Storm', type: 'storm', rules: { minSlope: 0.005, minCover: 2, minDrop: 0.1 },
    structures: [{ id: 's1', name: 'S1', x: 0, y: 0, rim: 110, sumpDepth: 0, dia: 48 }, { id: 's2', name: 'S2', x: 200, y: 0, rim: 108, sumpDepth: 0, dia: 48 }, { id: 's3', name: 'S3', x: 400, y: 0, rim: 106, sumpDepth: 0, dia: 48 }],
    pipes: [{ id: 'p1', name: 'P1', from: 's1', to: 's2', dia: dia1, invUp: 105, invDn: 103 }, { id: 'p2', name: 'P2', from: 's2', to: 's3', dia: dia2, invUp: 102.6, invDn: 100.6 }],   // crowns matched (15" 0.25 ft lower + a 0.15 ft drop)
    catchments: [{ id: 'k1', name: 'A1', pts: sq(-300, 50, A1), C: 0.5, tc: 10, to: 's1' }, { id: 'k2', name: 'A2', pts: sq(100, 50, A2), C: 0.8, tc: 15, to: 's2' }],
    hydro: null,
  };
}

section('the rational method, summed downstream');
{
  const N = net();
  const f = HY.rationalFlows(N, 'ft');
  const p1 = f.pipes.get('p1'), p2 = f.pipes.get('p2');
  near(p1.CA, 0.5, 1e-12, 'P1 carries C·A = 0.5'); near(p1.tc, 10, 1e-12, 'at tc 10 min');
  near(p1.Q, 0.5 * 6.3442, 1e-3, 'Q1 = 0.5 × 6.344 = 3.172 cfs');
  const v1 = HY.manningFull(1, 0.01, 0.013, 'ft').V, t1 = 200 / v1 / 60;
  near(p1.travel, t1, 1e-9, `travel time in P1 = 200 ft / ${v1.toFixed(3)} ft/s = ${t1.toFixed(3)} min`);
  near(p2.CA, 0.5 + 1.6, 1e-12, 'P2 carries 0.5 + 0.8 × 2 = 2.1');
  near(p2.tc, Math.max(15, 10 + t1), 1e-9, 'at the longer time: max(15, 10 + travel) = 15 min');
  near(p2.Q, 2.1 * 60 / Math.pow(25, 0.75), 1e-9, 'Q2 = 2.1 × i(15)');
  const m = { ...N, catchments: [{ ...N.catchments[0], pts: sq(0, 0, 100) }], structures: N.structures, pipes: N.pipes };
  const fm = HY.rationalFlows({ ...m, hydro: { idf: { a: 1700, b: 12, c: 0.8 }, n: 0.013 } }, 'm');
  near(fm.pipes.get('p1').Q, (0.5 * 1 * (1700 / Math.pow(22, 0.8))) / 360, 1e-12, 'metric: Q = C·i·A / 360 m³/s');
  const loop = { ...N, pipes: [...N.pipes, { id: 'p3', name: 'P3', from: 's3', to: 's1', dia: 12, invUp: 100, invDn: 99 }] };
  ok(HY.rationalFlows(loop, 'ft').problems.some((q) => /loop/.test(q.msg)), 'a loop: said');
  ok(HY.rationalFlows({ ...N, catchments: [{ ...N.catchments[0], to: 'nope' }] }, 'ft').problems.some((q) => /drains to no structure/.test(q.msg)), 'a catchment with no outlet: said');
}

section('equivalent on-grade grates in metres and feet');
{
  const IN = await mod('inlet.js');
  const g = { Sx: 0.02, SL: 0.02, n: 0.016 }, ft = 0.3048;
  const grate = (units, scale) => IN.inletOnGrade('grate', { L: 0.6 * scale, W: 0.6 * scale, Vo: 0.8 * scale }, g, 0.1 * scale ** 3, { units });
  const m = grate('m', 1), us = grate('ft', 1 / ft);
  // HEC-22 (3rd ed.), 4-18 to 4-20. The triangular gutter gives V = 1.041057 m/s or 3.421476 ft/s with the rounded gutter constants.
  near(m.Rf, 0.928888, 1e-6, 'SI frontal interception'); near(m.Rs, 0.064887, 1e-6, 'SI side interception');
  near(us.Rf, 0.928288, 1e-6, 'US frontal interception'); near(us.Rs, 0.064688, 1e-6, 'US side interception');
  near(m.captured, 0.0442115, 1e-7, 'captured flow in m³/s');
  near(us.captured * ft ** 3, m.captured, 2e-5, 'equivalent capture in m³/s');
  near(us.bypass * ft ** 3, m.bypass, 2e-5, 'equivalent bypass in m³/s');
}

section('inlet capture at each pipe’s rainfall intensity');
{
  const IN = await mod('inlet.js'), n = net();
  n.structures[0].inlet = { ...IN.INLET_DEFAULTS(), clog: 0.9 };
  n.structures[1].x = 1000; n.structures[2].x = 1200;
  n.catchments = [{ ...n.catchments[0], pts: sq(0, 0, 200), C: 0.9 }];
  const f = HY.rationalFlows(n, 'ft', { velocity: () => 1 }), p1 = f.pipes.get('p1'), p2 = f.pipes.get('p2');
  const captured = f.inlets.get('s1').captured, expected = captured * p2.i / p1.i;
  near(p1.Q, captured, 1e-12, 'the first pipe carries the local capture');
  ok(captured > 0 && p2.i < p1.i && p2.Qr < f.inlets.get('s1').bypass, 'after 1000 ft the original bypass exceeds the gross rational flow');
  near(p2.Q, expected, 1e-12, 'without lateral inflow the captured share survives travel');
  near(HY.sizePipes(n, f)[1].Q, expected, 1e-12, 'sizing uses the downstream capture');
}
{
  // Two branches meet at S3. S1 sends its bypass across to S2, whose own catchment has a longer tc.
  const IN = await mod('inlet.js'), n = net();
  n.structures[0].inlet = { ...IN.INLET_DEFAULTS('m'), clog: 0.9, to: 's2' };
  n.structures[1].inlet = IN.INLET_DEFAULTS('m');
  n.catchments[0].pts = sq(0, 0, 100); n.catchments[1].pts = sq(0, 0, 50);
  n.pipes[0].to = 's3';
  n.structures.push({ id: 's4', x: 600, y: 0 });
  n.pipes.push({ id: 'p3', from: 's3', to: 's4' });
  const f = HY.rationalFlows(n, 'm', { velocity: () => 1 }), a = f.inlets.get('s1'), b = f.inlets.get('s2');
  const p2 = f.pipes.get('p2'), p3 = f.pipes.get('p3'), capturedCA = (0.2 + 0.5 * (1 - a.E)) * b.E;
  near(b.bypassIn, a.bypass, 1e-12, 'the receiving grate sees the actual bypass');
  near(p2.Q, capturedCA * p2.i / 360, 1e-12, 'the receiving pipe gains only the intercepted share');
  near(p3.Q, (0.5 * a.E + capturedCA) * p3.i / 360, 1e-12, 'the junction counts each intercepted share once');
}

section('only contributing pipes carry concentration time');
{
  const IN = await mod('inlet.js'), n = net();
  n.structures[1].x = 1000; n.structures[2].x = 1200;
  n.catchments = n.catchments.map((c, i) => ({ ...c, pts: sq(1000 * i, 0, 200), C: 0.9, tc: i ? 10 : 100 }));
  const run = () => HY.rationalFlows(n, 'ft', { velocity: () => 1 });
  const grate = { ...IN.INLET_DEFAULTS(), W: 10, Vo: 0, gutter: { Sx: 0.08, SL: 0.4, n: 0.009 } };
  n.structures[0].inlet = grate;
  const dry = run(), first = dry.pipes.get('p1'), second = dry.pipes.get('p2');
  ok(first.Q === 0 && first.Qr > 0 && dry.inlets.get('s1').captured === 0, 'complete splash-over leaves a dry pipe');
  near(second.tc, 10, 1e-12, 'the dry branch adds neither its 100 minutes nor its travel');
  near(second.Q, 5.243163, 1e-6, 'the local catchment retains its own design flow');
  ok(HY.sizePipes(n, dry)[1].dia === 15, 'the receiving pipe still needs 15 inches');
  n.structures[0].inlet = { ...grate, to: 's2' };
  near(run().pipes.get('p2').tc, 100, 1e-12, 'surface bypass carries the donor duration without parallel pipe travel');
  n.structures[0].inlet = { ...IN.INLET_DEFAULTS(), clog: 0.99 };
  const partial = run();
  ok(partial.pipes.get('p1').Q > 0, 'a heavily clogged inlet still captures runoff');
  near(partial.pipes.get('p2').tc, 100 + 1000 / 60, 1e-12, 'even a small capture carries its full travel time');

  // Near total splash-over, even a positive capture smaller than a rounding error in the gross flow is real.
  n.structures[0].inlet = { ...grate, Vo: dry.inlets.get('s1').V - (1 - 4e-15) / 0.09, clog: 0.99 };
  const tiny = run();
  ok(tiny.inlets.get('s1').captured > 0 && tiny.pipes.get('p1').Q > 0, 'retain a tiny positive capture without a cutoff');
  near(tiny.pipes.get('p2').tc, 100 + 1000 / 60, 1e-12, 'near-total bypass still carries travel time');

  // S1 passes both its local runoff and S4's surface bypass onward. Gross minus bypass can round above zero.
  n.structures[0].inlet = grate;
  n.structures.push({ id: 's4', x: -100, y: 0, inlet: { ...IN.INLET_DEFAULTS(), clog: 0.5, to: 's1' } });
  n.catchments.push({ id: 'k4', to: 's4', pts: sq(-100, 0, 76), C: 0.65, tc: 35 });
  const mixed = run();
  ok(mixed.inlets.get('s1').bypassIn > 0 && mixed.pipes.get('p1').Q === 0, 'complete bypass of mixed runoff leaves exactly zero');
  near(mixed.pipes.get('p2').tc, 10, 1e-12, 'no residual contribution from a dry relay');
  delete n.structures[3].inlet;
  n.pipes.push({ id: 'p4', from: 's4', to: 's1' });
  const through = run();
  near(through.pipes.get('p2').tc, 35 + 1100 / 60, 1e-12, 'incoming pipe runoff travels through a fully bypassing inlet');
}

section('recombined bypass at a pipe capacity boundary');
{
  const IN = await mod('inlet.js');
  // Fixtures tuned to 12-inch capacity and one representable step above it. Use the clean path as the exact control.
  for (const [length, C, tc, drop, clog] of [[364.31396289175956, 0.9, 60, 5, 0.3], [228.06340370244806, 0.8, 20, 6, 0.2]]) {
    const n = net(15, 12);
    n.structures[1].x = 1000; n.structures[2].x = 1200;
    n.pipes[0].invDn = n.pipes[0].invUp - drop;
    n.catchments = [{ ...n.catchments[0], C, tc, pts: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: length }, { x: 0, y: length }] }];
    const clean = HY.rationalFlows(n), dia = HY.sizePipes(n, clean)[1].dia;
    n.structures[0].inlet = { ...IN.INLET_DEFAULTS(), gutter: { Sx: 0.04, SL: 0.02, n: 0.016 }, W: 10, Vo: 10, clog, to: 's2' };
    const split = HY.rationalFlows(n);
    ok(split.inlets.get('s1').bypass > 0 && split.pipes.get('p1').Q > 0, 'both paths contribute');
    ok(split.pipes.get('p2').Q === clean.pipes.get('p2').Q, 'rejoining preserves the exact downstream flow');
    ok(HY.sizePipes(n, split)[1].dia === dia, `both select ${dia} inches`);
  }
}

section('duration carried by surface bypass');
{
  const IN = await mod('inlet.js'), n = net();
  n.structures[0].inlet = { ...IN.INLET_DEFAULTS(), clog: 0.9, to: 's2' };
  n.structures[1].inlet = { ...IN.INLET_DEFAULTS(), location: 'sag' };
  n.pipes = [{ ...n.pipes[1], id: 'q1' }];   // only S2 has a pipe, fed entirely by S1 over the surface
  for (const [tc, expected, dia] of [[30, 2.972877, 12], [10, 5.043594, 15]]) {
    n.catchments = [{ ...n.catchments[0], pts: sq(0, 0, 200), C: 0.9, tc }];
    const project = new PJ.Project();
    project.state.units = 'ft'; project.state.network = n;
    const reopened = PJ.Project.fromJSON(JSON.parse(JSON.stringify(project.toJSON()))).project.state.network;
    for (const network of [n, reopened]) {
      const f = HY.rationalFlows(network, 'ft', { velocity: () => 1 }), p = f.pipes.get('q1'), b = f.inlets.get('s2');
      near(b.captured, expected, 1e-6, `sag capture at ${tc} min`);
      near(p.tc, tc, 1e-12, 'no extra surface travel or reset to minimum tc');
      near(p.Q, b.captured, 1e-12, 'first pipe carries the sole contribution at its source duration');
      const size = HY.sizePipes(network, f)[0];
      ok(size.Q === p.Q && size.dia === dia, `sizing uses the same flow and selects ${dia} inches`);
    }
  }
}
{
  const IN = await mod('inlet.js'), n = net();
  const grate = (to) => ({ ...IN.INLET_DEFAULTS(), clog: 0.5, to });
  n.structures[0].inlet = grate('s2'); n.structures[1].inlet = grate('s3');
  n.structures[2].inlet = { ...IN.INLET_DEFAULTS(), location: 'sag' };
  n.structures.push({ id: 's4', x: 0, y: 200, inlet: grate('s2') }, { id: 's5', x: 520, y: 0 }, { id: 's6', x: 640, y: 0 });
  n.pipes = [{ id: 'p3', from: 's3', to: 's5' }, { id: 'p5', from: 's5', to: 's6' }];
  const [a, b] = n.catchments;
  a.tc = 30; b.C = 0; b.tc = 90;
  n.catchments.push({ ...a, id: 'k3', to: 's3', tc: 15 }, { ...a, id: 'k4', to: 's4', tc: 45 });
  const run = () => HY.rationalFlows(n, 'ft', { velocity: () => 1 });
  const f = run();
  near(f.pipes.get('p3').tc, 45, 1e-12, 'two donors and a dry relay retain the longest contributing duration');
  near(f.pipes.get('p5').tc, 47, 1e-12, 'only the 120 ft pipe adds two minutes');
  n.structures[2].inlet = { ...grate('s5'), clog: 1 };   // complete bypass in the inlet solver
  const blocked = run();
  near(blocked.pipes.get('p3').Q, 0, 1e-12, 'the blocked grate contributes nothing to its pipe');
  near(blocked.pipes.get('p5').tc, 45, 1e-12, 'the bare receiver gets the surface duration without the parallel pipe travel');
  delete n.structures[2].inlet;
  n.structures[3].inlet.location = 'sag';
  near(run().pipes.get('p3').tc, 30, 1e-12, 'a fully captured donor sends no duration');
  n.catchments[2].tc = 55;
  near(run().pipes.get('p3').tc, 55, 1e-12, 'a longer local duration still governs');
  b.C = 0.5;
  near(run().pipes.get('p3').tc, 90, 1e-12, 'a wet relay also forwards its own duration');
}

{
  const IN = await mod('inlet.js');
  // Full interception by a depressed grate or by the grate after a sweeper's curb opening.
  for (const [units, side, C, Lc] of [['ft', 35, 0.9], ['m', 10, 0.9], ['ft', 25, 0.25, 2.2], ['m', 10, 0.05, 0.72]]) {
    const n = net(), metric = units === 'm', inlet = { ...IN.INLET_DEFAULTS(units), to: 's2' };
    if (Lc) { inlet.kind = 'combined'; inlet.Lc = Lc; }
    else { inlet.gutter.W = inlet.W; inlet.gutter.a = metric ? 0.03 : 0.1; }
    n.structures[0].inlet = inlet;
    n.structures[1].inlet = { ...IN.INLET_DEFAULTS(units), location: 'sag' };
    n.pipes = [n.pipes[1]];
    n.catchments[0] = { ...n.catchments[0], pts: sq(0, 0, side), C, tc: 30 };
    n.catchments[1] = { ...n.catchments[1], pts: sq(125, 0, metric ? 100 : 200), C: 0.9, tc: 10 };
    const f = HY.rationalFlows(n, units), a = f.inlets.get('s1'), b = f.inlets.get('s2'), p = f.pipes.get('p2');
    ok(a.Eo === 1 && a.Rf === 1 && a.captured === a.arriving && a.bypass === 0, `${units} ${a.form} captures all inflow exactly`);
    ok(b.bypassIn === 0 && p.tc === 10 && HY.sizePipes(n, f, units)[0].dia === (metric ? 525 : 15), 'no phantom duration or smaller pipe');
    near(p.Q, b.own, 1e-12, 'the receiving sag keeps its local flow');
    if (!Lc) {
      const splash = IN.runInlet({ ...inlet, Vo: a.V - 1e-8 }, a.arriving, units);
      near(splash.bypass / a.arriving, (metric ? 0.295 : 0.09) * 1e-8, 1e-15, 'full width still permits splash-over');
    }
    inlet.clog = 1e-9;
    const partial = HY.rationalFlows(n, units), r = partial.inlets.get('s1');
    near(r.bypass / r.arriving, inlet.clog, 1e-15, 'small genuine bypass survives full frontal interception');
    ok(partial.pipes.get('p2').tc === 30, 'the contributing duration follows genuine bypass');
  }
}

section('sizing and the grade lines');
{
  const N = net(12, 12);
  N.catchments[1].C = 1; N.catchments[1].pts = sq(100, 50, Math.sqrt(0.6 * 43560));
  const f = HY.rationalFlows(N, 'ft');
  // P2: CA 0.5 + 0.6 = 1.1 at i(15) → 4.28 cfs: more than a 12" carries at 1 % (3.56) → 15"
  const sz = HY.sizePipes(N, f, 'ft');
  ok(sz.find((x) => x.id === 'p1').dia === 12 && sz.find((x) => x.id === 'p2').dia === 15, 'sized: P1 12" (3.17 cfs), P2 15" (' + f.pipes.get('p2').Q.toFixed(2) + ' cfs)');
  ok(sz.every((x) => x.ok && x.cap >= x.Q), 'every size carries its flow');
  const big = HY.sizePipes(N, { ...f, pipes: new Map([['p1', { ...f.pipes.get('p1'), Q: 1000 }]]) }, 'ft');
  ok(big[0].dia === 72 && !big[0].ok, '1,000 cfs: the largest size, not ok');
  // part full everywhere with the sizes in place
  const N2 = { ...N, pipes: N.pipes.map((p) => ({ ...p, dia: sz.find((x) => x.id === p.id).dia })) };
  const f2 = HY.rationalFlows(N2, 'ft');
  const hg = HY.hydraulicGrade(N2, f2, 'ft');
  const g1 = hg.pipes.get('p1');
  near(g1.hglUp, 105 + g1.yn, 1e-12, 'P1 part full: HGL at its top = invert + normal depth'); near(g1.hglDn, Math.max(103 + g1.yn, hg.structs.get('s2').hgl), 1e-12, 'at its foot: its normal depth or S2’s water, whichever is higher (backwater)');
  near(g1.eglUp - g1.hglUp, g1.V * g1.V / (2 * 32.174), 1e-12, 'EGL = HGL + V²/2g');
  ok(!g1.full && !hg.problems.length, 'nothing full, nothing flooded');
  near(hg.structs.get('s2').hgl, hg.pipes.get('p2').hglUp + 0.5 * hg.pipes.get('p2').V ** 2 / (2 * 32.174), 1e-12, 'S2 = P2’s top HGL + 0.5 V²/2g');
  // a tailwater above the outlet pipe's crown: P2 flows full and its HGL rises by Sf × L
  const N3 = { ...N2, hydro: { tailwater: 103 } };
  const hg3 = HY.hydraulicGrade(N3, HY.rationalFlows(N3, 'ft'), 'ft');
  const g2 = hg3.pipes.get('p2');
  ok(g2.full && hg3.problems.some((q) => /P2 flows full/.test(q.msg)), 'tailwater 103 (P2’s crown at the outlet 101.85): P2 flows full, said');
  near(g2.hglDn, 103, 1e-12, 'its HGL at the outlet = the tailwater');
  near(g2.hglUp, Math.max(103 + g2.Sf * 200, 102.6 + 1.25), 1e-9, 'and at its top: up by Sf × 200 ft (or at its crown)');
  const N4 = { ...N2, structures: N2.structures.map((s) => (s.id === 's2' ? { ...s, rim: 103.5 } : s)), hydro: { tailwater: 104 } };
  ok(HY.hydraulicGrade(N4, HY.rationalFlows(N4, 'ft'), 'ft').problems.some((q) => /above the rim at S2/.test(q.msg)), 'tailwater 104 against a 103.5 rim at S2: flooding said');
}

section('the project file');
{
  const p = new PJ.Project();
  p.change('net', (s) => { s.network = { ...net(), hydro: { idf: { a: 70, b: 12, c: 0.8 }, n: 0.012, kj: 0.3, tailwater: 101 } }; });
  const q = PJ.Project.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))).project;
  ok(q.state.network.catchments.length === 2 && q.state.network.catchments[1].C === 0.8 && q.state.network.catchments[0].to === 's1', 'catchments kept');
  ok(q.state.network.hydro.idf.a === 70 && q.state.network.hydro.n === 0.012 && q.state.network.hydro.tailwater === 101, 'hydrology settings kept');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
