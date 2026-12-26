'use strict';

const express = require('express');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const Product = require('../models/mongo/Product');
const DeliverySettings = require('../models/mongo/DeliverySettings');
const profitService = require('../services/profitProtectionService');
const INDIA_STATES = require('../config/indiaStates');
const { formatCurrency } = require('../services/currency');
const { logError } = require('../services/safeLog');

router.use(adminAuth);

router.get('/', async (req, res) => {
  try {
    const [settings, deliverySettings, products] = await Promise.all([
      profitService.getSettings(),
      DeliverySettings.findOne({ key: 'default' }).lean(),
      Product.find({}).sort({ name: 1 }).lean()
    ]);

    const margins = products.map(p => ({
      product: p,
      ...profitService.evaluateProductMargin(p)
    }));

    res.render('admin/profit_protection', {
      title: 'Bundles, Making Cost & Margin Protection',
      settings,
      deliverySettings: deliverySettings || { free_delivery_enabled: true, free_delivery_threshold: 15000, free_delivery_eligible_states: [] },
      indiaStates: INDIA_STATES,
      products,
      margins,
      formatCurrency,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    logError('Admin profit protection load error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load Profit Protection settings.' });
  }
});

router.post('/settings', async (req, res) => {
  try {
    await profitService.updateSettings(req.body);
    if (req.body.free_delivery_states_submitted === '1') {
      const chosenStates = [].concat(req.body.free_delivery_eligible_states || []).map(s => String(s).trim()).filter(Boolean);
      await DeliverySettings.findOneAndUpdate(
        { key: 'default' },
        { $set: { free_delivery_eligible_states: chosenStates } },
        { upsert: true }
      );
    }
    res.redirect('/admin/profit-protection?message=' + encodeURIComponent('Profit protection & bundle rules saved.'));
  } catch (err) {
    logError('Admin profit protection save error:', err);
    res.redirect('/admin/profit-protection?error=1&message=' + encodeURIComponent(err.message || 'Could not save settings.'));
  }
});

module.exports = router;
