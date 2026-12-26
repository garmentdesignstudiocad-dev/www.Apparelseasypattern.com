'use strict';

require('./isolatedTestGuard');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';

const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map(v => v.split(';')[0]).join('; ');
}

function mergeCookies(oldCookie, res) {
  const map = new Map();
  for (const part of String(oldCookie || '').split(';').map(s => s.trim()).filter(Boolean)) {
    const idx = part.indexOf('=');
    if (idx > 0) map.set(part.slice(0, idx), part);
  }
  for (const part of String(cookieFrom(res)).split(';').map(s => s.trim()).filter(Boolean)) {
    const idx = part.indexOf('=');
    if (idx > 0) map.set(part.slice(0, idx), part);
  }
  return [...map.values()].join('; ');
}

(async () => {
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  await mongoose.connect(mongo.getUri('aep_phase6_test'));

  Object.assign(process.env, {
    NODE_ENV: 'development',
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SESSION_SECRET: 'phase6-test-secret',
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'owner-password',
    RAZORPAY_KEY_ID: 'rzp_test_p6',
    RAZORPAY_KEY_SECRET: 'rzp_secret_p6'
  });

  const Product = require('../models/mongo/Product');
  const Customer = require('../models/mongo/Customer');
  const Order = require('../models/mongo/Order');
  const FactoryProject = require('../models/mongo/FactoryProject');
  const BulkQuote = require('../models/mongo/BulkQuote');
  const PatternRequest = require('../models/mongo/PatternRequest');
  const PatternUpdateSubscription = require('../models/mongo/PatternUpdateSubscription');
  const SampleCredit = require('../models/mongo/SampleCredit');
  const MilestoneClaim = require('../models/mongo/MilestoneClaim');
  const RewardWallet = require('../models/mongo/RewardWallet');
  const NotificationLog = require('../models/mongo/NotificationLog');
  const phase6Service = require('../services/phase6Service');
  const confirmProductPayment = require('../services/productPaymentConfirmation');

  const [prodA, prodB] = await Promise.all([
    Product.create({
      name: 'Basic Slim Fit Shirt',
      slug: 'basic-slim-fit-shirt-p6',
      department: 'Men',
      category: 'shirts',
      status: 'active',
      featured: true,
      available_sizes: ['S', 'M', 'L', 'XL'],
      base_price: 399,
      physical_price: 399,
      trial_price: 699,
      tech_pack_price: 499
    }),
    Product.create({
      name: 'Men Formal Trousers',
      slug: 'men-formal-trousers-p6',
      department: 'Men',
      category: 'trousers',
      status: 'active',
      available_sizes: ['30', '32', '34'],
      base_price: 499,
      physical_price: 499,
      trial_price: 699
    })
  ]);

  const passwords = require('../services/customerPasswords');
  const customer = await Customer.create({
    name: 'Arun Textiles',
    email: 'arun@phase6.test',
    phone: '9876543210',
    password_hash: await passwords.hash('TestPass123!'),
    email_verified: true,
    phone_verified: true,
    verified_at: new Date()
  });

  // 1. Seed verified paid order with Trial Fit Sample (699) + Pattern Spend (10200 -> unlocks 10000 milestone)
  const trialOrder = await Order.create({
    customer_id: customer._id,
    account_customer_id: customer._id,
    customer_snapshot: { name: customer.name, email: customer.email, phone: customer.phone },
    items: [{
      product_id: prodA._id,
      product_name: prodA.name,
      quantity: 1,
      selected_sizes: ['M', 'L'],
      selected_formats: ['dxf', 'pdf'],
      trial_quantity: 1,
      trial_sizes: { M: 1 },
      trial_price: 699,
      total_price: 10200
    }],
    subtotal: 10200,
    original_subtotal: 10200,
    trial_total: 699,
    tax_rate: 18,
    tax_amount: 1836,
    grand_total: 12036,
    payment_status: 'unpaid',
    order_status: 'pending',
    razorpay_order_id: 'rzp_ord_p6_1'
  });

  await confirmProductPayment(trialOrder, 'rzp_ord_p6_1', 'rzp_pay_p6_1');

  // Verify Sample-to-Purchase Credit issued cleanly & Milestone (₹10,000 -> +1,000 pts) unlocked
  const availCredits = await phase6Service.getAvailableSampleCredits(customer._id);
  assert.equal(availCredits.length, 1);
  assert.equal(availCredits[0].credit_amount, 699);

  const milestoneClaims = await MilestoneClaim.find({ customer_id: customer._id }).lean();
  assert.equal(milestoneClaims.length, 1);
  assert.equal(milestoneClaims[0].milestone_threshold, 10000);
  assert.equal(milestoneClaims[0].bonus_points, 1000);

  const wallet = await RewardWallet.findOne({ customer_id: customer._id }).lean();
  assert.equal(wallet.points_balance, 10200 + 1000); // 10200 earn pts + 1000 milestone bonus!

  // 2. Test Sample-to-Purchase Credit redemption on subsequent order + reversal safety
  const creditCheck = await phase6Service.resolveSampleCreditForCheckout({
    customerId: customer._id,
    useCredit: true,
    nonTrialSubtotal: 2000
  });
  assert.equal(creditCheck.discountAmount, 699);
  assert.ok(creditCheck.credit);

  const redeemOrder = await Order.create({
    customer_id: customer._id,
    account_customer_id: customer._id,
    customer_snapshot: { name: customer.name, email: customer.email, phone: customer.phone },
    items: [{ product_id: prodB._id, product_name: prodB.name, quantity: 1, selected_sizes: ['32'], total_price: 1301 }],
    subtotal: 1301,
    original_subtotal: 2000,
    sample_credit_id: creditCheck.credit._id,
    sample_credit_amount: 699,
    tax_rate: 18,
    tax_amount: 234.18,
    grand_total: 1535.18,
    payment_status: 'paid',
    payment_verified_at: new Date(),
    order_status: 'confirmed'
  });
  await phase6Service.markSampleCreditRedeemed(redeemOrder);
  const redeemedRow = await SampleCredit.findById(creditCheck.credit._id).lean();
  assert.equal(redeemedRow.status, 'redeemed');
  assert.equal(String(redeemedRow.redeemed_order_id), String(redeemOrder._id));

  await phase6Service.reverseSampleCreditForOrder(redeemOrder);
  const restoredCredit = await SampleCredit.findById(creditCheck.credit._id).lean();
  assert.equal(restoredCredit.status, 'available');

  // 3. Fabric Consumption Calculator server validation & math
  assert.throws(() => phase6Service.calculateFabricConsumption({ garment_type: 'shirt', fabric_width_cm: 25, order_quantity: 10 }), /between 70 and 220/);
  assert.throws(() => phase6Service.calculateFabricConsumption({ garment_type: 'shirt', fabric_width_cm: 148, order_quantity: 0 }), /between 1 and 100,000/);
  const calc = phase6Service.calculateFabricConsumption({ garment_type: 'shirt', fabric_width_cm: 148, shrinkage_pct: 2, wastage_pct: 4, order_quantity: 100, size_label: 'M' });
  assert.ok(calc.total_gross_m > calc.total_net_m && calc.estimated_rolls >= 2);

  // 4. Boot HTTP Express app and test all routes end-to-end
  const app = require('../server');
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const origin = `http://127.0.0.1:${server.address().port}`;

    // Anonymous guard checks
    const libAnon = await fetch(`${origin}/account/library`, { redirect: 'manual' });
    assert.equal(libAnon.status, 303);
    const wsAnon = await fetch(`${origin}/account/factory-workspace`, { redirect: 'manual' });
    assert.equal(wsAnon.status, 303);
    const anAnon = await fetch(`${origin}/account/analytics`, { redirect: 'manual' });
    assert.equal(anAnon.status, 303);

    // Log in customer
    const loginPage = await fetch(`${origin}/login`);
    let custCookie = cookieFrom(loginPage);
    const loginHtml = await loginPage.text();
    const loginCsrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    const loginRes = await fetch(`${origin}/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ _csrf: loginCsrf, email: customer.email, password: 'TestPass123!' }).toString(),
      redirect: 'manual'
    });
    assert.equal(loginRes.status, 303);
    custCookie = mergeCookies(custCookie, loginRes);

    // Customer Pattern Library
    const libRes = await fetch(`${origin}/account/library`, { headers: { Cookie: custCookie } });
    assert.equal(libRes.status, 200);
    const libHtml = await libRes.text();
    assert.match(libHtml, /Basic Slim Fit Shirt/);

    // Fabric Calculator HTML + API
    const calcPage = await fetch(`${origin}/fabric-calculator`);
    assert.equal(calcPage.status, 200);
    const calcApi = await fetch(`${origin}/api/fabric-calculator`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ garment_type: 'trousers', fabric_width_cm: 150, order_quantity: 20, shrinkage_pct: 2, wastage_pct: 5 })
    });
    assert.equal(calcApi.status, 200);
    const calcJson = await calcApi.json();
    assert.equal(calcJson.success, true);

    const calcBad = await fetch(`${origin}/api/fabric-calculator`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ garment_type: 'shirt', fabric_width_cm: 999, order_quantity: 10 })
    });
    assert.equal(calcBad.status, 400);

    // Factory Project Workspace CRUD
    const wsPage = await fetch(`${origin}/account/factory-workspace`, { headers: { Cookie: custCookie } });
    assert.equal(wsPage.status, 200);
    custCookie = mergeCookies(custCookie, wsPage);
    const wsHtml = await wsPage.text();
    const p6Csrf = wsHtml.match(/action="\/account\/factory-workspace"[\s\S]*?name="_csrf" value="([^"]+)"/)[1];

    const createProj = await fetch(`${origin}/account/factory-workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({
        _csrf: p6Csrf,
        project_name: 'Export Shirt Lot 22',
        style_code: 'SFS-22',
        product_id: String(prodA._id),
        fabric_type: 'Poplin',
        fabric_width_cm: '148',
        batch_sizes: 'M',
        batch_qtys: '120'
      }).toString(),
      redirect: 'manual'
    });
    assert.equal(createProj.status, 302);
    const projDoc = await FactoryProject.findOne({ customer_id: customer._id, project_name: 'Export Shirt Lot 22' }).lean();
    assert.ok(projDoc);
    assert.equal(projDoc.total_pieces, 120);

    await fetch(`${origin}/account/factory-workspace/${projDoc._id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ _csrf: p6Csrf, status: 'cutting' }).toString(),
      redirect: 'manual'
    });
    const updatedProj = await FactoryProject.findById(projDoc._id).lean();
    assert.equal(updatedProj.status, 'cutting');

    // Bulk Purchase Quote
    const bqPage = await fetch(`${origin}/bulk-quote`, { headers: { Cookie: custCookie } });
    assert.equal(bqPage.status, 200);
    const bqHtml = await bqPage.text();
    const bqCsrf = bqHtml.match(/action="\/bulk-quote"[\s\S]*?name="_csrf" value="([^"]+)"/)[1];
    custCookie = mergeCookies(custCookie, bqPage);

    const bqPost = await fetch(`${origin}/bulk-quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({
        _csrf: bqCsrf,
        contact_name: customer.name,
        company_name: 'Arun Garments Pvt Ltd',
        email: customer.email,
        phone: customer.phone,
        product_id: String(prodA._id),
        sets: '25',
        include_soft_copy: 'on'
      }).toString(),
      redirect: 'manual'
    });
    assert.equal(bqPost.status, 302);
    const quoteDoc = await BulkQuote.findOne({ email: customer.email }).lean();
    assert.ok(quoteDoc);
    assert.equal(quoteDoc.volume_discount_percent, 5);
    assert.ok(quoteDoc.estimated_grand_total > 0);

    // Request a Pattern
    const rpPage = await fetch(`${origin}/request-pattern`, { headers: { Cookie: custCookie } });
    assert.equal(rpPage.status, 200);
    const rpHtml = await rpPage.text();
    const rpCsrf = rpHtml.match(/action="\/request-pattern"[\s\S]*?name="_csrf" value="([^"]+)"/)[1];
    custCookie = mergeCookies(custCookie, rpPage);

    const rpPost = await fetch(`${origin}/request-pattern`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({
        _csrf: rpCsrf,
        requester_name: customer.name,
        email: customer.email,
        phone: customer.phone,
        garment_category: 'Cargo Jacket',
        target_sizes: 'S-4XL',
        fit_style: 'Relaxed',
        reference_notes: 'Require utility pockets and gusset sleeve in DXF & PDF.'
      }).toString(),
      redirect: 'manual'
    });
    assert.equal(rpPost.status, 302);
    const reqDoc = await PatternRequest.findOne({ garment_category: 'Cargo Jacket' }).lean();
    assert.ok(reqDoc);

    // Product Comparison & Recommendations on Product Page
    const cmpRes = await fetch(`${origin}/compare?ids=${prodA._id},${prodB._id}`);
    assert.equal(cmpRes.status, 200);
    const cmpHtml = await cmpRes.text();
    assert.match(cmpHtml, /Basic Slim Fit Shirt/);
    assert.match(cmpHtml, /Men Formal Trousers/);

    const prodPage = await fetch(`${origin}/product/${prodA.slug}`, { headers: { Cookie: custCookie } });
    assert.equal(prodPage.status, 200);
    const prodHtml = await prodPage.text();
    assert.match(prodHtml, /Recommended Garment Patterns/);
    assert.match(prodHtml, /Men Formal Trousers/);

    // Pattern Update Subscription
    const subUpdRes = await fetch(`${origin}/pattern-updates/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ product_id: String(prodA._id), email: customer.email }).toString(),
      redirect: 'manual'
    });
    assert.equal(subUpdRes.status, 302);
    const updSub = await PatternUpdateSubscription.findOne({ product_id: prodA._id, email: customer.email }).lean();
    assert.ok(updSub);

    // Customer Analytics & Milestones view
    const custAnRes = await fetch(`${origin}/account/analytics`, { headers: { Cookie: custCookie } });
    assert.equal(custAnRes.status, 200);
    const custAnHtml = await custAnRes.text();
    assert.match(custAnHtml, /Customer Analytics/);

    const rwRes = await fetch(`${origin}/account/rewards`, { headers: { Cookie: custCookie } });
    assert.equal(rwRes.status, 200);
    const rwHtml = await rwRes.text();
    assert.match(rwHtml, /Purchase Milestone Rewards/);
    assert.match(rwHtml, /Studio Starter/);

    // Admin Consoles (Bulk Quotes, Pattern Requests + Pattern Update Trigger, Analytics)
    const admLGet = await fetch(`${origin}/admin/login`);
    let adminCookie = cookieFrom(admLGet);
    const adminLogin = await fetch(`${origin}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ username: 'owner', password: 'owner-password' }).toString(),
      redirect: 'manual'
    });
    assert.equal(adminLogin.status, 302);
    adminCookie = mergeCookies(adminCookie, adminLogin);

    const admBq = await fetch(`${origin}/admin/bulk-quotes`, { headers: { Cookie: adminCookie } });
    assert.equal(admBq.status, 200);
    assert.match(await admBq.text(), /Arun Garments Pvt Ltd/);

    const admNotify = await fetch(`${origin}/admin/pattern-updates/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ product_id: String(prodA._id), update_note: 'Added XS-7XL DXF v2' }).toString(),
      redirect: 'manual'
    });
    assert.equal(admNotify.status, 302);
    const notifRow = await NotificationLog.findOne({ destination: customer.email, event: 'pattern_update' }).lean();
    assert.ok(notifRow);

    const admAn = await fetch(`${origin}/admin/analytics`, { headers: { Cookie: adminCookie } });
    assert.equal(admAn.status, 200);
    assert.match(await admAn.text(), /Basic Slim Fit Shirt/);

    console.log('PHASE6_ADVANCED_FEATURES_TEST_PASS');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
  }
})();
