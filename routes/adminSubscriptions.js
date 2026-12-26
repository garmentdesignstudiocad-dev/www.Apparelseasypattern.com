'use strict';

const express = require('express');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const subService = require('../services/subscriptionService');
const CustomerSubscription = require('../models/mongo/CustomerSubscription');
const SubscriptionConsultation = require('../models/mongo/SubscriptionConsultation');
const Customer = require('../models/mongo/Customer');
const { formatCurrency } = require('../services/currency');
const { logError } = require('../services/safeLog');

router.use(adminAuth);

router.get('/', async (req, res) => {
  try {
    const [settings, subscriptions, consultations] = await Promise.all([
      subService.getSettings(),
      CustomerSubscription.find({}).sort({ createdAt: -1 }).limit(150).lean(),
      SubscriptionConsultation.find({}).sort({ createdAt: -1 }).limit(150).lean()
    ]);

    const customerIds = [...new Set([
      ...subscriptions.map(s => String(s.customer_id)),
      ...consultations.map(c => String(c.customer_id))
    ])];
    const customers = customerIds.length
      ? await Customer.find({ _id: { $in: customerIds } }).select('name email phone').lean()
      : [];
    const custMap = new Map(customers.map(c => [String(c._id), c]));

    res.render('admin/subscriptions', {
      title: 'Membership Plans & Subscriptions',
      settings,
      subscriptions: subscriptions.map(s => ({ ...s, customer: custMap.get(String(s.customer_id)) || null })),
      consultations: consultations.map(c => ({ ...c, customer: custMap.get(String(c.customer_id)) || null })),
      formatCurrency,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    logError('Admin subscriptions load error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load subscriptions console.' });
  }
});

router.post('/settings', async (req, res) => {
  try {
    await subService.updateSettings(req.body);
    res.redirect('/admin/subscriptions?message=' + encodeURIComponent('Subscription plan configuration saved.'));
  } catch (err) {
    logError('Admin subscriptions settings save error:', err);
    res.redirect('/admin/subscriptions?error=1&message=' + encodeURIComponent(err.message || 'Could not save subscription configuration.'));
  }
});

router.post('/consultations/:id/status', async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) {
      return res.redirect('/admin/subscriptions?error=1&message=' + encodeURIComponent('Invalid consultation ID.'));
    }
    const status = ['requested', 'scheduled', 'completed', 'cancelled'].includes(req.body.status) ? req.body.status : null;
    if (status) {
      await SubscriptionConsultation.updateOne({ _id: req.params.id }, { $set: { status } });
    }
    res.redirect('/admin/subscriptions?message=' + encodeURIComponent('Consultation status updated.'));
  } catch (err) {
    logError('Admin consultation status error:', err);
    res.redirect('/admin/subscriptions?error=1&message=' + encodeURIComponent('Could not update consultation.'));
  }
});

module.exports = router;
