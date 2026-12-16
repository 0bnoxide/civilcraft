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
    p.setTin('Survey', { pts: [[0, 0], [10, 0], [0, 10], [10, 10]].map(([x, y]) => ({ x, y, z: 100 })),
      faces: [[0, 1, 3], [0, 3, 2]] });
    p.change('Add platform to existing ground', s => {
      s.features = [{ id: 'f1', name: 'Platform', closed: true, use: 'off',
        pts: [[3, 3], [7, 3], [7, 7], [3, 7]].map(([x, y]) => ({ x, y, z: 108 })) }];
      s.terrains = [{ id: 'tn1', name: 'Platform', use: 'existing', on: true, features: ['f1'], boundary: 'f1', points: [], holes: [] }];
    });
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
  const observations = '# noData: 0\nPoint,Easting,Northing,Elevation\nA,1,1,0.5\nB,2,1,0\nOUT,4,4,1';
  const read = async (code, body = observations) => {
    const csv = '# EPSG: ' + code + '\n# units: m\n# verticalDatum: level-A\n' + body;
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
  const downloadCsv = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), control('download').click()]);
    const chunks = [];
    for await (const part of await download.createReadStream()) chunks.push(part);
    return Buffer.concat(chunks).toString('utf8');
  };
  await page.getByRole('button', { name: 'Surface preflight', exact: true }).click();
  await page.locator('[data-rtk-open]').click();
  await control('target').selectOption(ids[0]);
  await read(26912);
  await run();
  const csv = await downloadCsv();
  check(csv.includes('A,1,1,0.5,0,-0.5,paired,6,' + ids[0] + ','), 'Zero surface or signed residual lost');
  check(csv.includes('B,2,1,0,,,no-data,7,') && csv.includes('OUT,4,4,1,,,outside,8,'), 'Exclusions lost');
  check(csv.includes(',3,1,-0.5,0.5,0.5,A,,surface.verticalDatum\r\n'), 'Wrong summary or provenance');
  await control('target').selectOption(ids[1]);
  await stale();
  await run();
  check((await control('result').textContent()).includes('4.5'), 'Wrong same-name TIN');
  check(!await control('result').locator('em').count(), 'Parsed input as markup');
  check(await control('noData').isDisabled() && await control('noData').inputValue() === '0', 'Lost file-only NoData');
  await read(26912, "Point,E,N,Z,Origin\n=1+1,1,1,1,rtk\n'=1+1,2,1,2,rtk\nSELF,1,1,3,calculated");
  await page.locator('[data-rtk-dialog] summary').click();
  await control('noData').fill('0');
  await run();
  await control('target').selectOption(ids[0]);
  await stale();
  check(await control('noData').inputValue() === '', 'Shared NoData carried to another TIN');
  await control('uncertaintyUnit').selectOption('mm');
  await control('uncertainty').fill('1e-400');
  await run();
  check(await control('download').isDisabled() && await control('message').isVisible(), 'Underflow accepted as zero');
  await control('uncertainty').fill('0');
  await run();
  const mixed = await downloadCsv();
  check(mixed.includes('run_rtk_independence_confirmed') && mixed.includes(',not-independent,'), 'Run-level column or exclusion lost');
  check((await control('independent').locator('..').textContent()).includes('this run'), 'Run-level confirmation unclear');
  check(mixed.includes("checkpoint,'=1+1,1,1,1,0,-1,paired,") && mixed.includes("checkpoint,''=1+1,2,1,2,0,-2,paired,"), 'IDs or valid zero surface lost');
  check(mixed.includes(",true,0,mm,3,2,-1.5,") && mixed.includes(",2,''=1+1,"), 'Zero uncertainty or maximum ID lost');
  const manyRows = 'Point,E,N,Z\n' + Array.from({ length: 20_001 }, (_, i) => i + ',1,1,0').join('\n');
  for (const [buffer, limit] of [[Buffer.alloc(4 * 1024 * 1024 + 1, 32), '4 MiB'], [Buffer.from(manyRows), '20,000']]) {
    await control('file').setInputFiles({ name: 'oversize.csv', mimeType: 'text/csv', buffer });
    await page.locator('#cv-rtk-message.is-error').waitFor();
    await stale();
    check(await control('independent').isDisabled() && (await control('message').textContent()).includes(limit), 'Missing limit ' + limit);
  }
  await control('target').selectOption('eg');
  await read(26912, 'Point,E,N,Z\n001,3.5,3.5,108\n002,5,5,108\ncontrol,0,0,100');
  await run();
  check(await control('download').isEnabled(), 'Stored TIN comparison unavailable with added terrain');
  const survey = await downloadCsv();
  check(survey.includes('001,3.5,3.5,108,100,-8,paired,5,eg,') && survey.includes('002,5,5,108,100,-8,paired,6,eg,'), 'Wrong stored TIN');
  check((await page.locator('[data-rtk-dialog]').textContent()).includes('excludes added terrain'), 'Missing stored TIN scope');
  await control('target').selectOption('tn1');
  await stale();
  await run();
  const platform = await downloadCsv();
  check(platform.includes('001,3.5,3.5,108,108,0,paired,5,tn1,') && platform.includes('control,0,0,100,,,outside,7,tn1,'), 'Wrong terrain');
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
