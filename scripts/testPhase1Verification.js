'use strict';

require('./isolatedTestGuard');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

function sessionCookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map(v => v.split(';')[0]).join('; ');
}

function tinyPngBuffer() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
}

const rzpMockOrders = new Map();
const rzpMockPayments = new Map();
let rzpCounter = 100;
require('razorpay');
require.cache[require.resolve('razorpay')].exports = class {
  constructor() {
    this.orders = {
      create: async opts => {
        const id = 'order_mock' + (++rzpCounter);
        const rec = { id, amount: opts.amount, currency: opts.currency || 'INR', status: 'created' };
        rzpMockOrders.set(id, rec);
        return rec;
      }
    };
    this.payments = {
      fetch: async id => {
        if (!rzpMockPayments.has(id)) throw new Error('Mock payment not found');
        return rzpMockPayments.get(id);
      }
    };
  }
};

async function createAppAndListen(mongoUri, patternDir) {
  Object.assign(process.env, {
    NODE_ENV: 'development',
    MONGODB_URI: mongoUri,
    PATTERN_FILES_DIR: patternDir,
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SESSION_SECRET: 'phase1-test-session-secret',
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'Phase1-Admin-Pass-2026!',
    RAZORPAY_KEY_ID: 'rzp_test_phase1',
    RAZORPAY_KEY_SECRET: 'rzp_secret_phase1',
    AEP_ISOLATED_MEDIA_TEST: '1',
    AEP_MEDIA_TEST_ID: 'phase1_test_01',
    PUBLIC_BASE_URL: 'http://127.0.0.1',
    APP_BASE_URL: 'http://127.0.0.1'
  });

  // Require app with active mongoose connection (clear cache on restart test)
  delete require.cache[require.resolve('../server')];
  const app = require('../server');
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl };
}

(async () => {
  const patternDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-phase1-test-'));
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  const mongoUri = mongo.getUri('aep_phase1_verification');
  await mongoose.connect(mongoUri);

  let server;
  let baseUrl;
  try {
    ({ server, baseUrl } = await createAppAndListen(mongoUri, patternDir));

    const Product = require('../models/mongo/Product');
    const ProductFile = require('../models/mongo/ProductFile');
    const Order = require('../models/mongo/Order');
    const Customer = require('../models/mongo/Customer');
    const TaxSettings = require('../models/mongo/TaxSettings');
    const DeliverySettings = require('../models/mongo/DeliverySettings');
    const FreeClaimSettings = require('../models/mongo/FreeClaimSettings');
    const FreePatternClaim = require('../models/mongo/FreePatternClaim');

    const dual = require('../services/dualSizeService');
    const pricing = require('../services/orderPricing');
    const patternOptions = require('../services/patternOptions');
    const delivery = require('../services/digitalDeliveryService');
    const otpService = require('../services/otpService');
    const freeClaimService = require('../services/freeClaimSystemService');
    const limitedStorage = require('../middleware/limitedMediaStorage');
    const passwords = require('../services/customerPasswords');

    await TaxSettings.findOneAndUpdate({ key: 'default' }, { $set: { enabled: true, percentage: 18 } }, { upsert: true });
    await DeliverySettings.findOneAndUpdate({ key: 'default' }, { $set: { free_delivery_enabled: true, free_delivery_threshold: 15000 } }, { upsert: true });
    await FreeClaimSettings.findOneAndUpdate(
      { key: 'default' },
      { $set: { enabled: true, minimum_purchase_amount: 2000, claim_expiry_hours: 24, free_sample_courier_charge: 0, require_verification: true } },
      { upsert: true }
    );

    // ------------------------------------------------------------------
    // TASK 1 CHECKS: Sizing (XS–12XL), Non-invented Numerics, Media Limits, Tiered Pricing
    // ------------------------------------------------------------------
    assert.equal(dual.isExtendedSize('2XL'), false);
    assert.equal(dual.isExtendedSize('XXL'), false);
    assert.equal(dual.isExtendedSize('3XL'), true);
    assert.equal(dual.isExtendedSize('12XL'), true);
    assert.equal(dual.defaultNumericForAlpha('8XL'), '', '8XL must not invent numeric mapping');
    assert.equal(dual.defaultNumericForAlpha('12XL'), '', '12XL must not invent numeric mapping');
    assert.equal(dual.defaultNumericForAlpha('XS'), '38');
    assert.equal(dual.defaultNumericForAlpha('7XL'), '56');

    const { size_configs } = dual.parseSizeConfigs([
      { alpha: 'M', numeric: '40', enabled: true },
      { alpha: '3XL', numeric: '48', enabled: true },
      { alpha: '8XL', numeric: '', enabled: true },
      { alpha: '12XL', numeric: '', enabled: true }
    ]);
    assert.equal(size_configs.find(s => s.alpha === '8XL').numeric, '');
    assert.equal(size_configs.find(s => s.alpha === '12XL').numeric, '');

    // Media upload limits preserved
    assert.equal(limitedStorage.mediaLimit('image/png', 10 * 1024 * 1024), 100 * 1024 * 1024);
    assert.equal(limitedStorage.mediaLimit('video/mp4', 10 * 1024 * 1024), 500 * 1024 * 1024);

    // Tiered Pricing verification
    const tierProduct = await Product.create({
      name: 'Phase 1 Tiered Slim Fit Shirt',
      slug: 'phase1-tiered-slim-shirt',
      category: 'men',
      department: 'men',
      product_type: 'shirt',
      fit: 'slim',
      description: 'Phase 1 verified shirt pattern.',
      base_price: 399,
      digital_tier_enabled: true,
      large_size_digital_price: 599,
      physical_price: 399,
      large_size_physical_price: 699,
      measurement_standard_price: 99,
      measurement_large_price: 199,
      tech_pack_price: 499,
      mini_marker_price: 499,
      mini_marker_included_sizes: 4,
      trial_price: 699,
      available_sizes: ['XS', 'S', 'M', '2XL', '3XL', '5XL', '8XL', '12XL'],
      size_configs: [
        { alpha: 'XS', numeric: '38', order: 1, enabled: true },
        { alpha: 'S', numeric: '39', order: 2, enabled: true },
        { alpha: 'M', numeric: '40', order: 3, enabled: true },
        { alpha: '2XL', numeric: '46', aliases: ['XXL'], order: 4, enabled: true },
        { alpha: '3XL', numeric: '48', order: 5, enabled: true },
        { alpha: '5XL', numeric: '52', order: 6, enabled: true },
        { alpha: '8XL', numeric: '', order: 7, enabled: true },
        { alpha: '12XL', numeric: '', order: 8, enabled: true }
      ],
      pattern_options: { printable: true, physical: true, trial: true },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });

    const dxfBytes = Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n');
    const hpglBytes = Buffer.from('IN;SP1;PA0,0;');
    const pdfBytes = Buffer.from('%PDF-1.4\n%EOF\n');
    for (const s of ['XS', 'S', 'M', '2XL', '3XL', '5XL', '8XL', '12XL']) {
      await delivery.uploadSizeFile(tierProduct._id, 'dxf', s, `shirt_${s}.dxf`, dxfBytes);
      await delivery.uploadSizeFile(tierProduct._id, 'hpgl', s, `shirt_${s}.hpgl`, hpglBytes);
      await delivery.uploadSizeFile(tierProduct._id, 'pdf', s, `shirt_${s}.pdf`, pdfBytes);
    }

    fs.writeFileSync(path.join(patternDir, 'meas_p1.pdf'), pdfBytes);
    fs.writeFileSync(path.join(patternDir, 'tech_p1.pdf'), pdfBytes);
    fs.writeFileSync(path.join(patternDir, 'mark_p1.pdf'), pdfBytes);

    const measFile = await ProductFile.create({
      product_id: tierProduct._id,
      file_name: 'Measurement Chart',
      file_type: 'pdf',
      purpose: 'specs',
      upload_slot: 'measurement_pdf',
      digital_file: 'meas_p1.pdf',
      file_price: 99,
      large_size_file_price: 199,
      price_per_selected_size: true,
      active: true
    });
    const techFile = await ProductFile.create({
      product_id: tierProduct._id,
      file_name: 'Basic Tech Pack',
      file_type: 'pdf',
      purpose: 'tech_pack',
      upload_slot: 'techpack_pdf',
      digital_file: 'tech_p1.pdf',
      file_price: 499,
      active: true
    });
    const markerFile = await ProductFile.create({
      product_id: tierProduct._id,
      file_name: 'Mini Marker Bundle',
      file_type: 'pdf',
      purpose: 'other',
      upload_slot: 'marker_pdf',
      digital_file: 'mark_p1.pdf',
      file_price: 499,
      active: true
    });

    // Soft copy: M (399) + 2XL (399) + 3XL (599) + 12XL (599) = 1996 (all 3 formats included, no format surcharge)
    const p1Price = pricing.itemPrice(tierProduct, [], [], {
      printable_selected: true,
      selected_sizes: ['M', '2XL', '3XL', '12XL'],
      selected_formats: ['dxf', 'hpgl', 'pdf'],
      quantity: 1
    });
    assert.equal(p1Price.digital, 399 + 399 + 599 + 599);

    // Measurement chart (99 + 99 + 199 + 199 = 596) + Tech Pack (499) + Mini Marker (499) + Hard Copy (M:399 + 8XL:699 = 1098) + Trial (2 * 699 = 1398)
    const p1Full = pricing.itemPrice(tierProduct, [measFile, techFile, markerFile], [], {
      printable_selected: false,
      selected_sizes: ['M', '2XL', '3XL', '12XL'],
      quantity: 1,
      physical_quantity: 2,
      physical_sizes: ['M', '8XL'],
      mini_marker_sizes: ['XS', 'S', 'M', '3XL'],
      trial_quantity: 2,
      trial_sizes: { M: 1, '8XL': 1 }
    });
    assert.equal(p1Full.digital, (99 + 99 + 199 + 199) + 499 + 499);
    assert.equal(p1Full.physical, 399 + 699);
    assert.equal(p1Full.trial, 1398);

    // Mini marker limit check: > 4 sizes rejected
    const markerErr = patternOptions.validate(tierProduct, [markerFile], {
      printable_selected: false,
      quantity: 1,
      selected_sizes: ['XS', 'S', 'M', '2XL', '3XL'],
      mini_marker_sizes: ['XS', 'S', 'M', '2XL', '3XL']
    });
    assert.ok(markerErr.includes('4'), `Expected 4-size mini marker limit error, got: ${markerErr}`);

    // Log in Customer & test Free Delivery threshold (> 15000 vs <= 15000)
    const passHash = await passwords.hash('CustomerPass123!');
    const customer = await Customer.create({
      name: 'Test Tailor',
      email: 'tailor1@example.com',
      phone: '9876543210',
      password_hash: passHash,
      address: '10 Anna Salai',
      city: 'Chennai',
      state: 'Tamil Nadu',
      pincode: '600002'
    });
    let custCookie = '';
    {
      const loginGet = await fetch(`${baseUrl}/login`);
      custCookie = sessionCookieFrom(loginGet);
      const html = await loginGet.text();
      const csrf = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
      const loginPost = await fetch(`${baseUrl}/account/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
        body: new URLSearchParams({ _csrf: csrf, email: customer.email, password: 'CustomerPass123!' }),
        redirect: 'manual'
      });
      custCookie = sessionCookieFrom(loginPost) || custCookie;
    }

    // Physical order > ₹15,000 (24 copies * ₹699 on 8XL = ₹16,776)
    const draftHigh = await fetch(`${baseUrl}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        customer: { name: customer.name, email: customer.email, phone: customer.phone },
        shipping: { address: '10 Anna Salai', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002' },
        items: [{
          product_id: String(tierProduct._id),
          printable_selected: false,
          quantity: 0,
          physical_sizes: ['8XL'],
          physical_quantity: 24,
          trial_quantity: 0,
          selected_files: []
        }]
      })
    });
    assert.equal(draftHigh.status, 200);
    const createHigh = await fetch(`${baseUrl}/checkout/payment-method/proceed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ payment_method: 'upi' })
    });
    assert.equal(createHigh.status, 200);
    const highJson = await createHigh.json();
    const highOrder = await Order.findOne({ razorpay_order_id: highJson.razorpay_order_id }).lean();
    assert.equal(highOrder.subtotal, 16776);
    assert.equal(highOrder.free_delivery_applied, true);
    assert.equal(highOrder.delivery_charge, 0);
    assert.equal(highOrder.shipping_payment_status, 'not_applicable');

    // Verify Failed Payment Tamper Rejection (bad signature leaves order unpaid & no download_token)
    const badVerify = await fetch(`${baseUrl}/checkout/razorpay-callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        razorpay_order_id: highOrder.razorpay_order_id,
        razorpay_payment_id: 'pay_tampered123',
        razorpay_signature: '0'.repeat(64)
      })
    });
    assert.equal(badVerify.status, 400);
    const stillUnpaid = await Order.findById(highOrder._id).select('+download_token').lean();
    assert.notEqual(stillUnpaid.payment_status, 'paid');
    assert.ok(!stillUnpaid.download_token);

    // Order below ₹15,000 (₹2,097 -> free_delivery_applied: false)
    const draftMid = await fetch(`${baseUrl}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        customer: { name: customer.name, email: customer.email, phone: customer.phone },
        shipping: { address: '10 Anna Salai', city: 'Chennai', state: 'Tamil Nadu', pincode: '600002' },
        items: [{
          product_id: String(tierProduct._id),
          printable_selected: true,
          selected_sizes: ['M', '3XL', '8XL'],
          selected_formats: ['dxf', 'hpgl', 'pdf'],
          quantity: 1,
          physical_sizes: ['M'],
          physical_quantity: 1,
          selected_files: [String(techFile._id)]
        }]
      })
    });
    assert.equal(draftMid.status, 200);
    const createMid = await fetch(`${baseUrl}/checkout/payment-method/proceed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ payment_method: 'upi' })
    });
    assert.equal(createMid.status, 200);
    const midJson = await createMid.json();
    const midOrder = await Order.findOne({ razorpay_order_id: midJson.razorpay_order_id }).lean();
    assert.equal(midOrder.free_delivery_applied, false);
    assert.equal(midOrder.grand_total > 2000, true);

    // Verify valid Razorpay HMAC payment signature -> unlocks order & download token!
    const validPayId = 'pay_validmid123';
    rzpMockPayments.set(validPayId, {
      id: validPayId,
      order_id: midOrder.razorpay_order_id,
      amount: Math.round(Number(midOrder.grand_total) * 100),
      currency: 'INR',
      status: 'captured',
      captured: true,
      amount_refunded: 0
    });
    const validSig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${midOrder.razorpay_order_id}|${validPayId}`)
      .digest('hex');
    const goodVerify = await fetch(`${baseUrl}/checkout/razorpay-callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        razorpay_order_id: midOrder.razorpay_order_id,
        razorpay_payment_id: validPayId,
        razorpay_signature: validSig
      }),
      redirect: 'manual'
    });
    assert.equal(goodVerify.status, 302, 'Unexpected verify status ' + goodVerify.status + ': ' + (await goodVerify.text()));
    const paidMid = await Order.findById(midOrder._id).select('+download_token +download_assets').lean();
    assert.equal(paidMid.payment_status, 'paid');
    assert.ok(paidMid.download_token);
    assert.ok(paidMid.download_assets.length >= 1);

    // ------------------------------------------------------------------
    // TASK 2 CHECKS: Option A, Option B, Cross-Option Dedup, 24h Expiry, Admin Controls
    // ------------------------------------------------------------------
    // Option A via HTTP endpoints (/free-claim/*)
    const fcPage = await fetch(`${baseUrl}/free-claim`);
    assert.equal(fcPage.status, 200);
    const guestCookie = sessionCookieFrom(fcPage);
    const fcHtml = await fcPage.text();
    const fcCsrf = fcHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
    assert.ok(fcCsrf);

    const optAEmail = 'optA-user@example.com';
    const optAPhone = '9811112222';
    const sendE = await fetch(`${baseUrl}/free-claim/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({ _csrf: fcCsrf, email: optAEmail })
    });
    const sendEJson = await sendE.json();
    assert.equal(sendE.status, 200);
    assert.ok(sendEJson.dev_preview_otp);

    const verE = await fetch(`${baseUrl}/free-claim/verify-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({ _csrf: fcCsrf, email: optAEmail, otp: sendEJson.dev_preview_otp })
    });
    assert.equal(verE.status, 200);

    const sendP = await fetch(`${baseUrl}/free-claim/send-phone-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({ _csrf: fcCsrf, phone: optAPhone })
    });
    const sendPJson = await sendP.json();
    assert.equal(sendP.status, 200);
    assert.ok(sendPJson.dev_preview_otp);

    const verP = await fetch(`${baseUrl}/free-claim/verify-phone-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({ _csrf: fcCsrf, phone: optAPhone, otp: sendPJson.dev_preview_otp })
    });
    assert.equal(verP.status, 200);

    const claimARes = await fetch(`${baseUrl}/free-claim/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({
        _csrf: fcCsrf,
        option: 'first_time_verified',
        product_id: String(tierProduct._id),
        size: 'M',
        name: 'Option A Customer',
        address: '42 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001'
      })
    });
    assert.equal(claimARes.status, 200);
    const claimAJson = await claimARes.json();
    assert.equal(claimAJson.summary.basicMeasurementChart.chest.length > 0, true);
    assert.equal(claimAJson.summary.basicMeasurementChart.shoulder.length > 0, true);
    assert.equal(claimAJson.summary.basicMeasurementChart.length.length > 0, true);
    assert.equal(claimAJson.summary.basicMeasurementChart.sleeve.length > 0, true);
    assert.ok(!claimAJson.claim.download_token, 'Physical claim must NEVER issue digital CAD download token');

    // Duplicate email rejected
    const dupA = await fetch(`${baseUrl}/free-claim/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
      body: JSON.stringify({
        _csrf: fcCsrf,
        option: 'first_time_verified',
        product_id: String(tierProduct._id),
        size: 'L',
        name: 'Option A Dup',
        address: '42 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001'
      })
    });
    assert.equal(dupA.status, 409);

    // Expired > 24h verification rejected
    const expiredCust = await Customer.create({
      name: 'Expired Account',
      email: 'expired24h@example.com',
      phone: '9822223333',
      email_verified: true,
      phone_verified: true,
      verified_at: new Date(Date.now() - 25 * 60 * 60 * 1000)
    });
    const expCheck = await freeClaimService.checkClaimEligibility({
      email: expiredCust.email,
      phone: expiredCust.phone,
      customerId: expiredCust._id,
      option: 'first_time_verified'
    });
    assert.equal(expCheck.eligible, false);
    assert.equal(expCheck.expired, true);

    // Option B — Purchase Benefit for signed-in Customer with ≥ ₹2,000 paid order + Admin configurable courier charge (₹75)
    await freeClaimService.updateSettings({
      enabled: true,
      eligible_product_ids: [String(tierProduct._id)],
      eligible_sizes: ['XS', 'M', '3XL'],
      minimum_purchase_amount: 2000,
      claim_expiry_hours: 24,
      free_sample_courier_charge: 75,
      require_verification: true
    });
    const claimBRes = await freeClaimService.submitClaim({
      email: customer.email,
      phone: customer.phone,
      customerId: customer._id,
      option: 'purchase_benefit',
      productId: String(tierProduct._id),
      size: '3XL',
      orderId: String(paidMid._id),
      deliveryAddress: { name: customer.name, address: customer.address, city: customer.city, state: customer.state, pincode: customer.pincode }
    });
    assert.equal(claimBRes.success, true);
    assert.equal(claimBRes.claim.courier_charge, 75);
    assert.equal(claimBRes.claim.claim_option, 'purchase_benefit');
    assert.ok(!claimBRes.claim.download_token);

    // Prevent Option A duplicate after Option B already claimed
    const e2 = await otpService.sendEmailOtp(customer.email);
    await otpService.verifyEmailOtp(customer.email, e2.mock);
    const p2 = await otpService.sendOtp(customer.phone);
    await otpService.verifyOtp(customer.phone, p2.mock);
    const crossDup = await freeClaimService.submitClaim({
      email: customer.email,
      phone: customer.phone,
      customerId: customer._id,
      option: 'first_time_verified',
      productId: String(tierProduct._id),
      size: 'M',
      deliveryAddress: { name: customer.name, address: customer.address, city: customer.city, state: customer.state, pincode: customer.pincode }
    });
    assert.equal(crossDup.success, false);
    assert.equal(crossDup.status, 409);

    // Admin login & Admin Free Claims view + Cycle 1, 2, 3!
    const adminLoginGet = await fetch(`${baseUrl}/admin/login`);
    let adminCookie = sessionCookieFrom(adminLoginGet);
    const adminLoginPost = await fetch(`${baseUrl}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ username: 'owner', password: 'Phase1-Admin-Pass-2026!' }),
      redirect: 'manual'
    });
    adminCookie = sessionCookieFrom(adminLoginPost) || adminCookie;

    const adminClaimsRes = await fetch(`${baseUrl}/admin/free-claims`, { headers: { Cookie: adminCookie } });
    assert.equal(adminClaimsRes.status, 200);
    const adminClaimsHtml = await adminClaimsRes.text();
    assert.ok(adminClaimsHtml.includes(optAEmail.toLowerCase()));

    // Update Claim status via Admin
    const statusPost = await fetch(`${baseUrl}/admin/free-claims/${claimBRes.claim._id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ claim_status: 'fulfilled', delivery_status: 'dispatched' }),
      redirect: 'manual'
    });
    assert.equal(statusPost.status, 302);
    const updatedClaimB = await FreePatternClaim.findById(claimBRes.claim._id).lean();
    assert.equal(updatedClaimB.claim_status, 'fulfilled');
    assert.equal(updatedClaimB.delivery_status, 'dispatched');

    // ------------------------------------------------------------------
    // TASK 3 CHECKS: 3 Complete Publish / Unpublish / Delete / Republish Cycles
    // ------------------------------------------------------------------
    async function getEditorTokens(productId) {
      const r = await fetch(`${baseUrl}/admin/products/${productId ? productId + '/edit' : 'new'}`, { headers: { Cookie: adminCookie } });
      assert.equal(r.status, 200);
      const html = await r.text();
      const csrf = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
      return { csrf, html };
    }

    // CYCLE 1: Create product -> upload images & pattern files -> sizes & prices -> Save Draft -> Publish -> verify storefront
    const newEd = await getEditorTokens(null);
    const createProdRes = await fetch(`${baseUrl}/admin/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({
        _csrf: newEd.csrf,
        name: 'Cycle One Kurta',
        slug: 'cycle-one-kurta',
        department: 'men',
        category: 'men',
        product_type: 'shirt',
        fit: 'regular',
        description: 'Cycle 1 initial draft product',
        base_price: '399',
        digital_tier_enabled: 'on',
        large_size_digital_price: '599',
        physical_price: '399',
        large_size_physical_price: '699',
        measurement_standard_price: '99',
        measurement_large_price: '199',
        tech_pack_price: '499',
        trial_price: '699',
        mini_marker_price: '499',
        mini_marker_included_sizes: '4',
        available_sizes: 'M, 3XL',
        printable_enabled: 'on',
        physical_enabled: 'on',
        trial_enabled: 'on',
        status: 'draft',
        pattern_configuration: '1',
        admin_action: 'save'
      }),
      redirect: 'manual'
    });
    assert.equal(createProdRes.status, 302);
    const cycle1Prod = await Product.findOne({ slug: 'cycle-one-kurta' }).lean();
    assert.ok(cycle1Prod);
    assert.equal(cycle1Prod.active, false);

    // Upload private CAD files for M & 3XL and an image via multipart form
    const ed1 = await getEditorTokens(cycle1Prod._id);
    await delivery.uploadSizeFile(cycle1Prod._id, 'dxf', 'M', 'kurta_m.dxf', dxfBytes);
    await delivery.uploadSizeFile(cycle1Prod._id, 'dxf', '3XL', 'kurta_3xl.dxf', dxfBytes);

    // Draft must be 404 on customer storefront before publish
    const draftStore = await fetch(`${baseUrl}/product/cycle-one-kurta`);
    assert.equal(draftStore.status, 404);

    // Publish Cycle 1 with image upload
    const form1 = new FormData();
    form1.set('_csrf', ed1.csrf);
    form1.set('name', 'Cycle One Kurta');
    form1.set('slug', 'cycle-one-kurta');
    form1.set('department', 'men');
    form1.set('category', 'men');
    form1.set('product_type', 'shirt');
    form1.set('fit', 'regular');
    form1.set('description', 'Cycle 1 published garment pattern');
    form1.set('base_price', '399');
    form1.set('digital_tier_enabled', 'on');
    form1.set('large_size_digital_price', '599');
    form1.set('physical_price', '399');
    form1.set('large_size_physical_price', '699');
    form1.set('available_sizes', 'M, 3XL');
    form1.set('printable_enabled', 'on');
    form1.set('physical_enabled', 'on');
    form1.set('trial_enabled', 'on');
    form1.set('trial_price', '699');
    form1.set('status', 'active');
    form1.set('pattern_configuration', '1');
    form1.set('admin_action', 'activate');
    form1.set('option_image_digital_1', new Blob([tinyPngBuffer()], { type: 'image/png' }), 'soft1.png');

    const pub1Res = await fetch(`${baseUrl}/admin/products/${cycle1Prod._id}/edit`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form1,
      redirect: 'manual'
    });
    assert.equal(pub1Res.status, 302, 'Unexpected pub1 status ' + pub1Res.status + ': ' + (await pub1Res.text()).slice(0, 300));
    const live1 = await fetch(`${baseUrl}/product/cycle-one-kurta`);
    assert.equal(live1.status, 200);
    const live1Html = await live1.text();
    assert.ok(live1Html.includes('Cycle 1 published garment pattern'));

    // CYCLE 2: Unpublish -> verify unavailable -> Replace image & update details -> Republish -> verify live
    const ed2 = await getEditorTokens(cycle1Prod._id);
    const unpubRes = await fetch(`${baseUrl}/admin/products/${cycle1Prod._id}/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({
        _csrf: ed2.csrf,
        name: 'Cycle One Kurta',
        slug: 'cycle-one-kurta',
        category: 'men',
        description: 'Cycle 1 published garment pattern',
        base_price: '399',
        available_sizes: 'M, 3XL',
        status: 'active',
        pattern_configuration: '1',
        admin_action: 'deactivate'
      }),
      redirect: 'manual'
    });
    assert.equal(unpubRes.status, 302);
    assert.equal((await fetch(`${baseUrl}/product/cycle-one-kurta`)).status, 404);
    const unpubCart = await fetch(`${baseUrl}/cart/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ product_id: String(cycle1Prod._id), selected_sizes: ['M'], selected_formats: ['dxf'], quantity: 1 })
    });
    assert.equal(unpubCart.status, 400);

    // Replace details & image then Republish
    const ed2b = await getEditorTokens(cycle1Prod._id);
    const form2 = new FormData();
    form2.set('_csrf', ed2b.csrf);
    form2.set('name', 'Cycle Two Updated Kurta');
    form2.set('slug', 'cycle-one-kurta');
    form2.set('category', 'men');
    form2.set('description', 'Cycle 2 republished description with updated image');
    form2.set('base_price', '399');
    form2.set('digital_tier_enabled', 'on');
    form2.set('large_size_digital_price', '599');
    form2.set('physical_price', '399');
    form2.set('large_size_physical_price', '699');
    form2.set('trial_price', '699');
    form2.set('available_sizes', 'M, 3XL');
    form2.set('printable_enabled', 'on');
    form2.set('physical_enabled', 'on');
    form2.set('trial_enabled', 'on');
    form2.set('status', 'active');
    form2.set('pattern_configuration', '1');
    form2.set('admin_action', 'activate');
    form2.set('option_image_digital_1', new Blob([tinyPngBuffer()], { type: 'image/png' }), 'soft1_v2.png');

    const repubRes = await fetch(`${baseUrl}/admin/products/${cycle1Prod._id}/edit`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form2,
      redirect: 'manual'
    });
    assert.equal(repubRes.status, 302);
    const live2 = await fetch(`${baseUrl}/product/cycle-one-kurta`);
    assert.equal(live2.status, 200);
    const live2Html = await live2.text();
    assert.ok(live2Html.includes('Cycle Two Updated Kurta'));
    assert.ok(live2Html.includes('Cycle 2 republished description with updated image'));

    // CYCLE 3: Create temp product -> Publish -> Safe Delete -> Recreate & Publish again
    const tempProd = await Product.create({
      name: 'Temp Delete Cycle Product',
      slug: 'temp-delete-cycle',
      category: 'men',
      description: 'Temporary product for safe deletion cycle.',
      base_price: 399,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: false, trial: false },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });
    await delivery.uploadSizeFile(tempProd._id, 'dxf', 'M', 'temp_m.dxf', dxfBytes);
    assert.equal((await fetch(`${baseUrl}/product/temp-delete-cycle`)).status, 200);

    // Active product cannot be deleted while live; deactivate first then delete safely
    await fetch(`${baseUrl}/admin/products/${tempProd._id}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ _csrf: ed2b.csrf }),
      redirect: 'manual'
    });
    const delRes = await fetch(`${baseUrl}/admin/products/${tempProd._id}/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ _csrf: ed2b.csrf }),
      redirect: 'manual'
    });
    assert.equal(delRes.status, 302);
    assert.equal(await Product.findById(tempProd._id), null);
    assert.ok(await Product.findById(tierProduct._id), 'Sibling product must survive temp deletion');

    // Recreate & publish again cleanly
    const tempRecreated = await Product.create({
      name: 'Temp Delete Cycle Product Recreated',
      slug: 'temp-delete-cycle',
      category: 'men',
      description: 'Recreated temporary product verified.',
      base_price: 399,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: false, trial: false },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });
    await delivery.uploadSizeFile(tempRecreated._id, 'dxf', 'M', 'temp2_m.dxf', dxfBytes);
    assert.equal((await fetch(`${baseUrl}/product/temp-delete-cycle`)).status, 200);

    // Unpublish product WITH existing paid order -> purchase blocked, delete blocked, existing customer download still works!
    await Product.updateOne({ _id: tierProduct._id }, { $set: { active: false } });
    assert.equal((await fetch(`${baseUrl}/product/${tierProduct.slug}`)).status, 404);
    const delProtected = await fetch(`${baseUrl}/admin/products/${tierProduct._id}/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
      body: new URLSearchParams({ _csrf: ed2b.csrf }),
      redirect: 'manual'
    });
    assert.equal(delProtected.status, 302);
    assert.ok(await Product.findById(tierProduct._id), 'Paid-order product must not be deleted');
    const dlRes = await fetch(`${baseUrl}/downloads/${paidMid.download_token}`, { headers: { Cookie: custCookie } });
    assert.equal(dlRes.status, 200, 'Existing paid customer download remains intact after product unpublish');
    await Product.updateOne({ _id: tierProduct._id }, { $set: { active: true } });

    // Server Restart Persistence Check
    await new Promise(resolve => server.close(resolve));
    ({ server, baseUrl } = await createAppAndListen(mongoUri, patternDir));
    const afterRestart = await fetch(`${baseUrl}/product/cycle-one-kurta`);
    assert.equal(afterRestart.status, 200);
    assert.ok((await afterRestart.text()).includes('Cycle Two Updated Kurta'));

    console.log('PHASE_1_VERIFICATION_PASS');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(patternDir, { recursive: true, force: true });
    fs.rmSync(path.join(__dirname, '../private/verification/isolated-media/phase1_test_01'), { recursive: true, force: true });
  }
})().catch(err => {
  console.error('PHASE_1_VERIFICATION_FAIL:', err);
  process.exitCode = 1;
});
