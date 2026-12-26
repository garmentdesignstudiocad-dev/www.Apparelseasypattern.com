'use strict';

const Product = require('../models/mongo/Product');
const Order = require('../models/mongo/Order');
const RewardWallet = require('../models/mongo/RewardWallet');
const RewardTransaction = require('../models/mongo/RewardTransaction');
const DownloadAccessLog = require('../models/mongo/DownloadAccessLog');
const CustomerSubscription = require('../models/mongo/CustomerSubscription');
const FactoryProject = require('../models/mongo/FactoryProject');
const BulkQuote = require('../models/mongo/BulkQuote');
const PatternRequest = require('../models/mongo/PatternRequest');
const PatternUpdateSubscription = require('../models/mongo/PatternUpdateSubscription');
const SampleCredit = require('../models/mongo/SampleCredit');
const MilestoneClaim = require('../models/mongo/MilestoneClaim');
const NotificationLog = require('../models/mongo/NotificationLog');
const dualSizeService = require('./dualSizeService');
const { publicFilter } = require('./patternOptions');
const { publicGarmentMedia } = require('./productMediaIntegration');
const { formatINRText } = require('./currency');

const GARMENT_BASE_METERS_AT_148CM = {
  shirt: 1.85,
  tshirt: 1.25,
  trousers: 1.55,
  kurta: 2.35,
  dress: 2.65,
  custom: 1.75
};

const SIZE_LENGTH_FACTOR = {
  XS: 0.94, S: 0.97, M: 1.0, L: 1.04, XL: 1.08,
  '2XL': 1.13, XXL: 1.13, '3XL': 1.18, '4XL': 1.24,
  '5XL': 1.3, '6XL': 1.36, '7XL': 1.42, '8XL': 1.48,
  '9XL': 1.54, '10XL': 1.6, '11XL': 1.66, '12XL': 1.72
};

const MILESTONE_TIERS = [
  { threshold: 10000, title: 'Studio Starter (₹10,000 Spend)', bonus_points: 1000 },
  { threshold: 25000, title: 'Boutique Producer (₹25,000 Spend)', bonus_points: 2500 },
  { threshold: 50000, title: 'Apparel Factory Tier (₹50,000 Spend)', bonus_points: 5000 },
  { threshold: 75000, title: 'Enterprise Partner (₹75,000 Spend)', bonus_points: 10000 }
];

const SAMPLE_CREDIT_EXPIRY_DAYS = 90;

function calculateFabricConsumption(raw = {}) {
  const garmentType = String(raw.garment_type || 'shirt').trim().toLowerCase();
  if (!Object.hasOwn(GARMENT_BASE_METERS_AT_148CM, garmentType)) {
    throw new Error('Select a valid garment type (shirt, trousers, kurta, dress, tshirt, or custom).');
  }

  let widthCm = Number(raw.fabric_width_cm);
  const widthUnit = String(raw.width_unit || 'cm').toLowerCase();
  if (widthUnit === 'inch' || widthUnit === 'in') {
    const inches = Number(raw.fabric_width_in ?? raw.fabric_width_cm);
    if (!Number.isFinite(inches) || inches < 28 || inches > 90) {
      throw new Error('Fabric width in inches must be between 28 and 90 inches.');
    }
    widthCm = Number((inches * 2.54).toFixed(2));
  } else {
    if (!Number.isFinite(widthCm) || widthCm < 70 || widthCm > 220) {
      throw new Error('Fabric width in cm must be between 70 and 220 cm.');
    }
  }

  const sizeLabel = String(raw.size_label || 'M').trim().toUpperCase();
  const sizeFactor = SIZE_LENGTH_FACTOR[sizeLabel] || 1.0;

  let markerLengthM = raw.marker_length_m !== undefined && raw.marker_length_m !== ''
    ? Number(raw.marker_length_m)
    : null;
  if (markerLengthM !== null) {
    if (!Number.isFinite(markerLengthM) || markerLengthM < 0.3 || markerLengthM > 15) {
      throw new Error('Custom marker length per piece must be between 0.3 and 15 meters.');
    }
  } else {
    const baseAt148 = GARMENT_BASE_METERS_AT_148CM[garmentType];
    const widthAdjustment = 148 / widthCm;
    markerLengthM = Number((baseAt148 * sizeFactor * widthAdjustment).toFixed(3));
  }

  const shrinkagePct = Number(raw.shrinkage_pct ?? 3);
  if (!Number.isFinite(shrinkagePct) || shrinkagePct < 0 || shrinkagePct > 15) {
    throw new Error('Shrinkage allowance must be between 0% and 15%.');
  }

  const wastagePct = Number(raw.wastage_pct ?? 5);
  if (!Number.isFinite(wastagePct) || wastagePct < 0 || wastagePct > 25) {
    throw new Error('Cutting wastage allowance must be between 0% and 25%.');
  }

  const orderQty = Math.round(Number(raw.order_quantity ?? 1));
  if (!Number.isFinite(orderQty) || orderQty < 1 || orderQty > 100000) {
    throw new Error('Order quantity must be a whole number between 1 and 100,000 pieces.');
  }

  const rollLengthM = Number(raw.roll_length_m ?? 100);
  if (!Number.isFinite(rollLengthM) || rollLengthM < 10 || rollLengthM > 500) {
    throw new Error('Fabric roll length must be between 10 and 500 meters.');
  }

  const allowanceMultiplier = (1 + shrinkagePct / 100) * (1 + wastagePct / 100);
  const perPieceNetM = Number(markerLengthM.toFixed(3));
  const perPieceGrossM = Number((perPieceNetM * allowanceMultiplier).toFixed(3));
  const totalNetM = Number((perPieceNetM * orderQty).toFixed(2));
  const totalGrossM = Number((perPieceGrossM * orderQty).toFixed(2));
  const totalYards = Number((totalGrossM * 1.09361).toFixed(2));
  const estimatedRolls = Math.ceil(totalGrossM / rollLengthM);

  return {
    inputs: {
      garment_type: garmentType,
      size_label: sizeLabel,
      fabric_width_cm: Number(widthCm.toFixed(1)),
      marker_length_m: perPieceNetM,
      shrinkage_pct: shrinkagePct,
      wastage_pct: wastagePct,
      order_quantity: orderQty,
      roll_length_m: rollLengthM
    },
    per_piece_net_m: perPieceNetM,
    per_piece_gross_m: perPieceGrossM,
    per_piece_yards: Number((perPieceGrossM * 1.09361).toFixed(3)),
    total_net_m: totalNetM,
    total_gross_m: totalGrossM,
    total_yards: totalYards,
    estimated_rolls: estimatedRolls,
    efficiency_note: `Includes ${shrinkagePct}% shrinkage + ${wastagePct}% end-bit/cutting allowance at ${widthCm.toFixed(1)} cm usable width.`
  };
}

async function buildCustomerLibrary(customerId, { query = '', statusFilter = 'all' } = {}) {
  const orders = await Order.find({
    $or: [{ account_customer_id: customerId }, { customer_id: customerId }],
    payment_status: 'paid',
    order_status: { $ne: 'cancelled' }
  })
    .select('+download_token +download_assets')
    .sort({ createdAt: -1 })
    .lean();

  const productIds = [...new Set(orders.flatMap(o => (o.items || []).map(it => String(it.product_id))).filter(Boolean))];
  const products = productIds.length
    ? await Product.find({ _id: { $in: productIds } }).lean()
    : [];
  const productMap = new Map(products.map(p => [String(p._id), publicGarmentMedia(p)]));

  const subs = await PatternUpdateSubscription.find({ customer_id: customerId, active: true }).lean();
  const subscribedSet = new Set(subs.map(s => String(s.product_id)));

  const now = new Date();
  const q = String(query || '').trim().toLowerCase();
  const entries = [];

  for (const order of orders) {
    const dlActive = Boolean(order.download_token && order.download_expires_at && new Date(order.download_expires_at) > now);
    const onlineActive = Boolean(order.online_access_expires_at && new Date(order.online_access_expires_at) > now);

    if (statusFilter === 'active' && !dlActive && !onlineActive) continue;
    if (statusFilter === 'expired' && (dlActive || onlineActive)) continue;

    for (const item of order.items || []) {
      const pid = String(item.product_id || '');
      const prod = productMap.get(pid);
      const name = item.product_name || prod?.name || 'Pattern Block';
      if (q && !name.toLowerCase().includes(q) && !String(prod?.category || '').toLowerCase().includes(q)) continue;

      const sizes = Array.isArray(item.selected_sizes) && item.selected_sizes.length
        ? item.selected_sizes.map(s => prod ? dualSizeService.displaySize(s, prod) : s)
        : [];
      const formats = Array.isArray(item.selected_formats) ? item.selected_formats.map(f => f.toUpperCase()) : [];

      entries.push({
        order_id: String(order._id),
        order_ref: '#' + String(order._id).slice(-6).toUpperCase(),
        purchased_at: order.createdAt,
        product_id: pid,
        product_slug: prod?.slug || '',
        product_name: name,
        image: (prod?.images && prod.images[0]) || prod?.sample_image_url || '/images/reference/blue-shirt-main.jpg',
        category: prod?.category || prod?.department || 'Pattern',
        sizes,
        formats,
        has_digital: item.printable_selected !== false || (Array.isArray(item.selected_files) && item.selected_files.length > 0),
        has_physical: Number(item.physical_quantity || 0) > 0,
        has_trial: Number(item.trial_quantity || 0) > 0,
        download_token: dlActive ? order.download_token : '',
        download_active: dlActive,
        online_active: onlineActive,
        download_expires_at: order.download_expires_at,
        online_access_expires_at: order.online_access_expires_at,
        assets_count: Array.isArray(order.download_assets) ? order.download_assets.length : 0,
        subscribed_updates: subscribedSet.has(pid)
      });
    }
  }

  return entries;
}

async function getCustomerMilestoneProgress(customerId) {
  const paidOrders = await Order.find({
    $or: [{ account_customer_id: customerId }, { customer_id: customerId }],
    payment_status: 'paid',
    order_status: { $ne: 'cancelled' }
  }).select('subtotal').lean();

  const cumulativeSpend = paidOrders.reduce((s, o) => s + Math.max(0, Number(o.subtotal || 0)), 0);
  const claims = await MilestoneClaim.find({ customer_id: customerId }).sort({ milestone_threshold: 1 }).lean();
  const claimedSet = new Set(claims.map(c => Number(c.milestone_threshold)));

  const tiers = MILESTONE_TIERS.map(t => ({
    ...t,
    unlocked: claimedSet.has(t.threshold),
    remaining: Math.max(0, t.threshold - cumulativeSpend),
    progress_percent: Math.min(100, Math.round((cumulativeSpend / t.threshold) * 100))
  }));

  const nextTier = tiers.find(t => !t.unlocked) || null;
  return { cumulativeSpend: Number(cumulativeSpend.toFixed(2)), tiers, claims, nextTier };
}

async function evaluateMilestonesForCustomer(customerId, sourceOrderId = null) {
  if (!customerId) return [];
  const { cumulativeSpend } = await getCustomerMilestoneProgress(customerId);
  const newlyUnlocked = [];

  for (const tier of MILESTONE_TIERS) {
    if (cumulativeSpend < tier.threshold) continue;
    try {
      const claim = await MilestoneClaim.create({
        customer_id: customerId,
        milestone_threshold: tier.threshold,
        milestone_title: tier.title,
        bonus_points: tier.bonus_points,
        source_order_id: sourceOrderId || null,
        cumulative_spend_at_unlock: cumulativeSpend
      });

      const expiryDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const wallet = await RewardWallet.findOneAndUpdate(
        { customer_id: customerId },
        {
          $inc: { points_balance: tier.bonus_points, lifetime_earned: tier.bonus_points },
          $set: { expires_at: expiryDate, last_earned_at: new Date() }
        },
        { upsert: true, new: true }
      );

      await RewardTransaction.create({
        customer_id: customerId,
        order_id: sourceOrderId || null,
        type: 'adjustment',
        points: tier.bonus_points,
        balance_after: wallet.points_balance,
        expires_at: expiryDate,
        note: `Purchase Milestone Unlocked: ${tier.title} (+${tier.bonus_points.toLocaleString('en-IN')} bonus pts).`
      });

      newlyUnlocked.push(claim.toObject());
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
  }
  return newlyUnlocked;
}

async function issueSampleCreditForOrder(order) {
  if (!order || order.payment_status !== 'paid' || order.order_status === 'cancelled') return null;
  const customerId = order.account_customer_id || order.customer_id;
  const trialTotal = Math.max(0, Number(order.trial_total || 0));
  if (!customerId || trialTotal <= 0) return null;

  const creditAmount = Math.min(Math.round(trialTotal), 1398);
  if (creditAmount <= 0) return null;

  const expiresAt = new Date(Date.now() + SAMPLE_CREDIT_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
  try {
    return await SampleCredit.create({
      customer_id: customerId,
      source_order_id: order._id,
      credit_amount: creditAmount,
      status: 'available',
      expires_at: expiresAt,
      note: `Trial sample purchase credit from order #${String(order._id).slice(-6).toUpperCase()} (valid ${SAMPLE_CREDIT_EXPIRY_DAYS} days on full pattern orders >= ₹1,000).`
    });
  } catch (err) {
    if (err.code === 11000) return SampleCredit.findOne({ source_order_id: order._id }).lean();
    throw err;
  }
}

async function reverseSampleCreditForOrder(order) {
  if (!order) return null;
  await SampleCredit.updateOne(
    { source_order_id: order._id, status: 'available' },
    { $set: { status: 'reversed' } }
  );
  if (order.sample_credit_id) {
    await SampleCredit.updateOne(
      { _id: order.sample_credit_id, status: 'redeemed', redeemed_order_id: order._id },
      { $set: { status: 'available', redeemed_order_id: null, redeemed_at: null } }
    );
  }
}

async function getAvailableSampleCredits(customerId, now = new Date()) {
  if (!customerId) return [];
  await SampleCredit.updateMany(
    { customer_id: customerId, status: 'available', expires_at: { $lte: now } },
    { $set: { status: 'expired' } }
  );
  return SampleCredit.find({
    customer_id: customerId,
    status: 'available',
    expires_at: { $gt: now }
  }).sort({ expires_at: 1 }).lean();
}

async function resolveSampleCreditForCheckout({ customerId, useCredit, nonTrialSubtotal, now = new Date() }) {
  if (!customerId || !useCredit || Number(nonTrialSubtotal || 0) < 1000) {
    return { credit: null, discountAmount: 0 };
  }
  const available = await getAvailableSampleCredits(customerId, now);
  const credit = available[0];
  if (!credit) return { credit: null, discountAmount: 0 };
  const discountAmount = Math.min(Number(credit.credit_amount || 0), Math.floor(Number(nonTrialSubtotal || 0) * 0.5));
  return { credit, discountAmount: Math.max(0, discountAmount) };
}

async function markSampleCreditRedeemed(order) {
  if (!order || !order.sample_credit_id) return null;
  return SampleCredit.findOneAndUpdate(
    { _id: order.sample_credit_id, customer_id: order.account_customer_id || order.customer_id, status: 'available' },
    { $set: { status: 'redeemed', redeemed_order_id: order._id, redeemed_at: new Date() } },
    { new: true }
  ).lean();
}

async function onPaidOrderConfirmed(order) {
  if (!order || order.payment_status !== 'paid' || order.order_status === 'cancelled') return null;
  const customerId = order.account_customer_id || order.customer_id;
  if (!customerId) return null;
  await markSampleCreditRedeemed(order);
  await issueSampleCreditForOrder(order);
  await evaluateMilestonesForCustomer(customerId, order._id);
  return true;
}

async function getRecommendations({ customerId = null, currentProduct = null, limit = 4 } = {}) {
  const excludeIds = [];
  if (currentProduct?._id) excludeIds.push(String(currentProduct._id));

  let preferredCats = [];
  let preferredDepts = [];
  if (currentProduct) {
    if (currentProduct.category) preferredCats.push(String(currentProduct.category).toLowerCase());
    if (currentProduct.department) preferredDepts.push(String(currentProduct.department).toLowerCase());
  }

  if (customerId) {
    const pastOrders = await Order.find({
      $or: [{ account_customer_id: customerId }, { customer_id: customerId }],
      payment_status: 'paid',
      order_status: { $ne: 'cancelled' }
    }).select('items.product_id').sort({ createdAt: -1 }).limit(10).lean();

    const boughtIds = pastOrders.flatMap(o => (o.items || []).map(i => String(i.product_id))).filter(Boolean);
    if (boughtIds.length) {
      const boughtProducts = await Product.find({ _id: { $in: boughtIds } }).select('category department').lean();
      boughtProducts.forEach(p => {
        if (p.category) preferredCats.push(String(p.category).toLowerCase());
        if (p.department) preferredDepts.push(String(p.department).toLowerCase());
      });
    }
  }

  const allPublished = await Product.find(publicFilter).sort({ featured: -1, createdAt: -1 }).limit(40).lean();
  const scored = allPublished
    .filter(p => !excludeIds.includes(String(p._id)))
    .map(p => {
      let score = p.featured ? 2 : 0;
      const cat = String(p.category || '').toLowerCase();
      const dept = String(p.department || '').toLowerCase();
      if (cat && preferredCats.includes(cat)) score += 5;
      if (dept && preferredDepts.includes(dept)) score += 3;
      const media = publicGarmentMedia(p);
      return {
        _id: p._id,
        name: p.name,
        slug: p.slug,
        department: p.department || 'Apparel',
        category: p.category || '',
        base_price: Number(p.base_price || 0),
        available_sizes: p.available_sizes || [],
        image: (media.images && media.images[0]) || media.sample_image_url || '/images/reference/blue-shirt-main.jpg',
        score
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored;
}

async function getCustomerAnalytics(customerId) {
  const [orders, wallet, txns, downloadsCount, subs, sampleCredits, milestoneData, projectsCount] = await Promise.all([
    Order.find({
      $or: [{ account_customer_id: customerId }, { customer_id: customerId }],
      payment_status: 'paid',
      order_status: { $ne: 'cancelled' }
    }).sort({ createdAt: -1 }).lean(),
    RewardWallet.findOne({ customer_id: customerId }).lean(),
    RewardTransaction.find({ customer_id: customerId }).lean(),
    DownloadAccessLog.countDocuments({ customer_id: customerId }),
    CustomerSubscription.find({ customer_id: customerId }).sort({ createdAt: -1 }).lean(),
    SampleCredit.find({ customer_id: customerId }).lean(),
    getCustomerMilestoneProgress(customerId),
    FactoryProject.countDocuments({ customer_id: customerId })
  ]);

  const totalOrders = orders.length;
  const totalSpendExclGst = orders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
  const totalGstPaid = orders.reduce((s, o) => s + Number(o.tax_amount || 0), 0);
  const totalGrandSpend = orders.reduce((s, o) => s + Number(o.grand_total || o.total_amount || 0), 0);
  const avgOrderValue = totalOrders > 0 ? totalGrandSpend / totalOrders : 0;

  const totalSavings = orders.reduce((s, o) =>
    s + Number(o.reward_discount_amount || 0) + Number(o.subscription_discount_amount || 0) + Number(o.bundle_discount_amount || 0) + Number(o.sample_credit_amount || 0), 0);

  const sizeCounts = {};
  const optionBreakdown = { softCopyItems: 0, physicalItems: 0, trialItems: 0 };
  for (const ord of orders) {
    for (const it of ord.items || []) {
      for (const sz of it.selected_sizes || []) {
        sizeCounts[sz] = (sizeCounts[sz] || 0) + 1;
      }
      if (it.printable_selected !== false) optionBreakdown.softCopyItems += 1;
      if (Number(it.physical_quantity || 0) > 0) optionBreakdown.physicalItems += Number(it.physical_quantity);
      if (Number(it.trial_quantity || 0) > 0) optionBreakdown.trialItems += Number(it.trial_quantity);
    }
  }

  const topSizes = Object.entries(sizeCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([size, count]) => ({ size, count }));

  return {
    totalOrders,
    totalSpendExclGst: Number(totalSpendExclGst.toFixed(2)),
    totalGstPaid: Number(totalGstPaid.toFixed(2)),
    totalGrandSpend: Number(totalGrandSpend.toFixed(2)),
    avgOrderValue: Number(avgOrderValue.toFixed(2)),
    totalSavings: Number(totalSavings.toFixed(2)),
    pointsBalance: Number(wallet?.points_balance || 0),
    lifetimeEarnedPoints: Number(wallet?.lifetime_earned || 0),
    downloadsCount,
    activeSubscription: subs.find(s => s.status === 'active' && new Date(s.expires_at) > new Date()) || null,
    availableSampleCredit: sampleCredits.filter(c => c.status === 'available' && new Date(c.expires_at) > new Date()).reduce((s, c) => s + Number(c.credit_amount || 0), 0),
    milestoneData,
    projectsCount,
    topSizes,
    optionBreakdown,
    recentTxCount: txns.length
  };
}

async function getAdminStoreAnalytics() {
  const [paidOrders, bulkQuotesCount, patternRequestsCount, updateSubsCount, activeSubsCount, factoryProjectsCount, sampleCreditsIssued, milestoneClaimsCount] = await Promise.all([
    Order.find({ payment_status: 'paid', order_status: { $ne: 'cancelled' } }).lean(),
    BulkQuote.countDocuments({}),
    PatternRequest.countDocuments({}),
    PatternUpdateSubscription.countDocuments({ active: true }),
    CustomerSubscription.countDocuments({ status: 'active', expires_at: { $gt: new Date() } }),
    FactoryProject.countDocuments({}),
    SampleCredit.countDocuments({}),
    MilestoneClaim.countDocuments({})
  ]);

  const grossRevenue = paidOrders.reduce((s, o) => s + Number(o.grand_total || o.total_amount || 0), 0);
  const netProductRevenue = paidOrders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
  const distinctBuyers = new Set(paidOrders.map(o => String(o.account_customer_id || o.customer_id)).filter(Boolean)).size;

  const productStats = new Map();
  for (const ord of paidOrders) {
    for (const it of ord.items || []) {
      const key = String(it.product_name || 'Unknown Pattern');
      const cur = productStats.get(key) || { name: key, orders: 0, revenue: 0 };
      cur.orders += 1;
      cur.revenue += Number(it.total_price || it.price || 0);
      productStats.set(key, cur);
    }
  }

  return {
    paidOrdersCount: paidOrders.length,
    distinctBuyers,
    grossRevenue: Number(grossRevenue.toFixed(2)),
    netProductRevenue: Number(netProductRevenue.toFixed(2)),
    bulkQuotesCount,
    patternRequestsCount,
    updateSubsCount,
    activeSubsCount,
    factoryProjectsCount,
    sampleCreditsIssued,
    milestoneClaimsCount,
    topProducts: [...productStats.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10)
  };
}

async function notifyPatternUpdateSubscribers(productId, updateNote = '') {
  const product = await Product.findById(productId).lean();
  if (!product) throw new Error('Product not found.');
  const subs = await PatternUpdateSubscription.find({ product_id: productId, active: true }).lean();
  let notified = 0;
  const stamp = Date.now();
  for (const sub of subs) {
    await NotificationLog.create({
      dedupe_key: `pattern_update:${product._id}:${sub.email}:${stamp}`,
      channel: 'email',
      event: 'pattern_update',
      category: 'catalog',
      reference_type: 'product',
      reference_id: product._id,
      customer: sub.email,
      destination: sub.email,
      status: 'queued',
      subject: `Pattern Update: ${product.name}`,
      message: updateNote || `Updated pattern files / previews are now published for ${product.name}.`
    }).catch(() => {});
    await PatternUpdateSubscription.updateOne(
      { _id: sub._id },
      { $set: { last_notified_at: new Date(), last_update_note: String(updateNote || 'Pattern files updated').slice(0, 500) } }
    );
    notified += 1;
  }
  return { productName: product.name, subscriberCount: subs.length, notified };
}

module.exports = {
  GARMENT_BASE_METERS_AT_148CM,
  MILESTONE_TIERS,
  calculateFabricConsumption,
  buildCustomerLibrary,
  getCustomerMilestoneProgress,
  evaluateMilestonesForCustomer,
  issueSampleCreditForOrder,
  reverseSampleCreditForOrder,
  getAvailableSampleCredits,
  resolveSampleCreditForCheckout,
  markSampleCreditRedeemed,
  onPaidOrderConfirmed,
  getRecommendations,
  getCustomerAnalytics,
  getAdminStoreAnalytics,
  notifyPatternUpdateSubscribers,
  formatINRText
};
