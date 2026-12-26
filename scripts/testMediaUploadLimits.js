'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const vm = require('node:vm');
const crypto = require('node:crypto');
const multer = require('multer');
const { limitedMediaStorage, readMediaHeader, MB } = require('../middleware/limitedMediaStorage');

test('Streamed multipart boundaries, cleanup and bounded memory for both media uploaders', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'aep-media-limits-'));
  process.env.AEP_ISOLATED_MEDIA_TEST = '1';
  process.env.AEP_MEDIA_TEST_ID = 'limits-' + crypto.randomBytes(6).toString('hex');
  const product = require('../middleware/productMediaUpload');
  const productRoot = path.dirname(product.MEDIA_ROOT);
  // Execute the actual Appearance uploader configuration without connecting to a database.
  const source = fs.readFileSync(path.join(__dirname, '../routes/adminAppearance.js'), 'utf8');
  const context = { multer, limitedMediaStorage, MB, path, crypto, APPEARANCE_STAGING_ROOT: root };
  vm.runInNewContext(source.slice(source.indexOf('const appearanceStorage ='), source.indexOf('async function cleanStagedFiles')) + '\nthis.upload = appearanceUpload;', context);
  const app = require('express')();
  app.post('/:kind', (req, res) => {
    const upload = req.params.kind === 'product' ? product.uploadProductMedia : context.upload;
    upload(req, res, async error => {
      const files = Object.values(req.files || {}).flat();
      if (!error && req.params.kind === 'product') {
        error = await new Promise(resolve => product.validateProductMedia(req, res, resolve));
      }
      if (!error) for (const file of files) {
        assert.equal((await fsp.stat(file.path)).size, file.size);
        assert.ok((await readMediaHeader(file.path)).length <= 32);
      }
      for (const file of files) await fsp.unlink(file.path).catch(() => {});
      res.status(error ? error.code === 'LIMIT_FILE_SIZE' ? 413 : 400 : 200).end();
    });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let peakBuffers = 0;
  const baseline = process.memoryUsage().arrayBuffers;
  const sampler = setInterval(() => { peakBuffers = Math.max(peakBuffers, process.memoryUsage().arrayBuffers); }, 5);
  async function send(kind, field, mime, ext, bytes, signature) {
    const boundary = 'aep-boundary';
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="fixture.${ext}"\r\nContent-Type: ${mime}\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const chunk = Buffer.alloc(64 * 1024);
    const first = Buffer.alloc(Math.min(bytes, chunk.length));
    signature.copy(first);
    async function* body() {
      yield head; yield first;
      for (let remaining = bytes - first.length; remaining > 0; remaining -= chunk.length) yield chunk.subarray(0, Math.min(chunk.length, remaining));
      yield tail;
    }
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/' + kind, method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=' + boundary, 'content-length': head.length + bytes + tail.length } }, res => {
        res.resume(); res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      Readable.from(body()).pipe(req);
    });
  }
  try {
    const cases = [
      ['product', 'main_image', 'image/jpeg', 'jpg', 100, Buffer.from('ffd8ff', 'hex')],
      ['product', 'product_video', 'video/mp4', 'mp4', 500, Buffer.from('0000001866747970', 'hex')],
      ['product', 'size_chart_pdf_file', 'application/pdf', 'pdf', 10, Buffer.from('%PDF')],
      ['appearance', 'upload_home_image_path', 'image/png', 'png', 100, Buffer.from('89504e470d0a1a0a', 'hex')],
      ['appearance', 'upload_home_video_path', 'video/webm', 'webm', 500, Buffer.from('1a45dfa3', 'hex')],
      ['appearance', 'upload_home_showcase_image_path', 'application/pdf', 'pdf', 50, Buffer.from('%PDF')]
    ];
    for (const [kind, field, mime, ext, cap, signature] of cases) {
      for (const delta of [-1, 0, 1]) {
        assert.equal(await send(kind, field, mime, ext, cap * MB + delta, signature), delta > 0 ? 413 : 200, `${kind} ${mime}: ${cap} MB ${delta}`);
      }
      console.log(`PASS ${kind} ${mime}: below, exact and one byte over ${cap} MB`);
    }
    assert.equal(await send('product', 'main_image', 'image/jpeg', 'jpg', 32, Buffer.from('fake')), 400);
    assert.equal(await send('product', 'main_image', 'image/jpeg', 'png', 32, Buffer.from('ffd8ff', 'hex')), 400);
    assert.equal(await send('product', 'main_image', 'video/mp4', 'mp4', 32, Buffer.from('0000001866747970', 'hex')), 400);
    assert.deepEqual(await fsp.readdir(root), []);
    assert.deepEqual(await fsp.readdir(path.join(productRoot, 'staging')), []);
    console.log(`Peak additional array-buffer memory: ${((peakBuffers - baseline) / MB).toFixed(1)} MB`);
    assert.ok(peakBuffers - baseline < 200 * MB, 'Large files must not be buffered in memory');
  } finally {
    clearInterval(sampler);
    await new Promise(resolve => server.close(resolve));
    await fsp.rm(root, { recursive: true, force: true });
    await fsp.rm(productRoot, { recursive: true, force: true });
  }
});
