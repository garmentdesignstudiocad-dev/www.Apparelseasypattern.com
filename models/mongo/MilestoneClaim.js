'use strict';

const { Schema, model } = require('mongoose');

const MilestoneClaimSchema = new Schema({
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  milestone_threshold: { type: Number, required: true, min: 1 },
  milestone_title: { type: String, required: true, trim: true },
  bonus_points: { type: Number, required: true, min: 1 },
  source_order_id: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
  cumulative_spend_at_unlock: { type: Number, default: 0 }
}, { timestamps: true });

MilestoneClaimSchema.index({ customer_id: 1, milestone_threshold: 1 }, { unique: true });

module.exports = model('MilestoneClaim', MilestoneClaimSchema);
