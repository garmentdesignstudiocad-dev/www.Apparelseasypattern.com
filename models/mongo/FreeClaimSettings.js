'use strict';

const { Schema, model } = require('mongoose');

const FreeClaimSettingsSchema = new Schema({
  key: { type: String, default: 'default', unique: true },
  enabled: { type: Boolean, default: true },
  eligible_product_ids: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
  eligible_sizes: { type: [String], default: ['XS', 'S', 'M', 'L', 'XL', '2XL'] },
  minimum_purchase_amount: { type: Number, default: 2000, min: 0, max: 1000000 },
  claim_expiry_hours: { type: Number, default: 24, min: 1, max: 8760 },
  free_sample_courier_charge: { type: Number, default: 0, min: 0, max: 100000 },
  require_verification: { type: Boolean, default: true }
}, { timestamps: true });

module.exports = model('FreeClaimSettings', FreeClaimSettingsSchema);
