'use strict';

const { Schema, model } = require('mongoose');

const ProfitProtectionSettingsSchema = new Schema({
  key: { type: String, default: 'default', unique: true },
  enabled: { type: Boolean, default: true },
  complete_bundle_min_savings: { type: Number, default: 200, min: 0, max: 5000 },
  complete_bundle_max_savings: { type: Number, default: 300, min: 0, max: 5000 },
  complete_bundle_default_savings: { type: Number, default: 250, min: 0, max: 5000 },
  build_bundle_min_items: { type: Number, default: 2, min: 2, max: 20 },
  build_bundle_discount_percent: { type: Number, default: 10, min: 0, max: 50 },
  max_combined_discount_percent: { type: Number, default: 25, min: 0, max: 80 },
  protect_hard_copy_margin: { type: Boolean, default: true },
  protect_trial_margin: { type: Boolean, default: true },
  block_special_400_with_subscription: { type: Boolean, default: true },
  high_value_free_product_threshold: { type: Number, default: 20000, min: 0, max: 1000000 },
  high_value_free_product_ids: { type: [Schema.Types.ObjectId], ref: 'Product', default: [] }
}, { timestamps: true });

module.exports = model('ProfitProtectionSettings', ProfitProtectionSettingsSchema);
