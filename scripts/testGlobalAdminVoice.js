// Isolated MongoDB, loopback-only Chrome. No screenshots.
require('./isolatedTestGuard');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

Object.assign(process.env, {
  MONGOMS_RUNTIME_DOWNLOAD: 'false',
  NODE_ENV: 'development',
  NOTIFICATIONS_WORKER_ENABLED: 'false',
  SESSION_SECRET: 'global-voice-fixture',
  ADMIN_USERNAME: 'voice-admin',
  ADMIN_PASSWORD: 'voice-admin-only',
  SMTP_HOST: '',
  RAZORPAY_KEY_ID: '',
  RAZORPAY_KEY_SECRET: ''
});

const engine = require('../public/js/admin-voice');
let mongo, server, browser;

(async () => {
  // 1. Unit checks for all TASK 3 phrases & TASK 4 safety rules
  assert.equal(engine.parse('Open dashboard.').url, '/admin');
  assert.equal(engine.parse('Show all products.').url, '/admin/products');
  assert.equal(engine.parse('Open orders.').url, '/admin/orders');
  assert.equal(engine.parse('Show recent orders.').url, '/admin/orders');
  assert.equal(engine.parse('Show customer enquiries.').url, '/admin/leads');
  assert.equal(engine.parse('Show new leads.').url, '/admin/leads');
  assert.equal(engine.parse('Open customer list.').url, '/admin/customers');
  assert.equal(engine.parse('Open website settings.').url, '/admin/settings/website');

  const openProd = engine.parse('Open Basic Slim Fit Shirt.');
  assert.equal(openProd.action, 'product');
  assert.equal(openProd.target, 'Basic Slim Fit Shirt');

  assert.equal(engine.parse('Change product title to Slim Fit Shirt Pro').field, 'name');
  assert.equal(engine.parse('Update product description to Breathable cotton pattern').field, 'description');
  const priceCmd = engine.parse('Set Tech Pack price to 299 rupees.');
  assert.equal(priceCmd.action, 'field');
  assert.equal(priceCmd.field, 'tech_pack_price');
  assert.equal(priceCmd.value, '299');

  assert.equal(engine.parse('Open product gallery.').id, 'step-3-media');
  assert.equal(engine.parse('Open PDF upload.').id, 'pdf-preview-management');
  assert.equal(engine.parse('Show product publishing options.').id, 'step-6-review');

  assert.equal(engine.parse('Add size 5XL, numeric 52.').sizeCommand.action, 'add');
  assert.equal(engine.parse('Disable size 7XL.').sizeCommand.action, 'disable');
  assert.equal(engine.parse('Show available sizes.').sizeCommand.action, 'list');
  const xlCmd = engine.parse('Change numeric size for XL to 44.');
  assert.equal(xlCmd.sizeCommand.action, 'update_numeric');
  assert.equal(xlCmd.sizeCommand.alpha, 'XL');
  assert.equal(xlCmd.sizeCommand.numeric, '44');

  for (const unsafe of [
    'Publish product now',
    'Unpublish Basic Slim Fit Shirt',
    'Delete product',
    'Delete size M',
    'Mark order paid',
    'Refund order 1',
    'Send email to customer',
    'Reveal password',
    'javascript:alert(1)',
    'Run random nonsense'
  ]) {
    assert.equal(engine.parse(unsafe).recognized, false, `Must reject: ${unsafe}`);
  }

  // 2. Isolated Mongo + Express + headless Chromium UI flow
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(process.env.MONGODB_URI);

  const Product = require('../models/mongo/Product');
  const shirt = await Product.create({
    name: 'Basic Slim Fit Shirt',
    slug: 'basic-slim-fit-shirt',
    product_type: 'shirt',
    category: 'shirts',
    description: 'Original live shirt description.',
    active: true,
    status: 'active',
    base_price: 500,
    tech_pack_price: 199,
    available_sizes: ['S', 'M', 'L', 'XL', '7XL'],
    pattern_options: { printable: true, physical: true, trial: false }
  });

  server = require('../server').listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const origin = 'http://127.0.0.1:' + server.address().port;

  // Admin-only protection check & public exclusion check
  const unauthLookup = await fetch(origin + '/admin/api/products?exact=1&q=Slim', { redirect: 'manual' });
  assert.equal(unauthLookup.status, 302);
  const publicHtml = await (await fetch(origin + '/product/basic-slim-fit-shirt')).text();
  assert.ok(!publicHtml.includes('admin-voice-engine'), 'Public page must never render Admin voice UI');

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
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());

  await page.goto(origin + '/admin/login');
  await page.fill('input[name="username"]', 'voice-admin');
  await page.fill('input[name="password"]', 'voice-admin-only');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/admin');

  // Verify microphone fallback when SpeechRecognition is unavailable
  await page.evaluate(() => {
    try { Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true }); } catch {}
    try { Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true }); } catch {}
  });
  await page.locator('#admin-voice-engine summary').click();
  await page.click('#admin-voice-mic');
  assert.match(await page.locator('#admin-voice-status').innerText(), /unavailable|type a command/i);

  // Orders & Leads navigation via confirm
  await page.fill('#admin-voice-input', 'Open orders.');
  await page.click('#admin-voice-preview');
  assert.equal(await page.locator('#admin-voice-confirm').isDisabled(), false);
  await page.click('#admin-voice-confirm');
  await page.waitForURL('**/admin/orders');

  await page.locator('#admin-voice-engine summary').click();
  await page.fill('#admin-voice-input', 'Show new leads.');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  await page.waitForURL('**/admin/leads');

  // Open Basic Slim Fit Shirt via exact product lookup
  await page.locator('#admin-voice-engine summary').click();
  await page.fill('#admin-voice-input', 'Open Basic Slim Fit Shirt.');
  await page.click('#admin-voice-preview');
  await page.waitForFunction(() => {
    const btn = document.getElementById('admin-voice-confirm');
    return btn && !btn.disabled;
  });
  assert.match(await page.locator('#admin-voice-action').innerText(), /Basic Slim Fit Shirt/);
  await page.click('#admin-voice-confirm');
  await page.waitForURL('**/admin/products/' + shirt.id + '/edit');

  // Cancel test: preview Tech Pack price 999 -> Cancel -> must remain 199
  await page.locator('#admin-voice-engine summary').click();
  await page.fill('#admin-voice-input', 'Set Tech Pack price to 999 rupees.');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-cancel');
  assert.equal(await page.locator('input[name="tech_pack_price"]').inputValue(), '199');
  assert.equal(await page.locator('#admin-voice-confirm').isDisabled(), true);

  // Confirmed Draft Field updates (Tech Pack price + Description) without auto-save/publish
  await page.fill('#admin-voice-input', 'Set Tech Pack price to 299 rupees.');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  assert.equal(await page.locator('input[name="tech_pack_price"]').inputValue(), '299');

  await page.fill('#admin-voice-input', 'Update product description to Tailored slim shirt pattern');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  assert.equal(await page.locator('textarea[name="description"]').inputValue(), 'Tailored slim shirt pattern');

  const untouched = await Product.findById(shirt.id).lean();
  assert.equal(untouched.tech_pack_price, 199);
  assert.equal(untouched.description, 'Original live shirt description.');

  // Size commands via global voice UI
  await page.fill('#admin-voice-input', 'Add size 5XL, numeric 52.');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  assert.ok(await page.locator('#size-manager-tbody input.sm-alpha[value="5XL"]').count() >= 1);

  await page.fill('#admin-voice-input', 'Disable size 7XL.');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');
  const cb7xl = page.locator('#size-manager-tbody tr.size-manager-row').filter({ has: page.locator('input.sm-alpha[value="7XL"]') }).locator('.sm-enabled');
  assert.equal(await cb7xl.isChecked(), false);

  await page.fill('#admin-voice-input', 'Change numeric size for XL to 44.');
  await page.click('#admin-voice-preview');
  await page.click('#admin-voice-confirm');

  // Unsupported / dangerous command rejected with confirm disabled
  await page.fill('#admin-voice-input', 'Publish product now.');
  await page.click('#admin-voice-preview');
  assert.equal(await page.locator('#admin-voice-confirm').isDisabled(), true);
  assert.match(await page.locator('#admin-voice-status').innerText(), /unsupported/i);

  assert.deepEqual(errors, []);
  console.log('PASS: Global Admin Voice UI, navigation, product lookup, draft field & size confirmation, cancel safety, unsafe rejection, and mic fallback verified. No screenshots.');
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(r => server.close(r));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
