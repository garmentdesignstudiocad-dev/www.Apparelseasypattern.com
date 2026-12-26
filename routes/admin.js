const path = require('path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { collectMediaUpdate } = require('../services/productMediaIntegration');
const { logError } = require('../services/safeLog');
const express = require('express');
const multer = require('multer');
const notificationService = require('../services/notificationService');
const router = express.Router();
router.use((req,res,next) => { res.locals.optionIllustrations = require('../services/optionIllustrations'); next(); });
router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
for(const param of ['id','productId','fileId','addonId']) router.param(param,(req,res,next,value)=>/^[a-f\d]{24}$/i.test(value)?next():res.status(404).render('error',{title:'Not Found',message:'The requested record was not found.'}));
const adminAuth = require('../middleware/adminAuth');
const { db } = require('../config/db');
const Product = require('../models/mongo/Product');
const ProductFile = require('../models/mongo/ProductFile');
const Addon = require('../models/mongo/Addon');
const Order = require('../models/mongo/Order');
const Customer = require('../models/mongo/Customer');
const Payment = require('../models/mongo/Payment');


const adminUsername = process.env.ADMIN_USERNAME?.trim();
const adminPassword = process.env.ADMIN_PASSWORD?.trim();


// AEP_MULTIPART_FINAL
const {
  uploadProductMedia,
  validateProductMedia,
  deleteUploadedFiles,
  publishProductMedia
} = require('../middleware/productMediaUpload');

router.use((req, res, next) => {
  if (req.method === 'GET' && /^\/products\/(?:new|[a-f\d]{24}\/edit)$/i.test(req.path) && req.session?.isAdmin) {
    req.session.productMediaCsrf ||= require('node:crypto').randomBytes(32).toString('hex');
  }
  res.locals.productMediaCsrf = req.session?.productMediaCsrf || '';
  next();
});

router.use((req, res, next) => {
  if (req.method !== 'POST' || req.path === '/login') {
    return next();
  }

  adminAuth(req, res, () => {
    const productEdit =
      (/^\/products\/[a-f\d]{24}\/edit$/i.test(req.path) || req.path === '/products');

    if (productEdit && !req.is('multipart/form-data') &&
        (!req.session.productMediaCsrf || req.body?._csrf !== req.session.productMediaCsrf)) {
      return res.status(403).send('Reload the product editor and try again.');
    }

    if (!productEdit || !req.is('multipart/form-data')) {
      return require('../middleware/adminInputValidation')(
        req, res, next
      );
    }

    res.once('finish', () => {
      if (!req.aepMediaCommitted) {
        deleteUploadedFiles(req).catch(() => {});
      }
    });

    uploadProductMedia(req, res, error => {
      if (error) {
        if (error.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).send('Uploaded media exceeds the server file size limit (100 MB per photo, 500 MB per video, 10 MB per PDF). Existing photos were preserved.');
        }
        return res.status(400).send('Upload failed. Use JPG, PNG or WebP photos, MP4/WebM video, or a PDF size chart. Reload the editor to try again.');
      }

      if (!req.session.productMediaCsrf || typeof req.body._csrf !== 'string' ||
          req.body._csrf !== req.session.productMediaCsrf) {
        return deleteUploadedFiles(req).then(() => res.status(403).send('Reload the product editor and try again.'), next);
      }

      validateProductMedia(req, res, error => {
        if (error) return res.status(400).send('Invalid media content or size. Existing photos were preserved. Reload the editor to try again.');

        require('../middleware/adminInputValidation')(
          req, res, next
        );
      });
    });
  });
});


function buildSlug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function parseStringArray(value) {
  if (Array.isArray(value)) {
    return value.map(item => String(item || '').trim()).filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(/\r?\n|,/)
      .map(item => String(item || '').trim())
      .filter(Boolean);
  }

  return [];
}

function parseProductPayload(body) {
  const name = String(body?.name || '').trim();
  const department = String(body?.department || '').trim();
  const kids_subcategory = String(body?.kids_subcategory || '').trim();
  const product_type = String(body?.product_type || '').trim();
  const style = String(body?.style || '').trim();
  const fit = String(body?.fit || '').trim();
  let category = String(body?.category || '').trim();
  if (!category) {
    if (department && product_type) {
      category = department + "'s Pattern";
    } else if (department) {
      category = department + "'s Collection";
    } else if (product_type) {
      category = product_type.toLowerCase();
    }
  }

  return {
    name,
    category,
    department,
    kids_subcategory,
    product_type,
    style,
    fit,
    name,
    ...require('../services/productMetadata').parse(body),
    ...require('../services/patternOptions').parse(body),
    slug: String(body?.slug || '').trim() || buildSlug(name),
    description: String(body?.description || '').trim(),
    base_price: Number(body?.base_price || 0),
    digital_tier_enabled: body?.digital_tier_enabled === 'on' || body?.digital_tier_enabled === true || body?.digital_tier_enabled === '1',
    ...(body?.large_size_digital_price !== undefined ? { large_size_digital_price: String(body.large_size_digital_price).trim() === '' ? null : Number(body.large_size_digital_price) } : {}),
    additional_size_price: Number(body?.additional_size_price || 0),
    physical_price: Number(body?.physical_price || 0),
    ...(body?.large_size_physical_price !== undefined ? { large_size_physical_price: String(body.large_size_physical_price).trim() === '' ? null : Number(body.large_size_physical_price) } : {}),
    trial_price: Number(body?.trial_price || 0),
    ...(body?.measurement_standard_price !== undefined ? { measurement_standard_price: String(body.measurement_standard_price).trim() === '' ? null : Number(body.measurement_standard_price) } : {}),
    ...(body?.measurement_large_price !== undefined ? { measurement_large_price: String(body.measurement_large_price).trim() === '' ? null : Number(body.measurement_large_price) } : {}),
    ...(body?.making_cost !== undefined && String(body.making_cost).trim() !== '' ? { making_cost: Number(body.making_cost) } : {}),
    ...(body?.physical_making_cost !== undefined && String(body.physical_making_cost).trim() !== '' ? { physical_making_cost: Number(body.physical_making_cost) } : {}),
    ...(body?.trial_making_cost !== undefined && String(body.trial_making_cost).trim() !== '' ? { trial_making_cost: Number(body.trial_making_cost) } : {}),
    ...(body?.minimum_margin_percent !== undefined && String(body.minimum_margin_percent).trim() !== '' ? { minimum_margin_percent: Math.max(0, Math.min(95, Number(body.minimum_margin_percent))) } : {}),
    ...(body?.complete_bundle_savings !== undefined && String(body.complete_bundle_savings).trim() !== '' ? { complete_bundle_savings: Math.max(0, Math.min(1000, Number(body.complete_bundle_savings))) } : {}),
    ...(body?.mini_marker_included_sizes !== undefined && String(body.mini_marker_included_sizes).trim() !== '' ? { mini_marker_included_sizes: Math.max(1, Math.min(20, Math.round(Number(body.mini_marker_included_sizes) || 4))) } : {}),
    format_pricing: {
      dxf: Number(body?.format_dxf_price !== undefined && body?.format_dxf_price !== '' ? body.format_dxf_price : (Number(body?.base_price) || 399)),
      hpgl: Number(body?.format_hpgl_price !== undefined && body?.format_hpgl_price !== '' ? body.format_hpgl_price : (Number(body?.base_price) || 399)),
      plt: Number(body?.format_plt_price !== undefined && body?.format_plt_price !== '' ? body.format_plt_price : (Number(body?.base_price) || 399)),
      pdf: Number(body?.format_pdf_price !== undefined && body?.format_pdf_price !== '' ? body.format_pdf_price : (Number(body?.base_price) || 399)),
      bundle_price: Number(body?.format_bundle_price !== undefined && body?.format_bundle_price !== '' ? body.format_bundle_price : (Number(body?.base_price) || 399)),
      active_bundle: body?.active_bundle !== 'off' && body?.active_bundle !== false
    },
    tech_pack_price: Number(body?.tech_pack_price || 0),
    ...(body?.mini_marker_price !== undefined ? {mini_marker_price: String(body.mini_marker_price).trim() === '' ? null : Number(body.mini_marker_price)} : {}),
    ...(body?.stripes_marker_price !== undefined ? {stripes_marker_price: String(body.stripes_marker_price).trim() === '' ? null : Number(body.stripes_marker_price)} : {}),
    ...(body?.checks_marker_price !== undefined ? {checks_marker_price: String(body.checks_marker_price).trim() === '' ? null : Number(body.checks_marker_price)} : {}),
    ...(body?.custom_marker_price !== undefined ? {custom_marker_price: String(body.custom_marker_price).trim() === '' ? null : Number(body.custom_marker_price)} : {}),
    marker_service_price: Number(body?.marker_service_price || 0),
    size_chart_image: String(body?.size_chart_image || '').trim(),
    size_chart_url: String(body?.size_chart_url || '').trim(),
    how_to_measure_url: String(body?.how_to_measure_pdf_link || body?.how_to_measure_url || '').trim(),
    size_chart_visible: body?.pattern_configuration === '1'
      ? body.size_chart_visible === 'on' || body.size_chart_visible === true || body.size_chart_visible === '1'
      : body?.size_chart_visible === undefined
        ? true
        : body.size_chart_visible === 'on' || body.size_chart_visible === true || body.size_chart_visible === '1',
    images: body?.main_image_url !== undefined || body?.gallery_image_urls !== undefined
      ? [...(String(body?.main_image_url || '').trim() ? [String(body.main_image_url).trim()] : []), ...parseStringArray(body?.gallery_image_urls)]
      : parseStringArray(body?.images),
    active: body?.active === 'on' || body?.active === true || body?.active === '1',
  };
}

function parseFilePayload(body) {
  const price = body?.file_price;
  const largePrice = body?.large_size_file_price;
  return {
    ...(body.purpose!==undefined?{purpose:body.purpose,watermark_pdf:body.watermark_pdf==='on' && ['specs','tech_pack'].includes(body.purpose)}:{}),
    file_name: String(body?.file_name || '').trim(),
    file_type: String(body?.file_type || '').trim(),
    ...(price !== undefined && String(price).trim() !== '' ? { file_price: Number(price) } : {}),
    ...(largePrice !== undefined ? { large_size_file_price: String(largePrice).trim() === '' ? null : Number(largePrice) } : {}),
    price_per_selected_size: body?.price_per_selected_size === 'on' || body?.price_per_selected_size === true || body?.price_per_selected_size === '1',
    active: body?.active === 'on' || body?.active === true || body?.active === '1',
  };
}

function parseAddonPayload(body) {
  return {
    name: String(body?.name || '').trim(),
    description: String(body?.description || '').trim(),
    price: Number(body?.price || 0),
    active: body?.active === 'on' || body?.active === true || body?.active === '1',
  };
}

async function hasConfiguredPaidOption(product) {
  const options = product.pattern_options || {};
  if (options.printable !== false && Number(product.base_price) > 0) return true;
  if (options.physical !== false && Number(product.physical_price) > 0) return true;
  if (options.physical !== false && product.size_prices?.some(row => Number(row.price) > 0)) return true;
  if (options.trial !== false && Number(product.trial_price) > 0) return true;
  return Boolean(await ProductFile.exists({
    product_id: product._id,
    active: true,
    file_price: { $gt: 0 },
  }));
}

function productSetup(product, files = []) {
  const missing = [];
  const basicComplete = Boolean(
    product.name?.trim()
    && product.category?.trim()
    && product.description?.trim()
    && !product.description.includes('Admin review required.')
  );
  const imageComplete = Array.isArray(product.images) && product.images.length > 0;
  const filesNeedingReview = files.filter(file =>
    file.purpose === 'other' && (product.import_source_key || file.import_source_key));
  const filesWithoutUpload = files.filter(file => file.purpose !== 'other' && !file.hasPrivateFile);
  const sizesComplete = Array.isArray(product.available_sizes) && product.available_sizes.length > 0;
  const options = product.pattern_options || {};
  const dualSizes = require('../services/dualSizeService');
  const mappedSizesList = product.mappedFileSizes || (product.digital_file_map || []).map(file => file.size);
  const mappedFileSizes = new Set(mappedSizesList);
  const missingMappedSizes = sizesComplete && options.printable !== false
    ? product.available_sizes.filter(size => !mappedSizesList.some(mapped => dualSizes.isSizeMatch(mapped, size, '', product)))
    : [];
  const hasPrivateMappedFiles = mappedFileSizes.size > 0;
  const filesComplete = (product.hasPrivateBaseFile || hasPrivateMappedFiles || files.length > 0)
    && filesNeedingReview.length === 0
    && filesWithoutUpload.length === 0
    && missingMappedSizes.length === 0;
  const pricingComplete = Boolean(
    (options.printable !== false && Number(product.base_price) > 0)
    || (options.physical !== false && Number(product.physical_price) > 0)
    || (options.physical !== false && product.size_prices?.some(row => Number(row.price) > 0))
    || (options.trial !== false && Number(product.trial_price) > 0)
    || files.some(file => file.active && file.purpose !== 'other' && Number(file.file_price) > 0)
  );

  if (!basicComplete) missing.push('Product name, category, or customer description needs review.');
  if (!imageComplete) missing.push('Main product image not added.');
  for (const file of filesNeedingReview) {
    missing.push(`"${file.file_name}" purpose not confirmed.`);
  }
  for (const file of filesWithoutUpload) {
    missing.push(`Private download missing for "${file.file_name}".`);
  }
  if (!filesComplete) missing.push('Product files have not been added or reviewed.');
  if (missingMappedSizes.length) missing.push('Upload a private pattern file for every available size.');
  if (!pricingComplete) missing.push('Customer price not set for an available option.');
  if (!sizesComplete) missing.push('Available sizes not set.');

  const ready = missing.length === 0;
  return {
    missing,
    steps: [
      { label: 'Basic Information', complete: basicComplete },
      { label: 'Images', complete: imageComplete },
      { label: 'Files', complete: filesComplete },
      { label: 'Pricing', complete: pricingComplete },
      { label: 'Sizes', complete: sizesComplete },
      { label: 'Final Review', complete: ready },
    ],
  };
}

const { formatCurrency } = require('../services/currency');

function buildRedirectUrl(basePath, message, type = 'success') {
  const safeMessage = encodeURIComponent(message);
  const safeType = encodeURIComponent(type);
  return `${basePath}?message=${safeMessage}&messageType=${safeType}`;
}

router.get('/login', (req, res) => {
  if (req.session && req.session.isAdmin) {
    return res.redirect('/admin');
  }

  const message = req.query.message || null;
  const authConfigured = !!adminUsername && !!adminPassword;

  res.render('admin/login', {
    title: 'Admin Login',
    message,
    authConfigured,
  });
});

router.post('/login', (req, res, next) => {
  if (!adminUsername || !adminPassword) {
    return res.status(500).render('admin/login', {
      title: 'Admin Login',
      message: 'Admin credentials are not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD in environment.',
      authConfigured: false,
    });
  }

  const { username, password } = req.body;
  if (username === adminUsername && password === adminPassword) {
    const preserved={...req.session};delete preserved.cookie;
    return req.session.regenerate(error=>{
      if(error)return next(error);
      Object.assign(req.session,preserved,{isAdmin:true,adminUser:username});
      if (req.body.remember === 'on') req.session.cookie.maxAge = 1000 * 60 * 60 * 24 * 30;
      req.session.save(error=>error?next(error):res.redirect('/admin'));
    });
  }

  res.status(401).render('admin/login', {
    title: 'Admin Login',
    message: 'Invalid username or password.',
    authConfigured: true,
  });
});

router.get('/logout', (req, res, next) => {
  const preserved={...req.session};for(const key of ['cookie','isAdmin','adminUser'])delete preserved[key];
  req.session.regenerate(error=>{
    if(error)return next(error);
    Object.assign(req.session,preserved);
    req.session.save(error=>error?next(error):res.redirect('/admin/login'));
  });
});

router.get(['/', '/dashboard'], adminAuth, async (req, res) => {
  const defaults = { products: 0, orders: 0, payments: 0, customers: 0 };
  let counts = { ...defaults };
  let recentOrders = [];
  let recentPayments = [];
  let totalRevenue = null;
  let todayRevenue = 0;
  let orderStats = { paid: 0, pending: 0, processing: 0 };
  let inactiveProducts = [];

  try {
    // Try to use Mongoose models (MongoDB) first
    const [productsCount, ordersCount, paymentsCount, customersCount] = await Promise.all([
      Product.countDocuments(),
      Order.countDocuments(),
      Payment.countDocuments(),
      Customer.countDocuments(),
    ]);

    counts = {
      products: Number(productsCount) || 0,
      orders: Number(ordersCount) || 0,
      payments: Number(paymentsCount) || 0,
      customers: Number(customersCount) || 0,
    };

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [paidOrders, pendingOrders, processingOrders, inactive, todayRevenueRows] = await Promise.all([
      Order.countDocuments({ payment_status: 'paid' }),
      Order.countDocuments({ order_status: 'pending' }),
      Order.countDocuments({ order_status: 'processing' }),
      Product.find({ active: false }).sort({ updatedAt: -1 }).limit(5).lean(),
      Payment.aggregate([{ $match: { payment_status: 'paid', createdAt: { $gte: today } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    ]);
    orderStats = { paid: paidOrders, pending: pendingOrders, processing: processingOrders };
    inactiveProducts = inactive;
    todayRevenue = Number(todayRevenueRows[0]?.total || 0);

    // Recent orders
    const ordersRaw = await Order.find().sort({ createdAt: -1 }).limit(5).lean();
    recentOrders = await Promise.all(ordersRaw.map(async (o) => {
      const customer = await Customer.findById(o.customer_id).lean().catch(() => null);
      const payment = await Payment.findOne({ order_id: o._id }).lean().catch(() => null);
      return {
        id: o._id.toString(),
        customer_name: customer ? customer.name : 'Unknown',
        grand_total: o.grand_total || 0,
        order_status: o.order_status,
        payment_status: o.payment_status || (payment && payment.payment_status) || 'unpaid',
        createdAt: o.createdAt,
      };
    }));

    // Recent payments
    const paymentsRaw = await Payment.find().sort({ createdAt: -1 }).limit(5).lean();
    recentPayments = paymentsRaw.map(p => ({
      id: p._id.toString(),
      order_id: p.order_id ? String(p.order_id) : null,
      amount: p.amount || 0,
      payment_status: p.payment_status || 'unknown',
      createdAt: p.createdAt,
    }));

    // Total revenue (sum of payments.amount) - handle gracefully if unavailable
    const revenueAgg = await Payment.aggregate([
      { $match: { payment_status: 'paid' } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]).catch(() => []);
    if (Array.isArray(revenueAgg) && revenueAgg.length > 0) {
      totalRevenue = revenueAgg[0].total || 0;
    }
  } catch (err) {
    // Fall back to previous DB counts if Mongoose/Mongo is unavailable
    logError('Admin dashboard Mongoose error:', err);
    try {
      const [productResult, orderResult, paymentResult, customerResult] = await Promise.all([
        db('products').count({ count: 'id' }).first(),
        db('orders').count({ count: 'id' }).first(),
        db('payments').count({ count: 'id' }).first(),
        db('customers').count({ count: 'id' }).first(),
      ]);

      counts = {
        products: parseInt(productResult?.count, 10) || 0,
        orders: parseInt(orderResult?.count, 10) || 0,
        payments: parseInt(paymentResult?.count, 10) || 0,
        customers: parseInt(customerResult?.count, 10) || 0,
      };
    } catch (err2) {
      logError('Admin dashboard fallback DB error:', err2);
    }
  }

  let paidAccessStats=[];
  try {paidAccessStats=await require('../services/paidAccessStats')();}catch(error){paidAccessStats=[{label:'Paid Access',value:'Temporarily unavailable'}];}
  res.render('admin/dashboard', {
    paidAccessStats,
    title: 'Admin Dashboard',
    counts,
    recentOrders,
    recentPayments,
    totalRevenue,
    todayRevenue,
    orderStats,
    inactiveProducts,
    formatCurrency,
  });
});

router.get('/products', adminAuth, async (req, res) => {
  try {
    // Admin must include drafts and inactive records; publicFilter is storefront-only.
    const products = await Product.find({}).select('+digital_file_map').sort({ createdAt: -1 }).lean();
    const [productFiles, productsWithBaseFiles] = products.length
      ? await Promise.all([
        ProductFile.find({ product_id: { $in: products.map(product => product._id) } }).lean(),
        Product.find({ _id: { $in: products.map(product => product._id) }, digital_file: { $exists: true, $ne: null } }).select('_id').lean(),
      ])
      : [[], []];
    const productsWithPrivateBase = new Set(productsWithBaseFiles.map(product => String(product._id)));
    const filesWithPrivateUploads = productFiles.length
      ? await ProductFile.find({
        _id: { $in: productFiles.map(file => file._id) },
        digital_file: { $exists: true, $ne: null },
      }).select('_id').lean()
      : [];
    const filesWithPrivateUploadsSet = new Set(filesWithPrivateUploads.map(file => String(file._id)));
    for (const product of products) {
      product.hasPrivateBaseFile = productsWithPrivateBase.has(String(product._id));
      product.mappedFileSizes=(product.digital_file_map || []).map(file=>file.size);
    }
    for (const file of productFiles) {
      file.hasPrivateFile = filesWithPrivateUploadsSet.has(String(file._id));
    }
    const filesByProduct = new Map();
    for (const file of productFiles) {
      const key = String(file.product_id);
      filesByProduct.set(key, [...(filesByProduct.get(key) || []), file]);
    }
    const setupByProduct = new Map(products.map(product => [
      String(product._id),
      productSetup(product, filesByProduct.get(String(product._id)) || []),
    ]));
    const reviewCount = productFiles.filter(file =>
      file.purpose === 'other' && (file.import_source_key
        || products.find(product => String(product._id) === String(file.product_id))?.import_source_key)).length;
    const filteredProducts = req.query.review === '1'
      ? products.filter(product => (filesByProduct.get(String(product._id)) || []).some(file =>
        file.purpose === 'other' && (product.import_source_key || file.import_source_key)))
      : products;

    res.render('admin/product-list', {
      title: 'Products / Patterns',
      products: filteredProducts,
      totalProducts: products.length,
      activeProducts: products.filter(product => product.active === true
        && (!product.status || product.status === 'active')).length,
      draftProducts: products.filter(product => product.status === 'draft').length,
      inactiveProducts: products.filter(product => product.active !== true && product.status !== 'draft').length,
      setupRequired: [...setupByProduct.values()].filter(setup => !setup.steps.at(-1).complete).length,
      reviewCount,
      reviewFilter: req.query.review === '1',
      filesByProduct,
      setupByProduct,
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin products list error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load products right now.',
    });
  }
});

router.get('/products/new', adminAuth, async (req, res) => {
  try {
    res.render('admin/product-editor', {
      title: 'Add Product',
      editingProduct: null,
      productFiles: [],
      productSetup: productSetup({ name: '', category: '', description: '', images: [], available_sizes: [], pattern_options: {} }),
      productForm: {
        status: 'draft',
        active: false,
        base_price: '',
        additional_size_price: '',
        physical_price: '',
        trial_price: '',
      },
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin product form error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load the product form.',
    });
  }
});

router.post('/products', adminAuth, async (req, res) => {
  const productForm = parseProductPayload(req.body);

  try {
    Object.assign(productForm, collectMediaUpdate({}, req.body, req.files));
    productForm.active = req.body.admin_action === 'activate';
    productForm.status = productForm.active ? 'active' : 'draft';
    await publishProductMedia(req);
    await Product.create(productForm);
    req.aepMediaCommitted = true;
    res.redirect(buildRedirectUrl('/admin/products', 'Product created successfully.'));
  } catch (err) {
    logError('Admin product create error:', err);
    productForm.images = [];
    productForm.sample_image_url = '';
    productForm.video_url = '';
    res.status(400).render('admin/product-editor', {
      title: 'Add Product',
      editingProduct: null,
      productFiles: [],
      productSetup: productSetup({ ...productForm, pattern_options: productForm.pattern_options || {} }),
      productForm,
      message: 'Could not create product. Please verify the slug and required fields.',
      messageType: 'error',
      formatCurrency,
    });
  }
});

router.get('/products/:id/document/:documentId', adminAuth, async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id).select('+editor_documents +digital_file_map').lean();
    if (!product) return res.sendStatus(404);
    let entry = (product.editor_documents || []).find(item => item.id === req.params.documentId);
    if (!entry && /^map-\d+$/.test(req.params.documentId)) entry = product.digital_file_map?.[Number(req.params.documentId.slice(4))];
    if (!entry && /^[a-f\d]{24}$/i.test(req.params.documentId)) {
      const doc = await ProductFile.findOne({ _id: req.params.documentId, product_id: product._id }).select('+digital_file').lean();
      if (doc) entry = { file: doc.digital_file, original_name: doc.file_name };
    }
    const file = entry && await require('../services/digitalDeliveryService').filePath(entry.file);
    if (!file) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    return res.download(file, entry.original_name || path.basename(file));
  } catch (error) { next(error); }
});

router.get('/products/:id/preview', adminAuth, async (req, res, next) => {
  try {
    const product = await Product.findById(req.params.id).select('+digital_file +digital_file_map +editor_draft').lean();
    if (!product) return res.sendStatus(404);
    const optionIllustrations = require('../services/optionIllustrations');
    const mergedPdfPreviews = { ...(product.pdf_previews || {}), ...(product.editor_draft?.pdf_previews || {}) };
    const mergedOptionImages = optionIllustrations.mergeOptionImages(product.option_images, product.editor_draft?.option_images);
    req.adminPreviewProduct = { ...product, ...(product.editor_draft || {}) };
    if (mergedOptionImages !== undefined) req.adminPreviewProduct.option_images = mergedOptionImages;
    if (Object.keys(mergedPdfPreviews).length) req.adminPreviewProduct.pdf_previews = mergedPdfPreviews;
    res.locals.adminPreviewProduct = true;
    delete req.adminPreviewProduct.editor_draft;
    req.params.slug = req.adminPreviewProduct.slug;
    res.set('X-Robots-Tag', 'noindex, nofollow');
    return require('../controllers/productsController').productDetails(req, res, next);
  } catch (error) { next(error); }
});

router.get('/products/:id/edit', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).select('+digital_file +digital_file_map +editor_draft +editor_documents').lean();

    if (!product) {
      return res.redirect('/admin/products');
    }
    const hasDraftTechPackPrice = product.editor_draft?.tech_pack_price !== undefined;
    const optionIllustrations = require('../services/optionIllustrations');
    const mergedPdfPreviews = { ...(product.pdf_previews || {}), ...(product.editor_draft?.pdf_previews || {}) };
    const mergedOptionImages = optionIllustrations.mergeOptionImages(product.option_images, product.editor_draft?.option_images);
    Object.assign(product, product.editor_draft || {});
    if (mergedOptionImages !== undefined) product.option_images = mergedOptionImages;
    if (Object.keys(mergedPdfPreviews).length) product.pdf_previews = mergedPdfPreviews;
    delete product.editor_draft;
    const productFiles = await ProductFile.find({ product_id: product._id }).sort({ createdAt: -1 }).select('+digital_file').lean();
    // ProductFile is the published selling-price source used by cart and checkout.
    if (!hasDraftTechPackPrice) {
      const techFile = productFiles.find(file => file.upload_slot === 'techpack_pdf' && file.active)
        || productFiles.find(file => /^(?:techpack)(?:_|$)/.test(file.upload_slot || '') && file.active)
        || productFiles.find(file => file.purpose === 'tech_pack' && file.active);
      if (techFile) product.tech_pack_price = techFile.file_price;
    }
    if (product.measurement_standard_price == null || product.measurement_large_price == null) {
      const measFile = productFiles.find(file => (file.upload_slot === 'measurement' || file.upload_slot === 'measurement_pdf' || (file.purpose === 'specs' && !/^marker/.test(file.upload_slot || ''))) && file.active);
      if (measFile) {
        if (product.measurement_standard_price == null && measFile.file_price != null) product.measurement_standard_price = measFile.file_price;
        if (product.measurement_large_price == null && measFile.large_size_file_price != null) product.measurement_large_price = measFile.large_size_file_price;
      }
    }
    product.mappedFiles=(product.digital_file_map || []).map(({format,size,file,original_name})=>({format,size,fileType:path.extname(file).slice(1),fileName:original_name || ''}));
    product.mappedFileSizes=product.mappedFiles.map(file=>file.size);
    const dualSizes = require('../services/dualSizeService');
    const productOrders = await Order.find({ 'items.product_id': product._id }).select('items.product_id items.selected_sizes items.physical_sizes items.trial_sizes').lean();
    const lockedSet = new Set();
    for (const ord of productOrders) {
      for (const it of ord.items || []) {
        if (String(it.product_id) !== String(product._id)) continue;
        for (const s of [...(it.selected_sizes || []), ...(it.physical_sizes || []), ...Object.keys(it.trial_sizes || {})]) {
          lockedSet.add(dualSizes.canonicalSize(s, product).toLowerCase());
        }
      }
    }
    for (const mf of product.mappedFiles) lockedSet.add(dualSizes.canonicalSize(mf.size, product).toLowerCase());
    for (const ed of (product.editor_documents || []).filter(d => d.pattern)) lockedSet.add(dualSizes.canonicalSize(ed.size, product).toLowerCase());
    for (const pf of productFiles.filter(f => f.upload_slot === 'basic_pattern_pdf' && f.free_basic_size)) lockedSet.add(dualSizes.canonicalSize(pf.free_basic_size, product).toLowerCase());
    const sizeConfigs = dualSizes.getSizeConfigs(product).map(cfg => {
      const fmts = [
        ...product.mappedFiles.filter(mf => dualSizes.isSizeMatch(mf.size, cfg.alpha, mf.format, product)).map(mf => mf.format.toUpperCase()),
        ...(product.editor_documents || []).filter(ed => ed.pattern && dualSizes.isSizeMatch(ed.size, cfg.alpha, ed.format, product)).map(ed => ed.format.toUpperCase() + ' (draft)')
      ];
      return { ...cfg, locked: lockedSet.has(cfg.alpha.toLowerCase()), formats: [...new Set(fmts)] };
    });
    const pdfPreviews = require('../services/pdfPreviewService').resolveAdmin(product, productFiles);
    delete product.digital_file_map;
    product.hasPrivateBaseFile = Boolean(product.digital_file);
    delete product.digital_file;
    for (const file of productFiles) {
      file.hasPrivateFile = Boolean(file.digital_file);
      delete file.digital_file;
    }

    res.render('admin/product-editor', {
      title: 'Edit Product',
      productFiles,
      pdfPreviews,
      sizeConfigs,
      productSetup: productSetup(product, productFiles),
      editingProduct: product,
      productForm: product,
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin product edit load error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load this product for editing.',
    });
  }
});

router.post('/products/:id/edit', adminAuth, async (req, res) => {
  const productForm = parseProductPayload(req.body);

  try {
    const product = await Product.findById(req.params.id).select('+digital_file +digital_file_map +editor_draft +editor_documents');
    if (!product) {
      return res.redirect('/admin/products');
    }

    // AEP_PRESERVE_EMPTY_PRICES
    // Blank Admin prices must not convert existing null values to zero.
    for (const field of [
      'base_price',
      'large_size_digital_price',
      'additional_size_price',
      'physical_price',
      'large_size_physical_price',
      'trial_price',
      'measurement_standard_price',
      'measurement_large_price'
    ]) {
      if (req.body[field] === undefined ||
          String(req.body[field]).trim() === '') {
        productForm[field] = product[field];
      }
    }
    if (req.body.digital_tier_enabled === undefined && req.body.pattern_configuration !== '1') {
      productForm.digital_tier_enabled = product.digital_tier_enabled;
    }

    const hasTechPackPrice = req.body.tech_pack_price !== undefined && String(req.body.tech_pack_price).trim() !== '';
    const publishTechPackPrice = hasTechPackPrice || product.editor_draft?.tech_pack_price !== undefined;
    if (!hasTechPackPrice) productForm.tech_pack_price = product.editor_draft?.tech_pack_price ?? product.tech_pack_price;
    const hasMeasPrice = (req.body.measurement_standard_price !== undefined && String(req.body.measurement_standard_price).trim() !== '')
      || (req.body.measurement_large_price !== undefined && String(req.body.measurement_large_price).trim() !== '');
    const publishMeasurementPrice = hasMeasPrice || product.editor_draft?.measurement_standard_price !== undefined || product.editor_draft?.measurement_large_price !== undefined;

    const adminAction = String(req.body.admin_action || '');
    if (adminAction === 'save') {
      productForm.active = product.active;
      productForm.status = product.status;
    } else if (adminAction === 'activate') {
      productForm.active = true;
      productForm.status = 'active';
    } else if (adminAction === 'deactivate') {
      productForm.active = false;
      productForm.status = product.status;
    }

    if (adminAction === 'activate' && product.import_source_key && productForm.active && productForm.status === 'active') {
      const candidate = { ...product.toObject(), ...productForm };
      if (!await hasConfiguredPaidOption(candidate)) {
        const productFiles = await ProductFile.find({ product_id: product._id }).select('+digital_file').lean();
        for (const file of productFiles) {
          file.hasPrivateFile = Boolean(file.digital_file);
          delete file.digital_file;
        }
        const missing = productSetup({ ...candidate, hasPrivateBaseFile: Boolean(candidate.digital_file) }, productFiles).missing;
        missing.push('A positive price is required for at least one enabled product option.');
        return res.redirect(buildRedirectUrl(
          `/admin/products/${product._id}/edit`,
          `Activation blocked. Complete: ${[...new Set(missing)].join(' ')}`,
          'error'
        ));
      }
    }
    const optionIllustrations = require('../services/optionIllustrations');
    const mergedOptionImages = optionIllustrations.mergeOptionImages(product.option_images, product.editor_draft?.option_images);
    const mediaBase = { ...product.toObject(), ...(product.editor_draft || {}) };
    if (mergedOptionImages !== undefined) mediaBase.option_images = mergedOptionImages;
    const mergedPreviews = { ...(product.pdf_previews || {}), ...(product.editor_draft?.pdf_previews || {}) };
    const pdfPreview = require('../services/pdfPreviewService');
    for (const slot of pdfPreview.PREVIEW_SLOTS) {
      if (['on', '1', true].includes(req.body['remove_pdf_preview_' + slot.key])) {
        mergedPreviews[slot.key] = { status: 'unavailable', preview_image: '', source_name: '', source_slot: '', source_file: '', sample_mode: 'partial_watermarked', error: '', updated_at: new Date().toISOString() };
      }
    }
    const candidate = { ...productForm, ...collectMediaUpdate(mediaBase, req.body, req.files) };
    if (Object.keys(mergedPreviews).length) candidate.pdf_previews = mergedPreviews;
    if (!publishTechPackPrice) delete candidate.tech_pack_price;

    // Prevent unsafe deletion of sizes referenced by existing orders, files, or entitlements.
    if (candidate.size_configs !== undefined || candidate.available_sizes !== undefined) {
      const dualSizes = require('../services/dualSizeService');
      const prevProductObj = product.toObject();
      const prevConfigs = (Array.isArray(prevProductObj.size_configs) && prevProductObj.size_configs.length)
        ? dualSizes.getSizeConfigs(prevProductObj)
        : (prevProductObj.available_sizes || []).map(a => ({ alpha: dualSizes.canonicalSize(a, prevProductObj) }));
      const nextAlphas = new Set((candidate.size_configs ? candidate.size_configs.map(c => c.alpha) : candidate.available_sizes || []).map(s => String(s).trim().toLowerCase()));
      const removed = prevConfigs.filter(cfg => cfg.alpha && !nextAlphas.has(cfg.alpha.toLowerCase()));
      if (removed.length) {
        const [prodOrders, basicFiles] = await Promise.all([
          Order.find({ 'items.product_id': product._id }).select('items.product_id items.selected_sizes items.physical_sizes items.trial_sizes').lean(),
          ProductFile.find({ product_id: product._id, upload_slot: 'basic_pattern_pdf' }).select('free_basic_size').lean()
        ]);
        const protectedSet = new Set();
        for (const ord of prodOrders) {
          for (const it of ord.items || []) {
            if (String(it.product_id) !== String(product._id)) continue;
            for (const s of [...(it.selected_sizes || []), ...(it.physical_sizes || []), ...Object.keys(it.trial_sizes || {})]) {
              protectedSet.add(dualSizes.canonicalSize(s, prevProductObj).toLowerCase());
            }
          }
        }
        for (const mf of prevProductObj.digital_file_map || []) protectedSet.add(dualSizes.canonicalSize(mf.size, prevProductObj).toLowerCase());
        for (const ed of prevProductObj.editor_documents || []) if (ed.pattern) protectedSet.add(dualSizes.canonicalSize(ed.size, prevProductObj).toLowerCase());
        for (const bf of basicFiles) if (bf.free_basic_size) protectedSet.add(dualSizes.canonicalSize(bf.free_basic_size, prevProductObj).toLowerCase());
        const blocking = removed.find(cfg => protectedSet.has(cfg.alpha.toLowerCase()));
        if (blocking) {
          return res.redirect(buildRedirectUrl(
            `/admin/products/${product._id}/edit`,
            `Cannot delete size ${blocking.alpha} because it is referenced by existing orders or pattern files. Uncheck Enabled to disable it instead.`,
            'error'
          ));
        }
      }
    }
    if (adminAction !== 'activate' && adminAction !== 'deactivate') {
      const validation = new Product({ ...product.toObject(), ...candidate });
      await validation.validate();
      product.editor_draft = candidate;
      product.markModified('editor_draft');
    } else {
      Object.assign(product, candidate);
      product.editor_draft = undefined;
      if (candidate.option_images !== undefined) product.markModified('option_images');
      if (candidate.pdf_previews !== undefined) product.markModified('pdf_previews');
      await product.validate();
      if (adminAction === 'activate') await require('../services/productDocumentDraft').publish(product, { syncTechPackPrice: publishTechPackPrice, syncMeasurementPrice: publishMeasurementPrice });
    }
    await publishProductMedia(req);
    await product.save();
    req.aepMediaCommitted = true;
    res.redirect(buildRedirectUrl(
      `/admin/products/${product._id}/edit`,
      adminAction === 'save' ? 'Draft saved. Live product unchanged. Preview before publishing.'
        : adminAction === 'activate' ? 'Product activated successfully.'
          : adminAction === 'deactivate' ? 'Product saved as inactive.'
            : 'Product updated successfully.'
    ));
  } catch (err) {
    logError('Admin product update error:', err);
    const [product, productFiles] = await Promise.all([
      Product.findById(req.params.id).select('+digital_file +digital_file_map +editor_draft').lean(),
      ProductFile.find({ product_id: req.params.id }).sort({ createdAt: -1 }).select('+digital_file').lean(),
    ]);
    const optionIllustrations = require('../services/optionIllustrations');
    const mergedDraftOptionImages = product
      ? optionIllustrations.mergeOptionImages(product.option_images, product.editor_draft?.option_images)
      : undefined;
    const mergedDraftPreviews = product
      ? { ...(product.pdf_previews || {}), ...(product.editor_draft?.pdf_previews || {}) }
      : {};
    if (product) {
      Object.assign(product, product.editor_draft || {});
      if (mergedDraftOptionImages !== undefined) product.option_images = mergedDraftOptionImages;
      if (Object.keys(mergedDraftPreviews).length) product.pdf_previews = mergedDraftPreviews;
      delete product.editor_draft;
      product.hasPrivateBaseFile = Boolean(product.digital_file);
      product.mappedFileSizes=(product.digital_file_map || []).map(file=>file.size);
      delete product.digital_file;
      delete product.digital_file_map;
    }
    for (const file of productFiles) {
      file.hasPrivateFile = Boolean(file.digital_file);
      delete file.digital_file;
    }
    const mergedForm = {
      ...product,
      ...productForm,
      option_images: mergedDraftOptionImages || product?.option_images,
      pdf_previews: Object.keys(mergedDraftPreviews).length ? mergedDraftPreviews : product?.pdf_previews,
      images: product?.images || [],
      sample_image_url: product?.sample_image_url || '',
      video_url: product?.video_url || '',
    };
    res.status(400).render('admin/product-editor', {
      title: 'Edit Product',
      editingProduct: product,
      productFiles,
      pdfPreviews: require('../services/pdfPreviewService').resolveAdmin(mergedForm, productFiles),
      sizeConfigs: require('../services/dualSizeService').getSizeConfigs(mergedForm),
      productSetup: productSetup(product || productForm, productFiles),
      productForm: mergedForm,
      message: /^Digital sizes missing|^A draft document is missing/.test(err?.message) ? err.message : 'Could not update product.',
      messageType: 'error',
      formatCurrency,
    });
  }
});

router.post('/products/:id/toggle', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).select('+digital_file');
    if (!product) {
      return res.redirect('/admin/products');
    }

    if (!product.active && product.import_source_key
      && (product.status !== 'active' || !await hasConfiguredPaidOption(product))) {
      const files = await ProductFile.find({ product_id: product._id }).select('+digital_file').lean();
      for (const file of files) {
        file.hasPrivateFile = Boolean(file.digital_file);
        delete file.digital_file;
      }
      const productData = product.toObject();
      productData.hasPrivateBaseFile = Boolean(productData.digital_file);
      productData.mappedFileSizes=(product.digital_file_map || []).map(file=>file.size);
      delete productData.digital_file;
      delete productData.digital_file_map;
      const missing = productSetup(productData, files).missing;
      if (product.status !== 'active' || !await hasConfiguredPaidOption(product)) {
        missing.push('A positive price is required for at least one enabled product option.');
      }
      return res.redirect(buildRedirectUrl(
        `/admin/products/${product._id}/edit`,
        `Activation blocked. Complete: ${[...new Set(missing)].join(' ')}`,
        'error'
      ));
    }

    product.active = !product.active;
    await product.save();
    const status = product.active ? 'activated' : 'deactivated';
    res.redirect(buildRedirectUrl('/admin/products', `Product ${status} successfully.`));
  } catch (err) {
    logError('Admin product toggle error:', err);
    res.redirect(buildRedirectUrl('/admin/products', 'Could not update product status.', 'error'));
  }
});

router.get('/products/:productId/files', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.productId).lean();
    if (!product) {
      return res.redirect('/admin/products');
    }

    const files = await ProductFile.find({ product_id: req.params.productId }).sort({ createdAt: -1 }).lean();
    res.render('admin/productFiles', {
      title: 'Manage Product Files',
      product,
      files,
      editingFile: null,
      fileForm: { active: !product.import_source_key },
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin product files load error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load product files.',
    });
  }
});

router.post('/products/:productId/files', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.productId);
    if (!product) {
      return res.redirect('/admin/products');
    }

    const fileForm = parseFilePayload(req.body);
    if (product.import_source_key && fileForm.active && !(fileForm.file_price > 0)) {
      return res.redirect(buildRedirectUrl(`/admin/products/${product._id}/files`, 'Set a positive file price before activating this imported file.', 'error'));
    }

    await ProductFile.create({
      product_id: product._id,
      ...fileForm,
    });

    res.redirect(buildRedirectUrl(`/admin/products/${product._id}/files`, 'Pattern file added successfully.'));
  } catch (err) {
    logError('Admin product file create error:', err);
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/files`, 'Could not add pattern file.', 'error'));
  }
});

// Direct pattern file upload endpoint (DXF, HPGL, PLT, PDF, Tech Pack, Markers)
const directPatternUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 5, parts: 6 },
  defParamCharset: 'utf8'
});

router.post('/products/:productId/direct-file', adminAuth, (req,res,next)=>directPatternUpload.single('file')(req,res,error=>{
  if(!error)return next();
  logError('Direct upload multipart rejected:',error);
  return res.status(error.code==='LIMIT_FILE_SIZE'?413:400).json({error:error.code==='LIMIT_FILE_SIZE'?'File exceeds the 50 MB upload limit.':'Invalid upload. Select one file and try again.'});
}), async (req, res) => {
  let pendingPath;
  try {
    if(!req.session.productMediaCsrf || req.body._csrf!==req.session.productMediaCsrf)return res.status(403).json({error:'Reload the product editor and try again.'});
    const product = await Product.findById(req.params.productId);
    if (!product) return res.status(404).json({ error: 'Product not found' });
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    // Dedicated owner-approved free asset, never a paid document or CAD bundle fallback.
    if (req.body.purpose === 'free_basic') {
      const size = String(req.body.size || '');
      if (!product.available_sizes.includes(size) || req.body.free_basic_approved !== '1') return res.status(400).json({error:'Choose a saved size and explicitly approve this free basic pattern.'});
      const ext = require('../services/digitalUploadValidation').validate(req.file.originalname, req.file.buffer, 'pdf', req.file.mimetype);
      if (ext !== '.pdf') return res.status(400).json({error:'Only a single-size basic pattern PDF may be approved for this offer.'});
      const delivery = require('../services/digitalDeliveryService');
      await fs.promises.mkdir(delivery.root(), {recursive:true});
      const storageName = crypto.randomBytes(24).toString('hex') + '.pdf';
      pendingPath = path.join(await delivery.privateRoot(), storageName);
      await fs.promises.writeFile(pendingPath, req.file.buffer, {flag:'wx', mode:0o600});
      await ProductFile.findOneAndUpdate({product_id:product._id, upload_slot:'basic_pattern_pdf', free_basic_size:size}, {$set:{file_name:req.file.originalname, file_type:'pdf', purpose:'other', digital_file:storageName, active:true, free_basic_approved:true}}, {upsert:true, runValidators:true});
      pendingPath = null;
      return res.json({success:true, freeBasic:true, fileName:req.file.originalname});
    }
    if (req.body.stage === '1') return res.json(await require('../services/productDocumentDraft').stage(product._id, req.body, req.file));

    if(req.body.purpose==='pattern'){
      return res.json(await require('../services/digitalDeliveryService').uploadSizeFile(product._id,req.body.format,req.body.size,req.file.originalname,req.file.buffer,req.file.mimetype));
    }
    const originalName = req.file.originalname || 'pattern-file';
    const rawFormat = String(req.body.format || '').toLowerCase();
    const uploadValidation=require('../services/digitalUploadValidation');
    // Companion slot: a secondary attachment (PDF or ZIP) alongside a primary CAD/document slot.
    if(uploadValidation.COMPANION_SLOTS.has(rawFormat)){
      const extResult=uploadValidation.validateCompanion(originalName,req.file.buffer,rawFormat,req.file.mimetype);
      const ext=extResult instanceof Promise ? await extResult : extResult;
      const delivery=require('../services/digitalDeliveryService');
      await fs.promises.mkdir(delivery.root(),{recursive:true});
      const privateRoot=await delivery.privateRoot();
      const safeStorageName=crypto.randomBytes(24).toString('hex')+ext;
      const destPath=path.join(privateRoot,safeStorageName);
      await fs.promises.writeFile(destPath,req.file.buffer,{flag:'wx',mode:0o600});
      pendingPath=destPath;
      const file_type=ext.slice(1);
      // Companion purpose: companion files are attached to orders as selected_files so delivery works via ProductFile
      const purpose='specs';
      const existingDoc=await ProductFile.findOne({product_id:product._id,upload_slot:rawFormat});
      let doc;
      if(existingDoc){
        existingDoc.file_name=originalName;existingDoc.file_type=file_type;
        existingDoc.purpose=purpose;existingDoc.digital_file=safeStorageName;existingDoc.active=true;
        await existingDoc.save();doc=existingDoc;
      }else{
        doc=await ProductFile.create({product_id:product._id,file_name:originalName,file_type,purpose,upload_slot:rawFormat,digital_file:safeStorageName,file_price:0,active:true});
      }
      pendingPath=null;
      const slotLabel=rawFormat.replace('_',' ').toUpperCase();
      const badgeClass=file_type==='pdf'?'file-badge--pdf':file_type==='csv'?'file-badge--pdf':'file-badge--zip';
      return res.json({success:true,fileId:doc._id.toString(),fileName:doc.file_name,fileType:doc.file_type,purpose:doc.purpose,badgeText:slotLabel+' / '+file_type.toUpperCase(),badgeClass,isReplacement:Boolean(existingDoc)});
    }
    const purposes={techpack:'tech_pack',measurement:'specs',marker:'specs'};
    if(!Object.hasOwn(purposes,rawFormat))return res.status(400).json({error:'Choose a supported document slot.'});
    const ext=rawFormat==='measurement'
      ? await uploadValidation.validateMeasurement(originalName,req.file.buffer,req.file.mimetype)
      : uploadValidation.validate(originalName,req.file.buffer,rawFormat,req.file.mimetype);

    // Save to private storage (never public!)
    const delivery = require('../services/digitalDeliveryService');
    await fs.promises.mkdir(delivery.root(), { recursive: true });
    const privateRoot = await delivery.privateRoot();
    const safeStorageName = crypto.randomBytes(24).toString('hex') + ext;
    const destPath = path.join(privateRoot, safeStorageName);
    await fs.promises.writeFile(destPath, req.file.buffer, { flag: 'wx', mode: 0o600 });
    pendingPath=destPath;

    const file_type=ext.slice(1);
    const purpose=purposes[rawFormat];
    // Slot-scoped replacement cannot overwrite another document with the same filename.
    const existingFile=await ProductFile.findOne({product_id:product._id,upload_slot:rawFormat});

    let doc;
    if (existingFile) {
      existingFile.file_name = originalName;
      existingFile.file_type = file_type;
      existingFile.purpose = purpose;
      existingFile.digital_file = safeStorageName;
      existingFile.active = true;
      await existingFile.save();
      doc = existingFile;
    } else {
      doc = await ProductFile.create({
        product_id: product._id,
        file_name: originalName,
        file_type,
        purpose,
        upload_slot: rawFormat,
        digital_file: safeStorageName,
        file_price: purpose === 'tech_pack'
          ? Number(product.tech_pack_price || 0)
          : (rawFormat === 'measurement' && product.measurement_standard_price != null ? Number(product.measurement_standard_price) : 0),
        ...(rawFormat === 'measurement' && product.measurement_large_price != null ? { large_size_file_price: Number(product.measurement_large_price), price_per_selected_size: true } : {}),
        active: true
      });
    }

    pendingPath=null; // Persisted; retain previous binaries for issued download grants.
    const badgeText=({techpack:'TECH PACK',measurement:'MEASUREMENT CHART',marker:'MARKER'})[rawFormat]+' / '+file_type.toUpperCase();

    const badgeClass = file_type === 'pdf' ? 'file-badge--pdf'
      : file_type === 'dxf' ? 'file-badge--dxf'
      : (file_type === 'hpgl' || file_type === 'plt') ? 'file-badge--hpgl'
      : 'file-badge--zip';

    return res.json({
      success: true,
      fileId: doc._id.toString(),
      fileName: doc.file_name,
      fileType: doc.file_type,
      purpose: doc.purpose,
      badgeText,
      badgeClass,
      isReplacement: Boolean(existingFile)
    });
  } catch (err) {
    if(pendingPath)await fs.promises.unlink(pendingPath).catch(error=>logError('Direct upload cleanup failed:',error));
    logError('Direct file upload failed:',err);
    const storage=['EACCES','EPERM','ENOENT','ENOSPC','EROFS'].includes(err.code);
    return res.status(err.status || (storage?503:500)).json({error:err.status?err.message:storage?'Private storage is unavailable. Ask the server administrator to check the storage directory, permissions and free space.':'Could not save the uploaded file. Check server logs and try again.'});
  }
});

router.post('/products/:productId/direct-file/:fileId/delete', adminAuth, async (req, res) => {
  try {
    if (!req.session.productMediaCsrf || req.body._csrf !== req.session.productMediaCsrf) return res.sendStatus(403);
    const staged = await Product.findById(req.params.productId).select('+editor_documents');
    if (staged?.editor_documents?.some(entry => entry.id === req.params.fileId)) {
      await Product.updateOne({ _id: staged._id }, { $pull: { editor_documents: { id: req.params.fileId } } });
      return res.json({ success: true });
    }
    await ProductFile.deleteOne({ _id: req.params.fileId, product_id: req.params.productId });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: 'Delete failed' });
  }
});

router.get('/products/:id/sample-preview/:slot', adminAuth, async (req, res, next) => {
  try {
    const pdfPreview = require('../services/pdfPreviewService');
    const slot = String(req.params.slot || '').toLowerCase();
    if (!pdfPreview.PREVIEW_SLOT_MAP.has(slot)) return res.sendStatus(404);
    const product = await Product.findById(req.params.id).select('+editor_draft').lean();
    if (!product) return res.sendStatus(404);
    const entry = product.editor_draft?.pdf_previews?.[slot] || product.pdf_previews?.[slot];
    if (!entry || entry.status !== 'generated') return res.sendStatus(404);
    const file = await pdfPreview.previewFilePath(entry.preview_image);
    if (!file) return res.sendStatus(404);
    res.set('Content-Type', 'image/png');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Cache-Control', 'no-store');
    return res.sendFile(file);
  } catch (error) { next(error); }
});

router.post('/products/:productId/pdf-preview/:slot', adminAuth, (req, res, next) => directPatternUpload.single('file')(req, res, error => {
  if (!error) return next();
  logError('PDF preview upload rejected:', error);
  return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'File exceeds the 50 MB upload limit.' : 'Invalid upload. Select one PDF file and try again.' });
}), async (req, res) => {
  let pendingPath;
  try {
    if (!req.session.productMediaCsrf || req.body._csrf !== req.session.productMediaCsrf) return res.status(403).json({ error: 'Reload the product editor and try again.' });
    const pdfPreview = require('../services/pdfPreviewService');
    const slot = String(req.params.slot || '').toLowerCase();
    const slotMeta = pdfPreview.PREVIEW_SLOT_MAP.get(slot);
    if (!slotMeta) return res.status(400).json({ error: 'Unsupported preview slot.' });
    const product = await Product.findById(req.params.productId).select('+digital_file_map +editor_draft +editor_documents').lean();
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const delivery = require('../services/digitalDeliveryService');
    let pdfBytes, sourceName, sourceSlot, sourceFile, sampleMode = 'partial_watermarked';

    if (req.file && req.file.buffer && req.file.buffer.length) {
      const validation = require('../services/digitalUploadValidation');
      const ext = validation.validate(req.file.originalname, req.file.buffer, 'pdf', req.file.mimetype, 50 * 1024 * 1024);
      if (ext !== '.pdf') return res.status(400).json({ error: 'Only PDF files can be used to generate sample previews.' });
      await fs.promises.mkdir(delivery.root(), { recursive: true });
      const name = crypto.randomBytes(24).toString('hex') + '.pdf';
      pendingPath = path.join(await delivery.privateRoot(), name);
      await fs.promises.writeFile(pendingPath, req.file.buffer, { flag: 'wx', mode: 0o600 });
      pdfBytes = req.file.buffer;
      sourceName = req.file.originalname;
      sourceFile = name;
      const isPublicSafeSample = slotMeta.allowPublicSafeSample && req.body.public_safe_sample === '1';
      sampleMode = isPublicSafeSample ? 'public_safe_sample' : 'partial_watermarked';
      sourceSlot = isPublicSafeSample ? slot + '_sample_pdf' : slot + '_preview_pdf';
      pendingPath = null;
    } else if (req.body.regenerate === '1') {
      const existingDraft = product.editor_draft?.pdf_previews?.[slot] || product.pdf_previews?.[slot];
      const slotSources = pdfPreview.SOURCE_SLOTS_BY_PREVIEW[slot];
      let sourceRef = existingDraft?.source_file ? { file: existingDraft.source_file, original_name: existingDraft.source_name, source_slot: existingDraft.source_slot } : null;
      if (!sourceRef) {
        const stagedDoc = (product.editor_documents || []).find(d =>
          (d.pattern && slotSources.patternFormats.includes(d.format) && /\.pdf$/i.test(d.file || d.original_name || '')) ||
          (!d.pattern && slotSources.productFileSlots.includes(d.format) && /\.pdf$/i.test(d.file || d.original_name || ''))
        );
        if (stagedDoc) sourceRef = { file: stagedDoc.file, original_name: stagedDoc.original_name, source_slot: stagedDoc.format };
      }
      if (!sourceRef) {
        const mappedDoc = (product.digital_file_map || []).find(m =>
          slotSources.patternFormats.includes(m.format) && /\.pdf$/i.test(m.file || m.original_name || '')
        );
        if (mappedDoc) sourceRef = { file: mappedDoc.file, original_name: mappedDoc.original_name, source_slot: mappedDoc.format };
      }
      if (!sourceRef) {
        const pf = await ProductFile.findOne({ product_id: product._id, active: true, upload_slot: { $in: slotSources.productFileSlots }, file_type: /^pdf$/i }).sort({ createdAt: -1 }).select('+digital_file').lean();
        if (pf?.digital_file) sourceRef = { file: pf.digital_file, original_name: pf.file_name, source_slot: pf.upload_slot };
      }
      if (!sourceRef) return res.status(400).json({ error: 'No uploaded PDF found for this slot. Upload a PDF first.' });
      const resolvedPath = await delivery.filePath(sourceRef.file);
      if (!resolvedPath) return res.status(404).json({ error: 'Uploaded PDF file could not be located in private storage.' });
      pdfBytes = await fs.promises.readFile(resolvedPath);
      sourceName = sourceRef.original_name || slotMeta.label;
      sourceSlot = sourceRef.source_slot || '';
      sourceFile = sourceRef.file;
      // Never convert a commercial file to a full sample preview on regeneration.
      sampleMode = ['measurement_sample_pdf', 'techpack_sample_pdf', 'measurement_sample_pdf', 'tech_pack_sample_pdf'].includes(sourceSlot) && slotMeta.allowPublicSafeSample
        ? 'public_safe_sample'
        : 'partial_watermarked';
    } else {
      return res.status(400).json({ error: 'Choose a PDF file to upload.' });
    }

    let previewResult;
    try {
      previewResult = await pdfPreview.generateFromPdf(pdfBytes, {
        slot,
        mode: sampleMode,
        sourceName,
        sourceSlot,
        sourceFile
      });
    } catch (convError) {
      previewResult = {
        status: 'failed',
        preview_image: '',
        source_name: String(sourceName || '').slice(0, 240),
        source_slot: sourceSlot || '',
        source_file: sourceFile || '',
        sample_mode: sampleMode,
        error: convError.message || 'PDF preview conversion failed.',
        updated_at: new Date().toISOString()
      };
    }

    await Product.updateOne({ _id: product._id }, [{
      $set: {
        editor_draft: {
          $mergeObjects: [
            { $ifNull: ['$editor_draft', {}] },
            {
              pdf_previews: {
                $mergeObjects: [
                  { $ifNull: ['$editor_draft.pdf_previews', {}] },
                  { [slot]: { $literal: previewResult } }
                ]
              }
            }
          ]
        }
      }
    }], { updatePipeline: true });

    if (previewResult.status === 'failed') {
      return res.status(422).json({ success: false, slot, status: 'failed', error: previewResult.error, preview: previewResult });
    }
    return res.json({
      success: true,
      slot,
      status: 'generated',
      sourceName: previewResult.source_name,
      sampleMode: previewResult.sample_mode,
      draftPreviewUrl: `/admin/products/${product._id}/sample-preview/${slot}?v=${Date.now()}`
    });
  } catch (err) {
    if (pendingPath) await fs.promises.unlink(pendingPath).catch(() => {});
    logError('PDF preview generation error:', err);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'PDF preview conversion failed.' });
  }
});

router.post('/products/:productId/pdf-preview/:slot/delete', adminAuth, async (req, res) => {
  try {
    if (!req.session.productMediaCsrf || req.body._csrf !== req.session.productMediaCsrf) return res.sendStatus(403);
    const pdfPreview = require('../services/pdfPreviewService');
    const slot = String(req.params.slot || '').toLowerCase();
    if (!pdfPreview.PREVIEW_SLOT_MAP.has(slot)) return res.status(400).json({ error: 'Unsupported preview slot.' });
    const cleared = { status: 'unavailable', preview_image: '', source_name: '', source_slot: '', source_file: '', sample_mode: 'partial_watermarked', error: '', updated_at: new Date().toISOString() };
    await Product.updateOne({ _id: req.params.productId }, [{
      $set: {
        editor_draft: {
          $mergeObjects: [
            { $ifNull: ['$editor_draft', {}] },
            {
              pdf_previews: {
                $mergeObjects: [
                  { $ifNull: ['$editor_draft.pdf_previews', {}] },
                  { [slot]: { $literal: cleared } }
                ]
              }
            }
          ]
        }
      }
    }], { updatePipeline: true });
    return res.json({ success: true, slot, status: 'unavailable' });
  } catch (err) {
    return res.status(500).json({ error: 'Could not remove preview.' });
  }
});

router.get('/products/:productId/files/:fileId/edit', adminAuth, async (req, res) => {
  try {
    const [product, files, editingFile] = await Promise.all([
      Product.findById(req.params.productId).lean(),
      ProductFile.find({ product_id: req.params.productId }).sort({ createdAt: -1 }).lean(),
      ProductFile.findById(req.params.fileId).lean(),
    ]);

    if (!product || !editingFile) {
      return res.redirect(`/admin/products/${req.params.productId}/files`);
    }

    res.render('admin/productFiles', {
      title: 'Edit Product File',
      product,
      files,
      editingFile,
      fileForm: editingFile,
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin product file edit load error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load this file for editing.',
    });
  }
});

router.post('/products/:productId/files/:fileId/edit', adminAuth, async (req, res) => {
  try {
    const file = await ProductFile.findOne({ _id: req.params.fileId, product_id: req.params.productId });
    if (!file) {
      return res.redirect(`/admin/products/${req.params.productId}/files`);
    }

    const fileForm = parseFilePayload(req.body);
    const product = await Product.findById(req.params.productId);
    const effectivePrice = Object.hasOwn(fileForm, 'file_price') ? fileForm.file_price : file.file_price;
    if (product?.import_source_key && fileForm.active && !(effectivePrice > 0)) {
      return res.redirect(buildRedirectUrl(`/admin/products/${product._id}/files`, 'Set a positive file price before activating this imported file.', 'error'));
    }

    await ProductFile.updateOne(
      { _id: file._id, product_id: req.params.productId },
      { $set: fileForm },
      { runValidators: true }
    );
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/files`, 'Pattern file updated successfully.'));
  } catch (err) {
    logError('Admin product file update error:', err);
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/files`, 'Could not update pattern file.', 'error'));
  }
});

router.post('/products/:productId/files/:fileId/toggle', adminAuth, async (req, res) => {
  try {
    const file = await ProductFile.findById(req.params.fileId);
    if (!file) {
      return res.redirect(`/admin/products/${req.params.productId}/files`);
    }

    const product = await Product.findById(req.params.productId);
    if (product?.import_source_key && !file.active && !(file.file_price > 0)) {
      return res.redirect(buildRedirectUrl(`/admin/products/${product._id}/files`, 'Set a positive file price before activating this imported file.', 'error'));
    }

    file.active = !file.active;
    await file.save();
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/files`, `Pattern file ${file.active ? 'activated' : 'deactivated'} successfully.`));
  } catch (err) {
    logError('Admin product file toggle error:', err);
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/files`, 'Could not update file status.', 'error'));
  }
});

router.get('/products/:productId/addons', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.productId).lean();
    if (!product) {
      return res.redirect('/admin/products');
    }

    const addons = await Addon.find({ product_id: req.params.productId }).sort({ createdAt: -1 }).lean();
    res.render('admin/productAddons', {
      title: 'Manage Product Add-ons',
      product,
      addons,
      editingAddon: null,
      addonForm: { active: true },
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin product addons load error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load product add-ons.',
    });
  }
});

router.post('/products/:productId/addons', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.productId);
    if (!product) {
      return res.redirect('/admin/products');
    }

    const addonForm = parseAddonPayload(req.body);
    await Addon.create({
      product_id: product._id,
      ...addonForm,
    });

    res.redirect(buildRedirectUrl(`/admin/products/${product._id}/addons`, 'Add-on added successfully.'));
  } catch (err) {
    logError('Admin product add-on create error:', err);
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/addons`, 'Could not add add-on.', 'error'));
  }
});

router.get('/products/:productId/addons/:addonId/edit', adminAuth, async (req, res) => {
  try {
    const [product, addons, editingAddon] = await Promise.all([
      Product.findById(req.params.productId).lean(),
      Addon.find({ product_id: req.params.productId }).sort({ createdAt: -1 }).lean(),
      Addon.findById(req.params.addonId).lean(),
    ]);

    if (!product || !editingAddon) {
      return res.redirect(`/admin/products/${req.params.productId}/addons`);
    }

    res.render('admin/productAddons', {
      title: 'Edit Product Add-on',
      product,
      addons,
      editingAddon,
      addonForm: editingAddon,
      message: req.query.message || null,
      messageType: req.query.messageType || 'success',
      formatCurrency,
    });
  } catch (err) {
    logError('Admin product add-on edit load error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load this add-on for editing.',
    });
  }
});

router.post('/products/:productId/addons/:addonId/edit', adminAuth, async (req, res) => {
  try {
    const addon = await Addon.findById(req.params.addonId);
    if (!addon) {
      return res.redirect(`/admin/products/${req.params.productId}/addons`);
    }

    Object.assign(addon, parseAddonPayload(req.body));
    await addon.save();
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/addons`, 'Add-on updated successfully.'));
  } catch (err) {
    logError('Admin product add-on update error:', err);
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/addons`, 'Could not update add-on.', 'error'));
  }
});

router.post('/products/:productId/addons/:addonId/toggle', adminAuth, async (req, res) => {
  try {
    const addon = await Addon.findById(req.params.addonId);
    if (!addon) {
      return res.redirect(`/admin/products/${req.params.productId}/addons`);
    }

    addon.active = !addon.active;
    await addon.save();
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/addons`, `Add-on ${addon.active ? 'activated' : 'deactivated'} successfully.`));
  } catch (err) {
    logError('Admin product add-on toggle error:', err);
    res.redirect(buildRedirectUrl(`/admin/products/${req.params.productId}/addons`, 'Could not update add-on status.', 'error'));
  }
});

router.get('/orders', adminAuth, async (req, res) => {
  try {
    const ordersRaw = await Order.find().sort({ createdAt: -1 }).lean();

    const orders = await Promise.all(ordersRaw.map(async (o) => {
      const customer = await Customer.findById(o.customer_id).lean().catch(() => null);
      const payment = await Payment.findOne({ order_id: o._id }).lean().catch(() => null);
      return {
        id: o._id.toString(),
        customer_name: o.customer_snapshot?.name || customer?.name || 'Unknown',
        customer_email: o.customer_snapshot?.email || customer?.email || '',
        customer_phone: o.customer_snapshot?.phone || customer?.phone || '',
        customer_address: [o.shipping_address,o.shipping_city,o.shipping_state,o.delivery_pincode].filter(Boolean).join(', '),
        courier_name: o.courier_name || '',dispatch_location:o.dispatch_location || '',
        has_physical:o.items?.some(item=>Number(item.physical_quantity || 0)>0 || Number(item.trial_quantity || 0)>0),
        delivery_flow_version:o.delivery_flow_version,
        shipping_payment_status:o.shipping_payment_status || 'not_applicable',
        courier_booking_status:o.courier_booking_status || 'not_required',
        order_status: o.order_status,
        payment_status: o.payment_status || (payment && payment.payment_status) || 'unpaid',
        grand_total: o.grand_total || 0,
        createdAt: o.createdAt,
      };
    }));

    const search = String(req.query.search || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim().toLowerCase();
    const paymentStatus = String(req.query.payment || '').trim().toLowerCase();
    const filteredOrders = orders.filter((order) => {
      const matchesSearch = !search || [order.id, order.customer_name, order.customer_email].some(value => String(value || '').toLowerCase().includes(search));
      return matchesSearch && (!status || String(order.order_status).toLowerCase() === status) && (!paymentStatus || String(order.payment_status).toLowerCase() === paymentStatus);
    });

    res.render('admin/orders', {
      title: 'Manage Orders',
      orders: filteredOrders,
      filters: { search: req.query.search || '', status: req.query.status || '', payment: req.query.payment || '' },
      formatCurrency,
    });
  } catch (err) {
    logError('Admin orders list error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load orders right now.',
    });
  }
});

router.post('/products/:id/delete', adminAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.redirect('/admin/products');
    if (product.active) return res.redirect(buildRedirectUrl('/admin/products', 'Deactivate the product before deleting it.', 'error'));
    const usedByOrder = await Order.exists({ 'items.product_id': product._id });
    if (usedByOrder) return res.redirect(buildRedirectUrl('/admin/products', 'This product is referenced by an order and cannot be deleted.', 'error'));
    await Promise.all([ProductFile.deleteMany({ product_id: product._id }), Addon.deleteMany({ product_id: product._id }), product.deleteOne()]);
    return res.redirect(buildRedirectUrl('/admin/products', 'Inactive product deleted safely.'));
  } catch (err) {
    logError('Admin product delete error:', err);
    return res.redirect(buildRedirectUrl('/admin/products', 'Could not delete product.', 'error'));
  }
});

router.get('/orders-export.csv', adminAuth, async (req, res) => {
  try {
    const orders = await Order.find().populate('customer_id').sort({ createdAt: -1 }).lean();
    const { csvCell } = require('../services/businessValidation');
    const rows = [['Order ID','Customer','Email','Phone','Pincode','Subtotal','Courier Charge','GST','Grand Total','Payment Status','Order Status','Razorpay Reference','Date']];
    orders.forEach(order => rows.push([order._id,order.customer_id?.name,order.customer_id?.email,order.customer_id?.phone,order.delivery_pincode,order.subtotal,order.delivery_charge,order.tax_amount,order.grand_total,order.payment_status,order.order_status,order.payment_reference,order.createdAt]));
    res.type('text/csv').attachment('orders.csv').send(rows.map(row => row.map(csvCell).join(',')).join('\n'));
  } catch (error) { logError('Order CSV export error:', error); res.status(500).send('Unable to export orders.'); }
});

// Order detail
router.get('/orders/:id', adminAuth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('customer_id')
      .populate('items.product_id')
      .lean();

    if (!order) {
      return res.status(404).render('error', { title: 'Not Found', message: 'Order not found.' });
    }

    const payment = await Payment.findOne({ order_id: order._id }).lean().catch(() => null);
    require('../middleware/learningForms').fresh(req,res);

    res.locals.downloadCsrf = require('../services/sessionFormTokens').issue(req,'download-reissue');
    res.render('admin/order_detail', {
      title: `Order ${order._id}`,
      order,
      customer: order.customer_id || null,
      payment,
      couriers:await require('../models/mongo/Courier').find().sort({priority:1,name:1}).lean(),
      formatCurrency,
    });
  } catch (err) {
    logError('Admin order detail error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load order.' });
  }
});

// Update order status
router.post('/orders/:id/status', adminAuth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).redirect('/admin/orders');

    const { status } = req.body;
    if(status==='shipped')return res.redirect(303,`/admin/orders/${order._id}#fulfilment`);
    if (['pending','confirmed','processing','completed','shipped','delivered','cancelled'].includes(status) && order.order_status!==status) {
      order.notification_jobs ||= [];
      order.notification_jobs.push(require('../services/notificationService').statusJob(status));
      order.order_status = status;
      await order.save();
      if (status === 'cancelled') {
        await require('../services/rewardPointsService').reverseForOrder(order, 'Order cancelled');
        await require('../services/phase6Service').reverseSampleCreditForOrder(order).catch(() => {});
      }
      await require('../services/notificationService').safeFlush('product_order',order._id);
    }

    res.redirect(`/admin/orders/${order._id}`);
  } catch (err) {
    logError('Admin order status update error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to update order status.' });
  }
});

router.post('/orders/:id/refund', adminAuth, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).redirect('/admin/orders');
    if (order.payment_status === 'paid') {
      order.payment_status = 'refunded';
      order.refunded_at = new Date();
      order.order_status = 'cancelled';
      order.shipping_status = 'Cancelled';
      await order.save();
      await require('../services/rewardPointsService').reverseForOrder(order, 'Order refunded');
      await require('../services/phase6Service').reverseSampleCreditForOrder(order).catch(() => {});
    }
    return res.redirect(`/admin/orders/${order._id}`);
  } catch (err) {
    logError('Admin order refund error:', err);
    return res.status(500).render('error', { title: 'Admin Error', message: 'Unable to mark order refunded.' });
  }
});


// Reissue 24-hour download link
router.post('/orders/:id/reissue-download', adminAuth, async (req, res, next) => {
  if (!require('../services/sessionFormTokens').valid(req,'download-reissue',req.body?._csrf)) return res.status(403).send('Reload the order page and try again.');
  try {
    const delivery = require('../services/digitalDeliveryService');
    const updated = await delivery.reissue(req.params.id);
    if (!updated) return res.status(400).redirect(`/admin/orders/${req.params.id}`);
    res.redirect(303, `/admin/orders/${req.params.id}`);
  } catch(e) { next(e); }
});

router.get('/payments', adminAuth, async (req, res) => {
  try {
    const paymentFilter = String(req.query.status || '').trim().toLowerCase();
    const paymentsRaw = await Payment.find(paymentFilter ? { payment_status: paymentFilter } : {}).sort({ createdAt: -1 }).lean();

    const payments = await Promise.all(paymentsRaw.map(async (p) => {
      const order = await Order.findById(p.order_id).lean().catch(() => null);
      const customer = order ? await Customer.findById(order.customer_id).lean().catch(() => null) : null;
      return {
        id: p._id.toString(),
        order_id: p.order_id ? String(p.order_id) : null,
        customer_name: customer ? customer.name : (order ? 'Unknown' : ''),
        customer_email: customer ? customer.email : '',
        payment_provider: p.payment_provider,
        payment_status: p.payment_status,
        amount: p.amount,
        currency: p.currency || 'INR',
        createdAt: p.createdAt,
      };
    }));

    res.render('admin/payments', {
      title: 'Manage Payments',
      payments,
      formatCurrency,
      selectedStatus: paymentFilter,
    });
  } catch (err) {
    logError('Admin payments list error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load payments right now.',
    });
  }
});

// Payment detail
router.get('/payments/:id', adminAuth, async (req, res) => {
  try {
    const payment = await Payment.findById(req.params.id).lean();
    if (!payment) return res.status(404).render('error', { title: 'Not Found', message: 'Payment not found.' });

    const order = payment.order_id ? await Order.findById(payment.order_id).lean().catch(() => null) : null;
    const customer = order ? await Customer.findById(order.customer_id).lean().catch(() => null) : null;

    res.render('admin/payment_detail', {
      title: `Payment ${payment._id}`,
      payment,
      order,
      customer,
      formatCurrency,
    });
  } catch (err) {
    logError('Admin payment detail error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load payment.' });
  }
});

// Customers list
router.get('/customers', adminAuth, async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const customerQuery = search ? { $or: [{ name: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }, { email: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }, { phone: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }] } : {};
    const customersRaw = await Customer.find(customerQuery).sort({ createdAt: -1 }).lean();

    const customers = await Promise.all(customersRaw.map(async (c) => {
      const orders = await Order.find({ customer_id: c._id }).lean().catch(() => []);
      const orderCount = orders.length;
      const totalPurchase = orders.reduce((sum, o) => sum + (o.grand_total || 0), 0);
      return {
        id: c._id.toString(),
        name: c.name,
        email: c.email,
        phone: c.phone || '',
        createdAt: c.createdAt,
        orderCount,
        totalPurchase,
        address: c.address || '', city: c.city || '', state: c.state || '', postal_code: c.postal_code || '',
        lastOrderDate: orders.sort((a,b) => new Date(b.createdAt)-new Date(a.createdAt))[0]?.createdAt || null,
      };
    }));

    res.render('admin/customers', {
      title: 'Manage Customers',
      customers,
      formatCurrency,
      search,
    });
  } catch (err) {
    logError('Admin customers list error:', err);
    res.status(500).render('error', {
      title: 'Admin Error',
      message: 'Unable to load customers right now.',
    });
  }
});

// Customer detail
router.get('/customers/:id', adminAuth, async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) return res.status(404).render('error', { title: 'Not Found', message: 'Customer not found.' });

    const ordersRaw = await Order.find({ customer_id: customer._id }).sort({ createdAt: -1 }).lean();
    const orders = await Promise.all(ordersRaw.map(async (o) => {
      const payment = await Payment.findOne({ order_id: o._id }).lean().catch(() => null);
      return {
        id: o._id.toString(),
        createdAt: o.createdAt,
        grand_total: o.grand_total || 0,
        order_status: o.order_status,
        payment_status: o.payment_status || (payment && payment.payment_status) || 'unpaid',
      };
    }));

    const totalOrders = orders.length;
    const totalPurchase = orders.reduce((sum, o) => sum + (o.grand_total || 0), 0);

    res.render('admin/customer_detail', {
      title: `Customer ${customer.name}`,
      customer,
      orders,
      totalOrders,
      totalPurchase,
      formatCurrency,
    });
  } catch (err) {
    logError('Admin customer detail error:', err);
    res.status(500).render('error', { title: 'Admin Error', message: 'Unable to load customer.' });
  }
});

module.exports = router;
