// Isolated MongoMemoryServer + headless Chrome verification for automatic numeric
// size mapping, manual overrides, Reset to Default, unknown labels, private DXF matching,
// legacy single-file / mapping-mismatch publish resolution, and image-only updates.
require('./isolatedTestGuard');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const id = 'auto-size-' + Date.now();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-auto-size-'));
const mediaRoot = path.resolve(__dirname, '../private/verification/isolated-media', id);

Object.assign(process.env, {
  AEP_ISOLATED_MEDIA_TEST: '1',
  AEP_MEDIA_TEST_ID: id,
  MONGOMS_RUNTIME_DOWNLOAD: 'false',
  NODE_ENV: 'development',
  PATTERN_FILES_DIR: tmpDir,
  NOTIFICATIONS_WORKER_ENABLED: 'false',
  SESSION_SECRET: 'auto-size-test-secret',
  ADMIN_USERNAME: 'autosize-admin',
  ADMIN_PASSWORD: 'autosize-admin-password',
  SMTP_HOST: '',
  RAZORPAY_KEY_ID: '',
  RAZORPAY_KEY_SECRET: ''
});

const dual = require('../services/dualSizeService');
const delivery = require('../services/digitalDeliveryService');

let mongo;
let server;
let browser;

(async () => {
  // 1. Unit assertions on default mapping & duplicate prevention
  const expectedDefaults = [
    ['XS', '38'], ['S', '39'], ['M', '40'], ['L', '42'], ['XL', '44'],
    ['2XL', '46'], ['XXL', '46'], ['3XL', '48'], ['4XL', '50'],
    ['5XL', '52'], ['6XL', '54'], ['7XL', '56']
  ];
  for (const [alpha, num] of expectedDefaults) {
    assert.equal(dual.defaultNumericForAlpha(alpha), num, `Default for ${alpha}`);
    assert.equal(dual.defaultNumericForAlpha(alpha.toLowerCase()), num, `Case-insensitive ${alpha}`);
  }
  assert.equal(dual.defaultNumericForAlpha('4Y'), '');
  assert.throws(() => dual.parseSizeConfigs([
    { alpha: '2XL', numeric: '46', enabled: true },
    { alpha: 'XXL', numeric: '48', enabled: true }
  ]), /Duplicate size label/);

  // 2. Start isolated Mongo + Express + Chrome
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(process.env.MONGODB_URI);

  const Product = require('../models/mongo/Product');
  await Product.init();
  server = require('../server').listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const origin = 'http://127.0.0.1:' + server.address().port;

  const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache/_npx');
  const pwDir = fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/playwright')).find(d => fs.existsSync(path.join(d, 'package.json')));
  assert.ok(pwDir, 'Playwright required for browser checks');

  browser = await require(pwDir).chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());

  await page.goto(origin + '/admin/login');
  await page.fill('input[name="username"]', 'autosize-admin');
  await page.fill('input[name="password"]', 'autosize-admin-password');
  await Promise.all([
    page.waitForURL('**/admin'),
    page.click('button[type="submit"]')
  ]);

  // Product A: New product starting empty to verify auto-populate, manual override, Reset to Default, unknown label, and duplicate guard
  const customProduct = await Product.create({
    name: 'Custom Auto Map Tunic',
    slug: 'custom-auto-map-tunic',
    product_type: 'tunic',
    category: 'womens-wear',
    active: true,
    status: 'active',
    base_price: 499,
    physical_price: 299,
    trial_price: 599,
    available_sizes: [],
    size_configs: [],
    pattern_options: { printable: true, physical: true, trial: true }
  });

  await page.goto(`${origin}/admin/products/${customProduct.id}/edit`);

  // Check auto-fill for all standard defaults in Add Size box
  for (const [alpha, num] of expectedDefaults) {
    await page.fill('#sm-new-alpha', alpha);
    assert.equal(await page.inputValue('#sm-new-numeric'), num, `UI auto-fills ${alpha} -> ${num}`);
  }

  // Test Reset to Default inside Add Size after manual override
  await page.fill('#sm-new-alpha', 'XS');
  assert.equal(await page.inputValue('#sm-new-numeric'), '38');
  await page.fill('#sm-new-numeric', '36');
  await page.click('#btn-sm-reset-new-numeric');
  assert.equal(await page.inputValue('#sm-new-numeric'), '38', 'Add-box Reset to Default restores 38');

  // Re-apply manual override for XS -> 36 and add XS, S, M, L, XL, 2XL, and unknown '4Y' -> '104'
  await page.fill('#sm-new-numeric', '36');
  await page.click('#btn-sm-add-size');
  for (const alpha of ['S', 'M', 'L', 'XL', '2XL']) {
    await page.fill('#sm-new-alpha', alpha);
    await page.click('#btn-sm-add-size');
  }
  await page.fill('#sm-new-alpha', '4Y');
  assert.equal(await page.inputValue('#sm-new-numeric'), '', 'Unknown alpha clears auto numeric');
  await page.fill('#sm-new-numeric', '104');
  await page.click('#btn-sm-add-size');

  // Verify duplicate 2XL/XXL and duplicate numeric IDs are blocked in Admin UI
  await page.fill('#sm-new-alpha', 'XXL');
  await page.click('#btn-sm-add-size');
  assert.match(await page.locator('#sm-inline-error').innerText(), /already exists|equivalent/i);
  await page.fill('#sm-new-alpha', 'CustomDupNum');
  await page.fill('#sm-new-numeric', '40');
  await page.click('#btn-sm-add-size');
  assert.match(await page.locator('#sm-inline-error').innerText(), /already assigned/i);

  // Test row-level Reset to Default & restoring override 36
  const xsRow = page.locator('#size-manager-tbody tr.size-manager-row').filter({ has: page.locator('input.sm-alpha[value="XS"]') });
  assert.equal(await xsRow.locator('.sm-numeric').inputValue(), '36');
  await xsRow.locator('.sm-reset-btn').click();
  assert.equal(await xsRow.locator('.sm-numeric').inputValue(), '38', 'Row Reset restores 38');
  await xsRow.locator('.sm-numeric').fill('36');

  // Save Draft & reopen -> verify custom override 36 & 4Y=104 persist WITHOUT getting overwritten by defaults
  await Promise.all([page.waitForNavigation(), page.click('button[value="save"]')]);
  await page.goto(`${origin}/admin/products/${customProduct.id}/edit`);
  const reloadedXsRow = page.locator('#size-manager-tbody tr.size-manager-row').filter({ has: page.locator('input.sm-alpha[value="XS"]') });
  assert.equal(await reloadedXsRow.locator('.sm-numeric').inputValue(), '36', 'Reopened editor preserves manual override XS=36');
  const reloaded4yRow = page.locator('#size-manager-tbody tr.size-manager-row').filter({ has: page.locator('input.sm-alpha[value="4Y"]') });
  assert.equal(await reloaded4yRow.locator('.sm-numeric').inputValue(), '104', 'Reopened editor preserves unknown 4Y=104');

  // Legitimate validation still blocks publish when private files are missing for configured digital sizes
  await Promise.all([page.waitForNavigation(), page.click('button[value="activate"]')]);
  assert.match(await page.locator('body').innerText(), /Digital sizes missing approved private files:/i);

  // Upload DXF files matching custom numeric '36' (and canonical/numeric for S, M, L, XL, 46, 104)
  await page.goto(`${origin}/admin/products/${customProduct.id}/edit`);
  await Promise.all([page.waitForNavigation(), page.click('button[value="save"]')]);
  const dxfBytes = Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n');
  const customProductDoc = await Product.findById(customProduct.id).select('+editor_draft');
  // Put drafted sizes active temporarily or upload via delivery directly after publishing non-printable then activating,
  // or attach via digital_file_map with numeric size strings ('36', '39', '40', '42', '44', '46', '104') to verify exact numeric DXF matching!
  const directMapped = [];
  for (const numSize of ['36', '39', '40', '42', '44', '46', '104']) {
    const file = `custom-${numSize}.dxf`;
    fs.writeFileSync(path.join(tmpDir, file), dxfBytes);
    directMapped.push({ size: numSize, format: 'dxf', file, original_name: `pattern-${numSize}.dxf` });
  }
  await Product.updateOne({ _id: customProduct.id }, { $set: { digital_file_map: directMapped } });

  // Publish now succeeds because XS matches '36' (override), S..2XL match '39..46', and 4Y matches '104'!
  await page.goto(`${origin}/admin/products/${customProduct.id}/edit`);
  await Promise.all([page.waitForNavigation(), page.click('button[value="activate"]')]);
  const publishedCustom = await Product.findById(customProduct.id).lean();
  assert.deepEqual(publishedCustom.available_sizes, ['XS', 'S', 'M', 'L', 'XL', '2XL', '4Y']);
  assert.equal(publishedCustom.size_configs.find(c => c.alpha === 'XS').numeric, '36');

  // Verify Customer Product Page shows dual alpha + numeric labels (including custom XS (36) and 4Y (104))
  await page.goto(`${origin}/product/custom-auto-map-tunic`);
  for (const expectedText of ['XS (36)', 'S (39)', 'M (40)', 'L (42)', 'XL (44)', '2XL (46)', '4Y (104)']) {
    const softHtml = await page.locator('#softSizePillsRow').innerText();
    assert.ok(softHtml.includes(expectedText), `Customer product page displays "${expectedText}"`);
  }

  // Product B: Verify "Digital sizes missing approved private files: XS, S, M, L, XL" fixes:
  // (B1) Legacy single-file shirt + image-only publish succeeds
  const legacyFileName = 'legacy-single-shirt.pdf';
  fs.writeFileSync(path.join(tmpDir, legacyFileName), Buffer.from('%PDF-1.4\n%EOF\n'));
  const legacyShirt = await Product.create({
    name: 'Legacy Base Shirt',
    slug: 'legacy-base-shirt',
    product_type: 'Formal Shirt',
    category: 'shirts',
    active: true,
    status: 'active',
    base_price: 299,
    available_sizes: ['XS', 'S', 'M', 'L', 'XL'],
    digital_file: legacyFileName,
    pattern_options: { printable: true, physical: false, trial: false }
  });

  // (B2) Product with Formal Shirt + numeric DXF mappings (38..44) + image-only update preserves files, prices & publishes option image cleanly
  const shirtMap = [];
  for (const num of ['38', '39', '40', '42', '44']) {
    const file = `formal-${num}.dxf`;
    fs.writeFileSync(path.join(tmpDir, file), dxfBytes);
    shirtMap.push({ size: num, format: 'dxf', file, original_name: `${num}.dxf` });
  }
  const formalShirt = await Product.create({
    name: 'Formal Slim Fit Shirt',
    slug: 'formal-slim-fit-shirt',
    product_type: 'Formal Shirt',
    category: 'mens-apparel',
    active: true,
    status: 'active',
    base_price: 399,
    physical_price: 299,
    trial_price: 499,
    available_sizes: ['XS', 'S', 'M', 'L', 'XL'],
    digital_file_map: shirtMap,
    pattern_options: { printable: true, physical: true, trial: true }
  });

  const pngBytes = Buffer.concat([
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ZkAAAAASUVORK5CYII=', 'base64'),
    Buffer.from('option-image-update')
  ]);
  const uploadImgPath = path.join(tmpDir, 'opt-update.png');
  fs.writeFileSync(uploadImgPath, pngBytes);

  for (const prod of [legacyShirt, formalShirt]) {
    await page.goto(`${origin}/admin/products/${prod.id}/edit`);
    await page.setInputFiles('input[name="option_image_digital_1"]', uploadImgPath);
    await Promise.all([page.waitForNavigation(), page.click('button[value="activate"]')]);
    const saved = await Product.findById(prod.id).select('+digital_file_map +digital_file').lean();
    assert.match(saved.option_images?.digital_1 || '', /^\/uploads\/products\/[a-f0-9-]{36}\.png$/, `Image-only publish succeeded for ${prod.slug}`);
  }

  const verifiedFormal = await Product.findById(formalShirt.id).select('+digital_file_map').lean();
  assert.equal(verifiedFormal.digital_file_map.length, 5, 'Existing private DXF files preserved');
  assert.equal(verifiedFormal.base_price, 399, 'Existing base_price preserved');

  await page.goto(`${origin}/product/formal-slim-fit-shirt`);
  const formalCustomerImg = await page.locator(`img[src^="${verifiedFormal.option_images.digital_1}"]`).getAttribute('src');
  assert.ok(formalCustomerImg && formalCustomerImg.includes('?v='), 'Updated option image renders on customer page');
  const formalSizesText = await page.locator('#softSizePillsRow').innerText();
  for (const label of ['XS (38)', 'S (39)', 'M (40)', 'L (42)', 'XL (44)']) {
    assert.ok(formalSizesText.includes(label), `Customer page displays "${label}"`);
  }

  // Product C: Multi-select checkbox interface & bulk addition (XS-7XL, Select All / Clear All, pre-existing XXL/custom XS=35, Reset to Default, duplicate numeric guard, upload dropdown sync & persistence)
  const bulkProduct = await Product.create({
    name: 'Bulk Size Multi Select Shirt',
    slug: 'bulk-size-multi-select-shirt',
    product_type: 'shirt',
    category: 'shirts',
    active: false,
    status: 'draft',
    base_price: 499,
    available_sizes: ['XS', 'XXL'],
    size_configs: [
      { alpha: 'XS', numeric: '35', aliases: [], order: 1, enabled: true },
      { alpha: 'XXL', numeric: '46', aliases: [], order: 2, enabled: true }
    ],
    pattern_options: { printable: true, physical: false, trial: false }
  });

  await page.goto(`${origin}/admin/products/${bulkProduct.id}/edit`);
  assert.equal(await page.locator('#sm-bulk-picker .sm-bulk-item').count(), 11, 'All 11 standard sizes XS-7XL displayed');
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="XS"] .sm-bulk-check').isDisabled(), true, 'Already added XS is disabled');
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="2XL"] .sm-bulk-check').isDisabled(), true, '2XL disabled because XXL is already added');
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="2XL"] .sm-bulk-added-badge').isVisible(), true);

  // Select All -> checks all 9 remaining sizes and auto-populates default numeric values
  await page.click('#btn-sm-bulk-select-all');
  for (const [alpha, defNum] of [['S', '39'], ['M', '40'], ['L', '42'], ['XL', '44'], ['3XL', '48'], ['4XL', '50'], ['5XL', '52'], ['6XL', '54'], ['7XL', '56']]) {
    const item = page.locator(`.sm-bulk-item[data-bulk-alpha="${alpha}"]`);
    assert.equal(await item.locator('.sm-bulk-check').isChecked(), true, `Select All checks ${alpha}`);
    assert.equal(await item.locator('.sm-bulk-numeric').inputValue(), defNum, `Select All fills ${alpha}=${defNum}`);
  }
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="XS"] .sm-bulk-check').isChecked(), false);

  // Clear All -> clears checked remaining sizes
  await page.click('#btn-sm-bulk-clear-all');
  assert.equal(await page.locator('#sm-bulk-picker .sm-bulk-check:checked').count(), 0);

  // Multi-select S, M, 3XL, test manual edit & individual Reset to Default, duplicate guard, then bulk add
  for (const alpha of ['S', 'M', '3XL']) {
    await page.check(`.sm-bulk-item[data-bulk-alpha="${alpha}"] .sm-bulk-check`);
  }
  await page.fill('.sm-bulk-item[data-bulk-alpha="M"] .sm-bulk-numeric', '41');
  await page.fill('.sm-bulk-item[data-bulk-alpha="3XL"] .sm-bulk-numeric', '49');
  await page.click('.sm-bulk-item[data-bulk-alpha="3XL"] .sm-bulk-reset');
  assert.equal(await page.inputValue('.sm-bulk-item[data-bulk-alpha="3XL"] .sm-bulk-numeric'), '48', 'Individual Reset restores 48');
  await page.fill('.sm-bulk-item[data-bulk-alpha="3XL"] .sm-bulk-numeric', '49');

  // Test duplicate numeric conflict against pre-existing XS=35
  await page.fill('.sm-bulk-item[data-bulk-alpha="S"] .sm-bulk-numeric', '35');
  await page.click('#btn-sm-add-selected');
  assert.match(await page.locator('#sm-inline-error').innerText(), /Duplicate numeric/i);
  assert.equal(await page.locator('#size-manager-tbody tr.size-manager-row').count(), 2, 'No partial rows added on duplicate error');

  // Restore S=39 and click Add Selected Sizes
  await page.click('.sm-bulk-item[data-bulk-alpha="S"] .sm-bulk-reset');
  assert.equal(await page.inputValue('.sm-bulk-item[data-bulk-alpha="S"] .sm-bulk-numeric'), '39');
  await page.click('#btn-sm-add-selected');

  assert.equal(await page.locator('#size-manager-tbody tr.size-manager-row').count(), 5, 'XS, XXL, S, M, 3XL added');
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="S"] .sm-bulk-check').isDisabled(), true, 'Newly added S disabled in bulk picker');
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="M"] .sm-bulk-check').isDisabled(), true, 'Newly added M disabled in bulk picker');
  assert.equal(await page.locator('.sm-bulk-item[data-bulk-alpha="3XL"] .sm-bulk-check').isDisabled(), true, 'Newly added 3XL disabled in bulk picker');

  // Verify #pattern-upload-size synced immediately after bulk addition
  const uploadOpts = await page.locator('#pattern-upload-size option').evaluateAll(opts => opts.map(o => `${o.value}=>${o.textContent}`));
  assert.ok(uploadOpts.includes('S=>S (39)'), 'Upload size selector synced S (39)');
  assert.ok(uploadOpts.includes('M=>M (41)'), 'Upload size selector synced M (41)');
  assert.ok(uploadOpts.includes('3XL=>3XL (49)'), 'Upload size selector synced 3XL (49)');

  // Verify custom size entry remains functional alongside bulk picker & persists across Save Draft + Reopen
  await page.fill('#sm-new-alpha', 'Custom6Y');
  await page.fill('#sm-new-numeric', '116');
  await page.click('#btn-sm-add-size');
  await Promise.all([page.waitForNavigation(), page.click('button[value="save"]')]);

  await page.goto(`${origin}/admin/products/${bulkProduct.id}/edit`);
  const bulkPersisted = await page.locator('#size-manager-tbody tr.size-manager-row').evaluateAll(rows =>
    rows.map(r => [r.querySelector('.sm-alpha').value, r.querySelector('.sm-numeric').value])
  );
  assert.deepEqual(bulkPersisted, [['XS', '35'], ['XXL', '46'], ['S', '39'], ['M', '41'], ['3XL', '49'], ['Custom6Y', '116']]);

  assert.deepEqual(errors, [], 'Zero uncaught browser errors');
  console.log('PASS: Auto numeric mapping (XS=38..7XL=56 & XXL/2XL=46), bulk multi-select (Select All / Clear All / Add Selected Sizes), manual override persistence, Reset to Default, unknown label entry, duplicate guard, private DXF matching, upload dropdown sync, missing-file error resolution, and image-only publish all verified.');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(r => server.close(r));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  const parent = path.resolve(__dirname, '../private/verification/isolated-media');
  if (mediaRoot.startsWith(parent + path.sep)) await fsp.rm(mediaRoot, { recursive: true, force: true }).catch(() => {});
  if (path.dirname(path.resolve(tmpDir)) === path.resolve(os.tmpdir()) && path.basename(tmpDir).startsWith('aep-auto-size-')) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
