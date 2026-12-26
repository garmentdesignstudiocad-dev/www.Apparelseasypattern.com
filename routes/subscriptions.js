'use strict';

const express = require('express');
const router = express.Router();
const Customer = require('../models/mongo/Customer');
const CustomerSubscription = require('../models/mongo/CustomerSubscription');
const SubscriptionConsultation = require('../models/mongo/SubscriptionConsultation');
const subService = require('../services/subscriptionService');
const tokens = require('../services/sessionFormTokens');
const pricing = require('../services/orderPricing');
const { formatCurrency } = require('../services/currency');

router.get('/subscriptions', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    if (req.session) req.session.subscriptionPage = true;
    const [settings, gstRate, customer] = await Promise.all([
      subService.getSettings(),
      pricing.taxRate(),
      req.session?.customerId ? Customer.findById(req.session.customerId).lean() : null
    ]);

    const [activeSub, history, consultations] = customer
      ? await Promise.all([
          subService.getActiveSubscription(customer._id),
          CustomerSubscription.find({ customer_id: customer._id }).sort({ createdAt: -1 }).limit(20).lean(),
          SubscriptionConsultation.find({ customer_id: customer._id }).sort({ createdAt: -1 }).limit(20).lean()
        ])
      : [null, [], []];

    res.render('subscriptions', {
      title: 'AEP Memberships & Subscriptions',
      settings,
      gstRate,
      customer,
      activeSub,
      history,
      consultations,
      formatCurrency,
      razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
      csrf: tokens.issue(req, 'subscription')
    });
  } catch (err) {
    next(err);
  }
});

router.post('/subscriptions/create-order', async (req, res) => {
  try {
    if (!tokens.valid(req, 'subscription', req.body?._csrf)) {
      return res.status(403).json({ error: 'Session expired. Reload the page and try again.' });
    }
    if (!req.session?.customerId) {
      return res.status(401).json({ error: 'Please sign in before purchasing a subscription.', login_url: '/login' });
    }
    const order = await subService.createCheckoutOrder({
      customerId: req.session.customerId,
      planCode: String(req.body.plan_code || '').trim(),
      isRenewal: Boolean(req.body.renewal)
    });
    return res.json({ ok: true, ...order });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Unable to start subscription checkout.' });
  }
});

router.post('/subscriptions/verify', async (req, res) => {
  try {
    if (!tokens.valid(req, 'subscription', req.body?._csrf)) {
      return res.status(403).json({ error: 'Session expired. Reload the page and try again.' });
    }
    if (!req.session?.customerId) {
      return res.status(401).json({ error: 'Please sign in to verify subscription payment.' });
    }
    const subscription = await subService.verifyCheckoutPayment({
      customerId: req.session.customerId,
      razorpayOrderId: req.body.razorpay_order_id,
      razorpayPaymentId: req.body.razorpay_payment_id,
      razorpaySignature: req.body.razorpay_signature
    });
    return res.json({ ok: true, subscription });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Subscription verification failed.' });
  }
});

router.post('/subscriptions/book-consultation', async (req, res) => {
  try {
    if (!tokens.valid(req, 'subscription', req.body?._csrf)) {
      return res.status(403).json({ error: 'Session expired. Reload the page and try again.' });
    }
    if (!req.session?.customerId) {
      return res.status(401).json({ error: 'Please sign in to book a consultation.', login_url: '/login' });
    }
    const result = await subService.bookConsultation({
      customerId: req.session.customerId,
      topic: req.body.topic,
      preferredDate: req.body.preferred_date,
      notes: req.body.notes
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Could not book consultation.' });
  }
});

module.exports = router;
