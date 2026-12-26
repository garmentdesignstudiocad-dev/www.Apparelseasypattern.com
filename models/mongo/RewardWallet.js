'use strict';

const { Schema, model } = require('mongoose');

const RewardWalletSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, unique: true, index: true },
  points_balance: { type: Number, default: 0, min: 0 },
  lifetime_earned: { type: Number, default: 0, min: 0 },
  lifetime_redeemed: { type: Number, default: 0, min: 0 },
  lifetime_reversed: { type: Number, default: 0, min: 0 },
  expires_at: { type: Date, default: null, index: true },
  last_earned_at: { type: Date, default: null },
  expiry_reminder_sent_at: { type: Date, default: null }
}, { timestamps: true });

module.exports = model('RewardWallet', RewardWalletSchema);
