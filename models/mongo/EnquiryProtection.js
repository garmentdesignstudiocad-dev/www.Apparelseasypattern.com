const { Schema, model } = require('mongoose');

// Short-lived counters and hashed replay/duplicate keys. Never stores enquiry text or tokens.
const schema = new Schema({
  _id: String,
  count: { type: Number, default: 0 },
  expires_at: { type: Date, required: true }
}, { versionKey: false });
schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
module.exports = model('EnquiryProtection', schema);
