'use strict';

const { Schema, model } = require('mongoose');

const DiscountTierSchema = new Schema({
  min_order_amount: { type: Number, required: true, min: 0 },
  discount_percent: { type: Number, required: true, min: 0, max: 50 }
}, { _id: false });

const SubscriptionPlanSchema = new Schema({
  code: { type: String, enum: ['basic', 'professional', 'premium'], required: true },
  name: { type: String, required: true },
  monthly_price: { type: Number, required: true, min: 1 },
  validity_days: { type: Number, default: 30, min: 1, max: 365 },
  discount_tiers: { type: [DiscountTierSchema], default: [] },
  consultations_limit: { type: Number, default: 1, min: 0, max: 50 },
  early_access: { type: Boolean, default: false },
  priority_support: { type: Boolean, default: false },
  bulk_purchase_benefits: { type: Boolean, default: false },
  active: { type: Boolean, default: true }
}, { _id: false });

const DEFAULT_PLANS = [
  {
    code: 'basic',
    name: 'Basic',
    monthly_price: 499,
    validity_days: 30,
    discount_tiers: [{ min_order_amount: 0, discount_percent: 5 }],
    consultations_limit: 1,
    early_access: false,
    priority_support: false,
    bulk_purchase_benefits: false,
    active: true
  },
  {
    code: 'professional',
    name: 'Professional',
    monthly_price: 799,
    validity_days: 30,
    discount_tiers: [{ min_order_amount: 0, discount_percent: 8 }],
    consultations_limit: 2,
    early_access: true,
    priority_support: true,
    bulk_purchase_benefits: false,
    active: true
  },
  {
    code: 'premium',
    name: 'Premium',
    monthly_price: 1500,
    validity_days: 30,
    discount_tiers: [
      { min_order_amount: 10000, discount_percent: 12 },
      { min_order_amount: 25000, discount_percent: 15 }
    ],
    consultations_limit: 3,
    early_access: true,
    priority_support: true,
    bulk_purchase_benefits: true,
    active: true
  }
];

const SubscriptionSettingsSchema = new Schema({
  key: { type: String, default: 'default', unique: true },
  enabled: { type: Boolean, default: true },
  recurring_auto_charge: { type: Boolean, default: false },
  plans: { type: [SubscriptionPlanSchema], default: () => DEFAULT_PLANS.map(p => ({ ...p, discount_tiers: p.discount_tiers.map(t => ({ ...t })) })) }
}, { timestamps: true });

module.exports = model('SubscriptionSettings', SubscriptionSettingsSchema);
module.exports.DEFAULT_PLANS = DEFAULT_PLANS;
