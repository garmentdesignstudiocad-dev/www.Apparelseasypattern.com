'use strict';

const { Schema, model } = require('mongoose');

const RewardTransactionSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  order_id: { type: Schema.Types.ObjectId, ref: 'Order', default: null, index: true },
  type: {
    type: String,
    enum: ['earn', 'redeem', 'reversal', 'expire', 'adjustment'],
    required: true,
    index: true
  },
  points: { type: Number, required: true },
  discount_amount: { type: Number, default: 0 },
  balance_after: { type: Number, required: true, min: 0 },
  expires_at: { type: Date, default: null },
  note: { type: String, default: '' }
}, { timestamps: true });

// Atomically prevents duplicate earn, redeem, or reversal transactions per order.
RewardTransactionSchema.index(
  { order_id: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      order_id: { $type: 'objectId' },
      type: { $in: ['earn', 'redeem', 'reversal'] }
    }
  }
);

module.exports = model('RewardTransaction', RewardTransactionSchema);
