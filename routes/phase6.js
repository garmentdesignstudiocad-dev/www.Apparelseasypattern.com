'use strict';

const express = require('express');
const crypto = require('node:crypto');
const router = express.Router();
const Customer = require('../models/mongo/Customer');
const Product = require('../models/mongo/Product');
const FactoryProject = require('../models/mongo/FactoryProject');
const BulkQuote = require('../models/mongo/BulkQuote');
const PatternRequest = require('../models/mongo/PatternRequest');
const PatternUpdateSubscription = require('../models/mongo/PatternUpdateSubscription');
const phase6Service = require('../services/phase6Service');
const orderPricing = require('../services/orderPricing');
const { publicGarmentMedia } = require('../services/productMediaIntegration');
const dualSizeService = require('../services/dualSizeService');
const tokens = require('../services/sessionFormTokens');
const { publicFilter } = require('../services/patternOptions');
const { formatCurrency } = require('../services/currency');

function requireCustomer(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!req.session?.customerId) return res.redirect(303, '/login');
  return next();
}

function getCsrf(req) {
  if (req.session) req.session.phase6Session = true;
  return tokens.issue(req, 'phase6');
}

function checkCsrf(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!tokens.valid(req, 'phase6', req.body?._csrf)) {
    return res.status(403).send('Session expired. Reload the page and try again.');
  }
  return next();
}

// 1. My Pattern Library
router.get('/account/library', requireCustomer, async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.session.customerId).lean();
    if (!customer) return res.redirect(303, '/login');
    const q = String(req.query.q || '').trim();
    const statusFilter = String(req.query.status || 'all').trim();
    const items = await phase6Service.buildCustomerLibrary(customer._id, { query: q, statusFilter });
    return res.render('pattern_library', {
      title: 'My Pattern Library',
      customer,
      items,
      q,
      statusFilter,
      csrf: getCsrf(req),
      formatCurrency
    });
  } catch (err) {
    return next(err);
  }
});

// 2. Fabric Consumption Calculator
router.get('/fabric-calculator', async (req, res, next) => {
  try {
    const products = await Product.find(publicFilter).sort({ name: 1 }).limit(30).lean();
    const selectedSlug = String(req.query.product || '').trim();
    const selectedProduct = selectedSlug ? products.find(p => p.slug === selectedSlug) || null : null;
    const defaultResult = phase6Service.calculateFabricConsumption({
      garment_type: 'shirt',
      fabric_width_cm: 148,
      shrinkage_pct: 3,
      wastage_pct: 5,
      order_quantity: 50,
      size_label: 'M'
    });
    return res.render('fabric_calculator', {
      title: 'Fabric Consumption Calculator',
      products,
      selectedProduct,
      result: defaultResult,
      error: ''
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/api/fabric-calculator', (req, res) => {
  try {
    const result = phase6Service.calculateFabricConsumption(req.body || {});
    return res.json({ success: true, result });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// 3. Factory Project Workspace
router.get('/account/factory-workspace', requireCustomer, async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.session.customerId).lean();
    if (!customer) return res.redirect(303, '/login');
    const [projects, products] = await Promise.all([
      FactoryProject.find({ customer_id: customer._id }).sort({ updatedAt: -1 }).lean(),
      Product.find(publicFilter).sort({ name: 1 }).limit(40).lean()
    ]);
    return res.render('factory_workspace', {
      title: 'Factory Project Workspace',
      customer,
      projects,
      products,
      csrf: getCsrf(req),
      message: req.query.message || '',
      error: req.query.error || ''
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/account/factory-workspace', requireCustomer, checkCsrf, async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.session.customerId).lean();
    if (!customer) return res.redirect(303, '/login');

    const projectName = String(req.body.project_name || '').trim().slice(0, 160);
    if (projectName.length < 2) {
      return res.redirect('/account/factory-workspace?error=' + encodeURIComponent('Project name is required (at least 2 characters).'));
    }

    const widthCm = Number(req.body.fabric_width_cm || 148);
    if (!Number.isFinite(widthCm) || widthCm < 50 || widthCm > 300) {
      return res.redirect('/account/factory-workspace?error=' + encodeURIComponent('Fabric width must be between 50 and 300 cm.'));
    }

    let prodDoc = null;
    if (req.body.product_id) {
      prodDoc = await Product.findById(req.body.product_id).lean().catch(() => null);
    }

    const sizeEntries = [];
    const rawSizes = [].concat(req.body.batch_sizes || []);
    const rawQtys = [].concat(req.body.batch_qtys || []);
    for (let i = 0; i < rawSizes.length; i++) {
      const sz = String(rawSizes[i] || '').trim().toUpperCase().slice(0, 20);
      const q = Math.round(Number(rawQtys[i] || 0));
      if (sz && Number.isFinite(q) && q > 0 && q <= 100000) {
        sizeEntries.push({ size: sz, qty: q });
      }
    }
    const totalPieces = sizeEntries.reduce((s, r) => s + r.qty, 0);

    await FactoryProject.create({
      customer_id: customer._id,
      project_name: projectName,
      style_code: String(req.body.style_code || '').trim().slice(0, 60),
      product_id: prodDoc?._id || null,
      product_name: prodDoc?.name || String(req.body.product_name || '').trim().slice(0, 160),
      fabric_type: String(req.body.fabric_type || '').trim().slice(0, 120),
      fabric_width_cm: widthCm,
      status: ['planning', 'sampling', 'cutting', 'sewing', 'qc', 'completed'].includes(req.body.status) ? req.body.status : 'planning',
      size_quantities: sizeEntries,
      total_pieces: totalPieces,
      notes: String(req.body.notes || '').trim().slice(0, 2000)
    });

    return res.redirect('/account/factory-workspace?message=' + encodeURIComponent('Factory project saved.'));
  } catch (err) {
    return next(err);
  }
});

router.post('/account/factory-workspace/:id/status', requireCustomer, checkCsrf, async (req, res, next) => {
  try {
    const status = String(req.body.status || '').trim();
    if (!['planning', 'sampling', 'cutting', 'sewing', 'qc', 'completed'].includes(status)) {
      return res.redirect('/account/factory-workspace?error=' + encodeURIComponent('Invalid project status.'));
    }
    await FactoryProject.updateOne(
      { _id: req.params.id, customer_id: req.session.customerId },
      { $set: { status } }
    );
    return res.redirect('/account/factory-workspace?message=' + encodeURIComponent('Project stage updated.'));
  } catch (err) {
    return next(err);
  }
});

router.post('/account/factory-workspace/:id/delete', requireCustomer, checkCsrf, async (req, res, next) => {
  try {
    await FactoryProject.deleteOne({ _id: req.params.id, customer_id: req.session.customerId });
    return res.redirect('/account/factory-workspace?message=' + encodeURIComponent('Factory project removed.'));
  } catch (err) {
    return next(err);
  }
});

// 4. Bulk Purchase Quotation
router.get('/bulk-quote', async (req, res, next) => {
  try {
    const [products, customer, myQuotes] = await Promise.all([
      Product.find(publicFilter).sort({ name: 1 }).limit(50).lean(),
      req.session?.customerId ? Customer.findById(req.session.customerId).lean() : Promise.resolve(null),
      req.session?.customerId ? BulkQuote.find({ customer_id: req.session.customerId }).sort({ createdAt: -1 }).limit(20).lean() : Promise.resolve([])
    ]);
    const preselectedSlug = String(req.query.product || '').trim();
    return res.render('bulk_quote', {
      title: 'Bulk Purchase Quotation',
      products,
      customer,
      myQuotes,
      preselectedSlug,
      csrf: getCsrf(req),
      formatCurrency,
      message: req.query.message || '',
      error: req.query.error || ''
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/bulk-quote', checkCsrf, async (req, res, next) => {
  try {
    const contactName = String(req.body.contact_name || '').trim().slice(0, 120);
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 200);
    const phone = String(req.body.phone || '').trim().slice(0, 30);
    if (!contactName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length < 8) {
      return res.redirect('/bulk-quote?error=' + encodeURIComponent('Enter valid contact name, email, and phone number.'));
    }

    const productId = String(req.body.product_id || '').trim();
    const product = await Product.findOne({ _id: productId, ...publicFilter }).lean();
    if (!product) {
      return res.redirect('/bulk-quote?error=' + encodeURIComponent('Select a valid published garment pattern.'));
    }

    const sets = Math.round(Number(req.body.sets || 1));
    if (!Number.isFinite(sets) || sets < 1 || sets > 10000) {
      return res.redirect('/bulk-quote?error=' + encodeURIComponent('Quantity sets must be between 1 and 10,000.'));
    }

    const sizes = [].concat(req.body.sizes || product.available_sizes?.slice(0, 1) || ['M'])
      .map(s => String(s || '').trim())
      .filter(s => (product.available_sizes || []).includes(s));
    const effectiveSizes = sizes.length ? sizes : (product.available_sizes?.slice(0, 1) || ['M']);

    const incSoft = req.body.include_soft_copy !== 'off';
    const incHard = req.body.include_hard_copy === 'on' || req.body.include_hard_copy === 'true';
    const incTech = req.body.include_tech_pack === 'on' || req.body.include_tech_pack === 'true';

    let unitEstimate = orderPricing.itemPrice(product, [], [], {
      selected_sizes: effectiveSizes,
      quantity: incSoft ? 1 : 0,
      printable_selected: incSoft,
      physical_sizes: incHard ? effectiveSizes : [],
      physical_quantity: incHard ? effectiveSizes.length : 0,
      trial_quantity: 0
    }).total;
    if (incTech && Number(product.tech_pack_price || 0) > 0) {
      unitEstimate += Number(product.tech_pack_price || 0);
    }
    if (unitEstimate <= 0) unitEstimate = Math.max(399, Number(product.base_price || 399));

    const estimatedSubtotal = Number((unitEstimate * sets).toFixed(2));
    const volPct = sets >= 50 ? 10 : (sets >= 20 ? 5 : (sets >= 10 ? 3 : 0));
    const volAmt = Number(((estimatedSubtotal * volPct) / 100).toFixed(2));
    const netTotal = Math.max(0, Number((estimatedSubtotal - volAmt).toFixed(2)));
    const gstRate = await orderPricing.taxRate();
    const gstAmount = Number(((netTotal * gstRate) / 100).toFixed(2));
    const grandTotal = Number((netTotal + gstAmount).toFixed(2));

    const quote = await BulkQuote.create({
      quote_ref: 'BQ-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      customer_id: req.session?.customerId || null,
      company_name: String(req.body.company_name || '').trim().slice(0, 160),
      contact_name: contactName,
      email,
      phone,
      gstin: String(req.body.gstin || '').trim().toUpperCase().slice(0, 20),
      items: [{
        product_id: product._id,
        product_name: product.name,
        product_slug: product.slug,
        sizes: effectiveSizes,
        sets,
        include_soft_copy: incSoft,
        include_hard_copy: incHard,
        include_tech_pack: incTech,
        unit_estimate: unitEstimate,
        line_subtotal: estimatedSubtotal
      }],
      total_sets: sets,
      estimated_subtotal: estimatedSubtotal,
      volume_discount_percent: volPct,
      volume_discount_amount: volAmt,
      estimated_net_total: netTotal,
      estimated_gst: gstAmount,
      estimated_grand_total: grandTotal,
      notes: String(req.body.notes || '').trim().slice(0, 2000)
    });

    return res.redirect('/bulk-quote?message=' + encodeURIComponent(`Bulk quotation ${quote.quote_ref} submitted cleanly (${volPct}% volume discount applied).`));
  } catch (err) {
    return next(err);
  }
});

// 5. Request a Pattern
router.get('/request-pattern', async (req, res, next) => {
  try {
    const [customer, myRequests] = await Promise.all([
      req.session?.customerId ? Customer.findById(req.session.customerId).lean() : Promise.resolve(null),
      req.session?.customerId ? PatternRequest.find({ customer_id: req.session.customerId }).sort({ createdAt: -1 }).limit(20).lean() : Promise.resolve([])
    ]);
    return res.render('request_pattern', {
      title: 'Request a Pattern',
      customer,
      myRequests,
      csrf: getCsrf(req),
      message: req.query.message || '',
      error: req.query.error || ''
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/request-pattern', checkCsrf, async (req, res, next) => {
  try {
    const requesterName = String(req.body.requester_name || '').trim().slice(0, 120);
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 200);
    const phone = String(req.body.phone || '').trim().slice(0, 30);
    const category = String(req.body.garment_category || '').trim().slice(0, 80);
    const targetSizes = String(req.body.target_sizes || '').trim().slice(0, 200);
    const referenceNotes = String(req.body.reference_notes || '').trim().slice(0, 3000);

    if (!requesterName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length < 8 || !category || !targetSizes || !referenceNotes) {
      return res.redirect('/request-pattern?error=' + encodeURIComponent('Fill in all required pattern specification fields.'));
    }

    const row = await PatternRequest.create({
      request_ref: 'PR-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      customer_id: req.session?.customerId || null,
      requester_name: requesterName,
      email,
      phone,
      garment_category: category,
      fit_style: String(req.body.fit_style || '').trim().slice(0, 80),
      target_sizes: targetSizes,
      fabric_type: String(req.body.fabric_type || '').trim().slice(0, 120),
      reference_notes: referenceNotes
    });

    return res.redirect('/request-pattern?message=' + encodeURIComponent(`Pattern request ${row.request_ref} submitted to the AEP CAD studio.`));
  } catch (err) {
    return next(err);
  }
});

// 6. Product Comparison
router.get('/compare', async (req, res, next) => {
  try {
    const allPublished = await Product.find(publicFilter).sort({ featured: -1, createdAt: -1 }).limit(30).lean();
    const rawIds = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 4);
    let selected = [];
    if (rawIds.length) {
      selected = allPublished.filter(p => rawIds.includes(String(p._id)) || rawIds.includes(String(p.slug)));
    }
    if (selected.length < 2 && allPublished.length >= 2) {
      const existingIds = new Set(selected.map(p => String(p._id)));
      for (const p of allPublished) {
        if (!existingIds.has(String(p._id))) {
          selected.push(p);
          existingIds.add(String(p._id));
        }
        if (selected.length >= 3) break;
      }
    } else if (!selected.length && allPublished.length) {
      selected = allPublished.slice(0, 3);
    }

    const compared = selected.map(p => {
      const media = publicGarmentMedia(p);
      return {
        ...p,
        image: (media.images && media.images[0]) || media.sample_image_url || '/images/reference/blue-shirt-main.jpg',
        dualSizesList: (p.available_sizes || []).map(sz => dualSizeService.displaySize(sz, p))
      };
    });

    return res.render('product_compare', {
      title: 'Compare Garment Patterns',
      allPublished,
      compared,
      selectedIds: compared.map(p => String(p._id)),
      formatCurrency
    });
  } catch (err) {
    return next(err);
  }
});

// 7. Per-Product Pattern Update Subscriptions
router.post('/pattern-updates/subscribe', async (req, res, next) => {
  try {
    const productId = String(req.body.product_id || '').trim();
    const product = await Product.findOne({ _id: productId, ...publicFilter }).lean();
    if (!product) {
      return res.status(404).send('Product not found.');
    }
    let email = String(req.body.email || '').trim().toLowerCase().slice(0, 200);
    if (!email && req.session?.customerId) {
      const cust = await Customer.findById(req.session.customerId).lean();
      email = String(cust?.email || '').trim().toLowerCase();
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.redirect('/product/' + product.slug + '?error=' + encodeURIComponent('Enter a valid email address for pattern updates.'));
    }

    await PatternUpdateSubscription.findOneAndUpdate(
      { product_id: product._id, email },
      {
        $set: {
          product_slug: product.slug,
          product_name: product.name,
          customer_id: req.session?.customerId || null,
          active: true
        }
      },
      { upsert: true, new: true }
    );

    return res.redirect('/product/' + product.slug);
  } catch (err) {
    return next(err);
  }
});

// 8. Customer Analytics
router.get('/account/analytics', requireCustomer, async (req, res, next) => {
  try {
    const customer = await Customer.findById(req.session.customerId).lean();
    if (!customer) return res.redirect(303, '/login');
    const [analytics, recommendations] = await Promise.all([
      phase6Service.getCustomerAnalytics(customer._id),
      phase6Service.getRecommendations({ customerId: customer._id, limit: 4 })
    ]);
    return res.render('customer_analytics', {
      title: 'Customer Purchase Analytics',
      customer,
      analytics,
      recommendations,
      formatCurrency
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
