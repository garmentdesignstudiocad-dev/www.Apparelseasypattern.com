'use strict';

const crypto = require('node:crypto');
const Razorpay = require('razorpay');
const SubscriptionSettings = require('../models/mongo/SubscriptionSettings');
const CustomerSubscription = require('../models/mongo/CustomerSubscription');
const SubscriptionConsultation = require('../models/mongo/SubscriptionConsultation');
const Order = require('../models/mongo/Order');
const { validate: validatePaymentConfig } = require('../config/payment');
const pricing = require('./orderPricing');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function getRazorpayClient() {
  const { configured } = validatePaymentConfig();
  if (!configured) return null;
  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
  });
}

async function getSettings() {
  const doc = await SubscriptionSettings.findOne({ key: 'default' }).lean();
  if (doc) {
    return {
      ...doc,
      recurring_auto_charge: false, // Recurring live charges require explicit future approval
      plans: Array.isArray(doc.plans) && doc.plans.length ? doc.plans : SubscriptionSettings.DEFAULT_PLANS
    };
  }
  return new SubscriptionSettings().toObject();
}

async function updateSettings(payload = {}) {
  const enabled = payload.enabled === true || payload.enabled === 'on' || payload.enabled === 'true' || payload.enabled === '1';
  const current = await getSettings();
  const plans = [];

  for (const def of SubscriptionSettings.DEFAULT_PLANS) {
    const code = def.code;
    const price = payload[`price_${code}`] !== undefined ? Number(payload[`price_${code}`]) : def.monthly_price;
    const validity = payload[`validity_${code}`] !== undefined ? Math.round(Number(payload[`validity_${code}`])) : def.validity_days;
    const consults = payload[`consultations_${code}`] !== undefined ? Math.round(Number(payload[`consultations_${code}`])) : def.consultations_limit;
    if (!Number.isFinite(price) || price <= 0 || price > 100000) {
      throw new Error(`Invalid monthly price for ${def.name} plan.`);
    }
    if (!Number.isFinite(validity) || validity < 1 || validity > 365) {
      throw new Error(`Invalid validity days for ${def.name} plan.`);
    }
    if (!Number.isFinite(consults) || consults < 0 || consults > 50) {
      throw new Error(`Invalid consultation limit for ${def.name} plan.`);
    }

    let discountTiers;
    if (code === 'premium') {
      const d10 = payload.discount_premium_10k !== undefined ? Number(payload.discount_premium_10k) : 12;
      const d25 = payload.discount_premium_25k !== undefined ? Number(payload.discount_premium_25k) : 15;
      if (!Number.isFinite(d10) || d10 < 0 || d10 > 50 || !Number.isFinite(d25) || d25 < 0 || d25 > 50) {
        throw new Error('Discount percentages must be between 0 and 50.');
      }
      discountTiers = [
        { min_order_amount: 10000, discount_percent: d10 },
        { min_order_amount: 25000, discount_percent: d25 }
      ];
    } else {
      const disc = payload[`discount_${code}`] !== undefined ? Number(payload[`discount_${code}`]) : def.discount_tiers[0].discount_percent;
      if (!Number.isFinite(disc) || disc < 0 || disc > 50) {
        throw new Error('Discount percentages must be between 0 and 50.');
      }
      discountTiers = [{ min_order_amount: 0, discount_percent: disc }];
    }

    plans.push({
      code,
      name: def.name,
      monthly_price: price,
      validity_days: validity,
      discount_tiers: discountTiers,
      consultations_limit: consults,
      early_access: code === 'basic' ? Boolean(payload.early_basic === 'on') : (payload[`early_${code}`] !== undefined ? Boolean(payload[`early_${code}`] === 'on' || payload[`early_${code}`] === true) : def.early_access),
      priority_support: code === 'basic' ? Boolean(payload.priority_basic === 'on') : (payload[`priority_${code}`] !== undefined ? Boolean(payload[`priority_${code}`] === 'on' || payload[`priority_${code}`] === true) : def.priority_support),
      bulk_purchase_benefits: code === 'premium' ? (payload.bulk_premium !== undefined ? Boolean(payload.bulk_premium === 'on' || payload.bulk_premium === true) : true) : Boolean(payload[`bulk_${code}`] === 'on'),
      active: payload[`active_${code}`] !== undefined ? (payload[`active_${code}`] === 'on' || payload[`active_${code}`] === true) : (current.plans.find(p => p.code === code)?.active !== false)
    });
  }

  return SubscriptionSettings.findOneAndUpdate(
    { key: 'default' },
    { $set: { enabled, recurring_auto_charge: false, plans } },
    { upsert: true, new: true, runValidators: true }
  ).lean();
}

async function expireStaleSubscriptions(customerId, now = new Date()) {
  if (!customerId) return;
  await CustomerSubscription.updateMany(
    { customer_id: customerId, status: 'active', valid_until: { $ne: null, $lte: now } },
    { $set: { status: 'expired' } }
  );
}

async function getActiveSubscription(customerId, now = new Date()) {
  if (!customerId) return null;
  await expireStaleSubscriptions(customerId, now);
  return CustomerSubscription.findOne({
    customer_id: customerId,
    payment_status: 'paid',
    payment_verified_at: { $ne: null },
    status: 'active',
    valid_until: { $gt: now }
  }).sort({ valid_until: -1 }).lean();
}

function discountForOrder(subscription, eligibleAmount) {
  if (!subscription || subscription.status !== 'active' || subscription.payment_status !== 'paid') {
    return { percent: 0, amount: 0 };
  }
  const amount = Number(eligibleAmount || 0);
  if (amount <= 0) return { percent: 0, amount: 0 };
  const tiers = Array.isArray(subscription.discount_tiers) ? [...subscription.discount_tiers] : [];
  tiers.sort((a, b) => Number(b.min_order_amount) - Number(a.min_order_amount));
  const matched = tiers.find(t => amount >= Number(t.min_order_amount || 0));
  if (!matched || !(matched.discount_percent > 0)) return { percent: 0, amount: 0 };
  const percent = Number(matched.discount_percent);
  const discountAmount = Math.round(amount * percent) / 100;
  return { percent, amount: Number(discountAmount.toFixed(2)) };
}

async function createCheckoutOrder({ customerId, planCode, isRenewal = false }) {
  const settings = await getSettings();
  if (settings.enabled === false) {
    throw Object.assign(new Error('Subscriptions are currently disabled by store administration.'), { statusCode: 400 });
  }
  const plan = (settings.plans || []).find(p => p.code === planCode && p.active !== false);
  if (!plan) {
    throw Object.assign(new Error('Selected subscription plan is unavailable.'), { statusCode: 400 });
  }

  const rzp = getRazorpayClient();
  if (!rzp) {
    throw Object.assign(new Error('Payment gateway is not configured on this server.'), { statusCode: 503 });
  }

  const gstRate = await pricing.taxRate();
  const totals = pricing.totals(plan.monthly_price, 0, gstRate);
  const currentActive = isRenewal ? await getActiveSubscription(customerId) : null;

  const sub = await CustomerSubscription.create({
    customer_id: customerId,
    plan_code: plan.code,
    plan_name: plan.name,
    amount_excl_gst: totals.subtotal,
    gst_rate: gstRate,
    gst_amount: totals.tax,
    total_amount: totals.total,
    payment_status: 'unpaid',
    status: 'pending',
    consultations_limit: plan.consultations_limit,
    consultations_used: 0,
    discount_tiers: plan.discount_tiers,
    early_access: plan.early_access,
    priority_support: plan.priority_support,
    bulk_purchase_benefits: plan.bulk_purchase_benefits,
    renewal_of_id: currentActive?._id || null
  });

  const rzpOrder = await rzp.orders.create({
    amount: totals.amount,
    currency: 'INR',
    receipt: `aep_sub_${String(sub._id).slice(-16)}`
  });

  await CustomerSubscription.updateOne({ _id: sub._id }, { $set: { razorpay_order_id: rzpOrder.id } });
  return {
    subscription_id: String(sub._id),
    razorpay_order_id: rzpOrder.id,
    amount: totals.amount,
    currency: 'INR',
    key: process.env.RAZORPAY_KEY_ID,
    plan
  };
}

async function verifyCheckoutPayment({ customerId, razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  if (!/^order_[a-zA-Z0-9]+$/.test(String(razorpayOrderId || '')) ||
      !/^pay_[a-zA-Z0-9]+$/.test(String(razorpayPaymentId || '')) ||
      !/^[a-f0-9]{64}$/i.test(String(razorpaySignature || ''))) {
    throw Object.assign(new Error('Invalid subscription payment payload.'), { statusCode: 400 });
  }
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) throw Object.assign(new Error('Payment secret not configured.'), { statusCode: 503 });

  const sub = await CustomerSubscription.findOne({ razorpay_order_id: razorpayOrderId });
  if (!sub || (customerId && String(sub.customer_id) !== String(customerId))) {
    throw Object.assign(new Error('Subscription payment record not found.'), { statusCode: 404 });
  }

  const expected = crypto.createHmac('sha256', secret).update(`${razorpayOrderId}|${razorpayPaymentId}`).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(razorpaySignature, 'hex'))) {
    throw Object.assign(new Error('Subscription payment verification signature failed.'), { statusCode: 400 });
  }

  const rzp = getRazorpayClient();
  if (!rzp) throw Object.assign(new Error('Payment gateway unavailable.'), { statusCode: 503 });
  const captured = await rzp.payments.fetch(razorpayPaymentId);
  if (captured.id !== razorpayPaymentId ||
      captured.order_id !== razorpayOrderId ||
      captured.amount !== Math.round(Number(sub.total_amount) * 100) ||
      captured.currency !== 'INR' ||
      captured.status !== 'captured' ||
      captured.captured !== true ||
      Number(captured.amount_refunded || 0) > 0) {
    throw Object.assign(new Error('Subscription payment details do not match captured payment.'), { statusCode: 409 });
  }

  if (sub.payment_status === 'paid' && sub.razorpay_payment_id === razorpayPaymentId) {
    return sub.toObject();
  }
  if (sub.payment_status === 'paid' && sub.razorpay_payment_id !== razorpayPaymentId) {
    throw Object.assign(new Error('Subscription already verified with another payment ID.'), { statusCode: 409 });
  }

  const settings = await getSettings();
  const plan = (settings.plans || []).find(p => p.code === sub.plan_code);
  const validityDays = Number(plan?.validity_days || 30);
  const now = new Date();

  let startsAt = now;
  const existingActive = await getActiveSubscription(sub.customer_id, now);
  if (existingActive && String(existingActive._id) !== String(sub._id)) {
    // Renewal extends from remaining validity if same plan, or starts new cycle immediately if upgrading/switching
    if (existingActive.plan_code === sub.plan_code && existingActive.valid_until > now) {
      startsAt = new Date(existingActive.valid_until);
    }
    await CustomerSubscription.updateOne({ _id: existingActive._id }, { $set: { status: 'expired' } });
  }

  const validUntil = new Date(startsAt.getTime() + validityDays * MS_PER_DAY);
  const activated = await CustomerSubscription.findOneAndUpdate(
    { _id: sub._id, payment_verified_at: null },
    {
      $set: {
        razorpay_payment_id: razorpayPaymentId,
        payment_status: 'paid',
        payment_verified_at: now,
        status: 'active',
        starts_at: now,
        valid_until: validUntil
      }
    },
    { new: true }
  ).lean();

  return activated || CustomerSubscription.findById(sub._id).lean();
}

async function bookConsultation({ customerId, topic, preferredDate = '', notes = '' }) {
  const cleanTopic = String(topic || '').trim();
  if (!cleanTopic || cleanTopic.length > 200) {
    throw Object.assign(new Error('Enter a valid consultation topic (max 200 characters).'), { statusCode: 400 });
  }
  const active = await getActiveSubscription(customerId);
  if (!active) {
    throw Object.assign(new Error('An active paid membership is required to book included consultations.'), { statusCode: 403 });
  }
  const updated = await CustomerSubscription.findOneAndUpdate(
    {
      _id: active._id,
      status: 'active',
      payment_status: 'paid',
      valid_until: { $gt: new Date() },
      $expr: { $lt: ['$consultations_used', '$consultations_limit'] }
    },
    { $inc: { consultations_used: 1 } },
    { new: true }
  ).lean();

  if (!updated) {
    throw Object.assign(new Error(`Monthly consultation limit reached (${active.consultations_limit}/${active.consultations_limit}). Renew or upgrade your plan for additional consultations.`), { statusCode: 409 });
  }

  const booking = await SubscriptionConsultation.create({
    customer_id: customerId,
    subscription_id: updated._id,
    topic: cleanTopic,
    preferred_date: String(preferredDate || '').trim().slice(0, 40),
    notes: String(notes || '').trim().slice(0, 1000),
    status: 'requested'
  });

  return { subscription: updated, booking: booking.toObject() };
}

module.exports = {
  getSettings,
  updateSettings,
  expireStaleSubscriptions,
  getActiveSubscription,
  discountForOrder,
  createCheckoutOrder,
  verifyCheckoutPayment,
  bookConsultation
};
