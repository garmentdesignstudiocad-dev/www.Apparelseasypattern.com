'use strict';

const { Schema, model } = require('mongoose');

const BulkQuoteItemSchema = new Schema({
  product_id: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  product_name: { type: String, required: true, trim: true, maxlength: 160 },
  product_slug: { type: String, trim: true, default: '' },
  sizes: { type: [String], default: [] },
  sets: { type: Number, required: true, min: 1, max: 10000 },
  include_soft_copy: { type: Boolean, default: true },
  include_hard_copy: { type: Boolean, default: false },
  include_tech_pack: { type: Boolean, default: false },
  unit_estimate: { type: Number, default: 0, min: 0 },
  line_subtotal: { type: Number, default: 0, min: 0 }
}, { _id: false });

const BulkQuoteSchema = new Schema({
  quote_ref: { type: String, required: true, unique: true },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
  company_name: { type: String, trim: true, maxlength: 160, default: '' },
  contact_name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
  phone: { type: String, required: true, trim: true, maxlength: 30 },
  gstin: { type: String, trim: true, uppercase: true, maxlength: 20, default: '' },
  items: { type: [BulkQuoteItemSchema], default: [] },
  total_sets: { type: Number, default: 0, min: 0 },
  estimated_subtotal: { type: Number, default: 0, min: 0 },
  volume_discount_percent: { type: Number, default: 0, min: 0, max: 50 },
  volume_discount_amount: { type: Number, default: 0, min: 0 },
  estimated_net_total: { type: Number, default: 0, min: 0 },
  estimated_gst: { type: Number, default: 0, min: 0 },
  estimated_grand_total: { type: Number, default: 0, min: 0 },
  notes: { type: String, trim: true, maxlength: 2000, default: '' },
  status: {
    type: String,
    enum: ['requested', 'reviewed', 'quoted', 'converted', 'closed'],
    default: 'requested',
    index: true
  },
  admin_notes: { type: String, trim: true, maxlength: 2000, default: '' }
}, { timestamps: true });

module.exports = model('BulkQuote', BulkQuoteSchema);
