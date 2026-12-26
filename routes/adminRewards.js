'use strict';

const express = require('express');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const rewardService = require('../services/rewardPointsService');
const RewardWallet = require('../models/mongo/RewardWallet');
const RewardTransaction = require('../models/mongo/RewardTransaction');
const Customer = require('../models/mongo/Customer');
const { formatCurrency } = require('../services/currency');
const { logError } = require('../services/safeLog');

router.use(adminAuth);

router.get('/', async (req, res) => {
  try {
    const [settings, wallets, transactions, expiring] = await Promise.all([
      rewardService.getSettings(),
      RewardWallet.find({}).sort({ points_balance: -1 }).limit(100).lean(),
      RewardTransaction.find({}).sort({ createdAt: -1 }).limit(150).lean(),
      rewardService.getExpiringWallets()
    ]);

    const customerIds = [...new Set([
      ...wallets.map(w => String(w.customer_id)),
      ...transactions.map(t => String(t.customer_id))
    ])];
    const customers = customerIds.length
      ? await Customer.find({ _id: { $in: customerIds } }).select('name email phone').lean()
      : [];
    const custMap = new Map(customers.map(c => [String(c._id), c]));

    res.render('admin/rewards', {
      title: 'Reward Points Settings & Wallets',
      settings,
      wallets: wallets.map(w => ({ ...w, customer: custMap.get(String(w.customer_id)) || null })),
      transactions: transactions.map(t => ({ ...t, customer: custMap.get(String(t.customer_id)) || null })),
      expiring,
      formatCurrency,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    logError('Admin rewards load error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load Reward Points console.' });
  }
});

router.post('/settings', async (req, res) => {
  try {
    const pts = [].concat(req.body.slab_points || []);
    const disc = [].concat(req.body.slab_discount || []);
    const mins = [].concat(req.body.slab_min_order || []);
    const slabs = pts.map((p, idx) => ({
      points: Number(p),
      discount_amount: Number(disc[idx]),
      min_order_amount: Number(mins[idx]),
      active: true
    })).filter(s => Number.isFinite(s.points) && s.points > 0);

    await rewardService.updateSettings({
      enabled: req.body.enabled,
      points_per_rupee: req.body.points_per_rupee,
      expiry_days: req.body.expiry_days,
      extension_days: req.body.extension_days,
      reminder_days_before_expiry: req.body.reminder_days_before_expiry,
      ...(slabs.length ? { slabs } : {})
    });
    res.redirect('/admin/rewards?message=' + encodeURIComponent('Reward points settings updated.'));
  } catch (err) {
    logError('Admin rewards settings save error:', err);
    res.redirect('/admin/rewards?error=1&message=' + encodeURIComponent(err.message || 'Could not update reward settings.'));
  }
});

router.post('/send-expiry-reminders', async (req, res) => {
  try {
    const result = await rewardService.sendExpiryReminders();
    const msg = result.providerConfigured
      ? `Processed ${result.totalExpiring} expiring wallet(s); sent ${result.notified} reminder email(s).`
      : `${result.totalExpiring} expiring wallet(s) flagged in-app (email provider not configured on this server).`;
    res.redirect('/admin/rewards?message=' + encodeURIComponent(msg));
  } catch (err) {
    logError('Admin rewards reminder error:', err);
    res.redirect('/admin/rewards?error=1&message=' + encodeURIComponent('Could not process expiry reminders.'));
  }
});

module.exports = router;
