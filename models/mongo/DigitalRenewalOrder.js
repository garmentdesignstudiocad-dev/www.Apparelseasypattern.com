'use strict';

const { Schema, model } = require('mongoose');

const DigitalRenewalOrderSchema = new Schema({
  order_id: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  amount_excl_gst: { type: Number, required: true, min: 0 },
  gst_rate: { type: Number, default: 18 },
  gst_amount: { type: Number, default: 0 },
  total_amount: { type: Number, required: true, min: 0 },
  razorpay_order_id: { type: String, index: true },
  razorpay_payment_id: { type: String, index: true },
  payment_status: { type: String, enum: ['unpaid', 'paid', 'refunded'], default: 'unpaid', index: true },
  payment_verified_at: { type: Date, default: null }
}, { timestamps: true });

module.exports = model('DigitalRenewalOrder', DigitalRenewalOrderSchema);
