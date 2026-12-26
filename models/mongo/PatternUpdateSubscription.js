'use strict';

const { Schema, model } = require('mongoose');

const PatternUpdateSubscriptionSchema = new Schema({
  product_id: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
  product_slug: { type: String, trim: true, default: '' },
  product_name: { type: String, trim: true, default: '' },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
  email: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
  active: { type: Boolean, default: true },
  last_notified_at: { type: Date, default: null },
  last_update_note: { type: String, trim: true, maxlength: 500, default: '' }
}, { timestamps: true });

PatternUpdateSubscriptionSchema.index({ product_id: 1, email: 1 }, { unique: true });

module.exports = model('PatternUpdateSubscription', PatternUpdateSubscriptionSchema);
