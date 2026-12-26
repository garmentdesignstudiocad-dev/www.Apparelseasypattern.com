'use strict';

const { Schema, model } = require('mongoose');

const RewardSlabSchema = new Schema({
  points: { type: Number, required: true, min: 1 },
  discount_amount: { type: Number, required: true, min: 1 },
  min_order_amount: { type: Number, required: true, min: 0 },
  active: { type: Boolean, default: true }
}, { _id: false });

const DEFAULT_SLABS = [
  { points: 5000, discount_amount: 400, min_order_amount: 1500, active: true },
  { points: 10000, discount_amount: 800, min_order_amount: 4000, active: true },
  { points: 15000, discount_amount: 1200, min_order_amount: 6000, active: true },
  { points: 25000, discount_amount: 2000, min_order_amount: 10000, active: true },
  { points: 50000, discount_amount: 4000, min_order_amount: 20000, active: true },
  { points: 75000, discount_amount: 6000, min_order_amount: 30000, active: true }
];

const RewardSettingsSchema = new Schema({
  key: { type: String, default: 'default', unique: true },
  enabled: { type: Boolean, default: true },
  points_per_rupee: { type: Number, default: 1, min: 0, max: 100 },
  expiry_days: { type: Number, default: 30, min: 1, max: 365 },
  extension_days: { type: Number, default: 30, min: 1, max: 365 },
  reminder_days_before_expiry: { type: Number, default: 7, min: 1, max: 60 },
  slabs: { type: [RewardSlabSchema], default: () => DEFAULT_SLABS.map(s => ({ ...s })) }
}, { timestamps: true });

module.exports = model('RewardSettings', RewardSettingsSchema);
module.exports.DEFAULT_SLABS = DEFAULT_SLABS;
