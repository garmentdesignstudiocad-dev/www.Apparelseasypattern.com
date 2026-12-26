'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MB } = require('../middleware/limitedMediaStorage');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('Main/gallery image client validator accepts 100 MB and rejects one byte over', () => {
  const source = read('public/js/admin-product-media.js');
  const code = source.slice(source.indexOf('  function valid(file)'), source.indexOf('  function render()'));
  const context = { say() {}, formatBytes: String };
  vm.runInNewContext(code, context);
  assert.equal(context.valid({ name: 'photo.jpg', type: 'image/jpeg', size: 100 * MB }), true);
  assert.equal(context.valid({ name: 'photo.jpg', type: 'image/jpeg', size: 100 * MB + 1 }), false);
});

test('Product auxiliary images and video client limits', () => {
  const source = read('views/admin/product-editor.ejs');
  const start = source.indexOf("    document.querySelectorAll('[data-media-preview]");
  const code = source.slice(start, source.indexOf('</script>', start));
  for (const [name, cap] of [['sample_image', 100], ['size_chart_image_file', 100], ['option_image_digital_1', 100], ['product_video', 500]]) {
    for (const delta of [0, 1]) {
      let listener;
      const input = { name, value: 'selected', files: [{ size: cap * MB + delta }], dataset: {}, closest: () => null, addEventListener: (_, fn) => { listener = fn; }, nextElementSibling: { dataset: { localPreview: '1' } } };
      const alerts = [];
      vm.runInNewContext(code, { document: { querySelectorAll: () => [input] }, URL: { createObjectURL: () => 'blob:test' }, alert: value => alerts.push(value) });
      listener();
      assert.equal(alerts.length, delta);
      assert.equal(input.value, delta ? '' : 'selected');
    }
  }
});

test('Appearance client limits preserve PDF cap and use object previews', () => {
  const source = read('views/admin/appearance.ejs');
  const start = source.indexOf('function setupDirectMediaUploader');
  const code = source.slice(start, source.indexOf('function clearMediaField', start));
  for (const [type, name, cap, video] of [['image/jpeg', 'a.jpg', 100, false], ['video/mp4', 'a.mp4', 500, true], ['application/pdf', 'a.pdf', 50, false]]) {
    for (const delta of [0, 1]) {
      let listener;
      const input = { value: 'selected', addEventListener: (_, fn) => { listener = fn; } };
      const preview = { dataset: {}, style: {} };
      const alerts = [];
      const context = { document: { getElementById: id => id === 'file_test' ? input : preview }, URL: { createObjectURL: () => 'blob:test' }, alert: value => alerts.push(value) };
      vm.runInNewContext(code, context);
      context.setupDirectMediaUploader('test', 'preview', video);
      listener({ target: { files: [{ name, type, size: cap * MB + delta }] } });
      assert.equal(alerts.length, delta);
      assert.equal(input.value, delta ? '' : 'selected');
      if (!delta) assert.equal(preview.src, 'blob:test');
    }
  }
});

test('Interrupted streamed storage cleans partial file', async () => {
  const { PassThrough } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const { limitedMediaStorage } = require('../middleware/limitedMediaStorage');
  const root = await fs.promises.mkdtemp(path.join(require('node:os').tmpdir(), 'aep-abort-'));
  try {
    const storage = limitedMediaStorage({ destination: (_, file, cb) => cb(null, root), filename: (_, file, cb) => cb(null, 'partial.jpg'), pdfLimit: 10 * MB });
    const req = new EventEmitter();
    const stream = new PassThrough();
    const done = new Promise(resolve => storage._handleFile(req, { stream, mimetype: 'image/jpeg' }, resolve));
    stream.write(Buffer.alloc(1024));
    req.emit('aborted');
    assert.match((await done).message, /aborted/);
    assert.deepEqual(await fs.promises.readdir(root), []);
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});
