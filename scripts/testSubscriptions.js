'use strict';

require('./isolatedTestGuard');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const rzpOrders = new Map();
const rzpPayments = new Map();
let seq = 800;
require('razorpay');
require.cache[require.resolve('razorpay')].exports = class {
  constructor() {
    this.orders = {
      create: async opts => {
        const id = 'order_sub' + (++seq);
        const rec = { id, amount: opts.amount, currency: opts.currency || 'INR', status: 'created' };
        rzpOrders.set(id, rec);
        return rec;
      }
    };
    this.payments = {
      fetch: async id => {
        if (!rzpPayments.has(id)) throw new Error('Unknown mock pay');
        return rzpPayments.get(id);
      }
    };
  }
};

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map(v => v.split(';')[0]).join('; ');
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-subs-'));
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  await mongoose.connect(mongo.getUri('aep_subs_test'));

  Object.assign(process.env, {
    NODE_ENV: 'development',
    PATTERN_FILES_DIR: tmpDir,
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SESSION_SECRET: 'subs-test-secret',
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'Subs-Admin-2026!',
    RAZORPAY_KEY_ID: 'rzp_test_sub',
    RAZORPAY_KEY_SECRET: 'rzp_secret_sub'
  });

  const app = require('../server');
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const Product = require('../models/mongo/Product');
    const Customer = require('../models/mongo/Customer');
    const Order = require('../models/mongo/Order');
    const CustomerSubscription = require('../models/mongo/CustomerSubscription');
    const TaxSettings = require('../models/mongo/TaxSettings');
    const subService = require('../services/subscriptionService');
    const delivery = require('../services/digitalDeliveryService');
    const passwords = require('../services/customerPasswords');

    await TaxSettings.findOneAndUpdate({ key: 'default' }, { $set: { enabled: true, percentage: 18 } }, { upsert: true });

    const prod = await Product.create({
      name: 'Sub Tier Jacket',
      slug: 'sub-tier-jacket',
      category: 'men',
      description: 'Jacket for subscription test',
      base_price: 5000,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: false, trial: false },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });
    await delivery.uploadSizeFile(prod._id, 'dxf', 'M', 'jacket_m.dxf', Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'));

    const passHash = await passwords.hash('SubPass123!');
    const customer = await Customer.create({ name: 'Member Buyer', email: 'member@example.com', phone: '9876511111', password_hash: passHash });

    // Login customer
    const lGet = await fetch(`${baseUrl}/login`);
    let custCookie = cookieFrom(lGet);
    const lCsrf = (await lGet.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
    const lPost = await fetch(`${baseUrl}/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ _csrf: lCsrf, email: customer.email, password: 'SubPass123!' }),
      redirect: 'manual'
    });
    custCookie = cookieFrom(lPost) || custCookie;

    // 1. Plans rendered & recurring auto-charge stays disabled
    const settings = await subService.getSettings();
    assert.equal(settings.recurring_auto_charge, false);
    assert.equal(settings.plans.find(p => p.code === 'basic').monthly_price, 499);
    assert.equal(settings.plans.find(p => p.code === 'professional').monthly_price, 799);
    assert.equal(settings.plans.find(p => p.code === 'premium').monthly_price, 1500);

    const subGet = await fetch(`${baseUrl}/subscriptions`, { headers: { Cookie: custCookie } });
    assert.equal(subGet.status, 200);
    const subHtml = await subGet.text();
    const subCsrf = subHtml.match(/const csrf = "([^"]+)"/)?.[1];
    assert.ok(subCsrf);

    // 2. Create Basic order (₹499 + 18% GST = ₹588.82 => 58882 paise)
    const createBasic = await fetch(`${baseUrl}/subscriptions/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, plan_code: 'basic' })
    });
    assert.equal(createBasic.status, 200);
    const basicOrderJson = await createBasic.json();
    assert.equal(basicOrderJson.amount, 58882);

    // Invalid signature must fail & leave subscription pending (not active!)
    const badVer = await fetch(`${baseUrl}/subscriptions/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, razorpay_order_id: basicOrderJson.razorpay_order_id, razorpay_payment_id: 'pay_sub1', razorpay_signature: '0'.repeat(64) })
    });
    assert.equal(badVer.status, 400);
    assert.equal(await subService.getActiveSubscription(customer._id), null);

    // Valid payment verifies & activates Basic (5%, 1 consultation, 30 days)
    rzpPayments.set('pay_sub1', { id: 'pay_sub1', order_id: basicOrderJson.razorpay_order_id, amount: 58882, currency: 'INR', status: 'captured', captured: true, amount_refunded: 0 });
    const sig1 = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${basicOrderJson.razorpay_order_id}|pay_sub1`).digest('hex');
    const ver1 = await fetch(`${baseUrl}/subscriptions/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, razorpay_order_id: basicOrderJson.razorpay_order_id, razorpay_payment_id: 'pay_sub1', razorpay_signature: sig1 })
    });
    assert.equal(ver1.status, 200);
    let active = await subService.getActiveSubscription(customer._id);
    assert.equal(active.plan_code, 'basic');
    assert.equal(active.consultations_limit, 1);

    // 3. Consultation booking limit enforcement (1 allowed on Basic, 2nd rejected with 409)
    const c1 = await fetch(`${baseUrl}/subscriptions/book-consultation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, topic: 'Collar fit review' })
    });
    assert.equal(c1.status, 200);
    const c2 = await fetch(`${baseUrl}/subscriptions/book-consultation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, topic: 'Second booking rejected' })
    });
    assert.equal(c2.status, 409);

    // 4. Renewal extends validity by another 30 days (~60 days total from start)
    const renewBasic = await fetch(`${baseUrl}/subscriptions/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, plan_code: 'basic', renewal: true })
    });
    const renewJson = await renewBasic.json();
    rzpPayments.set('pay_sub2', { id: 'pay_sub2', order_id: renewJson.razorpay_order_id, amount: renewJson.amount, currency: 'INR', status: 'captured', captured: true, amount_refunded: 0 });
    const sig2 = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${renewJson.razorpay_order_id}|pay_sub2`).digest('hex');
    const ver2 = await fetch(`${baseUrl}/subscriptions/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, razorpay_order_id: renewJson.razorpay_order_id, razorpay_payment_id: 'pay_sub2', razorpay_signature: sig2 })
    });
    assert.equal(ver2.status, 200);
    active = await subService.getActiveSubscription(customer._id);
    assert.ok(new Date(active.valid_until).getTime() > Date.now() + 50 * 24 * 60 * 60 * 1000, 'Renewal must extend validity');

    // 5. Upgrade to Premium & verify tiered checkout discounts (₹5,000 -> 0%, ₹10,000 -> 12%, ₹25,000 -> 15%)
    const createPrem = await fetch(`${baseUrl}/subscriptions/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, plan_code: 'premium' })
    });
    const premJson = await createPrem.json();
    assert.equal(premJson.amount, 177000); // 1500 + 18% GST = 1770
    rzpPayments.set('pay_sub3', { id: 'pay_sub3', order_id: premJson.razorpay_order_id, amount: 177000, currency: 'INR', status: 'captured', captured: true, amount_refunded: 0 });
    const sig3 = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${premJson.razorpay_order_id}|pay_sub3`).digest('hex');
    await fetch(`${baseUrl}/subscriptions/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: subCsrf, razorpay_order_id: premJson.razorpay_order_id, razorpay_payment_id: 'pay_sub3', razorpay_signature: sig3 })
    });
    active = await subService.getActiveSubscription(customer._id);
    assert.equal(active.plan_code, 'premium');
    assert.equal(active.consultations_limit, 3);
    assert.equal(active.bulk_purchase_benefits, true);

    assert.equal(subService.discountForOrder(active, 5000).amount, 0);
    assert.equal(subService.discountForOrder(active, 10000).percent, 12);
    assert.equal(subService.discountForOrder(active, 10000).amount, 1200);
    assert.equal(subService.discountForOrder(active, 25000).percent, 15);
    assert.equal(subService.discountForOrder(active, 25000).amount, 3750);

    // Checkout HTTP order with quantity 2 * ₹5,000 = ₹10,000 -> 12% off (₹1,200) -> ₹8,800 subtotal + 18% GST = ₹10,384
    const co1 = await fetch(`${baseUrl}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        customer: { name: customer.name, email: customer.email, phone: customer.phone },
        items: [{ product_id: String(prod._id), selected_sizes: ['M'], selected_formats: ['dxf'], quantity: 2 }]
      })
    });
    assert.equal(co1.status, 200);
    const coProceed = await fetch(`${baseUrl}/checkout/payment-method/proceed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ payment_method: 'upi' })
    });
    const coJson = await coProceed.json();
    const ord = await Order.findOne({ razorpay_order_id: coJson.razorpay_order_id }).lean();
    assert.equal(ord.subscription_plan_code, 'premium');
    assert.equal(ord.subscription_discount_percent, 12);
    assert.equal(ord.subscription_discount_amount, 1200);
    assert.equal(ord.subtotal, 8800);
    assert.equal(ord.tax_amount, 1584);
    assert.equal(ord.grand_total, 10384);

    // 6. Admin console & Expiry transition check
    const admLGet = await fetch(`${baseUrl}/admin/login`);
    let admCookie = cookieFrom(admLGet);
    const admLPost = await fetch(`${baseUrl}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: admCookie },
      body: new URLSearchParams({ username: 'owner', password: 'Subs-Admin-2026!' }),
      redirect: 'manual'
    });
    admCookie = cookieFrom(admLPost) || admCookie;
    const admPage = await fetch(`${baseUrl}/admin/subscriptions`, { headers: { Cookie: admCookie } });
    assert.equal(admPage.status, 200);
    assert.ok((await admPage.text()).includes('member@example.com'));

    await CustomerSubscription.updateOne({ _id: active._id }, { $set: { valid_until: new Date(Date.now() - 1000) } });
    assert.equal(await subService.getActiveSubscription(customer._id), null);

    console.log('SUBSCRIPTIONS_TEST_PASS');
  } finally {
    await new Promise(r => server.close(r));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error('SUBSCRIPTIONS_TEST_FAIL:', err);
  process.exitCode = 1;
});
