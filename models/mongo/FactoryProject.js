'use strict';

const { Schema, model } = require('mongoose');

const FactorySizeQtySchema = new Schema({
  size: { type: String, required: true, trim: true, maxlength: 40 },
  qty: { type: Number, required: true, min: 1, max: 100000 }
}, { _id: false });

const FactoryProjectSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  project_name: { type: String, required: true, trim: true, maxlength: 160 },
  style_code: { type: String, trim: true, maxlength: 60, default: '' },
  product_id: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
  product_name: { type: String, trim: true, maxlength: 160, default: '' },
  fabric_type: { type: String, trim: true, maxlength: 120, default: '' },
  fabric_width_cm: { type: Number, min: 50, max: 300, default: 148 },
  status: {
    type: String,
    enum: ['planning', 'sampling', 'cutting', 'sewing', 'qc', 'completed'],
    default: 'planning',
    index: true
  },
  size_quantities: { type: [FactorySizeQtySchema], default: [] },
  total_pieces: { type: Number, default: 0, min: 0 },
  target_delivery_date: { type: Date, default: null },
  notes: { type: String, trim: true, maxlength: 2000, default: '' }
}, { timestamps: true });

module.exports = model('FactoryProject', FactoryProjectSchema);
