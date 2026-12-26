'use strict';

const { Schema, model } = require('mongoose');

const FreePatternClaimSchema = new Schema({
  email: { type: String, trim: true, lowercase: true },
  claim_email: { type: String },
  claim_phone: { type: String },
  identity_verified: { type: Boolean, default: false },
  email_verified: { type: Boolean, default: false },
  phone_verified: { type: Boolean, default: false },
  policy_version: { type: String },
  claim_option: {
    type: String,
    enum: ['first_time_verified', 'purchase_benefit', 'legacy_basic'],
    default: 'legacy_basic',
    index: true
  },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', index: true },
  order_id: { type: Schema.Types.ObjectId, ref: 'Order', index: true },
  account_activated_at: { type: Date },
  claim_expires_at: { type: Date },
  claim_type: { type: String, default: 'printed_recycled_paper' },
  basic_measurement_summary: {
    chest: { type: String, default: '' },
    shoulder: { type: String, default: '' },
    length: { type: String, default: '' },
    sleeve: { type: String, default: '' }
  },
  paid_products_info: { type: String, default: '' },
  delivery_address: {
    name: { type: String, default: '' },
    address: { type: String, default: '' },
    city: { type: String, default: '' },
    state: { type: String, default: '' },
    pincode: { type: String, default: '' }
  },
  courier_charge: { type: Number, default: 0, min: 0 },
  claim_status: {
    type: String,
    enum: ['pending', 'approved', 'fulfilled', 'expired', 'rejected'],
    default: 'approved'
  },
  delivery_status: {
    type: String,
    enum: ['pending', 'dispatched', 'delivered'],
    default: 'pending'
  },
  phone: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  style_fit_key: {
    type: String,
    required: true,
    trim: true
  },
  product_id: {
    type: Schema.Types.ObjectId,
    ref: 'Product',
    required: true
  },
  product_name: {
    type: String,
    required: true
  },
  claimed_size: {
    type: String,
    required: true
  },
  download_token: {
    type: String,
    unique: true,
    sparse: true,
    index: true
  },
  download_expires_at: {
    type: Date,
    index: true
  },
  download_asset: {
    name: { type: String },
    file: { type: String }
  },
  download_count: {
    type: Number,
    default: 0
  },
  claimed_at: {
    type: Date,
    default: Date.now
  }
}, { timestamps: true });

// Keep historical claims unchanged. Partial unique keys enforce the new overall offer.
FreePatternClaimSchema.index({ claim_email: 1 }, { unique: true, partialFilterExpression: { claim_email: { $type: 'string' } } });
FreePatternClaimSchema.index({ claim_phone: 1 }, { unique: true, partialFilterExpression: { claim_phone: { $type: 'string' } } });
// Preserve the historical index.
FreePatternClaimSchema.index({ phone: 1, style_fit_key: 1 }, { unique: true });

module.exports = model('FreePatternClaim', FreePatternClaimSchema);
