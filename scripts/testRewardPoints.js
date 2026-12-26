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

const rzpMockPayments = new Map();
let rzpCounter = 500;
require('razorpay');
require.cache[require.resolve('razorpay')].exports = class {
  constructor() {
    this.orders = {
      create: async opts => ({ id: 'order_rw' + (++rzpCounter), amount: opts.amount, currency: 'INR', status: 'created' })
    };
    this.payments = {
      fetch: async id => {
        if (!rzpMockPayments.has(id)) throw new Error('Unknown mock pay ID');
        return rzpMockPayments.get(id);
      }
    };
  }
};

function cookieFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map(v => v.split(';')[0]).join('; ');
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-rewards-'));
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
  await mongoose.connect(mongo.getUri('aep_rewards_test'));

  Object.assign(process.env, {
    NODE_ENV: 'development',
    PATTERN_FILES_DIR: tmpDir,
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SESSION_SECRET: 'rewards-test-secret',
    ADMIN_USERNAME: 'owner',
    ADMIN_PASSWORD: 'Rewards-Admin-2026!',
    RAZORPAY_KEY_ID: 'rzp_test_rw',
    RAZORPAY_KEY_SECRET: 'rzp_secret_rw'
  });

  const app = require('../server');
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const Product = require('../models/mongo/Product');
    const Customer = require('../models/mongo/Customer');
    const Order = require('../models/mongo/Order');
    const TaxSettings = require('../models/mongo/TaxSettings');
    const RewardWallet = require('../models/mongo/RewardWallet');
    const RewardTransaction = require('../models/mongo/RewardTransaction');
    const rewardService = require('../services/rewardPointsService');
    const confirmPayment = require('../services/productPaymentConfirmation');
    const passwords = require('../services/customerPasswords');

    await TaxSettings.findOneAndUpdate({ key: 'default' }, { $set: { enabled: true, percentage: 18 } }, { upsert: true });

    const prod = await Product.create({
      name: 'Reward Test Coat',
      slug: 'reward-test-coat',
      category: 'men',
      description: 'Coats pattern for reward testing',
      base_price: 2000,
      available_sizes: ['M'],
      pattern_options: { printable: true, physical: false, trial: false },
      images: ['/images/reference/blue-shirt-main.jpg'],
      active: true,
      status: 'active'
    });
    const delivery = require('../services/digitalDeliveryService');
    await delivery.uploadSizeFile(prod._id, 'dxf', 'M', 'coat_m.dxf', Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'));

    const passHash = await passwords.hash('RewardPass123!');
    const customer = await Customer.create({ name: 'Reward Buyer', email: 'rewardbuyer@example.com', phone: '9876500001', password_hash: passHash });

    // 1. Unpaid order awards ZERO points
    const unpaidOrder = await Order.create({
      customer_id: customer._id,
      account_customer_id: customer._id,
      subtotal: 5500,
      grand_total: 6490,
      razorpay_order_id: 'order_unpaid501',
      payment_status: 'unpaid',
      order_status: 'pending'
    });
    const unpaidRes = await rewardService.onPaidOrderConfirmed(unpaidOrder);
    assert.equal(unpaidRes.skipped, true);

    // 2. Verified paid order awards ₹1 (excl GST) = 1 point & 30-day expiry; duplicate confirmation ignored
    rzpMockPayments.set('pay_rw501', { id: 'pay_rw501', order_id: 'order_unpaid501', amount: 649000, currency: 'INR', status: 'captured', captured: true, amount_refunded: 0 });
    await confirmPayment(unpaidOrder, 'order_unpaid501', 'pay_rw501');
    // Retry confirmPayment (concurrent/duplicate guard)
    const paidOrder = await Order.findById(unpaidOrder._id).lean();
    const dupEarn = await rewardService.onPaidOrderConfirmed(paidOrder);
    assert.equal(dupEarn.duplicate, true);

    let walletSum = await rewardService.getWalletSummary(customer._id);
    assert.equal(walletSum.wallet.points_balance, 5500, '₹5500 excl GST must award exactly 5500 pts');
    assert.equal(await RewardTransaction.countDocuments({ order_id: unpaidOrder._id, type: 'earn' }), 1);

    // 3. Qualifying paid purchase extends existing balance validity by 30 days
    const oldDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    await RewardWallet.updateOne({ customer_id: customer._id }, { $set: { expires_at: oldDate } });
    const order2 = await Order.create({
      customer_id: customer._id,
      account_customer_id: customer._id,
      subtotal: 1000,
      grand_total: 1180,
      razorpay_order_id: 'order_rw502',
      payment_status: 'unpaid',
      order_status: 'pending'
    });
    await confirmPayment(order2, 'order_rw502', 'pay_rw502');
    walletSum = await rewardService.getWalletSummary(customer._id);
    assert.equal(walletSum.wallet.points_balance, 6500);
    assert.ok(new Date(walletSum.wallet.expires_at).getTime() > oldDate.getTime() + 20 * 24 * 60 * 60 * 1000);

    // 4. Reverse applicable points on cancellation/refund
    await rewardService.reverseForOrder(order2, 'Cancelled test order');
    walletSum = await rewardService.getWalletSummary(customer._id);
    assert.equal(walletSum.wallet.points_balance, 5500);
    // Reversal idempotency
    const revDup = await rewardService.reverseForOrder(order2, 'Duplicate reverse check');
    assert.equal(revDup.duplicate, true);
    assert.equal(walletSum.wallet.points_balance, 5500);

    // 5. All 6 redemption slabs validated
    const settings = await rewardService.getSettings();
    assert.equal(settings.slabs.length, 6);
    assert.deepEqual(settings.slabs.map(s => [s.points, s.discount_amount, s.min_order_amount]), [
      [5000, 400, 1500],
      [10000, 800, 4000],
      [15000, 1200, 6000],
      [25000, 2000, 10000],
      [50000, 4000, 20000],
      [75000, 6000, 30000]
    ]);

    // Reject 5,000-pt redemption when order < ₹1,500
    await assert.rejects(
      () => rewardService.validateRedemption({ customerId: customer._id, pointsRequested: 5000, eligibleSubtotal: 1200 }),
      /minimum order/i
    );

    // Checkout with 5,000 points redeemed on ₹2,000 order -> ₹400 discount => subtotal ₹1,600 => +18% GST => ₹1,888
    const loginGet = await fetch(`${baseUrl}/login`);
    let custCookie = cookieFrom(loginGet);
    const loginHtml = await loginGet.text();
    const csrf = loginHtml.match(/name="_csrf" value="([^"]+)"/)?.[1];
    const loginPost = await fetch(`${baseUrl}/account/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: custCookie },
      body: new URLSearchParams({ _csrf: csrf, email: customer.email, password: 'RewardPass123!' }),
      redirect: 'manual'
    });
    custCookie = cookieFrom(loginPost) || custCookie;

    const coDraft = await fetch(`${baseUrl}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({
        customer: { name: customer.name, email: customer.email, phone: customer.phone },
        reward_points: 5000,
        items: [{ product_id: String(prod._id), selected_sizes: ['M'], selected_formats: ['dxf'], quantity: 1 }]
      })
    });
    assert.equal(coDraft.status, 200);
    const coProceed = await fetch(`${baseUrl}/checkout/payment-method/proceed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: custCookie },
      body: JSON.stringify({ payment_method: 'upi' })
    });
    assert.equal(coProceed.status, 200);
    const coJson = await coProceed.json();
    const redeemedOrder = await Order.findOne({ razorpay_order_id: coJson.razorpay_order_id }).lean();
    assert.equal(redeemedOrder.original_subtotal, 2000);
    assert.equal(redeemedOrder.reward_points_redeemed, 5000);
    assert.equal(redeemedOrder.reward_discount_amount, 400);
    assert.equal(redeemedOrder.subtotal, 1600);
    assert.equal(redeemedOrder.tax_amount, 288);
    assert.equal(redeemedOrder.grand_total, 1888);

    // Confirm redeemed order -> deducts 5,000 pts and awards 1,600 pts -> 5500 - 5000 + 1600 = 2100 pts
    await confirmPayment(redeemedOrder, redeemedOrder.razorpay_order_id, 'pay_rw503');
    walletSum = await rewardService.getWalletSummary(customer._id);
    assert.equal(walletSum.wallet.points_balance, 2100);

    // 6. Expiry check + Customer Wallet UI + Admin Rewards UI + Admin Refund reversal
    const walletPage = await fetch(`${baseUrl}/account/rewards`, { headers: { Cookie: custCookie } });
    assert.equal(walletPage.status, 200);
    const walletHtml = await walletPage.text();
    assert.ok(walletHtml.includes('2,100'));

    const admLoginGet = await fetch(`${baseUrl}/admin/login`);
    let admCookie = cookieFrom(admLoginGet);
    const admLoginPost = await fetch(`${baseUrl}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: admCookie },
      body: new URLSearchParams({ username: 'owner', password: 'Rewards-Admin-2026!' }),
      redirect: 'manual'
    });
    admCookie = cookieFrom(admLoginPost) || admCookie;
    const admRw = await fetch(`${baseUrl}/admin/rewards`, { headers: { Cookie: admCookie } });
    assert.equal(admRw.status, 200);
    assert.ok((await admRw.text()).includes('rewardbuyer@example.com'));

    // Admin refund reverses 1,600 awarded points cleanly
    const refundRes = await fetch(`${baseUrl}/admin/orders/${redeemedOrder._id}/refund`, {
      method: 'POST',
      headers: { Cookie: admCookie },
      redirect: 'manual'
    });
    assert.equal(refundRes.status, 302);
    walletSum = await rewardService.getWalletSummary(customer._id);
    assert.equal(walletSum.wallet.points_balance, 500);

    // Expired balance zeroes cleanly after > 30 days
    await RewardWallet.updateOne({ customer_id: customer._id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    walletSum = await rewardService.getWalletSummary(customer._id);
    assert.equal(walletSum.wallet.points_balance, 0);

    console.log('REWARD_POINTS_TEST_PASS');
  } finally {
    await new Promise(r => server.close(r));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch(err => {
  console.error('REWARD_POINTS_TEST_FAIL:', err);
  process.exitCode = 1;
});
