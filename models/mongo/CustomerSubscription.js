'use strict';

const { Schema, model } = require('mongoose');

const CustomerSubscriptionSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  plan_code: { type: String, enum: ['basic', 'professional', 'premium'], required: true, index: true },
  plan_name: { type: String, required: true },
  amount_excl_gst: { type: Number, required: true, min: 0 },
  gst_rate: { type: Number, default: 18, min: 0 },
  gst_amount: { type: Number, default: 0, min: 0 },
  total_amount: { type: Number, required: true, min: 0 },
  razorpay_order_id: { type: String, index: true },
  razorpay_payment_id: { type: String, index: true },
  payment_status: { type: String, enum: ['unpaid', 'paid', 'refunded'], default: 'unpaid', index: true },
  payment_verified_at: { type: Date, default: null },
  status: { type: String, enum: ['pending', 'active', 'expired', 'cancelled'], default: 'pending', index: true },
  starts_at: { type: Date, default: null },
  valid_until: { type: Date, default: null, index: true },
  consultations_limit: { type: Number, default: 0, min: 0 },
  consultations_used: { type: Number, default: 0, min: 0 },
  discount_tiers: { type: [{ min_order_amount: Number, discount_percent: Number }], default: [] },
  early_access: { type: Boolean, default: false },
  priority_support: { type: Boolean, default: false },
  bulk_purchase_benefits: { type: Boolean, default: false },
  renewal_of_id: { type: Schema.Types.ObjectId, ref: 'CustomerSubscription', default: null }
}, { timestamps: true });

module.exports = model('CustomerSubscription', CustomerSubscriptionSchema);
