'use strict';

const { Schema, model } = require('mongoose');

const DigitalSecuritySettingsSchema = new Schema({
  key: { type: String, default: 'default', unique: true },
  download_link_hours: { type: Number, default: 24, min: 24, max: 48 },
  online_access_days: { type: Number, default: 30, min: 1, max: 365 },
  renewal_fee: { type: Number, default: 99, min: 0, max: 50000 },
  expiry_reminder_hours_before: { type: Number, default: 6, min: 1, max: 48 },
  online_expiry_reminder_days_before: { type: Number, default: 5, min: 1, max: 30 },
  customer_watermark_enabled: { type: Boolean, default: true }
}, { timestamps: true });

module.exports = model('DigitalSecuritySettings', DigitalSecuritySettingsSchema);
