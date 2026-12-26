'use strict';

const express = require('express');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const Product = require('../models/mongo/Product');
const FreePatternClaim = require('../models/mongo/FreePatternClaim');
const freeClaimService = require('../services/freeClaimSystemService');
const { formatCurrency } = require('../services/currency');
const { logError } = require('../services/safeLog');

router.use(adminAuth);

router.get('/', async (req, res) => {
  try {
    const [settings, products, claims] = await Promise.all([
      freeClaimService.getSettings(),
      Product.find({}).sort({ name: 1 }).lean(),
      FreePatternClaim.find({}).sort({ createdAt: -1 }).limit(200).lean()
    ]);

    res.render('admin/free_claims', {
      title: 'Free Pattern Claims & Eligibility Settings',
      settings,
      products,
      claims,
      formatCurrency,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    logError('Admin free claims load error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load Free Claims manager.' });
  }
});

router.post('/settings', async (req, res) => {
  try {
    await freeClaimService.updateSettings({
      enabled: req.body.enabled,
      eligible_product_ids: req.body.eligible_product_ids || [],
      eligible_sizes: req.body.eligible_sizes || '',
      minimum_purchase_amount: req.body.minimum_purchase_amount,
      claim_expiry_hours: req.body.claim_expiry_hours,
      free_sample_courier_charge: req.body.free_sample_courier_charge,
      require_verification: req.body.require_verification
    });
    res.redirect('/admin/free-claims?message=' + encodeURIComponent('Free claim eligibility settings saved.'));
  } catch (err) {
    logError('Admin free claim settings save error:', err);
    res.redirect('/admin/free-claims?error=1&message=' + encodeURIComponent(err.message || 'Could not save settings.'));
  }
});

router.post('/:id/status', async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) {
      return res.redirect('/admin/free-claims?error=1&message=' + encodeURIComponent('Invalid claim ID.'));
    }
    const claimStatus = ['pending', 'approved', 'fulfilled', 'expired', 'rejected'].includes(req.body.claim_status)
      ? req.body.claim_status
      : undefined;
    const deliveryStatus = ['pending', 'dispatched', 'delivered'].includes(req.body.delivery_status)
      ? req.body.delivery_status
      : undefined;
    const updates = {};
    if (claimStatus) updates.claim_status = claimStatus;
    if (deliveryStatus) updates.delivery_status = deliveryStatus;
    if (Object.keys(updates).length) {
      await FreePatternClaim.updateOne({ _id: req.params.id }, { $set: updates });
    }
    res.redirect('/admin/free-claims?message=' + encodeURIComponent('Claim status updated.'));
  } catch (err) {
    logError('Admin free claim status update error:', err);
    res.redirect('/admin/free-claims?error=1&message=' + encodeURIComponent('Could not update claim status.'));
  }
});

module.exports = router;
