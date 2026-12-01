'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const PREVIEW_SLOTS = [
  { key: 'soft_copy', label: 'Digital Soft Copy Pattern', allowPublicSafeSample: false },
  { key: 'physical', label: 'Physical Pattern Hard Copy', allowPublicSafeSample: false },
  { key: 'measurement', label: 'Basic Measurement Chart', allowPublicSafeSample: true },
  { key: 'tech_pack', label: 'Basic Construction Tech Pack', allowPublicSafeSample: true },
  { key: 'mini_marker', label: 'Fabric Consumption Mini Marker', allowPublicSafeSample: false },
  { key: 'optimized_marker', label: 'Optimized / Custom Mini Marker', allowPublicSafeSample: false }
];

const PREVIEW_SLOT_MAP = new Map(PREVIEW_SLOTS.map(s => [s.key, s]));

const UPLOAD_TO_PREVIEW = {
  pdf: { slot: 'soft_copy', mode: 'partial_watermarked' },
  dxf_pdf: { slot: 'soft_copy', mode: 'partial_watermarked' },
  hpgl_pdf: { slot: 'soft_copy', mode: 'partial_watermarked' },
  plt_pdf: { slot: 'soft_copy', mode: 'partial_watermarked' },
  soft_copy_preview_pdf: { slot: 'soft_copy', mode: 'partial_watermarked' },
  physical_pdf: { slot: 'physical', mode: 'partial_watermarked' },
  measurement: { slot: 'measurement', mode: 'partial_watermarked' },
  measurement_pdf: { slot: 'measurement', mode: 'partial_watermarked' },
  basic_measurement_pdf: { slot: 'measurement', mode: 'partial_watermarked' },
  measurement_sample_pdf: { slot: 'measurement', mode: 'public_safe_sample' },
  techpack: { slot: 'tech_pack', mode: 'partial_watermarked' },
  techpack_pdf: { slot: 'tech_pack', mode: 'partial_watermarked' },
  techpack_sample_pdf: { slot: 'tech_pack', mode: 'public_safe_sample' },
  marker: { slot: 'mini_marker', mode: 'partial_watermarked' },
  marker_pdf: { slot: 'mini_marker', mode: 'partial_watermarked' },
  optimized_marker_pdf: { slot: 'optimized_marker', mode: 'partial_watermarked' }
};

const SOURCE_SLOTS_BY_PREVIEW = {
  soft_copy: { patternFormats: ['pdf'], productFileSlots: ['dxf_pdf', 'hpgl_pdf', 'plt_pdf', 'soft_copy_preview_pdf'] },
  physical: { patternFormats: [], productFileSlots: ['physical_pdf'] },
  measurement: { patternFormats: [], productFileSlots: ['measurement', 'measurement_pdf', 'basic_measurement_pdf', 'measurement_sample_pdf'] },
  tech_pack: { patternFormats: [], productFileSlots: ['techpack', 'techpack_pdf', 'techpack_sample_pdf'] },
  mini_marker: { patternFormats: [], productFileSlots: ['marker', 'marker_pdf'] },
  optimized_marker: { patternFormats: [], productFileSlots: ['optimized_marker_pdf'] }
};

function previewRoot() {
  const dir = process.env.PREVIEW_FILES_DIR
    ? path.resolve(process.env.PREVIEW_FILES_DIR)
    : process.env.PATTERN_FILES_DIR
      ? path.join(path.resolve(process.env.PATTERN_FILES_DIR), '_previews')
      : path.resolve(__dirname, '../private/previews');
  const publicDir = path.resolve(__dirname, '../public');
  if (dir === publicDir || dir.startsWith(publicDir + path.sep)) {
    throw new Error('Preview storage must remain outside public directory.');
  }
  return dir;
}

async function realPreviewRoot() {
  const dir = previewRoot();
  await fs.mkdir(dir, { recursive: true });
  return fs.realpath(dir);
}

async function previewFilePath(filename) {
  if (typeof filename !== 'string' || !/^[a-f0-9]{48}\.png$/.test(filename)) return null;
  try {
    const base = await realPreviewRoot();
    const actual = await fs.realpath(path.join(base, filename));
    if (!actual.startsWith(base + path.sep)) return null;
    const stat = await fs.stat(actual);
    return stat.isFile() && stat.size > 0 ? actual : null;
  } catch {
    return null;
  }
}

function mapUploadSlot(uploadSlot) {
  return UPLOAD_TO_PREVIEW[String(uploadSlot || '').toLowerCase()] || null;
}

function drawSecurityOverlay(ctx, width, height, { mode, slot }) {
  if (mode === 'partial_watermarked') {
    // Obscure perimeter edges to prevent complete piece perimeter / dimension tracing.
    ctx.save();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
    ctx.lineWidth = 1;
    const step = 48;
    for (let x = step; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = step; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Perimeter frost strip so boundary scale numbers / edge marks cannot be read.
    const margin = Math.max(18, Math.round(Math.min(width, height) * 0.08));
    ctx.fillStyle = 'rgba(241, 245, 249, 0.72)';
    ctx.fillRect(0, 0, width, margin);
    ctx.fillRect(0, height - margin - 26, width, margin + 26);
    ctx.fillRect(0, margin, margin, height - margin * 2 - 26);
    ctx.fillRect(width - margin, margin, margin, height - margin * 2 - 26);

    // Repeated diagonal watermark across the entire preview.
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-28 * Math.PI / 180);
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = 'AEP SAMPLE PREVIEW';
    for (let y = -height; y <= height; y += 92) {
      for (let x = -width; x <= width; x += 250) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
        ctx.strokeText(label, x, y);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
        ctx.fillText(label, x, y);
      }
    }
    ctx.restore();

    ctx.fillStyle = 'rgba(11, 25, 44, 0.88)';
    ctx.fillRect(0, height - 28, width, 28);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const notice = slot === 'physical'
      ? 'AEP SAMPLE PREVIEW — PARTIAL LAYOUT OVERVIEW (FULL PATTERN PRIVATE)'
      : 'AEP SAMPLE PREVIEW — PARTIAL PROTECTED EXCERPT (FULL FILE PRIVATE)';
    ctx.fillText(notice, width / 2, height - 14);
  } else {
    // Public-safe sample explicitly designated by owner (Measurement / Tech Pack).
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-24 * Math.PI / 180);
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.fillText('AEP OWNER SAMPLE PREVIEW', 0, 0);
    ctx.restore();

    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.fillRect(0, height - 24, width, 24);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('AEP OWNER PUBLIC-SAFE SAMPLE', width / 2, height - 12);
  }
}

async function generateFromPdf(pdfBytes, { slot, mode = 'partial_watermarked', sourceName = '', sourceSlot = '', sourceFile = '' } = {}) {
  const slotMeta = PREVIEW_SLOT_MAP.get(slot);
  if (!slotMeta) throw new Error('Unsupported preview slot.');

  const safeMode = (mode === 'public_safe_sample' && slotMeta.allowPublicSafeSample)
    ? 'public_safe_sample'
    : 'partial_watermarked';

  if (!Buffer.isBuffer(pdfBytes) || !pdfBytes.length) {
    throw new Error('Uploaded PDF file is empty.');
  }
  if (pdfBytes.length > 50 * 1024 * 1024) {
    throw new Error('PDF exceeds the 50 MB preview conversion limit.');
  }
  if (!pdfBytes.subarray(0, 8).toString('latin1').startsWith('%PDF-')) {
    throw new Error('Invalid PDF header.');
  }

  let doc;
  try {
    const mupdf = await import('mupdf');
    const { createCanvas, loadImage } = require('@napi-rs/canvas');

    doc = mupdf.Document.openDocument(pdfBytes, 'application/pdf');
    if (typeof doc.needsPassword === 'function' && doc.needsPassword()) {
      throw new Error('Encrypted or password-protected PDFs cannot be converted to previews.');
    }
    const pageCount = doc.countPages();
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      throw new Error('PDF contains no renderable pages.');
    }

    const page = doc.loadPage(0);
    const [x0, y0, x1, y1] = page.getBounds();
    const pageW = x1 - x0;
    const pageH = y1 - y0;
    if (!Number.isFinite(pageW) || !Number.isFinite(pageH) || pageW <= 0 || pageH <= 0) {
      throw new Error('PDF page dimensions are invalid.');
    }

    // Target low/restricted raster resolution before cropping.
    const maxRenderW = safeMode === 'public_safe_sample' ? 880 : (slot === 'physical' ? 960 : 1020);
    const maxRenderH = safeMode === 'public_safe_sample' ? 1160 : (slot === 'physical' ? 960 : 1020);
    const scale = Math.min(maxRenderW / pageW, maxRenderH / pageH, 1.5);
    const clampedScale = Math.max(0.08, scale);

    const pixmap = page.toPixmap(mupdf.Matrix.scale(clampedScale, clampedScale), mupdf.ColorSpace.DeviceRGB, false, true);
    const fullPng = Buffer.from(pixmap.asPNG());
    if (!fullPng.length) throw new Error('Rendered PDF image is empty.');

    const rendered = await loadImage(fullPng);
    const rW = rendered.width;
    const rH = rendered.height;

    let outW, outH, sx, sy, sw, sh;
    if (safeMode === 'partial_watermarked') {
      // Partial cropped area only: never expose the full pattern sheet.
      const cropFracX = slot === 'physical' ? 0.66 : 0.54;
      const cropFracY = slot === 'physical' ? 0.62 : 0.50;
      const offsetFracX = slot === 'physical' ? 0.14 : 0.16;
      const offsetFracY = slot === 'physical' ? 0.14 : 0.14;

      sx = Math.max(0, Math.round(rW * offsetFracX));
      sy = Math.max(0, Math.round(rH * offsetFracY));
      sw = Math.max(1, Math.min(rW - sx, Math.round(rW * cropFracX)));
      sh = Math.max(1, Math.min(rH - sy, Math.round(rH * cropFracY)));

      const maxOutW = slot === 'physical' ? 680 : 600;
      const maxOutH = slot === 'physical' ? 500 : 440;
      const outScale = Math.min(maxOutW / sw, maxOutH / sh, 1);
      outW = Math.max(240, Math.round(sw * outScale));
      outH = Math.max(180, Math.round(sh * outScale));
    } else {
      sx = 0;
      sy = 0;
      sw = rW;
      sh = rH;
      const outScale = Math.min(860 / sw, 1120 / sh, 1);
      outW = Math.max(240, Math.round(sw * outScale));
      outH = Math.max(180, Math.round(sh * outScale));
    }

    const canvas = createCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(rendered, sx, sy, sw, sh, 0, 0, outW, outH);

    drawSecurityOverlay(ctx, outW, outH, { mode: safeMode, slot });

    const outPng = canvas.toBuffer('image/png');
    if (!Buffer.isBuffer(outPng) || outPng.length < 16 || !outPng.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      throw new Error('Generated PNG output failed validation.');
    }

    const destDir = await realPreviewRoot();
    const filename = crypto.randomBytes(24).toString('hex') + '.png';
    const destPath = path.join(destDir, filename);
    await fs.writeFile(destPath, outPng, { flag: 'wx', mode: 0o600 });

    const verified = await previewFilePath(filename);
    if (!verified) throw new Error('Generated preview could not be verified on disk.');

    return {
      status: 'generated',
      preview_image: filename,
      source_name: String(sourceName || '').slice(0, 240),
      source_slot: String(sourceSlot || '').slice(0, 60),
      source_file: String(sourceFile || '').slice(0, 120),
      sample_mode: safeMode,
      error: '',
      updated_at: new Date().toISOString()
    };
  } finally {
    if (doc && typeof doc.destroy === 'function') {
      try { doc.destroy(); } catch {}
    }
  }
}

function hasSourcePdfForSlot(slot, product = {}, productFiles = []) {
  const sources = SOURCE_SLOTS_BY_PREVIEW[slot];
  if (!sources) return false;
  if ((product.editor_documents || []).some(d =>
    (d.pattern && sources.patternFormats.includes(d.format) && /\.pdf$/i.test(d.file || d.original_name || '')) ||
    (!d.pattern && sources.productFileSlots.includes(d.format) && /\.pdf$/i.test(d.file || d.original_name || ''))
  )) return true;
  if ((product.digital_file_map || []).some(m =>
    sources.patternFormats.includes(m.format) && /\.pdf$/i.test(m.file || m.original_name || '')
  )) return true;
  if ((productFiles || []).some(f =>
    f.active !== false &&
    sources.productFileSlots.includes(f.upload_slot) &&
    String(f.file_type || '').toLowerCase() === 'pdf'
  )) return true;
  return false;
}

function resolveAdmin(product = {}, productFiles = []) {
  const stored = product.pdf_previews || {};
  return Object.fromEntries(PREVIEW_SLOTS.map(slot => {
    const raw = stored[slot.key];
    if (raw && raw.status === 'generated' && typeof raw.preview_image === 'string' && /^[a-f0-9]{48}\.png$/.test(raw.preview_image)) {
      return [slot.key, {
        slot: slot.key,
        label: slot.label,
        allowPublicSafeSample: slot.allowPublicSafeSample,
        status: 'generated',
        preview_image: raw.preview_image,
        source_name: raw.source_name || '',
        source_slot: raw.source_slot || '',
        sample_mode: raw.sample_mode === 'public_safe_sample' && slot.allowPublicSafeSample ? 'public_safe_sample' : 'partial_watermarked',
        error: '',
        updated_at: raw.updated_at || '',
        hasSourcePdf: true
      }];
    }
    if (raw && raw.status === 'failed') {
      return [slot.key, {
        slot: slot.key,
        label: slot.label,
        allowPublicSafeSample: slot.allowPublicSafeSample,
        status: 'failed',
        preview_image: '',
        source_name: raw.source_name || '',
        source_slot: raw.source_slot || '',
        sample_mode: 'partial_watermarked',
        error: raw.error || 'PDF conversion failed.',
        updated_at: raw.updated_at || '',
        hasSourcePdf: Boolean(raw.source_file) || hasSourcePdfForSlot(slot.key, product, productFiles)
      }];
    }
    const hasSource = hasSourcePdfForSlot(slot.key, product, productFiles);
    return [slot.key, {
      slot: slot.key,
      label: slot.label,
      allowPublicSafeSample: slot.allowPublicSafeSample,
      status: hasSource ? 'pending' : 'unavailable',
      preview_image: '',
      source_name: '',
      source_slot: '',
      sample_mode: 'partial_watermarked',
      error: '',
      updated_at: '',
      hasSourcePdf: hasSource
    }];
  }));
}

function resolvePublic(product = {}) {
  const stored = product.pdf_previews || {};
  return Object.fromEntries(PREVIEW_SLOTS.map(slot => {
    const raw = stored[slot.key];
    if (!raw || raw.status !== 'generated' || typeof raw.preview_image !== 'string' || !/^[a-f0-9]{48}\.png$/.test(raw.preview_image)) {
      return [slot.key, null];
    }
    return [slot.key, {
      slot: slot.key,
      label: slot.label,
      status: 'generated',
      source_name: raw.source_name || slot.label,
      sample_mode: raw.sample_mode === 'public_safe_sample' && slot.allowPublicSafeSample ? 'public_safe_sample' : 'partial_watermarked',
      updated_at: raw.updated_at || ''
    }];
  }));
}

module.exports = {
  PREVIEW_SLOTS,
  PREVIEW_SLOT_MAP,
  UPLOAD_TO_PREVIEW,
  SOURCE_SLOTS_BY_PREVIEW,
  previewRoot,
  previewFilePath,
  mapUploadSlot,
  generateFromPdf,
  resolveAdmin,
  resolvePublic
};
