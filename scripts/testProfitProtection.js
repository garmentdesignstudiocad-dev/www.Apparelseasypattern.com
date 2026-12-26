'use strict';

require('./isolatedTestGuard');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let seq = 900;
require('razorpay');
require.cache[require.resolve('razorpay')].exports = class {
  constructor() {
    this.orders = { create: async opts => ({ id: 'order_pp' + (++seq), amount: opts.amount, currency: 'INR', status: 'created' }) };
    this.payments = { fetch: async id => ({ id, status: 'captured', captured: true, amount_refunded: 0 }) };
  }
};

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map(v => v.split(';')[0]).join('; ');
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-profit-'));
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  await mongoose.connect(mongo.getUri('aep_profit_test'));

  Object.assign(process.env, {
    NODE_ENV: 'development',
    PATTERN_FILES_DIR: tmpDir,
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SESSION_SECRET: 'profit-test-secret',
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'Profit-Admin-2026!',
    RAZORPAY_KEY_ID: 'rzp_test_pp',
    RAZORPAY_KEY_SECRET: 'rzp_secret_pp'
  });

  const app = require('../server');
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const Product = require('../models/mongo/Product');
    const ProductFile = require('../models/mongo/ProductFile');
    const Customer = require('../models/mongo/Customer');
    const CustomerSubscription = require('../models/mongo/CustomerSubscription');
    const RewardWallet = require('../models/mongo/RewardWallet');
    const DeliverySettings = require('../models/mongo/DeliverySettings');
    const TaxSettings = require('../models/mongo/TaxSettings');
    const Order = require('../models/mongo/Order');
    const profitService = require('../services/profitProtectionService');
    const delivery = require('../services/digitalDeliveryService');
    const passwords = require('../services/customerPasswords');

    await TaxSettings.findOneAndUpdate({ key: 'default' }, { $set: { enabled: true, percentage: 18 } }, { upsert: true });
    await DeliverySettings.findOneAndUpdate({ key: 'default' }, { $set: { free_delivery_enabled: true, free_delivery_threshold: 15000, free_delivery_eligible_states: ['Tamil Nadu', 'Karnataka'] } }, { upsert: true });

    const p1 = await Product.create({
      name: 'Complete Bundle Shirt',
      slug: 'complete-bundle-shirt',
      category: 'men',
      description: 'Complete bundle test shirt',
      base_price: 800,
      making_cost: 400,
      physical_price: 1000,
      physical_making_cost: 800,
      trial_price: 700,
      trial_making_cost: 550,
      minimum_margin_percent: 20,
      complete_bundle_savings: 250,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: true, trial: true },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });
    const p2 = await Product.create({
      name: 'Second Bundle Pant',
      slug: 'second-bundle-pant',
      category: 'men',
      description: 'Custom bundle test pant',
      base_price: 1200,
      making_cost: 500,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: false, trial: false },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });

    await delivery.uploadSizeFile(p1._id, 'dxf', 'M', 'p1_m.dxf', Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'));
    await delivery.uploadSizeFile(p2._id, 'dxf', 'M', 'p2_m.dxf', Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'));
    fs.writeFileSync(path.join(tmpDir, 'm.pdf'), Buffer.from('%PDF-1.4\n%EOF\n'));
    fs.writeFileSync(path.join(tmpDir, 't.pdf'), Buffer.from('%PDF-1.4\n%EOF\n'));
    const measFile = await ProductFile.create({ product_id: p1._id, file_name: 'Meas', file_type: 'pdf', purpose: 'specs', upload_slot: 'measurement_pdf', digital_file: 'm.pdf', file_price: 100, active: true });
    const techFile = await ProductFile.create({ product_id: p1._id, file_name: 'Tech', file_type: 'pdf', purpose: 'tech_pack', upload_slot: 'techpack_pdf', digital_file: 't.pdf', file_price: 500, active: true });

    // 1. Making cost & Margin math check
    const evalM = profitService.evaluateProductMargin(p1);
    assert.equal(evalM.digital_margin_amount, 400);
    assert.equal(evalM.digital_margin_percent, 50);
    assert.equal(evalM.digital_floor_price, 500); // 400 / (1 - 0.2) = 500
    assert.equal(evalM.physical_floor_price, 1000); // 800 / (1 - 0.2) = 1000

    // 2. Indian eligible state vs non-eligible / foreign check
    const ds = await DeliverySettings.findOne({ key: 'default' }).lean();
    assert.equal(profitService.isEligibleIndianLocation('Tamil Nadu', ds), true);
    assert.equal(profitService.isEligibleIndianLocation('Kerala', ds), false); // restricted in test setting to TN + KA
    assert.equal(profitService.isEligibleIndianLocation('New York', ds), false);

    // 3. Special rule: ₹400 reward slab on ₹1,500+ MUST NOT stack with subscription discount;
    // AND Hard Copy & Trial margins must stay protected from subscription discounts
    const passHash = await passwords.hash('ProfitPass123!');
    const customer = await Customer.create({ name: 'Margin Buyer', email: 'margin@example.com', phone: '9876522222', password_hash: passHash });
    await RewardWallet.create({ customer_id: customer._id, points_balance: 5000, expires_at: new Date(Date.now() + 20 * 86400000) });
    await CustomerSubscription.create({
      customer_id: customer._id,
      plan_code: 'professional',
      plan_name: 'Professional',
      amount_excl_gst: 799,
      total_amount: 942.82,
      payment_status: 'paid',
      payment_verified_at: new Date(),
      status: 'active',
      starts_at: new Date(),
      valid_until: new Date(Date.now() + 30 * 86400000),
      consultations_limit: 2,
      discount_tiers: [{ min_order_amount: 0, discount_percent: 8 }]
    });

    const lGet = await fetch(`${baseUrl}/login`);
    let custCookie = cookieFrom(lGet);
    const lCsrf = (await lGet.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
    const lPost = await fetch(`${baseUrl}/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ _csrf: lCsrf, email: customer.email, password: 'ProfitPass123!' }),
      redirect: 'manual'
    });
    custCookie = cookieFrom(lPost) || custCookie;

    // Complete Bundle + ₹400 reward on Professional sub:
    // Digital subtotal = 800 + 100 + 500 = 1400; Physical = 1000; ProductSubtotal = 2400
    // Bundle savings = 250; Special ₹400 reward applied; Subscription 8% MUST NOT stack (0)!
    // Subtotal after discounts = 2400 - 250 - 400 = 1750!
    const coRes = await fetch(`${baseUrl}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        customer: { name: customer.name, email: customer.email, phone: customer.phone },
        shipping: { address: '12 Anna Salai', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002' },
        reward_points: 5000,
        items: [{
          product_id: String(p1._id),
          selected_sizes: ['M'],
          physical_sizes: ['M'],
          selected_formats: ['dxf'],
          quantity: 1,
          physical_quantity: 1,
          selected_files: [String(measFile._id), String(techFile._id)],
          bundle_type: 'complete_bundle'
        }]
      })
    });
    assert.equal(coRes.status, 200);
    const coProceed = await fetch(`${baseUrl}/checkout/payment-method/proceed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ payment_method: 'upi' })
    });
    const ord1Json = await coProceed.json();
    const ord1 = await Order.findOne({ razorpay_order_id: ord1Json.razorpay_order_id }).lean();
    assert.equal(ord1.bundle_type, 'complete_bundle');
    assert.equal(ord1.bundle_discount_amount, 250);
    assert.equal(ord1.reward_discount_amount, 400);
    assert.equal(ord1.subscription_discount_amount, 0, '₹400 reward slab must NOT stack with subscription discount');
    assert.equal(ord1.subtotal, 1750);

    // 4. High-value ₹20,000+ order unlocks selected free bonus product + Tamil Nadu Free Delivery
    const highDraft = await fetch(`${baseUrl}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        customer: { name: customer.name, email: customer.email, phone: customer.phone },
        shipping: { address: '12 Anna Salai', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002' },
        high_value_free_product_id: String(p2._id),
        high_value_free_product_size: 'M',
        items: [{
          product_id: String(p1._id),
          selected_sizes: ['M'],
          physical_sizes: ['M'],
          selected_formats: ['dxf'],
          quantity: 1,
          physical_quantity: 22 // 22 * 1000 = 22,000 physical + 800 digital
        }]
      })
    });
    assert.equal(highDraft.status, 200);
    const highProceed = await fetch(`${baseUrl}/checkout/payment-method/proceed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ payment_method: 'upi' })
    });
    const highJson = await highProceed.json();
    const highOrd = await Order.findOne({ razorpay_order_id: highJson.razorpay_order_id }).lean();
    assert.equal(highOrd.free_delivery_applied, true);
    assert.equal(String(highOrd.high_value_free_product_id), String(p2._id));
    // Verify Hard Copy ₹22,000 was NOT discounted by Professional 8%; ONLY Digital ₹800 got 8% (₹64)!
    assert.equal(highOrd.subscription_discount_amount, 64);

    // 5. Build Your Own Bundle & Smart Cart & Admin Profit Console
    const bndPage = await fetch(`${baseUrl}/bundles`);
    assert.equal(bndPage.status, 200);
    assert.ok((await bndPage.text()).includes('Complete Bundle'));

    const addCustom = await fetch(`${baseUrl}/bundles/add-custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ items: [{ product_id: String(p1._id), size: 'M' }, { product_id: String(p2._id), size: 'M' }] })
    });
    assert.equal(addCustom.status, 200);
    const smartCart = await fetch(`${baseUrl}/cart`, { headers: { Cookie: custCookie } });
    assert.equal(smartCart.status, 200);
    const smartCartHtml = await smartCart.text();
    assert.ok(smartCartHtml.includes('Build Your Own Bundle Savings'));
    assert.ok(smartCartHtml.includes('Rewards Estimate:'));

    const admLGet = await fetch(`${baseUrl}/admin/login`);
    let admCookie = cookieFrom(admLGet);
    const admLPost = await fetch(`${baseUrl}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: admCookie },
      body: new URLSearchParams({ username: 'owner', password: 'Profit-Admin-2026!' }),
      redirect: 'manual'
    });
    admCookie = cookieFrom(admLPost) || admCookie;
    const admPP = await fetch(`${baseUrl}/admin/profit-protection`, { headers: { Cookie: admCookie } });
    assert.equal(admPP.status, 200);
    assert.ok((await admPP.text()).includes('Complete Bundle Shirt'));

    console.log('PROFIT_PROTECTION_TEST_PASS');
  } finally {
    await new Promise(r => server.close(r));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error('PROFIT_PROTECTION_TEST_FAIL:', err);
  process.exitCode = 1;
});
