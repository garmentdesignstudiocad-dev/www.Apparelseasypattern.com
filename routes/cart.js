const { logError } = require('../services/safeLog');
const express = require('express');
const router = express.Router();

const Product = require('../models/mongo/Product');
const ProductFile = require('../models/mongo/ProductFile');
const Addon = require('../models/mongo/Addon');
const validation = require('../services/commerceValidation');
const pricing = require('../services/orderPricing');

function ensureCart(req) {
  if (!Array.isArray(req.session.cart)) {
    req.session.cart = [];
  }

  return req.session.cart;
}


// =====================================================
// CART PAGE
// =====================================================

router.get('/cart', async (req, res, next) => {
  try {
  const cart = await require('../services/refreshTechPackCart')(ensureCart(req));
  const DeliverySettings = require('../models/mongo/DeliverySettings');
  const rewardService = require('../services/rewardPointsService');
  const profitService = require('../services/profitProtectionService');
  const [deliverySettings, rewardSettings, profitSettings] = await Promise.all([
    DeliverySettings.findOne({ key: 'default' }).lean(),
    rewardService.getSettings(),
    profitService.getSettings()
  ]);
  const prods = cart.length
    ? await Product.find({ _id: { $in: cart.map(i => i.product_id).filter(Boolean) } }).lean()
    : [];
  const prodsMap = new Map(prods.map(p => [String(p._id), p]));
  const bundleEstimate = profitService.calculateBundleSavings({ items: cart, productsById: prodsMap, settings: profitSettings });

  res.render('cart', {
    title: 'Cart',
    cart,
    gstRate: await pricing.taxRate(),
    freeDeliveryEnabled: deliverySettings ? deliverySettings.free_delivery_enabled !== false : true,
    freeDeliveryThreshold: Number(deliverySettings?.free_delivery_threshold ?? 15000),
    rewardSettings,
    profitSettings,
    bundleEstimate
  });
  } catch(error) { next(error); }
});

router.get('/cart/count', (req, res) => {
  const cart = ensureCart(req);
  const count = cart.reduce((total, item) => total + Math.max(1, Number(item.quantity) || 1), 0);
  res.json({ count });
});


// =====================================================
// ADD TO CART
// =====================================================

router.post('/cart/add', async (req, res) => {

  try {

    const {
      product_id,
      files = [],
      addons = [],
      quantity = 1,
      physical_quantity = 0,
      trial_quantity = 0
    } = req.body;


    if(!validation.id(product_id) || !validation.ids(files) || !validation.ids(addons) || !validation.quantities(req.body)) return res.status(400).json({error:'Select a valid product, options and whole-number quantities.'});
    const product = await Product.findById(product_id).select('+digital_file +digital_file_map').lean();

    if (!product || product.active === false) {
      return res.status(400).json({
        error: 'Product not found'
      });
    }


    // Selected files
    const selectedFiles =
      Array.isArray(files)
        ? await ProductFile.find({
            _id: { $in: files },
            product_id: product._id,
            active: true
          }).select('+digital_file').lean()
        : [];


    // Selected addons
    const selectedAddons =
      Array.isArray(addons)
        ? await Addon.find({
            _id: { $in: addons },
            product_id: product._id,
            active: true
          }).lean()
        : [];


    if(selectedFiles.length!==files.length || selectedAddons.length!==addons.length) return res.status(400).json({error:'One or more selected options are unavailable for this product.'});
    const optionError=require('../services/patternOptions').validate(product,selectedFiles,req.body);
    if(optionError)return res.status(400).json({error:optionError});
    const deliveryError=await require('../services/digitalDeliveryService').validateSelection(product,selectedFiles,req.body);
    if(deliveryError)return res.status(400).json({error:deliveryError});
    const unitPrice =
      Number(product.base_price || 0);


    const qty =
      Math.max(
        0,
        Number(quantity ?? 1)
      );


    const physicalQty =
      Math.max(
        0,
        Number(physical_quantity || 0)
      );


    const trialQty =
      Math.max(
        0,
        Number(trial_quantity || 0)
      );


    const physicalPrice =
      Number(product.physical_price || 0);


    const trialPrice =
      Number(product.trial_price || 0);


    const itemUnitTotal = pricing.itemPrice(product, selectedFiles, selectedAddons, req.body).unit;


    const itemTotal = pricing.itemPrice(product, selectedFiles, selectedAddons, req.body).total;


    const cart = ensureCart(req);


    const cartItem = {

      id:
        Date.now().toString() +
        Math.random()
          .toString(36)
          .substring(2, 8),

      product_id:
        product._id.toString(),

      name:
        product.name,
      product_type: product.product_type,
      category: product.category,
      size_configs: Array.isArray(product.size_configs) && product.size_configs.length ? product.size_configs : undefined,
      size_labels: require('../services/dualSizeService').snapshotSizeLabels(product, [...(req.body.selected_sizes || []), ...(req.body.physical_sizes || []), ...Object.keys(req.body.trial_sizes || {})]),
      selected_formats: req.body.printable_selected !== false && Array.isArray(req.body.selected_sizes) && req.body.selected_sizes.length
        ? (await require('../services/digitalDeliveryService').availableBundleFormats(product, req.body.selected_sizes)).length > 0
          ? await require('../services/digitalDeliveryService').availableBundleFormats(product, req.body.selected_sizes)
          : (Array.isArray(req.body.selected_formats) ? [...new Set(req.body.selected_formats.filter(f => ['dxf','hpgl','plt','pdf'].includes(f)))] : [])
        : (Array.isArray(req.body.selected_formats) ? [...new Set(req.body.selected_formats.filter(f => ['dxf','hpgl','plt','pdf'].includes(f)))] : []),
      selected_sizes: req.body.selected_sizes || [],
      trial_sizes: req.body.trial_sizes && typeof req.body.trial_sizes === 'object' ? req.body.trial_sizes : null,
      physical_sizes: req.body.physical_sizes || [],
      mini_marker_sizes: Array.isArray(req.body.mini_marker_sizes) ? req.body.mini_marker_sizes : undefined,
      printable_selected: req.body.printable_selected !== false,
      additional_size_price: Number(product.additional_size_price || 0),

      slug:
        product.slug,

      unit_price:
        unitPrice,

      physical_price:
        physicalPrice,

      trial_price:
        trialPrice,

      selected_files:
        selectedFiles.map(file => ({
          id:
            file._id.toString(),

          file_name:
            file.file_name,
          file_type: file.file_type,

          file_price:
            require('../services/markerOptions').filePrice(product,selectedFiles,file),
          large_size_file_price: file.large_size_file_price != null ? Number(file.large_size_file_price) : null,
          price_per_selected_size: !require('../services/markerOptions').isMarker(file) && file.price_per_selected_size === true
        })),

      selected_addons:
        selectedAddons.map(addon => ({
          id:
            addon._id.toString(),

          name:
            addon.name,

          price:
            Number(addon.price || 0)
        })),

      quantity:
        qty,

      physical_quantity:
        physicalQty,

      trial_quantity:
        trialQty,

      itemUnitTotal:
        itemUnitTotal,

      total:
        itemTotal
    };


    const trialError = require('../services/trialQuantity').validateItems([...cart, cartItem]);
    if (trialError) return res.status(400).json({error:trialError});
    cart.push(cartItem);


    req.session.cart = cart;


    // Make sure session is saved before response
    req.session.save(err => {

      if (err) {

        logError('Session save error:', err);

        return res.status(500).json({
          error: 'Could not save cart'
        });

      }


      return res.json({
        ok: true,
        cartCount: cart.length
      });

    });


  } catch (err) {

    logError('Cart add error:', err);

    res.status(500).json({
      error: 'Could not add to cart'
    });

  }

});


// =====================================================
// UPDATE CART
// =====================================================

router.post('/cart/update', async (req, res) => {

  try {
    if(!validation.quantities(req.body)) return res.status(400).json({error:'Enter valid whole-number quantities.'});

    const {
      itemId,
      quantity,
      physical_quantity,
      trial_quantity
    } = req.body;


    const cart =
      ensureCart(req);


    const index =
      cart.findIndex(
        item =>
          String(item.id) ===
          String(itemId)
      );


    if (index === -1) {

      return res.status(404).json({
        error: 'Item not found'
      });

    }


    const item = { ...cart[index] };


    item.quantity =
      Math.max(
        0,
        Number(
          quantity ?? item.quantity
        )
      );


    item.physical_quantity =
      Math.max(
        0,
        Number(
          physical_quantity ??
          item.physical_quantity
        )
      );


    item.trial_quantity = Number(trial_quantity ?? item.trial_quantity);
    if (req.body.trial_sizes && typeof req.body.trial_sizes === 'object') {
      item.trial_sizes = req.body.trial_sizes;
    }


    if(!validation.quantities(item)) return res.status(400).json({error:'Keep at least one digital, physical or trial item. Remove the row to remove all items.'});
    const currentProduct = await Product.findById(item.product_id).lean();
    if(!currentProduct || currentProduct.active===false) return res.status(400).json({error:'Product is unavailable.'});
    const currentFiles = await ProductFile.find({_id:{$in:item.selected_files.map(f=>f.id)},product_id:item.product_id,active:true}).lean();
    const currentAddons = await Addon.find({_id:{$in:item.selected_addons.map(a=>a.id)},product_id:item.product_id,active:true}).lean();
    if(currentFiles.length!==item.selected_files.length || currentAddons.length!==item.selected_addons.length) return res.status(400).json({error:'An option is unavailable. Remove and re-add this product.'});
    const optionError=require('../services/patternOptions').validate(currentProduct,currentFiles,item);
    if(optionError)return res.status(400).json({error:optionError});
    item.selected_files = currentFiles.map(file => ({
      id: file._id.toString(),
      file_name: file.file_name,
      file_type: file.file_type,
      file_price: require('../services/markerOptions').filePrice(currentProduct,currentFiles,file),
      large_size_file_price: file.large_size_file_price != null ? Number(file.large_size_file_price) : null,
      price_per_selected_size: !require('../services/markerOptions').isMarker(file) && file.price_per_selected_size === true
    }));
    item.itemUnitTotal = pricing.itemPrice(currentProduct,currentFiles,currentAddons,item).unit;
    item.total = pricing.itemPrice(currentProduct,currentFiles,currentAddons,item).total;

    const trialError = require('../services/trialQuantity').validateItems(cart.map((row, i) => i === index ? item : row));
    if (trialError) return res.status(400).json({error:trialError});
    cart[index] = item;
    req.session.cart =
      cart;


    req.session.save(err => {

      if (err) {

        logError('Session save error:', err);

        return res.status(500).json({
          error: 'Could not save cart'
        });

      }


      res.json({
        ok: true,
        item
      });

    });


  } catch (err) {

    logError('Cart update error:', err);

    res.status(500).json({
      error: 'Could not update cart'
    });

  }

});


// =====================================================
// REMOVE ITEM
// =====================================================

router.post('/cart/remove', (req, res) => {

  try {

    const {
      itemId
    } = req.body;


    const cart =
      ensureCart(req);


    const index =
      cart.findIndex(
        item =>
          String(item.id) ===
          String(itemId)
      );


    if (index === -1) {

      return res.status(404).json({
        error: 'Item not found'
      });

    }


    cart.splice(index, 1);


    req.session.cart =
      cart;


    req.session.save(err => {

      if (err) {

        logError('Session save error:', err);

        return res.status(500).json({
          error: 'Could not save cart'
        });

      }


      res.json({
        ok: true,
        cartCount: cart.length
      });

    });


  } catch (err) {

    logError('Cart remove error:', err);

    res.status(500).json({
      error: 'Could not remove item'
    });

  }

});


module.exports = router;
