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
const { PDFDocument } = require('pdf-lib');

const rzpPayments = new Map();
let seq = 950;
require('razorpay');
require.cache[require.resolve('razorpay')].exports = class {
  constructor() {
    this.orders = { create: async opts => ({ id: 'order_ds' + (++seq), amount: opts.amount, currency: 'INR', status: 'created' }) };
    this.payments = {
      fetch: async id => {
        if (!rzpPayments.has(id)) throw new Error('Mock payment missing');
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-digsec-'));
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  await mongoose.connect(mongo.getUri('aep_digsec_test'));

  Object.assign(process.env, {
    NODE_ENV: 'development',
    PATTERN_FILES_DIR: tmpDir,
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SESSION_SECRET: 'digsec-test-secret',
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'DigSec-Admin-2026!',
    RAZORPAY_KEY_ID: 'rzp_test_ds',
    RAZORPAY_KEY_SECRET: 'rzp_secret_ds'
  });

  const app = require('../server');
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const Product = require('../models/mongo/Product');
    const ProductFile = require('../models/mongo/ProductFile');
    const Customer = require('../models/mongo/Customer');
    const Order = require('../models/mongo/Order');
    const DownloadAccessLog = require('../models/mongo/DownloadAccessLog');
    const TaxSettings = require('../models/mongo/TaxSettings');
    const secService = require('../services/digitalSecurityService');
    const delivery = require('../services/digitalDeliveryService');
    const pdfWatermark = require('../services/pdfWatermark');
    const passwords = require('../services/customerPasswords');

    await TaxSettings.findOneAndUpdate({ key: 'default' }, { $set: { enabled: true, percentage: 18 } }, { upsert: true });

    // Create valid single-page PDF via pdf-lib
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([400, 400]);
    const validPdfBytes = Buffer.from(await pdfDoc.save());
    fs.writeFileSync(path.join(tmpDir, 'spec_wm.pdf'), validPdfBytes);

    const prod = await Product.create({
      name: 'Digital Sec Jacket',
      slug: 'dig-sec-jacket',
      category: 'men',
      description: 'Digital security jacket',
      base_price: 500,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: false, trial: false },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });
    const pf = await ProductFile.create({
      product_id: prod._id,
      file_name: 'Support Tech Spec',
      file_type: 'pdf',
      purpose: 'tech_pack',
      upload_slot: 'techpack_pdf',
      digital_file: 'spec_wm.pdf',
      file_price: 499,
      watermark_pdf: true,
      active: true
    });

    // Configure 48h download link, 30d online access, ₹99 renewal fee
    await secService.updateSettings({
      download_link_hours: 48,
      online_access_days: 30,
      renewal_fee: 99,
      expiry_reminder_hours_before: 6,
      online_expiry_reminder_days_before: 5,
      customer_watermark_enabled: true
    });

    const passHash = await passwords.hash('DigSecPass123!');
    const customer = await Customer.create({ name: 'Raja Studio', email: 'raja@example.com', phone: '9876533333', password_hash: passHash });

    const ord = await Order.create({
      customer_id: customer._id,
      account_customer_id: customer._id,
      customer_snapshot: { name: customer.name, email: customer.email, phone: customer.phone },
      subtotal: 499,
      grand_total: 588.82,
      payment_status: 'paid',
      payment_verified_at: new Date(),
      order_status: 'confirmed',
      items: [{
        product_id: prod._id,
        product_name: prod.name,
        printable_selected: false,
        quantity: 1,
        selected_files: [{ id: String(pf._id), file_name: pf.file_name, file_type: 'pdf', file_price: 499 }]
      }]
    });

    const granted = await delivery.ensure(ord._id);
    assert.ok(granted.download_token);
    const dlDiffH = (new Date(granted.download_expires_at).getTime() - new Date(granted.digital_delivery_issued_at).getTime()) / 3600000;
    assert.ok(Math.abs(dlDiffH - 48) < 0.05, 'Expected 48h download link expiry window');
    const onlineDiffD = (new Date(granted.online_access_expires_at).getTime() - new Date(granted.digital_delivery_issued_at).getTime()) / 86400000;
    assert.ok(Math.abs(onlineDiffD - 30) < 0.05, 'Expected 30d online access window');

    // Customer-specific watermark test
    const marked = await pdfWatermark.copy(path.join(tmpDir, 'spec_wm.pdf'), ord._id, { customerLabel: 'Raja Studio' });
    assert.equal(marked.subarray(0, 4).toString(), '%PDF');
    assert.ok(!marked.equals(validPdfBytes));

    // Login & download -> verify DownloadAccessLog entries recorded
    const lGet = await fetch(`${baseUrl}/login`);
    let custCookie = cookieFrom(lGet);
    const lCsrf = (await lGet.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
    const lPost = await fetch(`${baseUrl}/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ _csrf: lCsrf, email: customer.email, password: 'DigSecPass123!' }),
      redirect: 'manual'
    });
    custCookie = cookieFrom(lPost) || custCookie;

    const dlList = await fetch(`${baseUrl}/downloads/${granted.download_token}`, { headers: { Cookie: custCookie } });
    assert.equal(dlList.status, 200);
    assert.ok((await dlList.text()).includes('cannot be automatically expired'));

    const dlFile = await fetch(`${baseUrl}/downloads/${granted.download_token}/0`, { headers: { Cookie: custCookie } });
    assert.equal(dlFile.status, 200);

    const onlinePage = await fetch(`${baseUrl}/account/orders/${ord._id}/online-access`, { headers: { Cookie: custCookie } });
    assert.equal(onlinePage.status, 200);
    const onlineHtml = await onlinePage.text();
    const renewCsrf = onlineHtml.match(/const csrf = "([^"]+)"/)?.[1];
    assert.ok(onlineHtml.includes('download_list') && onlineHtml.includes('file_download'));

    // Access Renewal flow + bad signature rejection
    const renStart = await fetch(`${baseUrl}/account/orders/${ord._id}/renew-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: renewCsrf })
    });
    assert.equal(renStart.status, 200);
    const renJson = await renStart.json();
    assert.equal(renJson.amount, Math.round(99 * 118)); // ₹99 + 18% GST = ₹116.82

    const badVer = await fetch(`${baseUrl}/account/orders/${ord._id}/verify-renewal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: renewCsrf, razorpay_order_id: renJson.razorpay_order_id, razorpay_payment_id: 'pay_ds951', razorpay_signature: '0'.repeat(64) })
    });
    assert.equal(badVer.status, 400);

    rzpPayments.set('pay_ds951', { id: 'pay_ds951', order_id: renJson.razorpay_order_id, amount: renJson.amount, currency: 'INR', status: 'captured', captured: true, amount_refunded: 0 });
    const sig = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${renJson.razorpay_order_id}|pay_ds951`).digest('hex');
    const goodVer = await fetch(`${baseUrl}/account/orders/${ord._id}/verify-renewal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ _csrf: renewCsrf, razorpay_order_id: renJson.razorpay_order_id, razorpay_payment_id: 'pay_ds951', razorpay_signature: sig })
    });
    assert.equal(goodVer.status, 200);
    const updatedOrd = await Order.findById(ord._id).select('+download_token').lean();
    assert.equal(updatedOrd.access_renewal_count, 1);
    assert.notEqual(updatedOrd.download_token, granted.download_token);

    // Expiring orders check & Admin Digital Security view
    await Order.updateOne({ _id: ord._id }, { $set: { download_expires_at: new Date(Date.now() + 2 * 3600000), online_access_expires_at: new Date(Date.now() + 2 * 86400000) } });
    const expCheck = await secService.getExpiringOrders();
    assert.equal(expCheck.expiringDownloads.length, 1);
    assert.equal(expCheck.expiringOnline.length, 1);

    const admLGet = await fetch(`${baseUrl}/admin/login`);
    let admCookie = cookieFrom(admLGet);
    const admLPost = await fetch(`${baseUrl}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: admCookie },
      body: new URLSearchParams({ username: 'owner', password: 'DigSec-Admin-2026!' }),
      redirect: 'manual'
    });
    admCookie = cookieFrom(admLPost) || admCookie;
    const admDs = await fetch(`${baseUrl}/admin/digital-security`, { headers: { Cookie: admCookie } });
    assert.equal(admDs.status, 200);
    assert.ok((await admDs.text()).includes('file_download'));
    assert.ok((await DownloadAccessLog.countDocuments({ order_id: ord._id })) >= 4);

    console.log('DIGITAL_SECURITY_TEST_PASS');
  } finally {
    await new Promise(r => server.close(r));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error('DIGITAL_SECURITY_TEST_FAIL:', err);
  process.exitCode = 1;
});
