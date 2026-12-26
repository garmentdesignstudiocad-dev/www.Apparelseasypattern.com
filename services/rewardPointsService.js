'use strict';

const RewardSettings = require('../models/mongo/RewardSettings');
const RewardWallet = require('../models/mongo/RewardWallet');
const RewardTransaction = require('../models/mongo/RewardTransaction');
const Customer = require('../models/mongo/Customer');
const Order = require('../models/mongo/Order');
const { formatINRText } = require('./currency');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function getSettings() {
  const existing = await RewardSettings.findOne({ key: 'default' }).lean();
  if (existing) {
    return {
      ...existing,
      slabs: Array.isArray(existing.slabs) && existing.slabs.length ? existing.slabs : RewardSettings.DEFAULT_SLABS
    };
  }
  return new RewardSettings().toObject();
}

async function updateSettings(payload = {}) {
  const enabled = payload.enabled === true || payload.enabled === 'on' || payload.enabled === 'true' || payload.enabled === '1';
  const pointsPerRupee = Number(payload.points_per_rupee ?? 1);
  const expiryDays = Math.round(Number(payload.expiry_days ?? 30));
  const extensionDays = Math.round(Number(payload.extension_days ?? 30));
  const reminderDays = Math.round(Number(payload.reminder_days_before_expiry ?? 7));

  if (!Number.isFinite(pointsPerRupee) || pointsPerRupee < 0 || pointsPerRupee > 100) {
    throw new Error('Points per rupee must be between 0 and 100.');
  }
  if (!Number.isFinite(expiryDays) || expiryDays < 1 || expiryDays > 365) {
    throw new Error('Points validity duration must be between 1 and 365 days.');
  }
  if (!Number.isFinite(extensionDays) || extensionDays < 1 || extensionDays > 365) {
    throw new Error('Points extension duration must be between 1 and 365 days.');
  }
  if (!Number.isFinite(reminderDays) || reminderDays < 1 || reminderDays > 60) {
    throw new Error('Expiry reminder window must be between 1 and 60 days.');
  }

  let slabs = [];
  if (Array.isArray(payload.slabs) && payload.slabs.length) {
    slabs = payload.slabs.map(row => {
      const points = Math.round(Number(row.points));
      const discount_amount = Number(row.discount_amount);
      const min_order_amount = Number(row.min_order_amount);
      if (!Number.isFinite(points) || points <= 0 || !Number.isFinite(discount_amount) || discount_amount <= 0 || !Number.isFinite(min_order_amount) || min_order_amount < 0) {
        throw new Error('Every reward slab requires positive points, discount, and non-negative minimum order.');
      }
      return { points, discount_amount, min_order_amount, active: row.active !== false && row.active !== 'false' };
    }).sort((a, b) => a.points - b.points);
  } else {
    slabs = (await getSettings()).slabs;
  }

  return RewardSettings.findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        enabled,
        points_per_rupee: pointsPerRupee,
        expiry_days: expiryDays,
        extension_days: extensionDays,
        reminder_days_before_expiry: reminderDays,
        slabs
      }
    },
    { upsert: true, new: true, runValidators: true }
  ).lean();
}

async function expireStaleBalance(customerId, now = new Date()) {
  if (!customerId) return null;
  const expiredWallet = await RewardWallet.findOneAndUpdate(
    { customer_id: customerId, points_balance: { $gt: 0 }, expires_at: { $ne: null, $lte: now } },
    { $set: { points_balance: 0 } },
    { new: false }
  ).lean();
  if (expiredWallet && expiredWallet.points_balance > 0) {
    await RewardTransaction.create({
      customer_id: customerId,
      type: 'expire',
      points: -expiredWallet.points_balance,
      balance_after: 0,
      expires_at: expiredWallet.expires_at,
      note: `Expired ${expiredWallet.points_balance} unused reward point(s) after validity period.`
    }).catch(() => {});
  }
  return RewardWallet.findOne({ customer_id: customerId }).lean();
}

async function getWalletSummary(customerId, now = new Date()) {
  const settings = await getSettings();
  if (!customerId) {
    return { wallet: { points_balance: 0, lifetime_earned: 0, lifetime_redeemed: 0, lifetime_reversed: 0 }, transactions: [], settings, expiringSoon: false, daysRemaining: 0 };
  }
  let wallet = await expireStaleBalance(customerId, now);
  if (!wallet) {
    wallet = { customer_id: customerId, points_balance: 0, lifetime_earned: 0, lifetime_redeemed: 0, lifetime_reversed: 0, expires_at: null };
  }
  const transactions = await RewardTransaction.find({ customer_id: customerId }).sort({ createdAt: -1 }).limit(100).lean();
  const daysRemaining = wallet.points_balance > 0 && wallet.expires_at
    ? Math.max(0, Math.ceil((new Date(wallet.expires_at).getTime() - now.getTime()) / MS_PER_DAY))
    : 0;
  const expiringSoon = Boolean(wallet.points_balance > 0 && wallet.expires_at && daysRemaining <= Number(settings.reminder_days_before_expiry || 7));

  return { wallet, transactions, settings, expiringSoon, daysRemaining };
}

async function validateRedemption({ customerId, pointsRequested, eligibleSubtotal, now = new Date() }) {
  const settings = await getSettings();
  const reqPts = Math.round(Number(pointsRequested || 0));
  if (!reqPts) return { redeemed: false, points: 0, discountAmount: 0, slab: null };
  if (settings.enabled === false) {
    throw new Error('Reward points redemption is currently disabled.');
  }
  if (!customerId) {
    throw new Error('Sign in to redeem reward points.');
  }
  const slab = (settings.slabs || []).find(s => s.active !== false && Number(s.points) === reqPts);
  if (!slab) {
    throw new Error('Select a valid configured reward redemption slab.');
  }
  if (Number(eligibleSubtotal || 0) < Number(slab.min_order_amount)) {
    throw new Error(`Redeeming ${slab.points.toLocaleString('en-IN')} points requires a minimum order of ${formatINRText(slab.min_order_amount)}.`);
  }
  const wallet = await expireStaleBalance(customerId, now);
  if (!wallet || Number(wallet.points_balance || 0) < slab.points || (wallet.expires_at && new Date(wallet.expires_at) <= now)) {
    throw new Error('Insufficient active reward points balance for this slab.');
  }
  return {
    redeemed: true,
    points: slab.points,
    discountAmount: Number(slab.discount_amount),
    slab
  };
}

async function onPaidOrderConfirmed(order, now = new Date()) {
  if (!order || order.payment_status !== 'paid' || !order.payment_verified_at || order.order_status === 'cancelled') {
    return { skipped: true };
  }
  const customerId = order.account_customer_id || order.customer_id;
  if (!customerId) return { skipped: true };

  const settings = await getSettings();
  // Expire stale balance first so expired points cannot linger or be restored
  await expireStaleBalance(customerId, now);

  let wallet = await RewardWallet.findOneAndUpdate(
    { customer_id: customerId },
    { $setOnInsert: { customer_id: customerId, points_balance: 0 } },
    { upsert: true, new: true }
  );

  // 1. Complete redemption if customer redeemed a slab on this order
  const redeemPoints = Math.round(Number(order.reward_points_redeemed || 0));
  if (redeemPoints > 0) {
    try {
      const updated = await RewardWallet.findOneAndUpdate(
        { customer_id: customerId, points_balance: { $gte: redeemPoints } },
        {
          $inc: { points_balance: -redeemPoints, lifetime_redeemed: redeemPoints }
        },
        { new: true }
      );
      const balanceAfter = updated ? updated.points_balance : wallet.points_balance;
      if (updated) wallet = updated;
      await RewardTransaction.create({
        customer_id: customerId,
        order_id: order._id,
        type: 'redeem',
        points: -redeemPoints,
        discount_amount: Number(order.reward_discount_amount || 0),
        balance_after: balanceAfter,
        note: `Redeemed ${redeemPoints.toLocaleString('en-IN')} points for ${formatINRText(order.reward_discount_amount || 0)} discount on order #${String(order._id).slice(-6).toUpperCase()}.`
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }

  // 2. Award points strictly on eligible paid product value excluding GST (order.subtotal)
  if (settings.enabled === false) return { wallet, earned: 0 };

  const eligibleAmount = Math.max(0, Number(order.subtotal || 0));
  const pointsEarned = Math.floor(eligibleAmount * Number(settings.points_per_rupee ?? 1));
  if (pointsEarned <= 0) return { wallet, earned: 0 };

  const extensionDays = Math.max(1, Number(settings.extension_days || settings.expiry_days || 30));
  const nextExpiry = new Date(now.getTime() + extensionDays * MS_PER_DAY);

  // Pre-check idempotency then create transaction uniquely before crediting wallet (atomic guard)
  const existingEarn = await RewardTransaction.findOne({ order_id: order._id, type: 'earn' }).lean();
  if (existingEarn) {
    return { wallet, earned: existingEarn.points, duplicate: true };
  }

  const nextBalance = Number(wallet.points_balance || 0) + pointsEarned;
  try {
    await RewardTransaction.create({
      customer_id: customerId,
      order_id: order._id,
      type: 'earn',
      points: pointsEarned,
      balance_after: nextBalance,
      expires_at: nextExpiry,
      note: `Earned ${pointsEarned.toLocaleString('en-IN')} points on verified order #${String(order._id).slice(-6).toUpperCase()} (valid 30 days).`
    });
  } catch (err) {
    if (err.code === 11000) return { wallet, earned: 0, duplicate: true };
    throw err;
  }

  wallet = await RewardWallet.findOneAndUpdate(
    { customer_id: customerId },
    {
      $inc: { points_balance: pointsEarned, lifetime_earned: pointsEarned },
      $set: { expires_at: nextExpiry, last_earned_at: now, expiry_reminder_sent_at: null }
    },
    { new: true }
  );

  await Order.updateOne({ _id: order._id }, { $set: { reward_points_awarded: pointsEarned } }).catch(() => {});
  return { wallet, earned: pointsEarned, expiresAt: nextExpiry };
}

async function reverseForOrder(order, reason = 'Order cancelled / refunded') {
  if (!order) return { reversed: 0 };
  const customerId = order.account_customer_id || order.customer_id;
  if (!customerId) return { reversed: 0 };

  const earnedTx = await RewardTransaction.findOne({ order_id: order._id, type: 'earn' }).lean();
  if (!earnedTx || earnedTx.points <= 0) return { reversed: 0 };

  const existingRev = await RewardTransaction.findOne({ order_id: order._id, type: 'reversal' }).lean();
  if (existingRev) return { reversed: Math.abs(existingRev.points), duplicate: true };

  const wallet = await RewardWallet.findOne({ customer_id: customerId });
  const currentBal = Number(wallet?.points_balance || 0);
  const debit = Math.min(currentBal, earnedTx.points);
  const nextBal = Math.max(0, currentBal - debit);

  try {
    await RewardTransaction.create({
      customer_id: customerId,
      order_id: order._id,
      type: 'reversal',
      points: -earnedTx.points,
      balance_after: nextBal,
      note: `${reason}: reversed ${earnedTx.points.toLocaleString('en-IN')} points from order #${String(order._id).slice(-6).toUpperCase()}.`
    });
  } catch (err) {
    if (err.code === 11000) return { reversed: 0, duplicate: true };
    throw err;
  }

  if (wallet) {
    await RewardWallet.updateOne(
      { _id: wallet._id },
      {
        $set: { points_balance: nextBal },
        $inc: { lifetime_reversed: earnedTx.points }
      }
    );
  }
  return { reversed: earnedTx.points, balanceAfter: nextBal };
}

async function getExpiringWallets(now = new Date()) {
  const settings = await getSettings();
  const windowEnd = new Date(now.getTime() + Number(settings.reminder_days_before_expiry || 7) * MS_PER_DAY);
  const wallets = await RewardWallet.find({
    points_balance: { $gt: 0 },
    expires_at: { $gt: now, $lte: windowEnd }
  }).sort({ expires_at: 1 }).lean();

  const customers = wallets.length
    ? await Customer.find({ _id: { $in: wallets.map(w => w.customer_id) } }).select('name email phone').lean()
    : [];
  const custMap = new Map(customers.map(c => [String(c._id), c]));

  return wallets.map(w => ({
    ...w,
    customer: custMap.get(String(w.customer_id)) || null,
    days_remaining: Math.max(0, Math.ceil((new Date(w.expires_at).getTime() - now.getTime()) / MS_PER_DAY))
  }));
}

async function sendExpiryReminders(now = new Date()) {
  const emailSvc = require('./emailService');
  const expiring = await getExpiringWallets(now);
  const configured = emailSvc.isConfigured();
  let notified = 0;
  const send = configured ? emailSvc.createEmailService() : null;

  for (const w of expiring) {
    if (!w.customer?.email) continue;
    if (w.expiry_reminder_sent_at && (now.getTime() - new Date(w.expiry_reminder_sent_at).getTime()) < 24 * 60 * 60 * 1000) {
      continue;
    }
    if (send) {
      try {
        await send({
          destination: w.customer.email,
          subject: 'Apparel Easy Patterns — Your Reward Points Are Expiring Soon',
          message: `Hello ${w.customer.name || 'Customer'},\n\nYou have ${w.points_balance.toLocaleString('en-IN')} Apparel Easy Patterns reward points expiring in ${w.days_remaining} day(s) on ${new Date(w.expires_at).toDateString()}.\nRedeem your points on your next order or make a qualifying purchase to extend validity by 30 days.`,
          dedupe_key: `reward-expiry-${w._id}-${new Date(w.expires_at).toISOString().slice(0, 10)}`
        });
        await RewardWallet.updateOne({ _id: w._id }, { $set: { expiry_reminder_sent_at: now } });
        notified++;
      } catch { /* non-blocking reminder dispatch */ }
    }
  }
  return { totalExpiring: expiring.length, notified, providerConfigured: configured };
}

module.exports = {
  getSettings,
  updateSettings,
  expireStaleBalance,
  getWalletSummary,
  validateRedemption,
  onPaidOrderConfirmed,
  reverseForOrder,
  getExpiringWallets,
  sendExpiryReminders
};
