'use strict';

const { Schema, model } = require('mongoose');

const SampleCreditSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  source_order_id: { type: Schema.Types.ObjectId, ref: 'Order', required: true, unique: true },
  credit_amount: { type: Number, required: true, min: 1 },
  status: {
    type: String,
    enum: ['available', 'redeemed', 'expired', 'reversed'],
    default: 'available',
    index: true
  },
  redeemed_order_id: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
  redeemed_at: { type: Date, default: null },
  expires_at: { type: Date, required: true, index: true },
  note: { type: String, default: '' }
}, { timestamps: true });

module.exports = model('SampleCredit', SampleCreditSchema);
