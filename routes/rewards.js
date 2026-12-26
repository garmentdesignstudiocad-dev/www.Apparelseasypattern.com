'use strict';

const express = require('express');
const router = express.Router();
const Customer = require('../models/mongo/Customer');
const rewardService = require('../services/rewardPointsService');
const { formatCurrency } = require('../services/currency');

router.get('/account/rewards', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    if (!req.session?.customerId) return res.redirect(303, '/login');
    const customer = await Customer.findById(req.session.customerId).lean();
    if (!customer) return res.redirect(303, '/login');

    const summary = await rewardService.getWalletSummary(customer._id);
    res.render('customer_rewards', {
      title: 'Rewards Wallet',
      customer,
      wallet: summary.wallet,
      transactions: summary.transactions,
      settings: summary.settings,
      expiringSoon: summary.expiringSoon,
      daysRemaining: summary.daysRemaining,
      formatCurrency
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
