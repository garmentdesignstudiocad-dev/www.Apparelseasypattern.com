'use strict';

const { Schema, model } = require('mongoose');

const DownloadAccessLogSchema = new Schema({
  order_id: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
  customer_id: { type: Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
  asset_index: { type: Number, default: null },
  asset_name: { type: String, default: '' },
  access_type: {
    type: String,
    enum: ['download_list', 'file_download', 'online_view', 'renewal'],
    required: true,
    index: true
  },
  ip_hash: { type: String, default: '' },
  user_agent: { type: String, default: '' }
}, { timestamps: true });

module.exports = model('DownloadAccessLog', DownloadAccessLogSchema);
