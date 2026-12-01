const express = require('express');
const router = express.Router();
const { listProducts, productDetails, searchProductsApi } = require('../controllers/productsController');

router.get(['/api/products/search', '/products/search'], searchProductsApi);
router.get(['/products', '/patterns'], listProducts);
router.get(['/product/:slug', '/products/:slug'], productDetails);
router.get(['/product/:slug/sample-preview/:slot', '/products/:slug/sample-preview/:slot'], async (req, res, next) => {
  try {
    const pdfPreview = require('../services/pdfPreviewService');
    const slot = String(req.params.slot || '').toLowerCase();
    if (!pdfPreview.PREVIEW_SLOT_MAP.has(slot)) return res.sendStatus(404);
    const Product = require('../models/mongo/Product');
    const product = await Product.findOne({
      slug: String(req.params.slug || '').trim(),
      ...require('../services/patternOptions').publicFilter
    }).lean();
    if (!product) return res.sendStatus(404);
    const entry = product.pdf_previews?.[slot];
    if (!entry || entry.status !== 'generated') return res.sendStatus(404);
    const file = await pdfPreview.previewFilePath(entry.preview_image);
    if (!file) return res.sendStatus(404);
    res.set('Content-Type', 'image/png');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'no-store');
    return res.sendFile(file);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
