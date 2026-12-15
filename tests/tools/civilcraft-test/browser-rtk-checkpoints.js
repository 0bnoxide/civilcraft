/* SPDX-License-Identifier: Apache-2.0 */
/**
 * Run against a fresh, isolated local session. Start node devshell/serve.mjs --offline, then
 * playwright-cli open http://127.0.0.1:8000/
 * playwright-cli run-code --filename=tests/tools/civilcraft-test/browser-rtk-checkpoints.js
 */
async page => {
  const check = (ok, what) => { if (!ok) throw Error(what); };
  check(/^http:\/\/(127\.0\.0\.1|localhost):\d+\/$/.test(page.url()), 'Use the local dev shell');
  await page.waitForFunction(() => window.civilcraft?.project);
  const ids = await page.evaluate(async () => {
    const { byCode, crsFromEntry, loadCatalog } = await import('/assets/apps/civilcraft/dev/crs.js');
    await loadCatalog();
    const p = window.civilcraft.project;
    if (p.dirty || p.points.length || p.state.surface.tin || p.extraList().length) throw Error('Start with a new empty project');
    p.change('Synthetic grid', s => { s.units = 'm'; s.crs = crsFromEntry(byCode(26912)); });
    const flat = z => ({ name: 'Same <em>name</em>', faces: [[0, 1, 2]],
      pts: [[0, 0], [4, 0], [0, 4]].map(([x, y]) => ({ x, y, z })) });
    return [...p.addExtraSurfaces('Test TINs', [flat(0), flat(5)])];
  });
  const state = () => page.evaluate(() => {
    const p = window.civilcraft.project;
    const { saved, ...body } = p.toJSON();
    return [body, p.version, p.documentGeneration, p.pointsVersion, p.dirty, p.undoStack.length, p.redoStack.length];
  });
  const before = JSON.stringify(await state());
  const control = key => page.locator('#cv-rtk-' + key);
  const stale = async () => {
    check(await control('download').isDisabled(), 'Stale export');
    check(!await control('result').textContent(), 'Stale report');
  };
  const read = async code => {
    const csv = '# EPSG: ' + code + '\n# units: m\n# verticalDatum: level-A\n# noData: 0\n' +
      'Point,Easting,Northing,Elevation\nA,1,1,0.5\nB,2,1,0\nOUT,4,4,1';
    await control('file').setInputFiles({ name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.waitForFunction(() => !document.querySelector('#cv-rtk-independent').disabled);
    await stale();
    check(!await control('independent').isChecked(), 'Confirmation inherited');
  };
  const run = async () => {
    await control('surface-verticalDatum').fill('level-A');
    await control('independent').check();
    await control('run').click();
  };
  await page.getByRole('button', { name: 'Surface preflight', exact: true }).click();
  await page.locator('[data-rtk-open]').click();
  await control('target').selectOption(ids[0]);
  await read(26912);
  await run();
  const [download] = await Promise.all([page.waitForEvent('download'), control('download').click()]);
  let csv = '';
  for await (const part of await download.createReadStream()) csv += part.toString('utf8');
  check(csv.includes('A,1,1,0.5,0,-0.5,paired,6,' + ids[0] + ','), 'Zero surface or signed residual lost');
  check(csv.includes('B,2,1,0,,,no-data,7,') && csv.includes('OUT,4,4,1,,,outside,8,'), 'Exclusions lost');
  check(csv.includes(',3,1,-0.5,0.5,0.5,A,,surface.verticalDatum\r\n'), 'Wrong summary or provenance');
  await control('target').selectOption(ids[1]);
  await stale();
  await run();
  check((await control('result').textContent()).includes('4.5'), 'Wrong same-name TIN');
  check(!await control('result').locator('em').count(), 'Parsed input as markup');
  await read(26913);
  await run();
  await stale();
  check(await control('checkpoint-horizontalCrs').isDisabled(), 'Known CRS unlocked');
  check(JSON.stringify(await state()) === before, 'Checkpoint check changed the project or history');
  await read(26912);
  await run();
  await page.evaluate(() => window.civilcraft.project.change('Revision', s => { s.name = 'Revised'; }));
  await page.locator('[data-rtk-dialog]').waitFor({ state: 'detached' });
  return 'RTK checkpoints passed';
}
