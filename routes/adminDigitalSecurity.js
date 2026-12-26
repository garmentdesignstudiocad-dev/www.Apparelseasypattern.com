'use strict';

const express = require('express');
const router = express.Router();
const adminAuth = require('../middleware/adminAuth');
const secService = require('../services/digitalSecurityService');
const DownloadAccessLog = require('../models/mongo/DownloadAccessLog');
const { formatCurrency } = require('../services/currency');
const { logError } = require('../services/safeLog');

router.use(adminAuth);

router.get('/', async (req, res) => {
  try {
    const [settings, logs, expiring] = await Promise.all([
      secService.getSettings(),
      DownloadAccessLog.find({}).sort({ createdAt: -1 }).limit(150).lean(),
      secService.getExpiringOrders()
    ]);

    res.render('admin/digital_security', {
      title: 'Digital Security, Watermarking & Access Logs',
      settings,
      logs,
      expiring,
      formatCurrency,
      message: req.query.message || '',
      messageType: req.query.error ? 'error' : 'success'
    });
  } catch (err) {
    logError('Admin digital security load error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load Digital Security settings.' });
  }
});

router.post('/settings', async (req, res) => {
  try {
    await secService.updateSettings(req.body);
    res.redirect('/admin/digital-security?message=' + encodeURIComponent('Digital security configuration saved.'));
  } catch (err) {
    logError('Admin digital security save error:', err);
    res.redirect('/admin/digital-security?error=1&message=' + encodeURIComponent(err.message || 'Could not save settings.'));
  }
});

router.post('/send-expiry-notifications', async (req, res) => {
  try {
    const resData = await secService.sendExpiryNotifications();
    const msg = resData.providerConfigured
      ? `Checked expiring access (${resData.expiringDownloads} links, ${resData.expiringOnline} 30d online): notified ${resData.notified} recipient(s).`
      : `Detected ${resData.expiringDownloads} expiring link(s) and ${resData.expiringOnline} expiring online access order(s) (SMTP not configured on this server).`;
    res.redirect('/admin/digital-security?message=' + encodeURIComponent(msg));
  } catch (err) {
    logError('Admin digital expiry notify error:', err);
    res.redirect('/admin/digital-security?error=1&message=' + encodeURIComponent('Could not process expiry notifications.'));
  }
});

module.exports = router;
