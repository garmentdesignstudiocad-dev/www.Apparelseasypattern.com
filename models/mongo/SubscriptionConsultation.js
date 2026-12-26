'use strict';

const { Schema, model } = require('mongoose');

const SubscriptionConsultationSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  subscription_id: { type: Schema.Types.ObjectId, ref: 'CustomerSubscription', required: true, index: true },
  topic: { type: String, required: true, trim: true, maxlength: 200 },
  preferred_date: { type: String, trim: true, maxlength: 40, default: '' },
  notes: { type: String, trim: true, maxlength: 1000, default: '' },
  status: { type: String, enum: ['requested', 'scheduled', 'completed', 'cancelled'], default: 'requested' }
}, { timestamps: true });

module.exports = model('SubscriptionConsultation', SubscriptionConsultationSchema);
