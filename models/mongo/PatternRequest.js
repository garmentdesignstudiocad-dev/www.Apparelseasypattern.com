'use strict';

const { Schema, model } = require('mongoose');

const PatternRequestSchema = new Schema({
  request_ref: { type: String, required: true, unique: true },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
  requester_name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, trim: true, lowercase: true, maxlength: 200 },
  phone: { type: String, required: true, trim: true, maxlength: 30 },
  garment_category: { type: String, required: true, trim: true, maxlength: 80 },
  fit_style: { type: String, trim: true, maxlength: 80, default: '' },
  target_sizes: { type: String, required: true, trim: true, maxlength: 200 },
  fabric_type: { type: String, trim: true, maxlength: 120, default: '' },
  reference_notes: { type: String, required: true, trim: true, maxlength: 3000 },
  status: {
    type: String,
    enum: ['submitted', 'reviewing', 'in_progress', 'completed', 'declined'],
    default: 'submitted',
    index: true
  },
  admin_notes: { type: String, trim: true, maxlength: 2000, default: '' }
}, { timestamps: true });

module.exports = model('PatternRequest', PatternRequestSchema);
