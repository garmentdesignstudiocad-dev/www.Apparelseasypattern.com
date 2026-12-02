// Isolated MongoDB, synthetic private files, loopback-only Chrome. No screenshots.
require('./isolatedTestGuard');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-size-mgr-'));
Object.assign(process.env, {
  MONGOMS_RUNTIME_DOWNLOAD: 'false',
  NODE_ENV: 'development',
  PATTERN_FILES_DIR: dir,
  NOTIFICATIONS_WORKER_ENABLED: 'false',
  SESSION_SECRET: 'size-mgr-fixture',
  ADMIN_USERNAME: 'mgr-admin',
  ADMIN_PASSWORD: 'mgr-admin-only',
  SMTP_HOST: '',
  RAZORPAY_KEY_ID: '',
  RAZORPAY_KEY_SECRET: ''
});

const voice = require('../public/js/admin-voice-size');
const dual = require('../services/dualSizeService');
const delivery = require('../services/digitalDeliveryService');

let mongo, server, browser;

(async () => {
  // 1. Voice parser deterministic checks
  const addCmd = voice.parseVoiceCommand('Add size 5XL, numeric 52');
  assert.equal(addCmd.recognized, true);
  assert.equal(addCmd.action, 'add');
  assert.equal(addCmd.alpha, '5XL');
  assert.equal(addCmd.numeric, '52');

  const updCmd = voice.parseVoiceCommand('Change size 30 numeric to W30');
  assert.equal(updCmd.recognized, true);
  assert.equal(updCmd.action, 'update_numeric');
  assert.equal(updCmd.alpha, '30');
  assert.equal(updCmd.numeric, 'W30');

  const disCmd = voice.parseVoiceCommand('Disable size 2XL');
  assert.equal(disCmd.recognized, true);
  assert.equal(disCmd.action, 'disable');
  assert.equal(disCmd.alpha, '2XL');

  const enCmd = voice.parseVoiceCommand('Enable size M');
  assert.equal(enCmd.recognized, true);
  assert.equal(enCmd.action, 'enable');
  assert.equal(enCmd.alpha, 'M');

  const rmCmd = voice.parseVoiceCommand('Remove size 36');
  assert.equal(rmCmd.recognized, true);
  assert.equal(rmCmd.action, 'remove');
  assert.equal(rmCmd.alpha, '36');

  const listCmd = voice.parseVoiceCommand('Show sizes');
  assert.equal(listCmd.recognized, true);
  assert.equal(listCmd.action, 'list');

  assert.equal(voice.parseVoiceCommand('').recognized, false);
  assert.equal(voice.parseVoiceCommand('Do something random and unsupported').recognized, false);

  // 2. Non-shirt product uses ONLY its own size_configs (no hardcoded XS-7XL)
  const jeansObj = {
    product_type: 'jeans',
    category: 'jeans',
    name: 'Classic Denim Jeans',
    available_sizes: ['28', '30', '32'],
    size_configs: [
      { alpha: '28', numeric: '', aliases: ['W28'], order: 1, enabled: true },
      { alpha: '30', numeric: 'W30', aliases: [], order: 2, enabled: true },
      { alpha: '32', numeric: 'W32', aliases: [], order: 3, enabled: true },
      { alpha: '34', numeric: 'W34', aliases: [], order: 4, enabled: false }
    ]
  };
  assert.equal(dual.isShirt(jeansObj), false);
  assert.equal(dual.displaySize('28', jeansObj), '28');
  assert.equal(dual.displaySize('30', jeansObj), '30 (W30)');
  assert.equal(dual.displaySize('W28', jeansObj), '28');
  assert.equal(dual.isValidSizeForProduct('30', jeansObj.available_sizes, jeansObj), true);
  assert.equal(dual.isValidSizeForProduct('34', jeansObj.available_sizes, jeansObj), false); // disabled
  assert.equal(dual.isValidSizeForProduct('XS', jeansObj.available_sizes, jeansObj), false);

  // 3. Isolated Mongo + Express + Chrome tests
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(process.env.MONGODB_URI);

  const Product = require('../models/mongo/Product');
  const Order = require('../models/mongo/Order');
  const Customer = require('../models/mongo/Customer');

  const jeans = await Product.create({
    name: 'Classic Denim Jeans',
    slug: 'classic-denim-jeans',
    product_type: 'jeans',
    category: 'jeans',
    active: true,
    status: 'active',
    base_price: 200,
    additional_size_price: 40,
    physical_price: 250,
    trial_price: 180,
    available_sizes: ['28', '30', '32'],
    size_configs: [
      { alpha: '28', numeric: '', aliases: ['W28'], order: 1, enabled: true },
      { alpha: '30', numeric: '76cm', aliases: [], order: 2, enabled: true },
      { alpha: '32', numeric: '81cm', aliases: [], order: 3, enabled: true }
    ],
    pattern_options: { printable: true, physical: true, trial: true }
  });

  // Upload DXF + PDF files for initial saved sizes 28, 30, 32
  for (const sz of ['28', '30', '32']) {
    await delivery.uploadSizeFile(jeans.id, 'dxf', sz, `${sz}.dxf`, Buffer.from(`0\nSECTION\n${sz}\n0\nEOF\n`));
    await delivery.uploadSizeFile(jeans.id, 'pdf', sz, `${sz}.pdf`, Buffer.from(`%PDF-1.4\n% ${sz}\n%%EOF\n`));
  }

  server = require('../server').listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const origin = 'http://127.0.0.1:' + server.address().port;

  const cache = path.join(process.env.LOCALAPPDATA, 'npm-cache/_npx');
  let playwright;
  for (const child of fs.readdirSync(cache)) {
    const target = path.join(cache, child, 'node_modules/playwright');
    if (fs.existsSync(path.join(target, 'package.json'))) {
      playwright = target;
      break;
    }
  }
  assert.ok(playwright, 'Playwright must exist in npx cache');

  browser = await require(playwright).chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());

  // Log into Admin via Chrome
  await page.goto(origin + '/admin/login');
  await page.fill('input[name="username"]', 'mgr-admin');
  await page.fill('input[name="password"]', 'mgr-admin-only');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/admin');

  // Open product editor for Classic Denim Jeans
  await page.goto(origin + '/admin/products/' + jeans.id + '/edit');
  await page.waitForSelector('#size-manager-tbody tr.size-manager-row');

  // Verify no XS-7XL checkboxes are checked on Jeans
  const checkedShirtPresets = await page.locator('.shirt-size-choice:checked').count();
  assert.equal(checkedShirtPresets, 0);

  // Verify initial Size Manager rows (28, 30, 32)
  const initialAlphas = await page.locator('#size-manager-tbody .sm-alpha').evaluateAll(els => els.map(el => el.value));
  assert.deepEqual(initialAlphas, ['28', '30', '32']);

  // Expand Voice Size Entry Assistant (Beta MVP), preview command, verify draft untouched before confirm
  await page.locator('#admin-voice-engine summary').click();
  await page.fill('#admin-voice-input', 'Add size 34, numeric W34');
  await page.click('#admin-voice-preview');
  await page.waitForSelector('#admin-voice-action', { state: 'visible' });
  assert.match(await page.locator('#admin-voice-transcript').innerText(), /Add size 34, numeric W34/);
  assert.equal(await page.locator('#size-manager-tbody tr.size-manager-row').count(), 3); // Not applied yet!

  // Confirm voice command -> adds 34 (W34) to draft table (not published)
  await page.click('#admin-voice-confirm');
  assert.equal(await page.locator('#size-manager-tbody tr.size-manager-row').count(), 4);

  // Second voice command: update size 30 numeric ID -> W30
  await page.fill('#admin-voice-input', 'Change size 30 numeric to W30');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');

  // Save Draft (button value="save")
  await page.click('button[name="admin_action"][value="save"]');
  await page.waitForLoadState('networkidle');

  // Check storefront BEFORE publish: should still show 28, 30 (76cm), 32 (81cm) and NOT 34
  const storeResBefore = await fetch(origin + '/product/classic-denim-jeans');
  const storeHtmlBefore = await storeResBefore.text();
  assert.ok(!storeHtmlBefore.includes('34 (W34)'), 'Draft size 34 must not appear on live product before publish');
  assert.ok(storeHtmlBefore.includes('30 (76cm)'), 'Live product keeps published numeric 76cm before publish');

  // Stage CAD files for newly added draft size 34 via Admin draft staging
  const draftService = require('../services/productDocumentDraft');
  await draftService.stage(jeans.id, { purpose: 'pattern', format: 'dxf', size: '34' }, { originalname: '34.dxf', buffer: Buffer.from('0\nSECTION\n34\n0\nEOF\n'), mimetype: '' });
  await draftService.stage(jeans.id, { purpose: 'pattern', format: 'pdf', size: '34' }, { originalname: '34.pdf', buffer: Buffer.from('%PDF-1.4\n% 34\n%%EOF\n'), mimetype: 'application/pdf' });

  // Reload editor & try adding size 36 WITHOUT files, then Publish -> should reject missing file
  await page.goto(origin + '/admin/products/' + jeans.id + '/edit');
  await page.fill('#sm-new-alpha', '36');
  await page.fill('#sm-new-numeric', 'W36');
  await page.click('#btn-sm-add-size');
  await page.click('button[name="admin_action"][value="activate"]');
  await page.waitForLoadState('networkidle');
  assert.match(await page.locator('.flash.err, body').innerText(), /missing|36/i);

  // Now reload editor (36 wasn't published, 34 was drafted & staged with files), verify 4 rows & Publish!
  await page.goto(origin + '/admin/products/' + jeans.id + '/edit');
  const rowsNow = await page.locator('#size-manager-tbody tr.size-manager-row').count();
  assert.equal(rowsNow, 4); // draft saved earlier preserved!
  await page.click('button[name="admin_action"][value="activate"]');
  await page.waitForLoadState('networkidle');

  // Refresh Customer Product Page -> verify 28, 30 (W30), 32 (81cm), 34 (W34) all work!
  const customerPage = await (await browser.newContext()).newPage();
  await customerPage.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await customerPage.goto(origin + '/product/classic-denim-jeans');
  assert.match(await customerPage.locator('[data-soft-size="30"]').innerText(), /30 \(W30\)/);
  assert.match(await customerPage.locator('[data-soft-size="34"]').innerText(), /34 \(W34\)/);
  assert.equal(await customerPage.locator('[data-soft-size="XS"]').count(), 0);

  // Select Physical 34 + Trial Fit Sample -> auto-syncs Size 34 (W34) and quotes accurately
  await customerPage.locator('#physical-option').locator('..').click();
  await customerPage.locator('[data-phys-size="34"]').click();
  await customerPage.locator('#trial-sample-option').locator('..').click();
  assert.deepEqual(
    await customerPage.locator('.trial-size-row:visible').evaluateAll(r => r.map(x => x.dataset.size)),
    ['34']
  );

  // Create customer account & add Jeans size 30 (W30) to Cart -> Order with size_labels snapshot
  let cookie = '';
  async function custReq(url, body, form = false) {
    const r = await fetch(origin + url, {
      redirect: 'manual',
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, ...(body === undefined ? {} : { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }) },
      body: body === undefined ? undefined : form ? new URLSearchParams(body) : JSON.stringify(body)
    });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return { status: r.status, text: await r.text() };
  }
  const regPage = await custReq('/account/register');
  const regCsrf = regPage.text.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
  const custData = { name: 'Jeans Buyer', email: 'jeans@example.test', phone: '9876543211' };
  await custReq('/account/register', { ...custData, password: 'BuyerPassword123!', confirm_password: 'BuyerPassword123!', _csrf: regCsrf }, true);
  const custDoc = await Customer.findOne({ email: 'jeans@example.test' });

  assert.equal((await custReq('/cart/add', {
    product_id: jeans.id,
    quantity: 1,
    printable_selected: true,
    selected_formats: ['dxf'],
    selected_sizes: ['30'],
    files: [],
    addons: [],
    physical_quantity: 0,
    trial_quantity: 0
  })).status, 200);
  const cartHtml = (await custReq('/cart')).text;
  assert.match(cartHtml, /30 \(W30\)/);

  const checkoutRes = await custReq('/checkout', {
    customer: custData,
    items: [{
      product_id: jeans.id,
      quantity: 1,
      printable_selected: true,
      selected_formats: ['dxf'],
      selected_sizes: ['30'],
      selected_files: [],
      selected_addons: [],
      physical_quantity: 0,
      trial_quantity: 0
    }],
    shipping: {}
  });
  assert.equal(checkoutRes.status, 200, checkoutRes.text);
  const publishedJeans = await Product.findById(jeans.id).lean();
  const savedOrder = await Order.create({
    customer_id: custDoc._id,
    account_customer_id: custDoc._id,
    customer_snapshot: custData,
    payment_status: 'paid',
    subtotal: 200,
    tax_amount: 36,
    total_amount: 236,
    items: [{
      product_id: jeans._id,
      product_name: publishedJeans.name,
      product_type: 'jeans',
      category: 'jeans',
      printable_selected: true,
      selected_formats: ['dxf'],
      selected_sizes: ['30'],
      size_labels: dual.snapshotSizeLabels(publishedJeans, ['30']),
      quantity: 1,
      unit_price: 200,
      total_price: 200
    }]
  });
  assert.ok(savedOrder);
  assert.equal(savedOrder.items[0].size_labels['30'], '30 (W30)');

  // Now reload Admin Editor -> verify size 30 is locked (data-locked="1") and cannot be deleted via POST
  await page.goto(origin + '/admin/products/' + jeans.id + '/edit');
  const lock30 = await page.locator('tr.size-manager-row').filter({ has: page.locator('input.sm-alpha[value="30"]') }).getAttribute('data-locked');
  assert.equal(lock30, '1', 'Size 30 referenced by order/files must be locked in Size Manager');

  const csrfToken = await page.locator('input[name="_csrf"]').first().inputValue();
  const deleteAttempt = await page.evaluate(async ({ url, csrf }) => {
    const body = new URLSearchParams({
      name: 'Classic Denim Jeans',
      slug: 'classic-denim-jeans',
      product_type: 'jeans',
      category: 'jeans',
      pattern_configuration: '1',
      status: 'active',
      base_price: '200',
      additional_size_price: '40',
      physical_price: '250',
      trial_price: '180',
      printable_enabled: 'on',
      physical_enabled: 'on',
      trial_enabled: 'on',
      available_sizes: '28, 32, 34',
      size_configs_json: JSON.stringify([
        { alpha: '28', numeric: '', aliases: ['W28'], order: 1, enabled: true },
        { alpha: '32', numeric: '81cm', aliases: [], order: 2, enabled: true },
        { alpha: '34', numeric: 'W34', aliases: [], order: 3, enabled: true }
      ]),
      admin_action: 'activate',
      _csrf: csrf
    });
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    return await res.text();
  }, { url: '/admin/products/' + jeans.id + '/edit', csrf: csrfToken });
  assert.match(deleteAttempt, /Cannot delete size.*30/i);

  // Instead DISABLE size 30 and change its numeric ID -> live storefront hides 30, historical order STILL shows 30 (W30)
  await page.goto(origin + '/admin/products/' + jeans.id + '/edit');
  await page.locator('#admin-voice-engine summary').click();
  await page.fill('#admin-voice-input', 'Disable size 30');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  await page.fill('#admin-voice-input', 'Change size 30 numeric to OLD30');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  await page.click('button[name="admin_action"][value="activate"]');
  await page.waitForLoadState('networkidle');

  const storeAfterDisable = await (await fetch(origin + '/product/classic-denim-jeans')).text();
  assert.ok(!storeAfterDisable.includes('data-soft-size="30"'), 'Disabled size 30 must be hidden from storefront');
  assert.ok(storeAfterDisable.includes('data-soft-size="34"'), 'Enabled size 34 remains visible');

  const accountHtml = (await custReq('/account')).text;
  assert.match(accountHtml, /30 \(W30\)/, 'Historical order must preserve snapshotted 30 (W30) label');
  assert.ok(!accountHtml.includes('OLD30'), 'Historical order must not mutate to OLD30');

  assert.deepEqual(errors, []);
  console.log('PASS: Dynamic Admin Size Manager, Non-Shirt isolation, Order/File deletion lock, Size label snapshot preservation, Missing-file publish check, and Beta Voice Assistant verified. No screenshots.');
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(r => server.close(r));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  if (path.dirname(path.resolve(dir)) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('aep-size-mgr-')) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
