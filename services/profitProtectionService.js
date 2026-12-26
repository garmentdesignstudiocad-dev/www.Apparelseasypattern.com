'use strict';

const ProfitProtectionSettings = require('../models/mongo/ProfitProtectionSettings');
const Product = require('../models/mongo/Product');
const INDIA_STATES = require('../config/indiaStates');
const subscriptionService = require('./subscriptionService');
const patternOptions = require('./patternOptions');

const NORMALIZED_INDIA_STATES = new Set(
  INDIA_STATES.map(s => s.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' '))
);

function normalizeStateName(raw) {
  return typeof raw === 'string'
    ? raw.trim().toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ')
    : '';
}

function isEligibleIndianLocation(state, deliverySettings = {}) {
  const norm = normalizeStateName(state);
  if (!norm || !NORMALIZED_INDIA_STATES.has(norm)) return false;
  const customList = Array.isArray(deliverySettings?.free_delivery_eligible_states)
    ? deliverySettings.free_delivery_eligible_states.map(normalizeStateName).filter(Boolean)
    : [];
  if (customList.length > 0) return customList.includes(norm);
  return true;
}

async function getSettings() {
  const doc = await ProfitProtectionSettings.findOne({ key: 'default' }).lean();
  if (doc) return doc;
  return new ProfitProtectionSettings().toObject();
}

async function updateSettings(payload = {}) {
  const minS = Number(payload.complete_bundle_min_savings ?? 200);
  const maxS = Number(payload.complete_bundle_max_savings ?? 300);
  const defS = Number(payload.complete_bundle_default_savings ?? 250);
  const minItems = Math.round(Number(payload.build_bundle_min_items ?? 2));
  const buildPct = Number(payload.build_bundle_discount_percent ?? 10);
  const maxCapPct = Number(payload.max_combined_discount_percent ?? 25);
  const bonusThreshold = Number(payload.high_value_free_product_threshold ?? 20000);

  if (!Number.isFinite(minS) || !Number.isFinite(maxS) || !Number.isFinite(defS) || minS < 0 || maxS < minS || defS < minS || defS > maxS) {
    throw new Error('Complete Bundle savings must satisfy 0 <= min <= default <= max.');
  }
  if (!Number.isFinite(minItems) || minItems < 2 || minItems > 20) {
    throw new Error('Build Your Own Bundle minimum items must be between 2 and 20.');
  }
  if (!Number.isFinite(buildPct) || buildPct < 0 || buildPct > 50 || !Number.isFinite(maxCapPct) || maxCapPct < 0 || maxCapPct > 80) {
    throw new Error('Discount percentages are out of valid bounds.');
  }
  if (!Number.isFinite(bonusThreshold) || bonusThreshold < 0 || bonusThreshold > 1000000) {
    throw new Error('Bonus free product threshold must be non-negative.');
  }

  const productIds = Array.isArray(payload.high_value_free_product_ids)
    ? payload.high_value_free_product_ids.filter(id => /^[a-f\d]{24}$/i.test(String(id)))
    : typeof payload.high_value_free_product_ids === 'string' && /^[a-f\d]{24}$/i.test(payload.high_value_free_product_ids)
      ? [payload.high_value_free_product_ids]
      : [];

  return ProfitProtectionSettings.findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        enabled: payload.enabled === true || payload.enabled === 'on' || payload.enabled === 'true' || payload.enabled === '1',
        complete_bundle_min_savings: minS,
        complete_bundle_max_savings: maxS,
        complete_bundle_default_savings: defS,
        build_bundle_min_items: minItems,
        build_bundle_discount_percent: buildPct,
        max_combined_discount_percent: maxCapPct,
        protect_hard_copy_margin: payload.protect_hard_copy_margin !== 'off' && payload.protect_hard_copy_margin !== false,
        protect_trial_margin: payload.protect_trial_margin !== 'off' && payload.protect_trial_margin !== false,
        block_special_400_with_subscription: payload.block_special_400_with_subscription !== 'off' && payload.block_special_400_with_subscription !== false,
        high_value_free_product_threshold: bonusThreshold,
        high_value_free_product_ids: productIds
      }
    },
    { upsert: true, new: true, runValidators: true }
  ).lean();
}

function minimumProtectedPrice(cost, minMarginPercent) {
  const c = Math.max(0, Number(cost || 0));
  if (c <= 0) return 0;
  const pct = Math.min(95, Math.max(0, Number(minMarginPercent ?? 20)));
  if (pct === 0) return c;
  return Number((c / (1 - pct / 100)).toFixed(2));
}

function evaluateProductMargin(product) {
  const basePrice = Number(product?.base_price || 0);
  const makingCost = Number(product?.making_cost || 0);
  const physPrice = Number(product?.physical_price || 0);
  const physCost = Number(product?.physical_making_cost || 0);
  const trialPrice = Number(product?.trial_price || 0);
  const trialCost = Number(product?.trial_making_cost || 0);
  const minMarginPct = Number(product?.minimum_margin_percent ?? 20);

  const marginPct = (price, cost) => price > 0 ? Number((((price - cost) / price) * 100).toFixed(2)) : 0;

  return {
    base_price: basePrice,
    making_cost: makingCost,
    digital_margin_amount: Number((basePrice - makingCost).toFixed(2)),
    digital_margin_percent: marginPct(basePrice, makingCost),
    digital_floor_price: minimumProtectedPrice(makingCost, minMarginPct),
    physical_price: physPrice,
    physical_making_cost: physCost,
    physical_margin_amount: Number((physPrice - physCost).toFixed(2)),
    physical_margin_percent: marginPct(physPrice, physCost),
    physical_floor_price: minimumProtectedPrice(physCost, minMarginPct),
    trial_price: trialPrice,
    trial_making_cost: trialCost,
    trial_margin_amount: Number((trialPrice - trialCost).toFixed(2)),
    trial_margin_percent: marginPct(trialPrice, trialCost),
    trial_floor_price: minimumProtectedPrice(trialCost, minMarginPct),
    minimum_margin_percent: minMarginPct
  };
}

function isCompleteBundleItem(item) {
  if (!item) return false;
  if (item.bundle_type === 'complete_bundle') return true;
  const hasSoft = item.printable_selected !== false && Array.isArray(item.selected_sizes) && item.selected_sizes.length > 0;
  const hasPhysical = Number(item.physical_quantity || 0) > 0;
  const files = Array.isArray(item.selected_files) ? item.selected_files : [];
  return Boolean(hasSoft && hasPhysical && files.length >= 2);
}

function calculateBundleSavings({ items = [], productsById = new Map(), settings }) {
  if (settings?.enabled === false) return { amount: 0, type: '' };

  let completeSavings = 0;
  for (const item of items) {
    if (isCompleteBundleItem(item)) {
      const prod = productsById.get(String(item.product_id));
      const minS = Number(settings?.complete_bundle_min_savings ?? 200);
      const maxS = Number(settings?.complete_bundle_max_savings ?? 300);
      const rawSav = prod?.complete_bundle_savings != null
        ? Number(prod.complete_bundle_savings)
        : Number(settings?.complete_bundle_default_savings ?? 250);
      const clamped = Math.min(maxS, Math.max(minS, rawSav));
      completeSavings += clamped;
    }
  }
  if (completeSavings > 0) {
    return { amount: Number(completeSavings.toFixed(2)), type: 'complete_bundle' };
  }

  const customItems = items.filter(it => it.bundle_type === 'custom_bundle' || it.is_custom_bundle === true);
  const distinctCustomProducts = new Set(customItems.map(it => String(it.product_id)));
  const minItems = Number(settings?.build_bundle_min_items ?? 2);
  if (distinctCustomProducts.size >= minItems) {
    const customDigitalBase = customItems.reduce((sum, it) => sum + Number(it.digital_subtotal || it.itemUnitTotal || 0) * Math.max(1, Number(it.quantity || 1)), 0);
    const pct = Number(settings?.build_bundle_discount_percent ?? 10);
    const amt = Number(((customDigitalBase * pct) / 100).toFixed(2));
    if (amt > 0) return { amount: amt, type: 'custom_bundle' };
  }

  return { amount: 0, type: '' };
}

async function resolveCheckoutPricing({
  items = [],
  productsById = new Map(),
  digitalSubtotal = 0,
  physicalSubtotal = 0,
  trialSubtotal = 0,
  shippingState = '',
  deliveryRequired = false,
  deliverySettings = {},
  activeSubscription = null,
  rewardRedemption = { redeemed: false, points: 0, discountAmount: 0 }
}) {
  const settings = await getSettings();
  const productSubtotal = Number((digitalSubtotal + physicalSubtotal + trialSubtotal).toFixed(2));

  // 1. Bundle Savings (Complete Bundle ₹200-300 or Build Your Own Bundle)
  const bundle = calculateBundleSavings({ items, productsById, settings });

  // 2. Subscription Discount: Protect Hard Copy & Trial Fit margins by computing ONLY over eligible digital subtotal
  const subEligibleBase = (settings.protect_hard_copy_margin || settings.protect_trial_margin)
    ? Math.max(0, Number((digitalSubtotal - bundle.amount).toFixed(2)))
    : Math.max(0, Number((productSubtotal - bundle.amount).toFixed(2)));
  let sub = subscriptionService.discountForOrder(activeSubscription, subEligibleBase);

  // 3. Special rule: ₹400 redemption on ₹1,500 orders (5,000 pts) MUST NOT stack automatically with subscription discounts
  let stackingBlockedNotice = '';
  let rewardDiscount = Number(rewardRedemption?.discountAmount || 0);
  if (settings.block_special_400_with_subscription !== false &&
      Number(rewardRedemption?.points) === 5000 &&
      sub.amount > 0) {
    // Do not stack subscription discount automatically when ₹400 slab is redeemed
    sub = { percent: 0, amount: 0 };
    stackingBlockedNotice = 'Special ₹400 reward slab does not stack with subscription discounts; ₹400 reward discount applied cleanly without subscription stacking.';
  }

  // 4. Hard Copy / Trial Margin floor & Digital Margin floor + Max Combined Discount % Cap
  let totalDiscount = Number((bundle.amount + sub.amount + rewardDiscount).toFixed(2));
  let totalDiscountCapped = false;
  let marginProtectionApplied = false;

  if (settings.enabled !== false) {
    const capBase = settings.protect_hard_copy_margin || settings.protect_trial_margin
      ? digitalSubtotal
      : productSubtotal;
    const maxAllowedByPct = Number(((capBase * Number(settings.max_combined_discount_percent ?? 25)) / 100).toFixed(2));

    // Making-cost floor on digital items
    let digitalMakingFloor = 0;
    for (const item of items) {
      const prod = productsById.get(String(item.product_id));
      if (prod && Number(prod.making_cost || 0) > 0 && Number(item.quantity || 0) > 0) {
        digitalMakingFloor += minimumProtectedPrice(prod.making_cost, prod.minimum_margin_percent) * Math.max(1, Number(item.quantity || 1));
      }
    }
    const maxAllowedByMargin = digitalMakingFloor > 0
      ? Math.max(0, Number((digitalSubtotal - digitalMakingFloor).toFixed(2)))
      : Infinity;

    const strictCap = Math.min(maxAllowedByPct > 0 ? maxAllowedByPct : Infinity, maxAllowedByMargin);
    // Do not crush standalone reward-only redemption unless exceeding cost floor
    const effectiveCap = (sub.amount > 0 && bundle.amount > 0) || (rewardDiscount > 0 && sub.amount > 0)
      ? Math.min(maxAllowedByPct, maxAllowedByMargin)
      : maxAllowedByMargin;

    if (totalDiscount > effectiveCap && totalDiscount > 0 && Number.isFinite(effectiveCap)) {
      if (effectiveCap === maxAllowedByMargin) marginProtectionApplied = true;
      totalDiscountCapped = true;
      const ratio = effectiveCap / totalDiscount;
      bundle.amount = Number((bundle.amount * ratio).toFixed(2));
      sub.amount = Number((sub.amount * ratio).toFixed(2));
      rewardDiscount = Number((rewardDiscount * ratio).toFixed(2));
      totalDiscount = Number((bundle.amount + sub.amount + rewardDiscount).toFixed(2));
    }
  }

  const discountedSubtotal = Math.max(0, Number((productSubtotal - totalDiscount).toFixed(2)));

  // 5. Free Delivery above ₹15,000 across eligible Indian locations
  const freeDeliveryEnabled = deliverySettings?.free_delivery_enabled !== false;
  const freeDeliveryThreshold = Number(deliverySettings?.free_delivery_threshold ?? 15000);
  const eligibleIndia = isEligibleIndianLocation(shippingState, deliverySettings);
  const freeDeliveryApplied = Boolean(deliveryRequired && freeDeliveryEnabled && productSubtotal > freeDeliveryThreshold && eligibleIndia);

  // 6. Selected Free Product Benefit for eligible purchases of ₹20,000
  const bonusThreshold = Number(settings?.high_value_free_product_threshold ?? 20000);
  const bonusEligible = discountedSubtotal >= bonusThreshold;

  return {
    settings,
    productSubtotal,
    bundleDiscountAmount: bundle.amount,
    bundleType: bundle.amount > 0 ? bundle.type : '',
    subDiscountPercent: sub.percent,
    subDiscountAmount: sub.amount,
    rewardDiscountAmount: rewardDiscount,
    totalDiscount,
    discountedSubtotal,
    marginProtectionApplied,
    totalDiscountCapped,
    stackingBlockedNotice,
    freeDeliveryEnabled,
    freeDeliveryThreshold,
    freeDeliveryEligibleIndia: eligibleIndia,
    freeDeliveryApplied,
    bonusThreshold,
    bonusEligible
  };
}

async function getHighValueEligibleProducts(settingsInput) {
  const settings = settingsInput || await getSettings();
  const filter = { ...patternOptions.publicFilter };
  if (Array.isArray(settings.high_value_free_product_ids) && settings.high_value_free_product_ids.length) {
    filter._id = { $in: settings.high_value_free_product_ids };
  }
  return Product.find(filter).sort({ name: 1 }).lean();
}

module.exports = {
  isEligibleIndianLocation,
  getSettings,
  updateSettings,
  minimumProtectedPrice,
  evaluateProductMargin,
  isCompleteBundleItem,
  calculateBundleSavings,
  resolveCheckoutPricing,
  getHighValueEligibleProducts
};
