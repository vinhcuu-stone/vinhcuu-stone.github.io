'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { metrics, dimensions, parseDimensions, quoteMetrics, suggest } = require('../packing-inline.js');

// Exercise the same geometry engine as the browser without running its login or storage code.
const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const engine = page.slice(page.indexOf('function packBoxRaw('), page.indexOf('function packCalculateAndRender('));
const geometry = { getActivePort: () => ({}) };
vm.runInNewContext(engine, geometry);
global.computePackMetrics = geometry.computePackMetrics;
const stone = { name: '30 × 60 × 3 cm', unit: 'm2', qty: 320, crates: 20 };
const nz = { payloadKg: 20000 };
const korea = { payloadKg: 30000 };
const approx = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, JSON.stringify({ actual, expected }));

test('loading legacy data does not invent a port limit or change the item', () => {
  const original = structuredClone(stone);
  const port = Object.freeze({});
  const m = metrics(port, Object.freeze(stone));
  assert.equal(m.kg, 24960);
  assert.equal(m.limit, null);
  assert.equal(m.over, false);
  assert.equal(suggest(port, stone), null);
  assert.deepEqual(stone, original);
});

test('metric dimensions may be decimal and use ×, x or *, explicit units win', () => {
  const box = { shape: 'box', L: 30, W: 60, T: 3 };
  for (const s of ['30x60x3', '300 * 600 * T30', '300×600×30mm', '30×60×3 cm', 'tile 30x60x3 polished']) {
    assert.deepEqual(parseDimensions(s), box);
  }
  assert.equal(parseDimensions('20x30x1,5').T, 1.5);
  assert.deepEqual(parseDimensions('150*150*50', true), { shape: 'box', L: 15, W: 15, T: 5 });
  assert.deepEqual(parseDimensions('D500 x 50 mm'), { shape: 'circle', L: 50, W: 50, T: 5 });
  assert.deepEqual(parseDimensions('Ø50 × 3 cm'), { shape: 'circle', L: 50, W: 50, T: 3 });
  assert.equal(parseDimensions('D400'), null);
  assert.equal(parseDimensions('0x30x3'), null);
  assert.equal(parseDimensions('not specified'), null);
});

test('a port-specific specification takes precedence over the shared item', () => {
  const dims = { shape: 'box', L: 10, W: 20, T: 5 };
  const effective = { ...stone, ov: { packing: { dimensions: dims } } };
  assert.deepEqual(dimensions(nz, effective), dims);
  assert.equal(metrics(nz, effective).kg, 320 * 130);
  assert.equal(metrics(korea, stone).kg, 320 * 78);
  assert.equal(metrics(korea, stone).over, false);
  assert.equal(metrics(nz, stone).over, true);
  assert.equal(metrics({ ...nz, densityKg: 27 }, stone).kg, 320 * 81);
});

test('exactly at capacity is not overweight; a fraction above is', () => {
  const t5 = { ...stone, name: '10 × 20 × 5', qty: 100 };
  const port = { payloadKg: 13000 };
  assert.equal(metrics(port, t5).over, false);
  assert.equal(metrics(port, { ...t5, qty: 100.0001 }).over, true);
});

test('existing packages use whole pieces and only reduce the number of crates', () => {
  const cfg = { cL: 110, cW: 95, cH: 63 };
  const old = { ...stone, packing: cfg };
  const next = suggest(nz, old);
  assert.equal(next.piecesPerCrate, 88); // 16 m² / 0.18 m² per tile, rounded down.
  assert.equal(next.crates, 16);
  assert.equal(next.qty, 253.44);
  approx(next.kg, 19768.32);
  assert.deepEqual(next.packing, { ...cfg, piecesPerCrate: 88 });
  assert.equal(suggest(korea, { ...old, ...next }).crates, 16);
  assert.equal(old.packing.piecesPerCrate, undefined);
});

test('piece counts, circular products and measured crates are handled independently', () => {
  const item = { name: '10x20x5', unit: 'PCS', qty: 10000, crates: 20 };
  const next = suggest(nz, item);
  assert.equal(next.qty, 7500);
  assert.equal(next.crates, 15);
  approx(next.kg, 19500);
  const disc = { name: 'D500 T30', unit: 'PCS', qty: 1000, crates: 10 };
  approx(metrics(nz, disc).kg, 1000 * Math.PI * 0.25 * 0.25 * 78);
  const irregular = { name: 'Freeform', unit: 'plt', qty: 20, crates: 20,
    packing: { weightMode: 'per_crate', customWeightVal: 1250 } };
  assert.equal(suggest(nz, irregular).crates, 16);
  assert.equal(suggest(nz, irregular).kg, 20000);
});

test('unknown dimensions or impossible limits never turn into a zero-quantity proposal', () => {
  assert.equal(suggest(nz, { ...stone, name: 'Mixed slab' }), null);
  assert.equal(suggest(nz, { ...stone, crates: 0 }), null);
  assert.equal(suggest({ payloadKg: 1 }, stone), null);
  assert.equal(metrics(nz, { ...stone, name: 'unknown' }).kg, null);
  assert.equal(metrics(nz, { ...stone, name: 'unknown', unit: 'PCS' }).kg, null);
  assert.equal(metrics(nz, { ...stone, qty: Infinity }).kg, null);
  assert.equal(suggest(nz, { ...stone, qty: 0, crates: 0, packing: { cH: 9999 } }), null);
});

test('new item uses the actual geometry engine, port density and a complete crate', () => {
  const p = { ...nz, densityKg: 27 };
  const item = { unit: 'm2', dimensions: parseDimensions('30x60x3'), qty: 0, crates: 0 };
  const next = suggest(p, item);
  assert.ok(next && next.qty > 0 && next.crates > 0 && next.kg <= 20000);
  assert.ok(Number.isInteger(next.crates) && Number.isInteger(next.piecesPerCrate));
  approx(next.qty, next.crates * next.piecesPerCrate * 0.18);
  approx(next.kg, next.qty * 81);
  const old = { ...item, ...next };
  assert.deepEqual(suggest(p, old), next);
  assert.equal(suggest(p, { ...item, packing: { piecesPerCrate: 999999 } }), null);
});

test('quote defaults use the same calculation and respect explicit overrides', () => {
  assert.deepEqual(quoteMetrics(nz, stone), { kg: 24960, kgPerUnit: 78 });
  assert.deepEqual(quoteMetrics(nz, stone, { m2Cont: '250' }), { kg: 19500, kgPerUnit: 78 });
  assert.deepEqual(quoteMetrics(nz, stone, { sizeMm: '300x600x50' }), { kg: 41600, kgPerUnit: 130 });
  assert.deepEqual(quoteMetrics(nz, stone, { qty: '10', wtPerUnit: '80' }), { kg: 800, kgPerUnit: 80 });
  assert.equal(quoteMetrics(nz, stone, { kgCont: '19,840' }).kg, 19840);
});
