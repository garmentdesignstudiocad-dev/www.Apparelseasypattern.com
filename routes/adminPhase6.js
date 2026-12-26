'use strict';

const express = require('express');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const BulkQuote = require('../models/mongo/BulkQuote');
const PatternRequest = require('../models/mongo/PatternRequest');
const PatternUpdateSubscription = require('../models/mongo/PatternUpdateSubscription');
const Product = require('../models/mongo/Product');
const phase6Service = require('../services/phase6Service');
const { formatCurrency } = require('../services/currency');

// Bulk Quotations Console
router.get('/bulk-quotes', adminAuth, async (req, res, next) => {
  try {
    const quotes = await BulkQuote.find({}).sort({ createdAt: -1 }).limit(100).lean();
    return res.render('admin/bulk_quotes', {
      title: 'Bulk Purchase Quotations',
      quotes,
      formatCurrency,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/bulk-quotes/:id/status', adminAuth, async (req, res, next) => {
  try {
    const status = String(req.body.status || '').trim();
    if (!['requested', 'reviewed', 'quoted', 'converted', 'closed'].includes(status)) {
      return res.redirect('/admin/bulk-quotes?error=1&message=' + encodeURIComponent('Invalid quote status.'));
    }
    await BulkQuote.updateOne(
      { _id: req.params.id },
      { $set: { status, admin_notes: String(req.body.admin_notes || '').trim().slice(0, 2000) } }
    );
    return res.redirect('/admin/bulk-quotes?message=' + encodeURIComponent('Bulk quote updated.'));
  } catch (err) {
    return next(err);
  }
});

// Pattern Requests & Pattern Update Notifications Console
router.get('/pattern-requests', adminAuth, async (req, res, next) => {
  try {
    const [requests, subscriptions, products] = await Promise.all([
      PatternRequest.find({}).sort({ createdAt: -1 }).limit(100).lean(),
      PatternUpdateSubscription.find({ active: true }).sort({ createdAt: -1 }).limit(100).lean(),
      Product.find({}).select('name slug').sort({ name: 1 }).lean()
    ]);
    return res.render('admin/pattern_requests', {
      title: 'Custom Pattern Requests & Update Alerts',
      requests,
      subscriptions,
      products,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/pattern-requests/:id/status', adminAuth, async (req, res, next) => {
  try {
    const status = String(req.body.status || '').trim();
    if (!['submitted', 'reviewing', 'in_progress', 'completed', 'declined'].includes(status)) {
      return res.redirect('/admin/pattern-requests?error=1&message=' + encodeURIComponent('Invalid request status.'));
    }
    await PatternRequest.updateOne(
      { _id: req.params.id },
      { $set: { status, admin_notes: String(req.body.admin_notes || '').trim().slice(0, 2000) } }
    );
    return res.redirect('/admin/pattern-requests?message=' + encodeURIComponent('Pattern request updated.'));
  } catch (err) {
    return next(err);
  }
});

router.post('/pattern-updates/notify', adminAuth, async (req, res, next) => {
  try {
    const productId = String(req.body.product_id || '').trim();
    const note = String(req.body.update_note || '').trim().slice(0, 500);
    const result = await phase6Service.notifyPatternUpdateSubscribers(productId, note);
    return res.redirect('/admin/pattern-requests?message=' + encodeURIComponent(`Queued ${result.notified} pattern update alert(s) for ${result.productName}.`));
  } catch (err) {
    return res.redirect('/admin/pattern-requests?error=1&message=' + encodeURIComponent(err.message || 'Could not queue updates.'));
  }
});

// Store Analytics Console
router.get('/analytics', adminAuth, async (req, res, next) => {
  try {
    const stats = await phase6Service.getAdminStoreAnalytics();
    return res.render('admin/analytics', {
      title: 'Store & Customer Analytics',
      stats,
      formatCurrency
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
