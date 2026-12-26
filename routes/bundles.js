'use strict';

const express = require('express');
const router = express.Router();
const Product = require('../models/mongo/Product');
const ProductFile = require('../models/mongo/ProductFile');
const profitService = require('../services/profitProtectionService');
const patternOptions = require('../services/patternOptions');
const orderPricing = require('../services/orderPricing');
const delivery = require('../services/digitalDeliveryService');
const dualSizes = require('../services/dualSizeService');

function ensureCart(req) {
  if (!Array.isArray(req.session.cart)) req.session.cart = [];
  return req.session.cart;
}

router.get('/bundles', async (req, res, next) => {
  try {
    const [settings, products, allFiles] = await Promise.all([
      profitService.getSettings(),
      Product.find(patternOptions.publicFilter).sort({ createdAt: -1 }).lean(),
      ProductFile.find({ active: true }).lean()
    ]);

    const filesByProd = new Map();
    for (const f of allFiles) {
      const key = String(f.product_id);
      if (!filesByProd.has(key)) filesByProd.set(key, []);
      filesByProd.get(key).push(f);
    }

    const enriched = products.map(p => {
      const pFiles = filesByProd.get(String(p._id)) || [];
      const measFile = pFiles.find(f => /^measurement(?:_|$)/.test(f.upload_slot || '') && Number(f.file_price) > 0) || null;
      const techFile = pFiles.find(f => /^techpack(?:_|$)/.test(f.upload_slot || '') && Number(f.file_price) > 0) || null;
      const sizes = dualSizes.canonicalizeSizes(p.available_sizes || [], p);
      const minS = Number(settings.complete_bundle_min_savings ?? 200);
      const maxS = Number(settings.complete_bundle_max_savings ?? 300);
      const rawSav = p.complete_bundle_savings != null ? Number(p.complete_bundle_savings) : Number(settings.complete_bundle_default_savings ?? 250);
      const completeSavings = Math.min(maxS, Math.max(minS, rawSav));
      const completeEligible = Boolean(
        p.pattern_options?.printable !== false &&
        p.pattern_options?.physical !== false &&
        Number(p.base_price) > 0 &&
        Number(p.physical_price) > 0 &&
        measFile && techFile && sizes.length > 0
      );
      const completeBase = Number(p.base_price || 0) + Number(p.physical_price || 0) + Number(measFile?.file_price || 0) + Number(techFile?.file_price || 0);
      return {
        ...p,
        sizes,
        sizeDisplayMap: Object.fromEntries(sizes.map(s => [s, dualSizes.displaySize(s, p)])),
        measFile,
        techFile,
        completeEligible,
        completeSavings,
        completeOriginalTotal: completeBase,
        completeBundleTotal: Math.max(0, completeBase - completeSavings)
      };
    });

    res.render('bundles', {
      title: 'Pattern Bundles & Build Your Own Bundle',
      settings,
      products: enriched
    });
  } catch (err) {
    next(err);
  }
});

router.post('/bundles/add-complete', async (req, res) => {
  try {
    const productId = String(req.body.product_id || '').trim();
    const size = String(req.body.size || '').trim();
    if (!/^[a-f\d]{24}$/i.test(productId) || !size) {
      return res.status(400).json({ error: 'Select a valid pattern and size.' });
    }
    const product = await Product.findOne({ _id: productId, ...patternOptions.publicFilter }).select('+digital_file +digital_file_map').lean();
    if (!product) return res.status(404).json({ error: 'Pattern not found.' });

    const files = await ProductFile.find({ product_id: product._id, active: true }).select('+digital_file').lean();
    const measFile = files.find(f => /^measurement(?:_|$)/.test(f.upload_slot || '') && Number(f.file_price) > 0);
    const techFile = files.find(f => /^techpack(?:_|$)/.test(f.upload_slot || '') && Number(f.file_price) > 0);
    if (!measFile || !techFile) {
      return res.status(400).json({ error: 'Complete Bundle requires configured Measurement Chart and Tech Pack documents.' });
    }

    const canonSize = dualSizes.canonicalSize(size, product);
    const selectedFormats = await delivery.availableBundleFormats(product, [canonSize]);
    if (!selectedFormats.length) {
      return res.status(400).json({ error: `Digital CAD files are not yet configured for size ${canonSize}.` });
    }

    const selectedFiles = [measFile, techFile];
    const itemInput = {
      product_id: String(product._id),
      selected_sizes: [canonSize],
      physical_sizes: [canonSize],
      selected_formats: selectedFormats,
      printable_selected: true,
      quantity: 1,
      physical_quantity: 1,
      trial_quantity: 0,
      selected_files: selectedFiles.map(f => String(f._id)),
      bundle_type: 'complete_bundle'
    };
    const optErr = patternOptions.validate(product, selectedFiles, itemInput);
    if (optErr) return res.status(400).json({ error: optErr });
    const priced = orderPricing.itemPrice(product, selectedFiles, [], itemInput);

    const cart = ensureCart(req);
    cart.push({
      id: Date.now().toString() + Math.random().toString(36).slice(2, 8),
      product_id: String(product._id),
      name: product.name,
      slug: product.slug,
      product_type: product.product_type,
      category: product.category,
      size_configs: product.size_configs,
      size_labels: dualSizes.snapshotSizeLabels(product, [canonSize]),
      selected_formats: selectedFormats,
      selected_sizes: [canonSize],
      physical_sizes: [canonSize],
      printable_selected: true,
      additional_size_price: Number(product.additional_size_price || 0),
      unit_price: Number(product.base_price || 0),
      physical_price: Number(product.physical_price || 0),
      trial_price: Number(product.trial_price || 0),
      selected_files: selectedFiles.map(f => ({
        id: String(f._id),
        file_name: f.file_name,
        file_type: f.file_type,
        file_price: Number(f.file_price || 0),
        large_size_file_price: f.large_size_file_price != null ? Number(f.large_size_file_price) : null,
        price_per_selected_size: f.price_per_selected_size === true
      })),
      selected_addons: [],
      quantity: 1,
      physical_quantity: 1,
      trial_quantity: 0,
      bundle_type: 'complete_bundle',
      itemUnitTotal: priced.unit,
      total: priced.total
    });

    req.session.cart = cart;
    await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
    return res.json({ ok: true, cartCount: cart.length });
  } catch (err) {
    return res.status(500).json({ error: 'Could not add Complete Bundle to cart.' });
  }
});

router.post('/bundles/add-custom', async (req, res) => {
  try {
    const entries = Array.isArray(req.body.items) ? req.body.items : [];
    const settings = await profitService.getSettings();
    const minItems = Number(settings.build_bundle_min_items ?? 2);
    const distinctIds = [...new Set(entries.map(e => String(e?.product_id || '')))];
    if (distinctIds.length < minItems) {
      return res.status(400).json({ error: `Select at least ${minItems} different pattern products for Build Your Own Bundle.` });
    }

    const added = [];
    for (const entry of entries) {
      const pid = String(entry?.product_id || '');
      const size = String(entry?.size || '');
      if (!/^[a-f\d]{24}$/i.test(pid) || !size) {
        return res.status(400).json({ error: 'Each bundle item requires a valid product and size.' });
      }
      const product = await Product.findOne({ _id: pid, ...patternOptions.publicFilter }).select('+digital_file +digital_file_map').lean();
      if (!product) return res.status(404).json({ error: 'One or more selected patterns are unavailable.' });
      const canonSize = dualSizes.canonicalSize(size, product);
      const selectedFormats = await delivery.availableBundleFormats(product, [canonSize]);
      if (!selectedFormats.length) {
        return res.status(400).json({ error: `${product.name} does not have configured digital files for size ${canonSize}.` });
      }
      const itemInput = {
        product_id: String(product._id),
        selected_sizes: [canonSize],
        selected_formats: selectedFormats,
        printable_selected: true,
        quantity: 1,
        physical_quantity: 0,
        trial_quantity: 0
      };
      const optErr = patternOptions.validate(product, [], itemInput);
      if (optErr) return res.status(400).json({ error: optErr });
      const priced = orderPricing.itemPrice(product, [], [], itemInput);
      added.push({
        id: Date.now().toString() + Math.random().toString(36).slice(2, 8),
        product_id: String(product._id),
        name: product.name,
        slug: product.slug,
        product_type: product.product_type,
        category: product.category,
        size_configs: product.size_configs,
        size_labels: dualSizes.snapshotSizeLabels(product, [canonSize]),
        selected_formats: selectedFormats,
        selected_sizes: [canonSize],
        physical_sizes: [],
        printable_selected: true,
        additional_size_price: Number(product.additional_size_price || 0),
        unit_price: Number(product.base_price || 0),
        physical_price: Number(product.physical_price || 0),
        trial_price: Number(product.trial_price || 0),
        selected_files: [],
        selected_addons: [],
        quantity: 1,
        physical_quantity: 0,
        trial_quantity: 0,
        bundle_type: 'custom_bundle',
        is_custom_bundle: true,
        digital_subtotal: priced.digital,
        itemUnitTotal: priced.unit,
        total: priced.total
      });
    }

    const cart = ensureCart(req);
    cart.push(...added);
    req.session.cart = cart;
    await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
    return res.json({ ok: true, cartCount: cart.length });
  } catch (err) {
    return res.status(500).json({ error: 'Could not add custom bundle to cart.' });
  }
});

module.exports = router;
