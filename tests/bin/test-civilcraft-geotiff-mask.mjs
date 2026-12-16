#!/usr/bin/env node
/* SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public_html');
const app = path.join(root, 'assets/apps/civilcraft/dev');
const json = (file) => JSON.parse(fs.readFileSync(path.join(app, file), 'utf8'));
const { imports } = json('manifest.json');
registerHooks({ resolve(spec, ctx, next) {
  return imports[spec] ? { url: pathToFileURL(path.join(root, imports[spec])).href, shortCircuit: true } : next(spec, ctx);
} });
const mod = (file) => import(pathToFileURL(path.join(app, file)).href);
(await mod('i18n.js')).init({ strings: json('lang/en.json') });
(await mod('crs.js')).setCatalog(json('crs-db.json'));
const { openRaster, readWindow, sampleStats } = await mod('raster.js');
const { gridTin } = await mod('terrain.js');
const { NODATA, writeDemTiff } = await mod('geotiff-write.js');

// The GeoTIFF blob adapter uses the browser's FileReader.
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((result) => { this.result = result; this.onload?.(); },
      (error) => { this.error = error; this.onerror?.(error); });
  }
  abort() { this.onabort?.(); }
};

async function dem(width, height, values, { tiled = false, nodata = false } = {}) {
  const bytes = Buffer.from(await writeDemTiff({
    width, height, values, gt: [500000, 1, 0, 5000000, 0, -1], epsg: 26915, tiled, tile: 16,
  }));
  if (!nodata) {
    const ifd = bytes.readUInt32LE(4), count = bytes.readUInt16LE(ifd);
    const first = ifd + 2, next = first + count * 12;
    let entry = first;
    while (entry < next && bytes.readUInt16LE(entry) !== 42113) entry += 12;
    assert.ok(entry < next, 'writer includes GDAL_NODATA');
    bytes.copy(bytes, entry, entry + 12, next + 4);
    bytes.writeUInt16LE(count - 1, ifd);
  }
  return bytes;
}

/** Append a classic TIFF directory containing packed, deflated mask samples. */
function maskIFD(base, width, height, holes, { tiled = false, subtype = 4, fillOrder = 1 } = {}) {
  const blockWidth = tiled ? 16 : width, blockHeight = tiled ? 16 : 7;
  const stride = Math.ceil(blockWidth / 8), blocks = [];
  for (let y = 0; y < height; y += blockHeight) for (let x = 0; x < width; x += blockWidth) {
    const rows = tiled ? blockHeight : Math.min(blockHeight, height - y);
    const bits = Buffer.alloc(rows * stride);
    for (let r = 0; r < Math.min(rows, height - y); r++) for (let c = 0; c < Math.min(blockWidth, width - x); c++) {
      const bit = fillOrder === 1 ? 0x80 >> (c & 7) : 1 << (c & 7);
      if (!holes.has((y + r) * width + x + c)) bits[r * stride + (c >> 3)] |= bit;
    }
    blocks.push(fillOrder === 1 ? deflateSync(bits) : bits);
  }
  const n = blocks.length, ifdAt = base.length + (base.length & 1);
  const tags = [
    [254, 4, 1, subtype], [256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, 1], [259, 3, 1, fillOrder === 1 ? 8 : 1],
    [262, 3, 1, subtype & 4 ? 4 : 1], [266, 3, 1, fillOrder], [277, 3, 1, 1], [284, 3, 1, 1],
    ...(tiled ? [[322, 4, 1, blockWidth], [323, 4, 1, blockHeight]] : [[278, 4, 1, blockHeight]]),
  ];
  const tablesAt = ifdAt + 2 + (tags.length + 2) * 12 + 4;
  let pixelAt = tablesAt + (n > 1 ? n * 8 : 0);
  tags.push([tiled ? 324 : 273, 4, n, n === 1 ? pixelAt : tablesAt],
    [tiled ? 325 : 279, 4, n, n === 1 ? blocks[0].length : tablesAt + 4 * n]);
  tags.sort((a, b) => a[0] - b[0]);
  const result = Buffer.alloc(pixelAt + blocks.reduce((size, block) => size + block.length + (block.length & 1), 0));
  base.copy(result);
  let dir = result.readUInt32LE(4);
  let link;
  do { link = dir + 2 + result.readUInt16LE(dir) * 12; dir = result.readUInt32LE(link); } while (dir);
  result.writeUInt32LE(ifdAt, link);
  result.writeUInt16LE(tags.length, ifdAt);
  tags.forEach(([tag, type, count, value], i) => {
    const entry = ifdAt + 2 + i * 12;
    result.writeUInt16LE(tag, entry); result.writeUInt16LE(type, entry + 2);
    result.writeUInt32LE(count, entry + 4); result.writeUInt32LE(value, entry + 8);
  });
  blocks.forEach((block, i) => {
    if (n > 1) {
      result.writeUInt32LE(pixelAt, tablesAt + i * 4);
      result.writeUInt32LE(block.length, tablesAt + (n + i) * 4);
    }
    block.copy(result, pixelAt);
    pixelAt += block.length + (block.length & 1);
  });
  return result;
}

/** Use the space freed by GDAL_NODATA to attach the appended directories as SubIFDs. */
function asSubIFDs(bytes, layout) {
  const ifd = bytes.readUInt32LE(4), count = bytes.readUInt16LE(ifd);
  const end = ifd + 2 + count * 12, children = [];
  let child = bytes.readUInt32LE(end);
  bytes.writeUInt32LE(0, end);
  while (child) {
    children.push(child);
    const link = child + 2 + bytes.readUInt16LE(child) * 12;
    child = bytes.readUInt32LE(link);
    if (layout === 'array') bytes.writeUInt32LE(0, link);
  }
  if (layout === 'chain') children.length = 1;
  let tag = ifd + 2;
  while (tag < end && bytes.readUInt16LE(tag) < 330) tag += 12;
  bytes.copy(bytes, tag + 12, tag, end + 4);
  bytes.writeUInt16LE(count + 1, ifd);
  bytes.writeUInt16LE(330, tag);
  bytes.writeUInt16LE(13, tag + 2);
  bytes.writeUInt32LE(children.length, tag + 4);
  bytes.writeUInt32LE(children.length === 1 ? children[0] : bytes.length, tag + 8);
  if (children.length === 1) return bytes;
  const offsets = Buffer.alloc(children.length * 4);
  children.forEach((child, i) => offsets.writeUInt32LE(child, i * 4));
  return Buffer.concat([bytes, offsets]);
}

const open = (bytes) => openRaster(new File([bytes], 'synthetic.tif'));
const flat = (width, height) => new Float32Array(width * height).fill(100);

test('a 5 × 5 mask-only DEM leaves a grid TIN hole and retains a valid zero', async () => {
  const values = flat(5, 5);
  values[6] = values[12] = 0;
  const src = await open(maskIFD(await dem(5, 5, values), 5, 5, new Set([12])));
  assert.equal(src.nodata, null);
  const grid = await readWindow(src);
  assert.equal(grid.z[12], NaN, 'the masked zero is NoData');
  assert.equal(grid.z[6], 0, 'an unmasked zero is an elevation');
  const { pts, faces, skipped } = gridTin(grid, src, { fn: (x, y) => [x, y] });
  assert.deepEqual([pts.length, faces.length, skipped], [24, 26, 6]);
  assert.equal(pts.some(({ x, y }) => x === 500002.5 && y === 4999997.5), false);
});

test('numeric NoData and unmasked zero still work without an internal mask', async () => {
  const values = flat(5, 5);
  values[6] = 0;
  values[12] = NODATA;
  let raster = await readWindow(await open(await dem(5, 5, values, { nodata: true })));
  assert.equal(raster.z[12], NaN);
  assert.equal(raster.z[6], 0);
  values[12] = 0;
  raster = await readWindow(await open(await dem(5, 5, values)));
  assert.equal(raster.z[12], 0);
});

for (const tiled of [false, true]) test((tiled ? 'tiled' : 'striped') + ' full, cropped and decimated reads align by pixel', async () => {
  const width = 35, height = 35;
  const values = Float32Array.from({ length: width * height }, (_, i) => i + 1);
  const holes = new Set([4 * width + 5, 7 * width + 8, 18 * width + 17, 19 * width + 17]);
  values[7 * width + 11] = values[34 * width + 33] = 0;
  values[19 * width + 20] = NODATA;
  const src = await open(maskIFD(await dem(width, height, values, { tiled, nodata: true }), width, height, holes, { tiled }));
  for (const read of [
    { c0: 0, r0: 0, c1: width, r1: height, step: 1 },
    { c0: 14, r0: 13, c1: 22, r1: 25, step: 1 },
    { c0: 2, r0: 4, c1: width, r1: height, step: 3 },
    { c0: 1, r0: 2, c1: width, r1: height, step: 16 },
  ]) {
    const expected = [];
    for (let r = read.r0; r < read.r1; r += read.step) for (let c = read.c0; c < read.c1; c += read.step) {
      const i = r * width + c;
      expected.push(holes.has(i) || values[i] === NODATA ? NaN : values[i]);
    }
    const actual = (await readWindow(src, read)).z;
    assert.equal(actual.length, expected.length, JSON.stringify(read));
    const wrong = actual.findIndex((z, i) => !Object.is(z, expected[i]));
    assert.equal(wrong, -1, JSON.stringify(read) + ' sample ' + wrong + ' saw ' + actual[wrong] + ', expected ' + expected[wrong]);
  }
});

test('a reduced mask and a following image’s mask cannot replace the selected image’s mask', async () => {
  const base = maskIFD(await dem(5, 5, flat(5, 5)), 3, 3, new Set([0]), { subtype: 5 });
  const paired = await readWindow(await open(maskIFD(base, 5, 5, new Set([12]))));
  assert.equal(paired.z[0], 100);
  assert.equal(paired.z[12], NaN);
  const later = maskIFD(base, 5, 5, new Set(), { subtype: 0 });
  const unpaired = await readWindow(await open(maskIFD(later, 5, 5, new Set([12]))));
  assert.equal(unpaired.z[12], 100);
});

test('the selected image can reference a mask through SubIFD arrays and chains', async () => {
  const values = flat(5, 5);
  values[6] = values[12] = 0;
  for (const layout of ['single', 'array', 'chain', 'both']) {
    const primary = await dem(5, 5, values);
    const base = layout === 'single' ? primary : maskIFD(primary, 3, 3, new Set([0]), { subtype: 5 });
    const src = await open(asSubIFDs(maskIFD(base, 5, 5, new Set([12])), layout));
    const { z } = await readWindow(src);
    assert.equal(z[0], 100);
    assert.equal(z[6], 0);
    assert.equal(z[12], NaN, layout);
  }
});

test('a mask with reversed bit order is refused before reading elevation samples', async () => {
  const base = await dem(5, 5, flat(5, 5));
  await assert.rejects(open(maskIFD(base, 5, 5, new Set([12]), { fillOrder: 2 })), /validity mask.*bit order/i);
});

test('wrong-size and duplicate full-resolution masks are reported', async () => {
  const base = await dem(5, 5, flat(5, 5));
  await assert.rejects(open(maskIFD(base, 4, 5, new Set([0]))), /validity mask.*dimensions/i);
  const first = maskIFD(base, 5, 5, new Set([0]));
  await assert.rejects(open(maskIFD(first, 5, 5, new Set([12]))), /multiple.*validity masks/i);
});

test('the masked elevation preview samples valid elevations despite stale embedded statistics', async () => {
  const width = 257, height = 5, values = flat(width, height);
  values[0] = 1000;
  values[width * 2] = 0;
  const base = await dem(width, height, values);
  const ifd = base.readUInt32LE(4), end = ifd + 2 + base.readUInt16LE(ifd) * 12;
  let entry = ifd + 2;
  while (entry < end && base.readUInt16LE(entry) !== 42112) entry += 12;
  assert.ok(entry < end, 'writer includes GDAL_METADATA');
  const metadata = Buffer.from('<GDALMetadata><Item name="STATISTICS_MINIMUM">0</Item><Item name="STATISTICS_MAXIMUM">1000</Item></GDALMetadata>\0');
  base.writeUInt32LE(metadata.length, entry + 4);
  base.writeUInt32LE(base.length, entry + 8);
  const cached = Buffer.concat([base, metadata]);
  assert.deepEqual(await sampleStats(await open(cached)), { min: 0, max: 1000, sampled: false });
  const src = await open(maskIFD(cached, width, height, new Set([0])));
  assert.deepEqual(await sampleStats(src), { min: 0, max: 100, sampled: true });
});

test('valid zeros survive with a mask unless zero itself is the numeric NoData value', async () => {
  const values = flat(5, 5);
  values[0] = 0;
  values[4] = NODATA;
  values[12] = 145;
  const bytes = await dem(5, 5, values, { nodata: true });
  const src = await open(maskIFD(bytes, 5, 5, new Set([12])));
  const { z } = await readWindow(src, { step: 2 });
  assert.deepEqual([z[0], z[2], z[4]], [0, NaN, NaN]);

  // Inline the two-byte ASCII tag "0\0" in the writer's GDAL_NODATA entry.
  const dir = bytes.readUInt32LE(4), end = dir + 2 + bytes.readUInt16LE(dir) * 12;
  let entry = dir + 2;
  while (entry < end && bytes.readUInt16LE(entry) !== 42113) entry += 12;
  assert.ok(entry < end);
  bytes.writeUInt32LE(2, entry + 4);
  bytes.writeUInt32LE(0x30, entry + 8);
  const zero = await open(maskIFD(bytes, 5, 5, new Set([12])));
  assert.equal(zero.nodata, 0);
  assert.equal((await readWindow(zero)).z[0], NaN);
});

test('a map image bypasses elevation mask validation and keeps its pixels', async () => {
  const { readGeoImage, probeTiff } = await mod('raster.js');
  // Reuse the georeferencing, but make the strip a 2 x 2, 8-bit grayscale image.
  const bytes = Buffer.from(await writeDemTiff({
    width: 2, height: 2, values: flat(2, 2), gt: [10, 1, 0, 20, 0, -1], tiled: false, compress: 'none',
  }));
  const dir = bytes.readUInt32LE(4), end = dir + 2 + bytes.readUInt16LE(dir) * 12;
  for (let entry = dir + 2; entry < end; entry += 12) {
    const tag = bytes.readUInt16LE(entry);
    if (tag === 258) bytes.writeUInt16LE(8, entry + 8);    // BitsPerSample
    if (tag === 339) bytes.writeUInt16LE(1, entry + 8);    // SampleFormat
    if (tag === 279) bytes.writeUInt32LE(4, entry + 8);    // StripByteCounts
    if (tag === 273) bytes.set([0, 50, 100, 255], bytes.readUInt32LE(entry + 8));
  }
  const file = new File([maskIFD(bytes, 2, 2, new Set([1]), { fillOrder: 2 })], 'map.tif');
  assert.equal((await probeTiff(file)).image, true);
  const { rgba, bbox } = await readGeoImage(file);
  assert.deepEqual(bbox, [10, 18, 12, 20]);
  assert.deepEqual([...rgba], [0, 0, 0, 255, 50, 50, 50, 255, 100, 100, 100, 255, 255, 255, 255, 255]);
});

test('classic USGS .dem dispatch preserves north-first rows, zero, void and stride', async () => {
  const header = Buffer.alloc(1024, 32);
  const field = (col, length, value) => header.write(String(value).padStart(length), col - 1, length, 'ascii');
  [1, 1, 1, 15].forEach((v, i) => field(145 + 6 * i, 6, v)); // level, pattern, UTM, zone
  [2, 2, 4].forEach((v, i) => field(529 + 6 * i, 6, v)); // horizontal and vertical metres, four sides
  [500000, 5000000, 500000, 5000002, 500002, 5000002, 500002, 5000000, 0, 9]
    .forEach((v, i) => field(547 + 24 * i, 24, v + '.0D+00'));
  for (const col of [817, 829, 841]) field(col, 12, '1.0D+00');
  const columns = ['7 4 0', '8 -32767 2', '9 6 3'].map((z, i) =>
    [1, i + 1, 3, 1, 500000 + i, 5000000, 0, 0, 9, z].join(' '));
  const src = await openRaster([new File([header, columns.join('\n')], 'synthetic.dem')]);
  assert.deepEqual([src.kind, src.width, src.height, src.cell], ['dem', 3, 3, 1]);
  assert.deepEqual([...(await readWindow(src)).z], [0, 2, 3, 4, NaN, 6, 7, 8, 9]);
  assert.deepEqual([...(await readWindow(src, { step: 2 })).z], [0, 3, 7, 9]);
  assert.deepEqual(await sampleStats(src), { min: 0, max: 9, sampled: false });
});
