'use strict';

const express = require('express');
const router = express.Router();
const tokens = require('../services/sessionFormTokens');
const otpService = require('../services/otpService');
const freeClaimService = require('../services/freeClaimSystemService');
const Customer = require('../models/mongo/Customer');
const { logError } = require('../services/safeLog');

const otpRateMap = new Map();
function otpRateLimit(req, res, next) {
  const now = Date.now();
  for (const [k, v] of otpRateMap) if (v.until <= now) otpRateMap.delete(k);
  const key = req.ip;
  const entry = otpRateMap.get(key) || { count: 0, until: now + 10 * 60 * 1000 };
  otpRateMap.set(key, entry);
  if (++entry.count > 20) {
    return res.status(429).json({ success: false, error: 'Too many verification attempts. Please wait a few minutes.' });
  }
  return next();
}

function validCsrf(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!tokens.valid(req, 'free-claim', req.body?._csrf)) {
    return res.status(403).json({ success: false, error: 'Session expired. Reload the page and try again.' });
  }
  return next();
}

router.get('/free-claim', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    if (req.session) req.session.freeClaimSession = true;
    const settings = await freeClaimService.getSettings();
    const eligibleProducts = await freeClaimService.getEligibleProducts(settings);
    const customer = req.session?.customerId
      ? await Customer.findById(req.session.customerId).lean()
      : null;

    const customerEmail = customer?.email || req.session?.freeClaimVerifiedEmail || '';
    const customerPhone = customer?.phone || req.session?.freeClaimVerifiedPhone || '';
    const existingClaim = await freeClaimService.findExistingClaim({
      email: customerEmail,
      phone: customerPhone,
      customerId: customer?._id
    });
    const qualifyingOrders = await freeClaimService.findQualifyingOrders({
      customerId: customer?._id,
      email: customerEmail,
      minimumPurchaseAmount: settings.minimum_purchase_amount
    });
    const verification = await freeClaimService.resolveVerificationState({
      email: customerEmail,
      phone: customerPhone,
      customerId: customer?._id
    });

    res.render('free_claim', {
      title: 'Free Printed Pattern Claim',
      settings,
      eligibleProducts,
      customer,
      customerEmail,
      customerPhone,
      existingClaim,
      qualifyingOrders,
      verification,
      paidProductsInfo: freeClaimService.DEFAULT_PAID_BENEFITS_INFO,
      csrf: tokens.issue(req, 'free-claim'),
      smsConfigured: Boolean(process.env.TWOFACTOR_API_KEY),
      emailConfigured: require('../services/emailService').isConfigured()
    });
  } catch (err) {
    logError('Free claim page error:', err);
    next(err);
  }
});

router.post('/free-claim/send-email-otp', otpRateLimit, validCsrf, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const result = await otpService.sendEmailOtp(email);
    if (!result.success) return res.status(400).json(result);
    return res.json({
      success: true,
      message: result.message,
      expires_in_seconds: result.expires_in_seconds,
      ...(process.env.NODE_ENV !== 'production' && result.mock ? { dev_preview_otp: result.mock } : {})
    });
  } catch (err) {
    logError('Email OTP dispatch error:', err);
    return res.status(500).json({ success: false, error: 'Unable to send email OTP right now.' });
  }
});

router.post('/free-claim/verify-email-otp', otpRateLimit, validCsrf, async (req, res) => {
  try {
    const { email, otp } = req.body;
    const result = await otpService.verifyEmailOtp(email, otp);
    if (!result.success) return res.status(400).json(result);
    req.session.freeClaimVerifiedEmail = result.email;
    const customer = req.session?.customerId
      ? await Customer.findById(req.session.customerId)
      : await Customer.findOne({ email: result.email });
    if (customer) {
      customer.email_verified = true;
      if (customer.phone_verified && !customer.verified_at) customer.verified_at = new Date();
      await customer.save();
    }
    await new Promise(resolve => req.session.save(() => resolve()));
    return res.json({ success: true, email: result.email });
  } catch (err) {
    logError('Email OTP verify error:', err);
    return res.status(500).json({ success: false, error: 'Unable to verify email OTP.' });
  }
});

router.post('/free-claim/send-phone-otp', otpRateLimit, validCsrf, async (req, res) => {
  try {
    const { phone, country_code = '91' } = req.body;
    const result = await otpService.sendOtp(phone, country_code);
    if (!result.success) return res.status(400).json(result);
    return res.json({
      success: true,
      message: result.message,
      expires_in_seconds: result.expires_in_seconds,
      ...(process.env.NODE_ENV !== 'production' && result.mock ? { dev_preview_otp: result.mock } : {})
    });
  } catch (err) {
    logError('Phone OTP dispatch error:', err);
    return res.status(500).json({ success: false, error: 'Unable to send mobile OTP right now.' });
  }
});

router.post('/free-claim/verify-phone-otp', otpRateLimit, validCsrf, async (req, res) => {
  try {
    const { phone, otp, country_code = '91' } = req.body;
    const result = await otpService.verifyOtp(phone, otp, country_code);
    if (!result.success) return res.status(400).json(result);
    req.session.freeClaimVerifiedPhone = result.phone;
    const emailCandidate = req.session.freeClaimVerifiedEmail || '';
    const customer = req.session?.customerId
      ? await Customer.findById(req.session.customerId)
      : (emailCandidate ? await Customer.findOne({ email: emailCandidate }) : null);
    if (customer) {
      customer.phone_verified = true;
      if (customer.email_verified && !customer.verified_at) customer.verified_at = new Date();
      await customer.save();
    }
    await new Promise(resolve => req.session.save(() => resolve()));
    return res.json({ success: true, phone: result.phone });
  } catch (err) {
    logError('Phone OTP verify error:', err);
    return res.status(500).json({ success: false, error: 'Unable to verify mobile OTP.' });
  }
});

router.post('/free-claim/submit', otpRateLimit, validCsrf, async (req, res) => {
  try {
    const customer = req.session?.customerId
      ? await Customer.findById(req.session.customerId).lean()
      : null;

    const option = String(req.body.option || 'first_time_verified');
    const email = option === 'purchase_benefit' && customer?.email
      ? customer.email
      : (req.session.freeClaimVerifiedEmail || req.body.email || customer?.email || '');
    const phone = option === 'purchase_benefit' && customer?.phone
      ? (req.body.phone || customer.phone)
      : (req.session.freeClaimVerifiedPhone || req.body.phone || customer?.phone || '');

    const result = await freeClaimService.submitClaim({
      email,
      phone,
      customerId: customer?._id,
      option,
      productId: req.body.product_id,
      size: req.body.size,
      orderId: req.body.order_id,
      deliveryAddress: {
        name: req.body.name || customer?.name || '',
        address: req.body.address || customer?.address || '',
        city: req.body.city || customer?.city || '',
        state: req.body.state || customer?.state || '',
        pincode: req.body.pincode || customer?.pincode || ''
      }
    });

    if (!result.success) {
      return res.status(result.status || 400).json(result);
    }
    return res.json(result);
  } catch (err) {
    logError('Free claim submit error:', err);
    return res.status(500).json({ success: false, error: 'Unable to submit free pattern claim right now.' });
  }
});

module.exports = router;
