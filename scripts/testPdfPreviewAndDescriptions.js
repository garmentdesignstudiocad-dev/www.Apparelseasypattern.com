'use strict';

require('./isolatedTestGuard');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { PDFDocument, rgb } = require('pdf-lib');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aep-pdf-preview-test-'));
const mediaId = 'pdfprev_' + crypto.randomBytes(6).toString('hex');
Object.assign(process.env, {
  MONGOMS_RUNTIME_DOWNLOAD: 'false',
  NODE_ENV: 'development',
  PATTERN_FILES_DIR: tempDir,
  AEP_ISOLATED_MEDIA_TEST: '1',
  AEP_MEDIA_TEST_ID: mediaId,
  NOTIFICATIONS_WORKER_ENABLED: 'false',
  SESSION_SECRET: 'isolated-pdf-preview-secret',
  ADMIN_USERNAME: 'preview-admin',
  ADMIN_PASSWORD: 'preview-admin-password',
  SMTP_HOST: '',
  RAZORPAY_KEY_ID: '',
  RAZORPAY_KEY_SECRET: ''
});

async function makeTestPdf(label = 'SLIM FIT SHIRT PATTERN') {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1200, 1600]);
  page.drawRectangle({ x: 80, y: 120, width: 1040, height: 1360, borderColor: rgb(0.1, 0.2, 0.4), borderWidth: 4 });
  page.drawText('TOP SECRET EDGE MEASUREMENT 999CM', { x: 40, y: 1540, size: 18, color: rgb(0, 0, 0) });
  page.drawText(label, { x: 320, y: 800, size: 28, color: rgb(0.1, 0.1, 0.1) });
  return Buffer.from(await doc.save());
}

(async () => {
  let mongo, server, browser;
  try {
    mongo = await MongoMemoryServer.create({ binary: { version: '7.0.14' } });
    process.env.MONGODB_URI = mongo.getUri();
    await mongoose.connect(process.env.MONGODB_URI);

    const Product = require('../models/mongo/Product');
    const ProductFile = require('../models/mongo/ProductFile');
    const pdfPreview = require('../services/pdfPreviewService');
    const delivery = require('../services/digitalDeliveryService');

    const validPdfA = await makeTestPdf('SLIM FIT SHIRT PATTERN V1');
    const validPdfB = await makeTestPdf('SLIM FIT SHIRT PATTERN V2');
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

    // 1. Create isolated test product
    const product = await Product.create({
      name: 'Basic Slim Fit Shirt Preview Fixture',
      slug: 'basic-slim-fit-shirt-preview',
      department: 'Men',
      category: 'shirts',
      product_type: 'Shirt',
      style: 'Formal',
      fit: 'Slim Fit',
      description: 'Initial short description.',
      base_price: 399,
      physical_price: 299,
      trial_price: 499,
      tech_pack_price: 199,
      mini_marker_price: 149,
      available_sizes: ['S', 'M'],
      pattern_options: { printable: true, physical: true, trial: true },
      active: true,
      status: 'active',
      images: ['https://example.com/shirt.jpg'],
      finished_garment_images: ['https://example.com/shirt.jpg']
    });

    // Seed private S/M DXF so printable publish check passes
    for (const sz of ['S', 'M']) {
      await delivery.uploadSizeFile(product._id, 'dxf', sz, `shirt_${sz}.dxf`, Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'));
    }

    const app = require('../server');
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;

    let adminCookie = '';
    async function adminReq(url, body = null, isForm = false) {
      const res = await fetch(origin + url, {
        method: body ? 'POST' : 'GET',
        redirect: 'manual',
        headers: {
          cookie: adminCookie,
          ...(isForm ? {} : body ? { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } : {})
        },
        body: isForm ? body : body ? new URLSearchParams(body).toString() : undefined
      });
      const sc = res.headers.get('set-cookie');
      if (sc) adminCookie = sc.split(';')[0];
      return res;
    }

    async function publicReq(url) {
      return fetch(origin + url, { redirect: 'manual' });
    }

    // Admin login & load editor CSRF
    assert.equal((await adminReq('/admin/login', { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD })).status, 302);
    const editRes = await adminReq(`/admin/products/${product._id}/edit`);
    assert.equal(editRes.status, 200);
    const editHtml = await editRes.text();
    const csrf = editHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    assert.ok(editHtml.includes('id="pdf-preview-management"'), 'Admin editor shows PDF Preview Management');
    assert.ok(editHtml.includes('id="admin-detailed-descriptions"'), 'Admin editor shows detailed description fields');

    // 2. Upload commercial PDFs via Step 4 staging (Soft Copy PDF, Measurement PDF, Tech Pack PDF, Mini Marker PDF)
    async function stageDoc(format, filename, bytes, purpose = 'companion', size = '') {
      const fd = new FormData();
      fd.append('file', new Blob([bytes], { type: 'application/pdf' }), filename);
      fd.append('format', format);
      fd.append('purpose', purpose);
      fd.append('size', size);
      fd.append('stage', '1');
      fd.append('_csrf', csrf);
      const r = await adminReq(`/admin/products/${product._id}/direct-file`, fd, true);
      return { status: r.status, data: await r.json() };
    }

    const scUpload = await stageDoc('pdf', 'shirt_m.pdf', validPdfA, 'pattern', 'M');
    assert.equal(scUpload.status, 200);
    assert.equal(scUpload.data.preview.status, 'generated');
    assert.equal(scUpload.data.preview.sample_mode, 'partial_watermarked');

    const measUpload = await stageDoc('measurement_pdf', 'meas_chart.pdf', validPdfA, 'companion');
    assert.equal(measUpload.status, 200);
    assert.equal(measUpload.data.preview.status, 'generated');
    assert.equal(measUpload.data.preview.sample_mode, 'partial_watermarked', 'Commercial measurement PDF cannot auto-enable full sample');

    const techUpload = await stageDoc('techpack_pdf', 'tech_pack.pdf', validPdfA, 'companion');
    assert.equal(techUpload.status, 200);
    assert.equal(techUpload.data.preview.status, 'generated');
    assert.equal(techUpload.data.preview.sample_mode, 'partial_watermarked');

    const markerUpload = await stageDoc('marker_pdf', 'mini_marker.pdf', validPdfA, 'companion');
    assert.equal(markerUpload.status, 200);
    assert.equal(markerUpload.data.preview.status, 'generated');
    assert.equal(markerUpload.data.preview.sample_mode, 'partial_watermarked');

    // Upload Physical Hard Copy & Optimized Marker PDF previews
    async function uploadPreview(slot, filename, bytes, publicSafe = false) {
      const fd = new FormData();
      fd.append('file', new Blob([bytes], { type: 'application/pdf' }), filename);
      if (publicSafe) fd.append('public_safe_sample', '1');
      fd.append('_csrf', csrf);
      const r = await adminReq(`/admin/products/${product._id}/pdf-preview/${slot}`, fd, true);
      return { status: r.status, data: await r.json() };
    }

    const physUpload = await uploadPreview('physical', 'physical_layout.pdf', validPdfA);
    assert.equal(physUpload.status, 200);
    assert.equal(physUpload.data.status, 'generated');
    assert.equal(physUpload.data.sampleMode, 'partial_watermarked');

    const optMarkerUpload = await uploadPreview('optimized_marker', 'opt_marker.pdf', validPdfA);
    assert.equal(optMarkerUpload.status, 200);
    assert.equal(optMarkerUpload.data.status, 'generated');

    // Corrupt PDF must fail conversion honestly and never mark generated
    const corruptUpload = await uploadPreview('optimized_marker', 'broken.pdf', Buffer.from('%PDF-1.4\nbroken-corrupt-body'));
    assert.equal(corruptUpload.status, 422);
    assert.equal(corruptUpload.data.status, 'failed');
    assert.ok(corruptUpload.data.error);

    // Re-upload valid optimized marker PDF
    const optValid = await uploadPreview('optimized_marker', 'opt_marker_v2.pdf', validPdfB);
    assert.equal(optValid.status, 200);
    assert.equal(optValid.data.status, 'generated');

    // Non-measurement/non-techpack slot cannot force public_safe_sample
    const forcePublicPhys = await uploadPreview('physical', 'physical_try_public.pdf', validPdfA, true);
    assert.equal(forcePublicPhys.status, 200);
    assert.equal(forcePublicPhys.data.sampleMode, 'partial_watermarked', 'Physical preview must remain partial watermarked');

    // 3. Save Draft descriptions + option illustration 6 check: live customer page MUST NOT show draft previews or draft descriptions yet
    const basePayload = {
      _csrf: csrf,
      pattern_configuration: '1',
      name: 'Basic Slim Fit Shirt Draft Title',
      category: 'MEN',
      department: 'Men',
      product_type: 'Shirt',
      style: 'Formal',
      fit: 'Slim Fit',
      status: 'active',
      available_sizes: 'S, M',
      base_price: '399',
      physical_price: '299',
      trial_price: '499',
      tech_pack_price: '199',
      mini_marker_price: '149',
      printable_enabled: 'on',
      physical_enabled: 'on',
      trial_enabled: 'on',
      description: 'Updated short summary for slim fit shirt.',
      detailed_description: 'Owner-authored detailed description explaining tailored drape.',
      fit_characteristics: 'Contoured waist seam with natural shoulder line.',
      key_features: 'Ready for bulk production\nClean armhole balance',
      suitable_uses: 'Formal shirting and made-to-measure lines',
      construction_details: 'Two-piece collar with back yoke pleat',
      admin_action: 'save'
    };
    const draftSaveRes = await adminReq(`/admin/products/${product._id}/edit`, basePayload);
    assert.equal(draftSaveRes.status, 302);

    // Public customer page must NOT show draft previews or draft descriptions yet
    const pubBefore = await (await publicReq(`/product/${product.slug}`)).text();
    assert.ok(!pubBefore.includes('Owner-authored detailed description'), 'Draft description must not appear before Publish');
    assert.ok(!pubBefore.includes('class="pdf-sample-preview-card"'), 'Draft PDF previews must not appear on live page before Publish');
    assert.ok(!pubBefore.includes('>View Sample<'), 'Draft View Sample button must not appear before Publish');
    assert.equal((await publicReq(`/product/${product.slug}/sample-preview/soft_copy`)).status, 404, 'Draft preview image must return 404 publicly before Publish');

    // Admin Draft Preview (/admin/products/:id/preview) and Admin sample-preview endpoint DO show drafts
    const adminPrevPage = await (await adminReq(`/admin/products/${product._id}/preview`)).text();
    assert.ok(adminPrevPage.includes('Owner-authored detailed description'), 'Admin preview shows saved draft description');
    assert.ok(adminPrevPage.includes('View Sample'), 'Admin preview shows draft View Sample buttons');
    const adminPrevPng = await adminReq(`/admin/products/${product._id}/sample-preview/physical`);
    assert.equal(adminPrevPng.status, 200);
    assert.equal(adminPrevPng.headers.get('content-type'), 'image/png');

    // Verify Admin Editor refresh persistence before Publish
    const editRefreshed = await (await adminReq(`/admin/products/${product._id}/edit`)).text();
    assert.ok(editRefreshed.includes('Owner-authored detailed description'));
    assert.ok(editRefreshed.includes('Preview generated'));

    // 4. Publish and confirm customer visibility & PNG preview endpoints
    const pubRes = await adminReq(`/admin/products/${product._id}/edit`, { ...basePayload, admin_action: 'activate' });
    assert.equal(pubRes.status, 302);
    const publishedSlug = 'basic-slim-fit-shirt-draft-title';

    const pubAfter = await (await publicReq(`/product/${publishedSlug}`)).text();
    assert.ok(pubAfter.includes('Basic Slim Fit Shirt Draft Title'), 'Published title active');
    assert.ok(pubAfter.includes('Owner-authored detailed description explaining tailored drape.'), 'Published detailed description active');
    assert.ok(pubAfter.includes('Contoured waist seam with natural shoulder line.'), 'Published fit characteristics active');
    assert.ok(pubAfter.includes('Ready for bulk production'), 'Published key features active');
    assert.ok(pubAfter.includes('Formal shirting and made-to-measure lines'), 'Published suitable uses active');
    assert.ok(pubAfter.includes('Two-piece collar with back yoke pleat'), 'Published construction details active');
    assert.match(pubAfter, /img5_pattern_hard\.jpg/, 'Physical illustration 5 displayed');
    assert.match(pubAfter, /img6_mini_marker\.jpg/, 'Mini Marker illustration 6 displayed');
    assert.ok(!pubAfter.includes('.dxf') || !pubAfter.includes('private/patterns'), 'No private CAD path leaked');

    // Verify all 6 published preview PNG endpoints return valid restricted-dimension PNGs (never PDFs!)
    const { loadImage } = require('@napi-rs/canvas');
    for (const slot of ['soft_copy', 'physical', 'measurement', 'tech_pack', 'mini_marker', 'optimized_marker']) {
      const r = await publicReq(`/product/${publishedSlug}/sample-preview/${slot}`);
      assert.equal(r.status, 200, `Public preview for ${slot} should return 200`);
      assert.equal(r.headers.get('content-type'), 'image/png');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      const buf = Buffer.from(await r.arrayBuffer());
      assert.ok(buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'Response must be PNG bytes');
      assert.ok(!buf.subarray(0, 5).toString('latin1').startsWith('%PDF-'), 'Never return raw PDF');
      const img = await loadImage(buf);
      assert.ok(img.width <= 720 && img.height <= 540, `Partial preview for ${slot} must have restricted resolution (${img.width}x${img.height})`);
    }

    // Security checks on preview endpoint: traversal / invalid slot / raw filenames
    assert.equal((await publicReq(`/product/${publishedSlug}/sample-preview/unknown`)).status, 404);
    assert.equal((await publicReq(`/product/${publishedSlug}/sample-preview/..%2F..%2F.env`)).status, 404);

    // 5. Replace preview & verify regeneration, then Remove preview & verify draft/publish disappearance
    const replaced = await uploadPreview('physical', 'physical_v2.pdf', validPdfB);
    assert.equal(replaced.status, 200);
    await adminReq(`/admin/products/${product._id}/edit`, { ...basePayload, admin_action: 'activate' });
    const replacedImg = await publicReq(`/product/${publishedSlug}/sample-preview/physical`);
    assert.equal(replacedImg.status, 200);

    // Remove optimized_marker preview in draft ONLY -> live still returns 200
    const delDraft = await adminReq(`/admin/products/${product._id}/pdf-preview/optimized_marker/delete`, { _csrf: csrf });
    assert.equal(delDraft.status, 200);
    assert.equal((await publicReq(`/product/${publishedSlug}/sample-preview/optimized_marker`)).status, 200, 'Live preview remains until Publish');

    // Publish removal -> live endpoint returns 404 and View Sample disappears
    await adminReq(`/admin/products/${product._id}/edit`, { ...basePayload, admin_action: 'activate' });
    assert.equal((await publicReq(`/product/${publishedSlug}/sample-preview/optimized_marker`)).status, 404, 'Published removal returns 404');

    // 6. Browser check in headless Chrome (View Sample modal + zero page errors)
    const cache = path.join(process.env.LOCALAPPDATA, 'npm-cache/_npx');
    const pwDir = fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/playwright')).find(d => fs.existsSync(path.join(d, 'package.json')));
    assert.ok(pwDir, 'Playwright required for browser modal verification');
    browser = await require(pwDir).chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.fulfill({ contentType: 'image/png', body: tinyPng }));
    await page.goto(origin + `/product/${publishedSlug}`);
    const viewButtons = await page.locator('.btn-view-pdf-sample').count();
    assert.equal(viewButtons, 5, '5 published sample previews have View Sample buttons');
    await page.locator('.btn-view-pdf-sample').first().click();
    assert.equal(await page.locator('#pdfSamplePreviewModal').isVisible(), true, 'Clicking View Sample opens preview modal');
    const modalSrc = await page.locator('#pdfSamplePreviewImg').getAttribute('src');
    assert.match(modalSrc, /\/sample-preview\//, 'Modal loads safe image preview route');
    assert.ok(!modalSrc.includes('.pdf'), 'Modal never loads raw PDF');
    await page.locator('#closePdfSampleModalBtn').click();
    assert.equal(await page.locator('#pdfSamplePreviewModal').isVisible(), false, 'Modal closes cleanly');
    assert.deepEqual(errors, [], 'Zero page errors in browser');

    console.log('PASS: all 6 PDF preview categories, partial watermark cropping, restricted resolution, corrupt PDF handling, Save Draft/Publish/Refresh, preview replace/remove, private paid PDF isolation, illustrations 5 & 6, rich product description persistence, and Chrome View Sample modal.');
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(r => server.close(r));
    await mongoose.disconnect();
    if (mongo) await mongo.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(path.resolve(__dirname, '../private/verification/isolated-media', mediaId), { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
