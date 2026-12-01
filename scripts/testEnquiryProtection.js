// Isolated database and mocked Siteverify only. No external requests, emails or screenshots.
require('./isolatedTestGuard');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const turnstile = require('../services/enquiryTurnstile');
const protection = require('../services/enquiryProtection');
let mongo, server, browser, calls = 0, sent = 0;
const originalFetch = globalThis.fetch;
const secret = crypto.randomBytes(32).toString('hex');
Object.assign(process.env, {
  MONGOMS_RUNTIME_DOWNLOAD: 'false', NODE_ENV: 'development', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
  NOTIFICATIONS_WORKER_ENABLED: 'false', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
  RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', LEAD_NOTIFICATION_TO: 'owner@example.test',
  ADMIN_USERNAME: 'isolated-enquiry-admin', ADMIN_PASSWORD: 'isolated-enquiry-password',
  TURNSTILE_MODE: 'production', TURNSTILE_SITE_KEY: 'isolated-public-site-key', TURNSTILE_SECRET_KEY: secret,
  TURNSTILE_ALLOWED_HOSTNAMES: 'aep.example.test', ENQUIRY_TRUSTED_PROXIES: 'loopback'
});
require('nodemailer').createTransport = () => ({ sendMail: async () => { sent++; throw new Error('No real email permitted'); } });
globalThis.fetch = async (url, options) => {
  if (String(url) !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return originalFetch(url, options);
  calls++;
  assert.equal(options.method, 'POST');
  assert.equal(options.body.get('secret'), secret);
  assert.ok(options.signal);
  const token = options.body.get('response');
  if (token === 'network-error') throw new Error('simulated timeout');
  if (token === 'http-error') return { ok: false };
  if (token === 'json-error') return { ok: true, json: async () => { throw new Error('invalid JSON'); } };
  return { ok: true, json: async () => ({
    success: token !== 'invalid', hostname: token === 'wrong-host' ? 'other.example.test' : 'aep.example.test',
    action: token === 'wrong-action' ? 'other_action' : 'aep_enquiry',
    challenge_ts: new Date(Date.now() - (token === 'expired' ? 360000 : 1000)).toISOString()
  }) };
};

(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  process.env.MONGODB_URI = mongo.getUri();
  await mongoose.connect(mongo.getUri());
  const Lead = require('../models/mongo/Lead'), Log = require('../models/mongo/NotificationLog');
  await Promise.all([Lead.init(), Log.init(), require('../models/mongo/EnquiryProtection').init()]);
  const app = require('../server');
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let nextIp = 1;
  async function client(page = '/contact', ip = '192.0.2.' + nextIp++) {
    let cookie = '';
    async function request(url, body, json = false) {
      const response = await originalFetch(origin + url, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
        headers: { cookie, 'X-Forwarded-For': ip, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' }) },
        body: body === undefined ? undefined : json ? JSON.stringify(body) : new URLSearchParams(body)
      });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, text: await response.text(), retry: response.headers.get('retry-after') };
    }
    const response = await request(page);
    assert.equal(response.status, 200, page);
    assert.ok(response.text.includes('data-sitekey="isolated-public-site-key"'), page + ' renders widget');
    assert.ok(!response.text.includes(secret), 'secret must never be rendered');
    assert.match(response.text, /hidden aria-hidden="true"/);
    assert.match(response.text, /name="website"[^>]*tabindex="-1"/);
    const csrf = response.text.match(/name="_csrf" value="([^"]+)"/)[1];
    return { request, csrf };
  }
  const payload = (c, overrides = {}) => ({ _csrf: c.csrf, name: 'Genuine Customer', email: 'customer@example.test',
    whatsapp: '+91 9876543210', interest: 'Other', message: 'Please advise on fit. Reference: https://example.test/reference',
    source: '/contact', website: '', 'cf-turnstile-response': crypto.randomUUID(), ...overrides });
  async function rejectCase(overrides, status = 400, json = false) {
    const c = await client(), before = [await Lead.countDocuments(), await Log.countDocuments()];
    const result = await c.request('/enquiries', payload(c, overrides), json);
    assert.equal(result.status, status, result.text);
    assert.deepEqual([await Lead.countDocuments(), await Log.countDocuments()], before, 'rejected request must not save/notify');
    return result;
  }
  for (const name of ['https://spam.example.test', 'www.spam.example.test', 'promo.com']) await rejectCase({ name });
  await rejectCase({ website: 'bot-filled' });
  await rejectCase({ name: ['Customer', 'Injected'] }, 400, true);
  await rejectCase({ message: 'x'.repeat(5001) });
  await rejectCase({ message: 'https://a.test https://b.test https://c.test https://d.test' });
  await rejectCase({ email: 'not-an-email' });
  await rejectCase({ whatsapp: '12345678901234567890' });
  await rejectCase({ 'cf-turnstile-response': '' });
  await rejectCase({ 'cf-turnstile-response': 'x'.repeat(2049) });
  for (const token of ['invalid', 'wrong-host', 'wrong-action', 'expired']) await rejectCase({ 'cf-turnstile-response': token });
  for (const token of ['network-error', 'http-error', 'json-error']) await rejectCase({ 'cf-turnstile-response': token }, 503);
  const callsBeforeBadInput = calls;
  await rejectCase({ website: 'bot-filled-again' });
  assert.equal(calls, callsBeforeBadInput, 'honeypot must reject before Siteverify');

  const genuine = await client();
  assert.equal((await genuine.request('/enquiries', payload(genuine, { name: 'Dr.Smith' }))).status, 200);
  assert.equal(await Lead.countDocuments(), 1);
  assert.equal(await Log.countDocuments({ event: 'admin_lead_enquiry', status: 'queued' }), 1);
  await rejectCase({ source: '/another-form', name: ' Different Name ', email: 'CUSTOMER@example.test', whatsapp: '+919876543210',
    message: '  Please advise on fit.   Reference: https://example.test/reference  ' }, 429);

  const custom = await client('/custom-block');
  assert.equal((await custom.request('/enquiries', payload(custom, { email: 'custom@example.test', category: 'Shirt', service_type: 'Fit Correction',
    requirements: 'Please use https://example.test/chart as a sizing reference.', source: '/custom-block' }))).status, 200);
  const classes = await client('/classes/enquiry');
  assert.equal((await classes.request('/classes/enquiry', payload(classes, { email: 'class@example.test', consent: 'on', profession: 'Student', studying: 'Fashion design' }))).status, 303);
  const patterns = await client('/pattern-updates');
  assert.equal((await patterns.request('/pattern-updates', payload(patterns, { email: 'patterns@example.test', consent: 'on' }))).status, 200);
  const books = await client('/books/notify');
  assert.equal((await books.request('/books/notify', { _csrf: books.csrf, email: 'books@example.test', consent: 'on', 'cf-turnstile-response': crypto.randomUUID() })).status, 200);
  for (const url of ['/classes/enquiry', '/pattern-updates', '/books/notify']) {
    const c = await client(url), before = await Lead.countDocuments();
    const response = await c.request(url, payload(c, { email: 'missing-token@example.test', consent: 'on', profession: 'Student', studying: 'Design', 'cf-turnstile-response': '' }));
    assert.equal(response.status, 400, url);assert.equal(await Lead.countDocuments(), before);
  }

  const first = await client(), second = await client();
  const concurrent = await Promise.all([first, second].map(c => c.request('/enquiries', payload(c, { email: 'concurrent@example.test' }))));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 429]);
  assert.equal(await Lead.countDocuments({ email: 'concurrent@example.test' }), 1);
  const replayToken = crypto.randomUUID(), replay = await client();
  assert.equal((await replay.request('/enquiries', payload(replay, { email: 'replay@example.test', 'cf-turnstile-response': replayToken }))).status, 200);
  await rejectCase({ email: 'replay-other@example.test', 'cf-turnstile-response': replayToken }, 429);

  const limited = await client('/contact', '198.51.100.100');
  const beforeLimit = [await Lead.countDocuments(), await Log.countDocuments()];
  for (let i = 0; i < 10; i++) assert.equal((await limited.request('/enquiries', payload(limited, { name: 'www.spam.test' }))).status, 400);
  const freshSession = await client('/contact', '198.51.100.100');
  const excessive = await freshSession.request('/enquiries', payload(freshSession));
  assert.equal(excessive.status, 429);assert.ok(Number(excessive.retry) > 0);
  assert.deepEqual([await Lead.countDocuments(), await Log.countDocuments()], beforeLimit);
  // Reloading middleware cannot reset the Mongo-backed quota.
  delete require.cache[require.resolve('../middleware/leadProtection')];require('../middleware/leadProtection');
  assert.equal((await freshSession.request('/enquiries', payload(freshSession))).status, 429);
  assert.equal(protection.clientIp({ socket: { remoteAddress: '198.51.100.7' }, headers: { 'x-forwarded-for': '192.0.2.99', 'cf-connecting-ip': '192.0.2.88' } }), '198.51.100.7');
  assert.equal(protection.clientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '192.0.2.99' } }), '192.0.2.99');
  assert.equal(protection.ipBucket('2001:db8:abcd:12::1'), protection.ipBucket('2001:db8:abcd:12::ffff'));
  for (let i = 0; i < 5; i++) await protection.limit('email-test', 'same@example.test', 5, 3600000);
  await assert.rejects(protection.limit('email-test', 'same@example.test', 5, 3600000), error => error.status === 429);

  const admin = await client();
  assert.equal((await admin.request('/admin/leads')).status, 302);
  assert.equal((await admin.request('/admin/login', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD })).status, 302);
  const dashboard = await admin.request('/admin/leads');assert.equal(dashboard.status, 200);assert.match(dashboard.text, /Dr.Smith/);
  assert.equal(sent, 0);
  assert.equal(turnstile.configuration({ NODE_ENV: 'production' }).ready, false);
  assert.equal(turnstile.configuration({ NODE_ENV: 'production', TURNSTILE_MODE: 'disabled' }).ready, false);
  assert.equal(turnstile.configuration({ NODE_ENV: 'production', TURNSTILE_MODE: 'test' }).ready, false);
  const savedSecret = process.env.TURNSTILE_SECRET_KEY;delete process.env.TURNSTILE_SECRET_KEY;
  // The configuration error remains fail-closed even for a valid-looking token.
  const beforeBlocked = await Lead.countDocuments();
  const blocked = await genuine.request('/enquiries', payload(genuine, { email: 'unconfigured@example.test' }));
  // Session throttle may precede the configuration check; use a fresh session below.
  assert.ok([429, 503].includes(blocked.status));
  const raw = await originalFetch(origin + '/contact');const cookie = raw.headers.get('set-cookie').split(';')[0];const html = await raw.text();
  assert.match(html, /verification is temporarily unavailable/);
  const result = await originalFetch(origin + '/enquiries', { method: 'POST', headers: { cookie, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '203.0.113.10' }, body: new URLSearchParams(payload({ csrf: html.match(/name="_csrf" value="([^"]+)"/)[1] }, { email: 'blocked@example.test' })) });
  assert.equal(result.status, 503);assert.equal(await Lead.countDocuments(), beforeBlocked);process.env.TURNSTILE_SECRET_KEY = savedSecret;

  // Chrome exercises the existing custom-block AJAX form with a local widget stub.
  const cache = path.join(process.env.LOCALAPPDATA, 'npm-cache/_npx');
  const modulePath = fs.readdirSync(cache).map(child => path.join(cache, child, 'node_modules/playwright')).find(candidate => fs.existsSync(path.join(candidate, 'package.json')));
  assert.ok(modulePath, 'Chrome test dependency available');
  browser = await require(modulePath).chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  await page.route('**/*', route => {
    if (route.request().url().startsWith(origin)) return route.continue();
    if (route.request().url() === 'https://challenges.cloudflare.com/turnstile/v0/api.js') return route.fulfill({ contentType: 'application/javascript', body: `document.querySelectorAll('.cf-turnstile').forEach(widget=>{const token=document.createElement('input');token.type='hidden';token.name='cf-turnstile-response';token.value='browser-fixture-token';widget.append(token)});window.turnstile={reset:()=>{window.widgetReset=true}};` });
    return route.abort();
  });
  await page.goto(origin + '/custom-block');
  assert.equal(await page.locator('[name=website]').isVisible(), false);
  await page.locator('[name=name]').fill('Browser Customer');await page.locator('[name=email]').fill('browser@example.test');await page.locator('[name=whatsapp]').fill('+919876543210');
  for (const name of ['category', 'service_type']) { const value = await page.locator('[name=' + name + '] option').evaluateAll(options => options.find(option => option.value)?.value);await page.locator('[name=' + name + ']').selectOption(value); }
  await page.locator('[name=requirements]').fill('Please review my shirt fit.');
  const submitted = page.waitForResponse(response => response.url() === origin + '/enquiries');await page.locator('#btnSubmitCustomBlock').click();assert.equal((await submitted).status(), 200);
  await page.waitForFunction(() => window.widgetReset === true);assert.equal(await Lead.countDocuments({ email: 'browser@example.test' }), 1);
  assert.equal(sent, 0);
  console.log('PASS: genuine contact/custom/class/update/book enquiries; spam/malformed/honeypot rejected; mocked Siteverify failures/hostname/action/expiry/replay; atomic duplicate and IP/email limits; proxy spoofing and IPv6 grouping; no rejected lead/notification; protected Admin Leads; missing production configuration fails closed; Chrome AJAX token/reset and hidden honeypot. No external calls or screenshots.');
})().catch(error => { console.error(error);process.exitCode = 1; }).finally(async () => {
  globalThis.fetch = originalFetch;
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();if (mongo) await mongo.stop();
});
