#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
// Run with the devshell vendor files, playwright-core and Chromium installed.
// node tests/tools/civilcraft-test/browser-reference-start.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { start } from '../../../devshell/serve.mjs';

const road = {
  id: 'a1', name: 'Main', start: 0, pis: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
  pvis: [{ sta: 0, z: 100 }, { sta: 1000, z: 105 }],
  sampling: { step: 200, left: 31, right: 47, extra: [350, 650] },
  corridor: { on: true, from: 200, to: 800 },
};
const file = {
  format: 'civilcraft-project', version: 2, units: 'm',
  alignments: [{ ...road, ref: { id: 'a7', name: 'Main', file: 'source.civilcraft' } }],
  offsetAlignments: [{ id: 'oa1', name: 'Offset', parent: 'a1', from: 100, to: 900, hz: [{ sta: 100, off: 12 }, { sta: 900, off: 12 }] }],
};

const server = await start({ port: 0, offline: true });
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: 'chromium', headless: true });
  for (const grid of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    await page.route('**/*', (r) => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    await page.goto(origin + '/?lang=en');
    await page.waitForFunction(() => window.civilcraft?.project);
    await page.evaluate(async ({ file, grid }) => {
      if (!grid) {
        window.ccPropGrid = null;
        file.alignments[0].eqs = [{ internal: 400, back: 400, ahead: 1400 }];
      }
      await civilcraft.openText(JSON.stringify(file), 'local.civilcraft');
      const p = civilcraft.project;
      p.change('Local width', (s) => { s.alignments[0].sampling.left = 32; });
      p.undo();
      civilcraft.select({ kind: 'alignment', id: 'a1' });
    }, { file, grid });
    const snapshot = () => page.evaluate(() => {
      const p = civilcraft.project;
      return { state: p.state, version: p.version, undo: p.undoStack.length, redo: p.redoStack.length };
    });
    const before = await snapshot();
    assert.equal(before.redo, 1);
    const input = page.locator(grid ? '[data-props] [data-pg-row="start"]' : '#cv-al-start');
    const original = await input.inputValue();
    await input.fill('0+500');
    await input.press(grid ? 'Enter' : 'Tab');
    assert.deepEqual(await snapshot(), before, 'a refused start edit leaves the project and its history untouched');
    assert.match(await page.locator('[data-status]').innerText(), /Main.*read-only/);
    assert.equal(await input.inputValue(), original);
    assert.equal(await page.evaluate(() => {
      const p = civilcraft.project;
      p.redo();
      return p.state.alignments[0].sampling.left;
    }), 32, 'redo still applies the local sample width');
    await page.close();
    console.log('PASS reference Start refusal (' + (grid ? 'grid' : 'form') + ')');
  }
} finally {
  await browser?.close();
  server.close();
}
