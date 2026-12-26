'use strict';

const crypto = require('node:crypto');
const Razorpay = require('razorpay');
const DigitalSecuritySettings = require('../models/mongo/DigitalSecuritySettings');
const DownloadAccessLog = require('../models/mongo/DownloadAccessLog');
const DigitalRenewalOrder = require('../models/mongo/DigitalRenewalOrder');
const Order = require('../models/mongo/Order');
const Customer = require('../models/mongo/Customer');
const { validate: validatePaymentConfig } = require('../config/payment');
const pricing = require('./orderPricing');
const delivery = require('./digitalDeliveryService');

async function getSettings() {
  const doc = await DigitalSecuritySettings.findOne({ key: 'default' }).lean();
  if (doc) return doc;
  return new DigitalSecuritySettings().toObject();
}

async function updateSettings(payload = {}) {
  const dlHours = Math.round(Number(payload.download_link_hours ?? 24));
  const onlineDays = Math.round(Number(payload.online_access_days ?? 30));
  const renewalFee = Number(payload.renewal_fee ?? 99);
  const dlRemHours = Math.round(Number(payload.expiry_reminder_hours_before ?? 6));
  const onlineRemDays = Math.round(Number(payload.online_expiry_reminder_days_before ?? 5));

  if (!Number.isFinite(dlHours) || dlHours < 24 || dlHours > 48) {
    throw new Error('Secure download link validity must be between 24 and 48 hours.');
  }
  if (!Number.isFinite(onlineDays) || onlineDays < 1 || onlineDays > 365) {
    throw new Error('Protected online access duration must be between 1 and 365 days.');
  }
  if (!Number.isFinite(renewalFee) || renewalFee < 0 || renewalFee > 50000) {
    throw new Error('Access renewal fee must be between 0 and 50,000.');
  }

  return DigitalSecuritySettings.findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        download_link_hours: dlHours,
        online_access_days: onlineDays,
        renewal_fee: renewalFee,
        expiry_reminder_hours_before: Number.isFinite(dlRemHours) ? Math.max(1, Math.min(48, dlRemHours)) : 6,
        online_expiry_reminder_days_before: Number.isFinite(onlineRemDays) ? Math.max(1, Math.min(30, onlineRemDays)) : 5,
        customer_watermark_enabled: payload.customer_watermark_enabled !== 'off' && payload.customer_watermark_enabled !== false
      }
    },
    { upsert: true, new: true, runValidators: true }
  ).lean();
}

function ipHash(ip) {
  if (!ip) return '';
  return crypto.createHash('sha256').update(String(ip)).digest('hex').slice(0, 16);
}

async function logAccess({ orderId, customerId = null, assetIndex = null, assetName = '', accessType, req = null }) {
  if (!orderId || !accessType) return null;
  return DownloadAccessLog.create({
    order_id: orderId,
    customer_id: customerId || null,
    asset_index: assetIndex,
    asset_name: String(assetName || '').slice(0, 240),
    access_type: accessType,
    ip_hash: req ? ipHash(req.ip || req.headers?.['x-forwarded-for'] || '') : '',
    user_agent: req ? String(req.get?.('user-agent') || '').slice(0, 180) : ''
  }).catch(() => null);
}

async function getOrderAccessLogs(orderId) {
  return DownloadAccessLog.find({ order_id: orderId }).sort({ createdAt: -1 }).limit(100).lean();
}

async function getCustomerAccessLogs(customerId) {
  return DownloadAccessLog.find({ customer_id: customerId }).sort({ createdAt: -1 }).limit(100).lean();
}

function getRazorpayClient() {
  const { configured } = validatePaymentConfig();
  if (!configured) return null;
  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
  });
}

async function createRenewalCheckout({ orderId, customerId }) {
  if (!/^[a-f\d]{24}$/i.test(String(orderId || ''))) {
    throw Object.assign(new Error('Invalid order reference.'), { statusCode: 400 });
  }
  const order = await Order.findOne({
    _id: orderId,
    $or: [{ account_customer_id: customerId }, { customer_id: customerId }],
    payment_status: 'paid',
    order_status: { $ne: 'cancelled' }
  }).select('+download_assets').lean();
  if (!order) {
    throw Object.assign(new Error('Paid digital order not found.'), { statusCode: 404 });
  }

  const settings = await getSettings();
  const fee = Number(settings.renewal_fee ?? 99);
  const gstRate = await pricing.taxRate();
  const totals = pricing.totals(fee, 0, gstRate);

  // If Admin configured renewal fee as 0, allow immediate free access extension safely without gateway
  if (totals.amount <= 0) {
    const extended = await applyRenewalGrant(order._id, customerId, settings);
    return { freeRenewal: true, order: extended };
  }

  const rzp = getRazorpayClient();
  if (!rzp) {
    throw Object.assign(new Error('Payment gateway is not configured for access renewal.'), { statusCode: 503 });
  }

  const renewalRec = await DigitalRenewalOrder.create({
    order_id: order._id,
    customer_id: customerId,
    amount_excl_gst: totals.subtotal,
    gst_rate: gstRate,
    gst_amount: totals.tax,
    total_amount: totals.total,
    payment_status: 'unpaid'
  });

  const rzpOrder = await rzp.orders.create({
    amount: totals.amount,
    currency: 'INR',
    receipt: `aep_ren_${String(renewalRec._id).slice(-16)}`
  });

  await DigitalRenewalOrder.updateOne({ _id: renewalRec._id }, { $set: { razorpay_order_id: rzpOrder.id } });
  return {
    freeRenewal: false,
    renewal_id: String(renewalRec._id),
    razorpay_order_id: rzpOrder.id,
    amount: totals.amount,
    currency: 'INR',
    key: process.env.RAZORPAY_KEY_ID
  };
}

async function applyRenewalGrant(orderId, customerId, settingsInput) {
  const settings = settingsInput || await getSettings();
  const dlHours = Math.min(48, Math.max(24, Number(settings.download_link_hours || 24)));
  const onlineDays = Math.max(1, Number(settings.online_access_days || 30));
  const now = new Date();
  const dlExpires = new Date(now.getTime() + dlHours * 3600000);
  const onlineExpires = new Date(now.getTime() + onlineDays * 86400000);

  await delivery.ensure(orderId);
  const newToken = crypto.randomBytes(32).toString('hex');
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, payment_status: 'paid', order_status: { $ne: 'cancelled' } },
    {
      $set: {
        download_token: newToken,
        download_expires_at: dlExpires,
        online_access_expires_at: onlineExpires,
        digital_delivery_issued_at: now,
        download_expiry_notified_at: null,
        online_expiry_notified_at: null
      },
      $inc: { access_renewal_count: 1 }
    },
    { new: true }
  ).select('+download_token +download_assets').lean();

  await logAccess({
    orderId,
    customerId,
    assetName: `Renewed ${dlHours}h link + ${onlineDays}d online portal access`,
    accessType: 'renewal'
  });
  return updated;
}

async function verifyRenewalPayment({ orderId, customerId, razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  if (!/^order_[a-zA-Z0-9]+$/.test(String(razorpayOrderId || '')) ||
      !/^pay_[a-zA-Z0-9]+$/.test(String(razorpayPaymentId || '')) ||
      !/^[a-f0-9]{64}$/i.test(String(razorpaySignature || ''))) {
    throw Object.assign(new Error('Invalid renewal payment payload.'), { statusCode: 400 });
  }
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) throw Object.assign(new Error('Payment secret not configured.'), { statusCode: 503 });

  const renewal = await DigitalRenewalOrder.findOne({ order_id: orderId, razorpay_order_id: razorpayOrderId });
  if (!renewal || (customerId && String(renewal.customer_id) !== String(customerId))) {
    throw Object.assign(new Error('Renewal record not found.'), { statusCode: 404 });
  }

  const expected = crypto.createHmac('sha256', secret).update(`${razorpayOrderId}|${razorpayPaymentId}`).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(razorpaySignature, 'hex'))) {
    throw Object.assign(new Error('Renewal payment signature verification failed.'), { statusCode: 400 });
  }

  const rzp = getRazorpayClient();
  if (!rzp) throw Object.assign(new Error('Payment gateway unavailable.'), { statusCode: 503 });
  const captured = await rzp.payments.fetch(razorpayPaymentId);
  if (captured.id !== razorpayPaymentId ||
      captured.order_id !== razorpayOrderId ||
      captured.amount !== Math.round(Number(renewal.total_amount) * 100) ||
      captured.currency !== 'INR' ||
      captured.status !== 'captured' ||
      captured.captured !== true ||
      Number(captured.amount_refunded || 0) > 0) {
    throw Object.assign(new Error('Captured payment amount or status mismatch.'), { statusCode: 409 });
  }

  if (renewal.payment_status === 'paid' && renewal.razorpay_payment_id === razorpayPaymentId) {
    return Order.findById(orderId).select('+download_token').lean();
  }

  await DigitalRenewalOrder.updateOne(
    { _id: renewal._id, payment_verified_at: null },
    { $set: { razorpay_payment_id: razorpayPaymentId, payment_status: 'paid', payment_verified_at: new Date() } }
  );
  return applyRenewalGrant(orderId, customerId);
}

async function getExpiringOrders(now = new Date()) {
  const settings = await getSettings();
  const dlEnd = new Date(now.getTime() + Number(settings.expiry_reminder_hours_before || 6) * 3600000);
  const onlineEnd = new Date(now.getTime() + Number(settings.online_expiry_reminder_days_before || 5) * 86400000);

  const [expiringDownloads, expiringOnline] = await Promise.all([
    Order.find({
      payment_status: 'paid',
      order_status: { $ne: 'cancelled' },
      download_expires_at: { $gt: now, $lte: dlEnd },
      download_expiry_notified_at: null
    }).select('customer_snapshot account_customer_id customer_id download_expires_at').lean(),
    Order.find({
      payment_status: 'paid',
      order_status: { $ne: 'cancelled' },
      online_access_expires_at: { $gt: now, $lte: onlineEnd },
      online_expiry_notified_at: null
    }).select('customer_snapshot account_customer_id customer_id online_access_expires_at').lean()
  ]);
  return { expiringDownloads, expiringOnline, settings };
}

async function sendExpiryNotifications(now = new Date()) {
  const emailSvc = require('./emailService');
  const configured = emailSvc.isConfigured();
  const send = configured ? emailSvc.createEmailService() : null;
  const { expiringDownloads, expiringOnline } = await getExpiringOrders(now);
  let sentCount = 0;

  async function notifyOrder(order, kind, expDate) {
    const recipient = order.customer_snapshot?.email || (await Customer.findById(order.account_customer_id || order.customer_id).select('email name').lean())?.email;
    if (!recipient || !send) return;
    try {
      await send({
        destination: recipient,
        subject: kind === 'download'
          ? 'Apparel Easy Patterns — Your Pattern Download Link Is Expiring Soon'
          : 'Apparel Easy Patterns — Your 30-Day Online Pattern Access Is Expiring Soon',
        message: `Your ${kind === 'download' ? 'download link' : '30-day online pattern access'} for Order #${String(order._id).slice(-6).toUpperCase()} expires on ${new Date(expDate).toUTCString()}. Visit your account to download or renew access.`,
        dedupe_key: `digital-exp-${kind}-${order._id}-${new Date(expDate).toISOString().slice(0, 13)}`
      });
      await Order.updateOne(
        { _id: order._id },
        { $set: kind === 'download' ? { download_expiry_notified_at: now } : { online_expiry_notified_at: now } }
      );
      sentCount++;
    } catch { /* non-blocking dispatch */ }
  }

  for (const o of expiringDownloads) await notifyOrder(o, 'download', o.download_expires_at);
  for (const o of expiringOnline) await notifyOrder(o, 'online', o.online_access_expires_at);

  return {
    expiringDownloads: expiringDownloads.length,
    expiringOnline: expiringOnline.length,
    notified: sentCount,
    providerConfigured: configured
  };
}

module.exports = {
  getSettings,
  updateSettings,
  logAccess,
  getOrderAccessLogs,
  getCustomerAccessLogs,
  createRenewalCheckout,
  verifyRenewalPayment,
  applyRenewalGrant,
  getExpiringOrders,
  sendExpiryNotifications
};
