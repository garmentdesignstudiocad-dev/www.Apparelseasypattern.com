'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dualSizeService = require('../services/dualSizeService');

test('Dual sizing mapping: all 11 owner-approved sizes', () => {
  const expected = [
    { alpha: 'XS', numeric: '38', display: 'XS (38)' },
    { alpha: 'S', numeric: '39', display: 'S (39)' },
    { alpha: 'M', numeric: '40', display: 'M (40)' },
    { alpha: 'L', numeric: '42', display: 'L (42)' },
    { alpha: 'XL', numeric: '44', display: 'XL (44)' },
    { alpha: '2XL', numeric: '46', display: '2XL (46)' },
    { alpha: '3XL', numeric: '48', display: '3XL (48)' },
    { alpha: '4XL', numeric: '50', display: '4XL (50)' },
    { alpha: '5XL', numeric: '52', display: '5XL (52)' },
    { alpha: '6XL', numeric: '54', display: '6XL (54)' },
    { alpha: '7XL', numeric: '56', display: '7XL (56)' }
  ];

  assert.equal(dualSizeService.SHIRT_DUAL_SIZES.length, 11);

  for (const exp of expected) {
    const entry = dualSizeService.findShirtEntry(exp.alpha);
    assert.ok(entry, `Entry for ${exp.alpha} must exist`);
    assert.equal(entry.numeric, exp.numeric);
    assert.equal(entry.display, exp.display);
    assert.equal(dualSizeService.displaySize(exp.alpha), exp.display);
    assert.equal(dualSizeService.displaySize(exp.numeric), exp.display);
    assert.equal(dualSizeService.numericDxfSize(exp.alpha), exp.numeric);
  }
});

test('XXL and 2XL alias resolution', () => {
  assert.equal(dualSizeService.canonicalSize('XXL'), '2XL');
  assert.equal(dualSizeService.canonicalSize('2XL'), '2XL');
  assert.equal(dualSizeService.canonicalSize('2XL / XXL'), '2XL');
  assert.equal(dualSizeService.displaySize('XXL'), '2XL (46)');
  assert.equal(dualSizeService.displaySize('2XL'), '2XL (46)');
  assert.equal(dualSizeService.numericDxfSize('XXL'), '46');
  assert.equal(dualSizeService.numericDxfSize('2XL'), '46');

  // Deduplication
  const deduped = dualSizeService.canonicalizeSizes(['2XL', 'XXL', 'M', '40']);
  assert.deepEqual(deduped, ['2XL', 'M']);
});

test('Exact numeric DXF file matching', () => {
  const product = { product_type: 'shirt' };

  // DXF mapped with numeric size 40 resolves for commercial size M
  assert.equal(dualSizeService.isSizeMatch('40', 'M', 'dxf', product), true);
  // DXF mapped with alphanumeric M resolves for commercial size M
  assert.equal(dualSizeService.isSizeMatch('M', 'M', 'dxf', product), true);
  // DXF mapped with 38 (XS) must NOT resolve for M
  assert.equal(dualSizeService.isSizeMatch('38', 'M', 'dxf', product), false);
  // DXF mapped with 42 (L) must NOT resolve for M
  assert.equal(dualSizeService.isSizeMatch('42', 'M', 'dxf', product), false);

  // All 11 numeric mappings
  const pairs = [
    ['38', 'XS'], ['39', 'S'], ['40', 'M'], ['42', 'L'], ['44', 'XL'],
    ['46', '2XL'], ['46', 'XXL'], ['48', '3XL'], ['50', '4XL'], ['52', '5XL'],
    ['54', '6XL'], ['56', '7XL']
  ];
  for (const [numeric, alpha] of pairs) {
    assert.equal(dualSizeService.isSizeMatch(numeric, alpha, 'dxf', product), true, `${numeric} must match ${alpha} for DXF`);
    assert.equal(dualSizeService.isSizeMatch(alpha, numeric, 'dxf', product), true, `${alpha} must match ${numeric} for DXF`);
  }
});

test('Validation for available sizes', () => {
  const product = { product_type: 'shirt' };
  const available = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', '6XL', '7XL'];

  assert.equal(dualSizeService.isValidSizeForProduct('M', available, product), true);
  assert.equal(dualSizeService.isValidSizeForProduct('40', available, product), true);
  assert.equal(dualSizeService.isValidSizeForProduct('XXL', available, product), true);
  assert.equal(dualSizeService.isValidSizeForProduct('2XL', available, product), true);
  assert.equal(dualSizeService.isValidSizeForProduct('46', available, product), true);
  assert.equal(dualSizeService.isValidSizeForProduct('32', available, product), false);
});
