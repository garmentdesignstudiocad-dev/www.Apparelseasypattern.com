'use strict';

const crypto = require('node:crypto');
const proxyaddr = require('proxy-addr');
const ipaddr = require('ipaddr.js');
const Store = require('../models/mongo/EnquiryProtection');
const turnstile = require('./enquiryTurnstile');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const protectedPath = path => /^\/(enquiries|classes\/enquiry|pattern-updates|books\/notify)\/?$/i.test(path);

function clientIp(req) {
  // Do not trust arbitrary X-Forwarded-For or CF-Connecting-IP, or a hop-count proxy setting.
  const ranges = String(process.env.ENQUIRY_TRUSTED_PROXIES || '').split(',').map(s => s.trim()).filter(Boolean);
  const address = proxyaddr(req, ranges.length ? proxyaddr.compile(ranges) : () => false);
  const parsed = ipaddr.process(address);
  return parsed.toString();
}

function ipBucket(ip) {
  const parsed = ipaddr.process(ip);
  // Aggregate IPv6 privacy addresses within the same /64.
  return parsed.kind() === 'ipv6' ? parsed.parts.slice(0, 4).map(n => n.toString(16)).join(':') + '::/64' : parsed.toString();
}

async function limit(kind, value, maximum, period) {
  await Store.init();
  const now = Date.now(), end = (Math.floor(now / period) + 1) * period;
  const _id = hash(`${kind}|${value}|${end}`);
  const update = { $inc: { count: 1 }, $setOnInsert: { expires_at: new Date(end) } };
  let record;
  try { record = await Store.findOneAndUpdate({ _id }, update, { upsert: true, new: true }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    record = await Store.findOneAndUpdate({ _id }, { $inc: { count: 1 } }, { new: true });
  }
  if (!record || record.count > maximum) {
    throw Object.assign(turnstile.failure(429, 'Too many enquiries. Please try again later.'), { retryAfter: Math.max(1, Math.ceil((end - now) / 1000)) });
  }
}

async function claim(kind, value, period) {
  await Store.init();
  const _id = hash(`${kind}|${value}`), now = new Date();
  // Expiry is checked explicitly; MongoDB's TTL cleanup is asynchronous.
  await Store.deleteOne({ _id, expires_at: { $lte: now } });
  try { await Store.create({ _id, expires_at: new Date(now.getTime() + period) }); }
  catch (error) {
    if (error.code !== 11000) throw error;
    throw Object.assign(turnstile.failure(429, 'This enquiry or security check was already submitted. Please wait before trying again.'), { retryAfter: Math.ceil(period / 1000) });
  }
  return _id;
}

function validateInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 60) throw turnstile.failure(400, 'Invalid enquiry form.');
  for (const field of ['name', 'email', 'whatsapp', 'message', 'requirements', 'category', 'service_type', 'source', 'website']) {
    if (body[field] !== undefined && typeof body[field] !== 'string') throw turnstile.failure(400, 'Invalid enquiry fields.');
  }
  if (body.website) throw turnstile.failure(400, 'Unable to submit this enquiry.');
  const name = body.name || '';
  if (name.length > 150 || /(?:https?:|www\.|[\p{L}\d-]+\.(?:com|net|org|co|io|in|uk|xyz|biz|info|shop|online|site|app|dev)(?:[\/\s?#:]|$))/iu.test(name)) {
    throw turnstile.failure(400, 'Enter your name without a website address.');
  }
  for (const field of ['name', 'email', 'whatsapp', 'category', 'service_type']) {
    const value = body[field] || '';
    if (value.length > 300 || /[<>\x00-\x1f\x7f]/.test(value)) throw turnstile.failure(400, 'Enter valid contact and enquiry details.');
  }
  if (body.email !== undefined && (body.email.length > 254 || !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(body.email.trim()))) throw turnstile.failure(400, 'Enter a valid email address.');
  if (body.whatsapp !== undefined && (!/^\+?[\d ()-]{7,30}$/.test(body.whatsapp.trim()) || !/^\d{7,15}$/.test(body.whatsapp.replace(/\D/g, '')))) throw turnstile.failure(400, 'Enter a valid telephone number with country code.');
  for (const field of ['message', 'requirements', 'marker_notes', 'custom_measurements']) {
    if (body[field] === undefined) continue;
    const value = body[field];
    if (typeof value !== 'string' || value.length > 5000 || /[<>\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw turnstile.failure(400, 'Enter valid requirements (maximum 5000 characters).');
    const links = value.match(/(?:https?:\/\/|www\.)[^\s]+|\b[a-z\d-]+\.(?:com|net|org|io|xyz|biz|info|shop|online)\b/gi) || [];
    if (links.length > 3) throw turnstile.failure(400, 'Please include at most three relevant reference links.');
  }
}

async function accept(req, data) {
  const ip = req.enquiryIp || clientIp(req);
  await turnstile.verify(req.body['cf-turnstile-response'], ip);
  const config = turnstile.configuration();
  // Official dummy keys reuse one token; production tokens always have a local replay lock.
  if (config.enabled && !config.testing) await claim('token', req.body['cf-turnstile-response'], 300000);
  await limit('email', data.email.toLowerCase(), 5, 3600000);
  // Ignore source URLs and request tokens, so changing session/source does not bypass deduplication.
  const normalize = value => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const fingerprint = ['email', 'whatsapp', 'interest', 'message', 'profession', 'experience', 'studying', 'current_role', 'company_name', 'employee_count', 'preferred_date']
    .map(key => key === 'whatsapp' ? String(data[key] || '').replace(/\D/g, '') : normalize(data[key]));
  return claim('submission', JSON.stringify(fingerprint), 86400000);
}

async function release(id) { if (id) await Store.deleteOne({ _id: id }); }

function reject(req, res, error) {
  const status = error.enquiryProtection ? error.status : 503;
  const message = error.enquiryProtection ? error.message : 'Enquiry verification is temporarily unavailable. Please try again later.';
  res.set('Cache-Control', 'no-store');
  if (status === 429) res.set('Retry-After', String(error.retryAfter || 30));
  if (req.xhr || req.is('application/json') || req.get('accept')?.includes('application/json')) return res.status(status).json({ success: false, error: message });
  return res.status(status).type('text/plain').send(message);
}

module.exports = { protectedPath, clientIp, ipBucket, limit, validateInput, accept, release, reject };
