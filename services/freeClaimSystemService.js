'use strict';

const FreeClaimSettings = require('../models/mongo/FreeClaimSettings');
const FreePatternClaim = require('../models/mongo/FreePatternClaim');
const Product = require('../models/mongo/Product');
const Order = require('../models/mongo/Order');
const Customer = require('../models/mongo/Customer');
const OtpVerification = require('../models/mongo/OtpVerification');
const { normalizeE164 } = require('./phoneNumber');
const dualSizeService = require('./dualSizeService');
const patternOptions = require('./patternOptions');
const { formatINRText } = require('./currency');

const DEFAULT_PAID_BENEFITS_INFO =
  'Upgrade anytime to our commercial technical pattern packages: Soft Copy Bundle (DXF + PDF + HPGL across XS–12XL), detailed Full Measurement Charts, Basic Construction Tech Pack, 180 GSM Physical Brown Pattern Sheets, Fabric Consumption Mini Marker (up to 4 sizes), and Trial Fit Samples. Orders above ₹15,000 qualify for Free Delivery across India.';

const BASIC_ONE_PAGE_MEASUREMENT_DEFAULTS = {
  XS: { chest: '36"', shoulder: '16.5"', length: '27.5"', sleeve: '23.5"' },
  S: { chest: '38"', shoulder: '17.25"', length: '28"', sleeve: '24"' },
  M: { chest: '40"', shoulder: '18"', length: '28.5"', sleeve: '24.5"' },
  L: { chest: '42"', shoulder: '18.75"', length: '29.25"', sleeve: '25"' },
  XL: { chest: '44"', shoulder: '19.5"', length: '30"', sleeve: '25.5"' },
  '2XL': { chest: '46"', shoulder: '20.25"', length: '30.5"', sleeve: '26"' },
  '3XL': { chest: '48"', shoulder: '21"', length: '31"', sleeve: '26.5"' },
  '4XL': { chest: '50"', shoulder: '21.75"', length: '31.5"', sleeve: '27"' },
  '5XL': { chest: '52"', shoulder: '22.5"', length: '32"', sleeve: '27.25"' },
  '6XL': { chest: '54"', shoulder: '23.25"', length: '32.5"', sleeve: '27.5"' },
  '7XL': { chest: '56"', shoulder: '24"', length: '33"', sleeve: '27.75"' }
};

function normEmail(raw) {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return clean && clean.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : '';
}

function normPhone(raw, countryCode = '91') {
  return normalizeE164(String(raw || '').trim(), countryCode);
}

async function getSettings() {
  const doc = await FreeClaimSettings.findOne({ key: 'default' }).lean();
  if (doc) return doc;
  return new FreeClaimSettings().toObject();
}

async function updateSettings(payload = {}) {
  const productIds = Array.isArray(payload.eligible_product_ids)
    ? payload.eligible_product_ids.filter(id => /^[a-f\d]{24}$/i.test(String(id)))
    : typeof payload.eligible_product_ids === 'string' && /^[a-f\d]{24}$/i.test(payload.eligible_product_ids)
      ? [payload.eligible_product_ids]
      : [];

  const sizes = Array.isArray(payload.eligible_sizes)
    ? payload.eligible_sizes.map(s => String(s || '').trim()).filter(Boolean)
    : typeof payload.eligible_sizes === 'string'
      ? payload.eligible_sizes.split(',').map(s => s.trim()).filter(Boolean)
      : [];

  const minPurchase = Number(payload.minimum_purchase_amount ?? 2000);
  const expiryHours = Number(payload.claim_expiry_hours ?? 24);
  const courierCharge = Number(payload.free_sample_courier_charge ?? 0);

  if (!Number.isFinite(minPurchase) || minPurchase < 0 || minPurchase > 1000000) {
    throw new Error('Minimum purchase amount must be a valid non-negative number.');
  }
  if (!Number.isFinite(expiryHours) || expiryHours < 1 || expiryHours > 720) {
    throw new Error('Claim expiry duration must be between 1 and 720 hours.');
  }
  if (!Number.isFinite(courierCharge) || courierCharge < 0 || courierCharge > 100000) {
    throw new Error('Free sample courier charge must be a valid non-negative amount.');
  }

  return FreeClaimSettings.findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        enabled: payload.enabled === true || payload.enabled === 'on' || payload.enabled === 'true' || payload.enabled === '1',
        eligible_product_ids: productIds,
        eligible_sizes: [...new Set(sizes)],
        minimum_purchase_amount: minPurchase,
        claim_expiry_hours: Math.round(expiryHours),
        free_sample_courier_charge: courierCharge,
        require_verification: payload.require_verification === undefined
          ? true
          : (payload.require_verification === true || payload.require_verification === 'on' || payload.require_verification === 'true')
      }
    },
    { upsert: true, new: true, runValidators: true }
  ).lean();
}

async function getEligibleProducts(settings) {
  const s = settings || await getSettings();
  const filter = { ...patternOptions.publicFilter };
  if (Array.isArray(s.eligible_product_ids) && s.eligible_product_ids.length > 0) {
    filter._id = { $in: s.eligible_product_ids };
  }
  const products = await Product.find(filter).sort({ createdAt: -1 }).lean();
  const globalAllowed = Array.isArray(s.eligible_sizes) && s.eligible_sizes.length > 0
    ? s.eligible_sizes.map(sz => sz.trim().toLowerCase())
    : null;

  return products.map(p => {
    const productSizes = dualSizeService.canonicalizeSizes(p.available_sizes || [], p);
    const eligibleSizes = globalAllowed
      ? productSizes.filter(sz => {
          const canonKey = dualSizeService.canonicalSize(sz, p).toLowerCase();
          return globalAllowed.includes(canonKey) || globalAllowed.includes(sz.toLowerCase());
        })
      : productSizes;
    return {
      ...p,
      eligible_sizes: eligibleSizes,
      size_display_map: Object.fromEntries(eligibleSizes.map(sz => [sz, dualSizeService.displaySize(sz, p)]))
    };
  }).filter(p => p.eligible_sizes.length > 0);
}

async function resolveVerificationState({ email, phone, customerId }) {
  const cleanEmail = normEmail(email);
  const cleanPhone = phone ? normPhone(phone) : '';
  let customer = customerId ? await Customer.findById(customerId).lean() : null;
  if (!customer && cleanEmail) {
    customer = await Customer.findOne({ email: cleanEmail }).lean();
  }

  const [emailOtpRec, phoneOtpRec] = await Promise.all([
    cleanEmail ? OtpVerification.findOne({ channel: 'email', email: cleanEmail, verified: true, expires_at: { $gt: new Date() } }).sort({ updatedAt: -1 }).lean() : null,
    cleanPhone ? OtpVerification.findOne({ phone: cleanPhone, verified: true, expires_at: { $gt: new Date() } }).sort({ updatedAt: -1 }).lean() : null
  ]);

  const emailVerified = Boolean((customer && customer.email_verified && (!cleanEmail || customer.email === cleanEmail)) || emailOtpRec);
  const phoneVerified = Boolean((customer && customer.phone_verified && (!cleanPhone || normPhone(customer.phone) === cleanPhone)) || phoneOtpRec);

  let activatedAt = customer?.verified_at ? new Date(customer.verified_at) : null;
  if (emailVerified && phoneVerified && !activatedAt) {
    const dates = [emailOtpRec?.updatedAt || emailOtpRec?.createdAt, phoneOtpRec?.updatedAt || phoneOtpRec?.createdAt]
      .filter(Boolean)
      .map(d => new Date(d));
    if (dates.length) {
      activatedAt = new Date(Math.min(...dates.map(d => d.getTime())));
    }
    if (customer?._id && activatedAt) {
      await Customer.updateOne(
        { _id: customer._id, verified_at: { $in: [null, undefined] } },
        { $set: { email_verified: true, phone_verified: true, verified_at: activatedAt } }
      ).catch(() => {});
    }
  }

  return { customer, emailVerified, phoneVerified, activatedAt };
}

async function findExistingClaim({ email, phone, customerId }) {
  const cleanEmail = normEmail(email);
  const cleanPhone = phone ? normPhone(phone) : '';
  const ors = [];
  if (cleanEmail) ors.push({ claim_email: cleanEmail }, { email: cleanEmail });
  if (cleanPhone) ors.push({ claim_phone: cleanPhone }, { phone: cleanPhone });
  if (customerId) ors.push({ customer_id: customerId });
  if (!ors.length) return null;
  return FreePatternClaim.findOne({ $or: ors }).lean();
}

async function findQualifyingOrders({ customerId, email, minimumPurchaseAmount }) {
  const cleanEmail = normEmail(email);
  const queryOr = [];
  if (customerId) queryOr.push({ account_customer_id: customerId }, { customer_id: customerId });
  if (cleanEmail) queryOr.push({ 'customer_snapshot.email': cleanEmail });
  if (!queryOr.length) return [];

  return Order.find({
    $or: queryOr,
    payment_status: 'paid',
    payment_verified_at: { $ne: null },
    order_status: { $ne: 'cancelled' },
    grand_total: { $gte: Number(minimumPurchaseAmount || 0) }
  }).sort({ createdAt: -1 }).lean();
}

function buildBasicMeasurementChart(product, size) {
  const canon = dualSizeService.canonicalSize(size, product);
  const upper = canon.toUpperCase();
  const preset = BASIC_ONE_PAGE_MEASUREMENT_DEFAULTS[upper] || null;
  const chartRow = Array.isArray(product?.size_chart)
    ? product.size_chart.find(r => dualSizeService.isSizeMatch(r.size, size, '', product))
    : null;
  return {
    chest: chartRow?.chest ? `${chartRow.chest}"` : (preset?.chest || 'Configured on 1-page basic sheet'),
    shoulder: chartRow?.shoulder ? `${chartRow.shoulder}"` : (preset?.shoulder || 'Configured on 1-page basic sheet'),
    length: chartRow?.length ? `${chartRow.length}"` : (preset?.length || 'Configured on 1-page basic sheet'),
    sleeve: chartRow?.sleeve ? `${chartRow.sleeve}"` : (preset?.sleeve || 'Configured on 1-page basic sheet')
  };
}

async function checkClaimEligibility({ email, phone, customerId, option = 'first_time_verified', orderId = '' } = {}) {
  const settings = await getSettings();
  if (settings.enabled === false) {
    return { eligible: false, reason: 'Free pattern claims are currently disabled by store administration.', settings };
  }

  const cleanEmail = normEmail(email);
  const cleanPhone = normPhone(phone);

  const existing = await findExistingClaim({ email: cleanEmail, phone: cleanPhone, customerId });
  if (existing) {
    return {
      eligible: false,
      alreadyClaimed: true,
      existingClaim: existing,
      reason: 'A free pattern benefit has already been claimed for this customer, email address, or mobile number.',
      settings
    };
  }

  if (option === 'purchase_benefit') {
    if (!customerId && !cleanEmail) {
      return { eligible: false, reason: 'Please sign in or verify your account to unlock the purchase benefit.', settings };
    }
    const qualifyingOrders = await findQualifyingOrders({
      customerId,
      email: cleanEmail,
      minimumPurchaseAmount: settings.minimum_purchase_amount
    });
    if (!qualifyingOrders.length) {
      return {
        eligible: false,
        reason: `Place a verified paid order of ${formatINRText(settings.minimum_purchase_amount)} or above to unlock your free printed pattern.`,
        settings,
        qualifyingOrders: []
      };
    }
    const chosenOrder = orderId
      ? qualifyingOrders.find(o => String(o._id) === String(orderId))
      : qualifyingOrders[0];
    if (!chosenOrder) {
      return { eligible: false, reason: 'Selected order is not eligible for the free printed pattern benefit.', settings, qualifyingOrders };
    }
    return { eligible: true, option: 'purchase_benefit', order: chosenOrder, qualifyingOrders, settings };
  }

  // Option A — First-Time Verified Free Claim
  const verification = await resolveVerificationState({ email: cleanEmail, phone: cleanPhone, customerId });
  if (settings.require_verification !== false) {
    if (!cleanEmail || !verification.emailVerified) {
      return { eligible: false, reason: 'Email OTP verification is required before claiming your free printed pattern.', settings, verification };
    }
    if (!cleanPhone || !verification.phoneVerified) {
      return { eligible: false, reason: 'Mobile OTP verification is required before claiming your free printed pattern.', settings, verification };
    }
  }

  const expiryMs = Number(settings.claim_expiry_hours || 24) * 60 * 60 * 1000;
  const activatedAt = verification.activatedAt || new Date();
  const expiresAt = new Date(activatedAt.getTime() + expiryMs);
  if (Date.now() > expiresAt.getTime()) {
    return {
      eligible: false,
      expired: true,
      activatedAt,
      expiresAt,
      reason: `Your first-time free claim window expired after ${settings.claim_expiry_hours || 24} hours from first verified activation.`,
      settings,
      verification
    };
  }

  return {
    eligible: true,
    option: 'first_time_verified',
    activatedAt,
    expiresAt,
    settings,
    verification
  };
}

function validateAddress(raw = {}) {
  const name = String(raw.name || '').trim();
  const address = String(raw.address || '').trim();
  const city = String(raw.city || '').trim();
  const state = String(raw.state || '').trim();
  const pincode = String(raw.pincode || '').trim();

  if (!name || name.length > 200) throw new Error('Enter recipient full name.');
  if (!address || address.length > 500) throw new Error('Enter complete street delivery address.');
  if (!city || city.length > 120) throw new Error('Enter delivery city.');
  if (!state || state.length > 120) throw new Error('Enter delivery state.');
  if (!/^\d{6}$/.test(pincode)) throw new Error('Enter a valid 6-digit pincode.');

  return { name, address, city, state, pincode };
}

async function submitClaim({
  email,
  phone,
  customerId,
  option = 'first_time_verified',
  productId,
  size,
  orderId = '',
  deliveryAddress = {}
}) {
  if (!['first_time_verified', 'purchase_benefit'].includes(option)) {
    return { success: false, status: 400, error: 'Choose a valid free claim option.' };
  }

  const cleanEmail = normEmail(email);
  const cleanPhone = normPhone(phone);
  if (!cleanEmail || !cleanPhone) {
    return { success: false, status: 400, error: 'A valid email address and 10-digit mobile number are required.' };
  }

  let validatedAddress;
  try {
    validatedAddress = validateAddress(deliveryAddress);
  } catch (err) {
    return { success: false, status: 400, error: err.message };
  }

  const elig = await checkClaimEligibility({ email: cleanEmail, phone: cleanPhone, customerId, option, orderId });
  if (!elig.eligible) {
    return {
      success: false,
      status: elig.alreadyClaimed ? 409 : (elig.expired ? 410 : 400),
      error: elig.reason,
      expired: Boolean(elig.expired),
      alreadyClaimed: Boolean(elig.alreadyClaimed)
    };
  }

  if (!/^[a-f\d]{24}$/i.test(String(productId || ''))) {
    return { success: false, status: 400, error: 'Select a valid eligible pattern.' };
  }

  const eligibleProducts = await getEligibleProducts(elig.settings);
  const product = eligibleProducts.find(p => String(p._id) === String(productId));
  if (!product) {
    return { success: false, status: 400, error: 'Selected pattern is not eligible for free sample claims.' };
  }

  const requestedSize = String(size || '').trim();
  if (!requestedSize || requestedSize.includes(',')) {
    return { success: false, status: 400, error: 'Select exactly one garment size for your free printed pattern.' };
  }
  const canonicalSize = dualSizeService.canonicalSize(requestedSize, product);
  if (!product.eligible_sizes.includes(canonicalSize)) {
    return { success: false, status: 400, error: 'Selected size is not eligible for free claim on this product.' };
  }

  const basicChart = buildBasicMeasurementChart(product, canonicalSize);
  const styleKey = `${String(product.style || product.fit || product.slug || product._id).toLowerCase()}__${option}`;

  try {
    const claim = await FreePatternClaim.create({
      email: cleanEmail,
      claim_email: cleanEmail,
      phone: cleanPhone,
      claim_phone: cleanPhone,
      identity_verified: option === 'first_time_verified'
        ? Boolean(elig.verification?.emailVerified && elig.verification?.phoneVerified)
        : true,
      email_verified: option === 'first_time_verified' ? Boolean(elig.verification?.emailVerified) : Boolean(elig.verification?.emailVerified),
      phone_verified: option === 'first_time_verified' ? Boolean(elig.verification?.phoneVerified) : Boolean(elig.verification?.phoneVerified),
      policy_version: 'phase1_physical_v1',
      claim_option: option,
      customer_id: customerId || elig.verification?.customer?._id || undefined,
      order_id: option === 'purchase_benefit' && elig.order ? elig.order._id : undefined,
      account_activated_at: elig.activatedAt || undefined,
      claim_expires_at: elig.expiresAt || undefined,
      claim_type: 'printed_recycled_paper',
      basic_measurement_summary: basicChart,
      paid_products_info: DEFAULT_PAID_BENEFITS_INFO,
      delivery_address: validatedAddress,
      courier_charge: Number(elig.settings.free_sample_courier_charge || 0),
      claim_status: 'approved',
      delivery_status: 'pending',
      style_fit_key: styleKey,
      product_id: product._id,
      product_name: product.name,
      claimed_size: dualSizeService.displaySize(canonicalSize, product)
    });

    return {
      success: true,
      claim: claim.toObject(),
      summary: {
        claimId: String(claim._id),
        option,
        productName: product.name,
        size: claim.claimed_size,
        claimType: 'Physical Printed Pattern on Economical Recycled Paper (No Digital DXF/PDF/HPGL Download)',
        basicMeasurementChart: basicChart,
        paidProductsInfo: DEFAULT_PAID_BENEFITS_INFO,
        courierCharge: Number(claim.courier_charge || 0),
        deliveryAddress: validatedAddress,
        claimStatus: claim.claim_status,
        deliveryStatus: claim.delivery_status
      }
    };
  } catch (err) {
    if (err && err.code === 11000) {
      return {
        success: false,
        status: 409,
        alreadyClaimed: true,
        error: 'This email address or mobile number has already been used for a free pattern claim.'
      };
    }
    throw err;
  }
}

module.exports = {
  DEFAULT_PAID_BENEFITS_INFO,
  getSettings,
  updateSettings,
  getEligibleProducts,
  resolveVerificationState,
  findExistingClaim,
  findQualifyingOrders,
  buildBasicMeasurementChart,
  checkClaimEligibility,
  submitClaim
};
