'use strict';

const express = require('express');
const router = express.Router();
const Customer = require('../models/mongo/Customer');
const Order = require('../models/mongo/Order');
const secService = require('../services/digitalSecurityService');
const delivery = require('../services/digitalDeliveryService');
const tokens = require('../services/sessionFormTokens');
const pricing = require('../services/orderPricing');

async function requireCustomer(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!req.session?.customerId) return res.redirect(303, '/login');
  const customer = await Customer.findById(req.session.customerId).lean();
  if (!customer) return res.redirect(303, '/login');
  req.accountCustomer = customer;
  next();
}

router.get('/account/orders/:id/online-access', requireCustomer, async (req, res, next) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) return res.sendStatus(404);
    await delivery.ensure(req.params.id);
    const order = await Order.findOne({
      _id: req.params.id,
      $or: [{ account_customer_id: req.accountCustomer._id }, { customer_id: req.accountCustomer._id }],
      payment_status: 'paid',
      order_status: { $ne: 'cancelled' }
    }).select('+download_token +download_assets').lean();

    if (!order) return res.sendStatus(404);

    const [settings, gstRate, logs] = await Promise.all([
      secService.getSettings(),
      pricing.taxRate(),
      secService.getOrderAccessLogs(order._id)
    ]);

    const now = new Date();
    const onlineActive = Boolean(order.online_access_expires_at && new Date(order.online_access_expires_at) > now);
    const downloadActive = Boolean(order.download_token && order.download_expires_at && new Date(order.download_expires_at) > now);

    if (onlineActive) {
      await secService.logAccess({
        orderId: order._id,
        customerId: req.accountCustomer._id,
        accessType: 'online_view',
        assetName: '30-Day Protected Online Portal Viewed',
        req
      });
    }

    res.render('online_pattern_access', {
      title: 'Protected Pattern Access & History',
      customer: req.accountCustomer,
      order,
      settings,
      gstRate,
      onlineActive,
      downloadActive,
      logs,
      razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
      csrf: tokens.issue(req, 'digital-renewal')
    });
  } catch (err) {
    next(err);
  }
});

router.post('/account/orders/:id/renew-access', async (req, res) => {
  try {
    if (!req.session?.customerId) return res.status(401).json({ error: 'Please sign in to renew access.' });
    if (!tokens.valid(req, 'digital-renewal', req.body?._csrf)) {
      return res.status(403).json({ error: 'Session expired. Reload the page and try again.' });
    }
    const result = await secService.createRenewalCheckout({
      orderId: req.params.id,
      customerId: req.session.customerId
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Could not start access renewal.' });
  }
});

router.post('/account/orders/:id/verify-renewal', async (req, res) => {
  try {
    if (!req.session?.customerId) return res.status(401).json({ error: 'Please sign in to verify payment.' });
    if (!tokens.valid(req, 'digital-renewal', req.body?._csrf)) {
      return res.status(403).json({ error: 'Session expired. Reload the page and try again.' });
    }
    const updated = await secService.verifyRenewalPayment({
      orderId: req.params.id,
      customerId: req.session.customerId,
      razorpayOrderId: req.body.razorpay_order_id,
      razorpayPaymentId: req.body.razorpay_payment_id,
      razorpaySignature: req.body.razorpay_signature
    });
    return res.json({
      ok: true,
      download_expires_at: updated.download_expires_at,
      online_access_expires_at: updated.online_access_expires_at
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ error: err.message || 'Renewal verification failed.' });
  }
});

module.exports = router;
