const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const delivery = require('./digitalDeliveryService');
const validation = require('./digitalUploadValidation');
const pdfPreview = require('./pdfPreviewService');
const Product = require('../models/mongo/Product');
const ProductFile = require('../models/mongo/ProductFile');

async function stage(productId, body, file) {
  const product = await Product.findById(productId).select('+editor_draft +editor_documents');
  if (!product) throw Object.assign(new Error('Product not found'), { status: 404 });
  const format = String(body.format || ''), pattern = body.purpose === 'pattern';
  const size = String(body.size || '');
  const previewOnly = body.purpose === 'preview_pdf';
  const previewUploadSlots = new Set(['physical_pdf', 'optimized_marker_pdf', 'soft_copy_preview_pdf', 'measurement_sample_pdf', 'techpack_sample_pdf']);
  let ext;
  if (pattern) {
    const draftAllowed = [
      ...(product.editor_draft?.available_sizes || product.available_sizes || []),
      ...((product.editor_draft?.size_configs || product.size_configs || []).map(s => s.alpha))
    ];
    const dual = require('./dualSizeService');
    const matched = draftAllowed.some(s => dual.isSizeMatch(s, size, format, product.editor_draft || product));
    if (!['dxf','hpgl','plt','pdf'].includes(format) || !matched) throw Object.assign(new Error('Choose a saved draft size and format.'), { status: 400 });
    ext = validation.validate(file.originalname, file.buffer, format, file.mimetype, 30 * 1024 * 1024);
  } else if (previewOnly && previewUploadSlots.has(format)) {
    ext = validation.validate(file.originalname, file.buffer, 'pdf', file.mimetype, 50 * 1024 * 1024);
  } else if (validation.COMPANION_SLOTS.has(format)) ext = await validation.validateCompanion(file.originalname, file.buffer, format, file.mimetype);
  else if (format === 'measurement') ext = await validation.validateMeasurement(file.originalname, file.buffer, file.mimetype);
  else if (['techpack','marker'].includes(format)) ext = validation.validate(file.originalname, file.buffer, format, file.mimetype);
  else throw Object.assign(new Error('Choose a supported document slot.'), { status: 400 });
  await fs.mkdir(delivery.root(), { recursive: true });
  const name = crypto.randomBytes(24).toString('hex') + ext;
  const destination = path.join(await delivery.privateRoot(), name);
  await fs.writeFile(destination, file.buffer, { flag: 'wx', mode: 0o600 });
  const entry = { id: crypto.randomBytes(12).toString('hex'), format, size: pattern ? size : '', pattern, previewOnly, file: name, original_name: file.originalname, file_type: ext.slice(1) };

  let previewResult = null;
  const previewMapping = ext === '.pdf' ? pdfPreview.mapUploadSlot(format) : null;
  if (previewMapping) {
    try {
      previewResult = await pdfPreview.generateFromPdf(file.buffer, {
        slot: previewMapping.slot,
        mode: previewMapping.mode,
        sourceName: file.originalname,
        sourceSlot: format,
        sourceFile: name
      });
    } catch (convError) {
      previewResult = {
        status: 'failed',
        preview_image: '',
        source_name: String(file.originalname || '').slice(0, 240),
        source_slot: format,
        source_file: name,
        sample_mode: previewMapping.mode,
        error: convError.message || 'PDF preview conversion failed.',
        updated_at: new Date().toISOString()
      };
    }
  }

  try {
    // Atomic slot replacement avoids losing another upload submitted concurrently.
    const updates = [];
    if (!previewOnly) {
      updates.push({
        editor_documents: { $concatArrays: [
          { $filter: { input: { $ifNull: ['$editor_documents', []] }, as: 'entry', cond: { $not: [{ $and: [{ $eq: ['$$entry.format', { $literal: format }] }, { $eq: ['$$entry.size', { $literal: entry.size }] }] }] } } },
          { $literal: [entry] }
        ] }
      });
    }
    if (previewMapping && previewResult) {
      updates.push({
        editor_draft: {
          $mergeObjects: [
            { $ifNull: ['$editor_draft', {}] },
            {
              pdf_previews: {
                $mergeObjects: [
                  { $ifNull: ['$editor_draft.pdf_previews', {}] },
                  { [previewMapping.slot]: { $literal: previewResult } }
                ]
              }
            }
          ]
        }
      });
    }
    if (updates.length) {
      await Product.updateOne({ _id: productId }, updates.map(setObj => ({ $set: setObj })), { updatePipeline: true });
    }
  } catch (error) { await fs.unlink(destination).catch(() => {}); throw error; }
  return {
    success: true,
    staged: true,
    mapped: pattern,
    format,
    size,
    fileId: entry.id,
    fileName: entry.original_name,
    fileType: entry.file_type,
    badgeText: 'DRAFT / ' + format.toUpperCase(),
    badgeClass: 'file-badge--pdf',
    preview: previewMapping && previewResult ? { slot: previewMapping.slot, status: previewResult.status, sample_mode: previewResult.sample_mode, error: previewResult.error } : null
  };
}

async function publish(product, { syncTechPackPrice = false, syncMeasurementPrice = false } = {}) {
  const dual = require('./dualSizeService');
  const hasPerSizeDigital = Boolean(product.digital_file_map?.length) || (product.editor_documents || []).some(d => d.pattern);
  const usesMappedDigital = (dual.isShirt(product) || dual.hasExplicitConfigs(product)) && (hasPerSizeDigital || !product.digital_file);
  if (usesMappedDigital && product.pattern_options?.printable !== false && (product.available_sizes || []).length > 0) {
    const candidate = product.toObject ? product.toObject() : {...product};
    candidate.digital_file_map = [...(product.digital_file_map || [])];
    for (const entry of product.editor_documents || []) if (entry.pattern) {
      candidate.digital_file_map = candidate.digital_file_map.filter(row => row.format !== entry.format || !dual.isSizeMatch(row.size, entry.size, entry.format, candidate));
      candidate.digital_file_map.push(entry);
    }
    const missing = [];
    for (const size of product.available_sizes || []) {
      const formats = await delivery.availableBundleFormats(candidate, [size]);
      if (!formats.length || await delivery.validateSelection(candidate, [], {quantity:1, selected_sizes:[size], selected_formats:formats})) missing.push(size);
    }
    if (missing.length) throw new Error('Digital sizes missing approved private files: ' + missing.join(', '));
  }
  for (const entry of product.editor_documents || []) {
    if (!await delivery.filePath(entry.file)) throw new Error('A draft document is missing. Upload it again before publishing.');
  }
  for (const entry of product.editor_documents || []) {
    if (entry.pattern) {
      product.digital_file_map = [...(product.digital_file_map || []).filter(item => item.format !== entry.format || !require('./dualSizeService').isSizeMatch(item.size, entry.size, entry.format, product)), { format: entry.format, size: entry.size, file: entry.file, original_name: entry.original_name }];
    } else {
      const purpose = /^techpack(?:_|$)/.test(entry.format) ? 'tech_pack' : 'specs';
      const isMeas = entry.format === 'measurement' || entry.format === 'measurement_pdf';
      const defaultPrice = purpose === 'tech_pack'
        ? Number(product.tech_pack_price || 0)
        : (isMeas && product.measurement_standard_price != null ? Number(product.measurement_standard_price) : 0);
      await ProductFile.findOneAndUpdate({ product_id: product._id, upload_slot: entry.format }, {
        $set: { file_name: entry.original_name, file_type: entry.file_type, purpose, digital_file: entry.file, active: true },
        $setOnInsert: {
          file_price: defaultPrice,
          ...(isMeas && product.measurement_large_price != null ? { large_size_file_price: Number(product.measurement_large_price), price_per_selected_size: true } : {})
        }
      }, { upsert: true, runValidators: true });
    }
  }
  if (syncTechPackPrice) {
    // Publish only an explicitly supplied/saved draft price. Never migrate legacy prices on read.
    await ProductFile.updateMany({ product_id: product._id, $or: [
      { upload_slot: { $in: ['techpack', 'techpack_pdf', 'techpack_zip'] } },
      { purpose: 'tech_pack', upload_slot: { $exists: false } }
    ] }, { $set: { file_price: product.tech_pack_price } }, { runValidators: true });
  }
  if (syncMeasurementPrice && product.measurement_standard_price != null) {
    const measSet = { file_price: Number(product.measurement_standard_price), price_per_selected_size: true };
    if (product.measurement_large_price != null) measSet.large_size_file_price = Number(product.measurement_large_price);
    await ProductFile.updateMany({ product_id: product._id, $or: [
      { upload_slot: { $in: ['measurement', 'measurement_pdf'] } },
      { purpose: 'specs', upload_slot: { $exists: false } }
    ] }, { $set: measSet }, { runValidators: true });
  }
  product.editor_documents = undefined;
}
module.exports = { stage, publish };
