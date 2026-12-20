"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  collectMediaUpdate
} = require("../services/productMediaIntegration");

const existing = {
  images: [
    "https://example.com/main.jpg",
    "https://example.com/gallery.jpg"
  ],
  sample_image_url: "https://example.com/sample.jpg",
  video_url: "https://example.com/video.mp4"
};

const file = ext => ({
  filename:
    "12345678-1234-1234-1234-123456789abc." + ext
});
function bounded(promise, milliseconds, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); })
  ]).finally(() => clearTimeout(timer));
}

test("Saving without uploads preserves all media", () => {
  const result = collectMediaUpdate(existing);

  assert.deepEqual(result.images, existing.images);
  assert.equal(
    result.sample_image_url,
    existing.sample_image_url
  );
  assert.equal(result.video_url, existing.video_url);
});

test("Replacing main image preserves gallery", () => {
  const result = collectMediaUpdate(existing, {}, {
    main_image: [file("jpg")]
  });

  assert.equal(result.images.length, 2);
  assert.equal(
    result.images[1],
    existing.images[1]
  );
  assert.match(result.images[0], /^\/uploads\/products\//);
});

test("Gallery upload appends without erasing existing", () => {
  const result = collectMediaUpdate(existing, {}, {
    gallery_images: [file("png")]
  });

  assert.equal(result.images.length, 3);
  assert.equal(result.images[0], existing.images[0]);
  assert.equal(result.images[1], existing.images[1]);
});

test("Video replacement works", () => {
  const result = collectMediaUpdate(existing, {}, {
    product_video: [file("mp4")]
  });

  assert.match(
    result.video_url,
    /^\/uploads\/products\//
  );
});

test("Video removal only clears video reference", () => {
  const result = collectMediaUpdate(existing, {
    remove_video: "on"
  });

  assert.equal(result.video_url, "");
  assert.deepEqual(result.images, existing.images);
});

test("Size-chart PDF can be replaced while preserving its uploaded name", () => {
  const product = {
    ...existing,
    size_chart_pdf: "/uploads/products/12345678-1234-1234-1234-123456789abc.pdf",
    size_chart_pdf_name: "Old chart.pdf"
  };
  const replacement = {
    ...file("pdf"),
    originalname: "Updated chart.pdf"
  };
  const result = collectMediaUpdate(product, {}, {
    size_chart_pdf_file: [replacement]
  });

  assert.equal(result.size_chart_pdf, "/uploads/products/" + replacement.filename);
  assert.equal(result.size_chart_pdf_name, replacement.originalname);
  assert.deepEqual(result.images, product.images);
});

test("Removing a size-chart PDF leaves other product media intact", () => {
  const product = {
    ...existing,
    size_chart_pdf: "/uploads/products/12345678-1234-1234-1234-123456789abc.pdf",
    size_chart_pdf_name: "Chart.pdf"
  };
  const result = collectMediaUpdate(product, { remove_size_chart_pdf: "on" });

  assert.equal(result.size_chart_pdf, "");
  assert.equal(result.size_chart_pdf_name, "");
  assert.deepEqual(result.images, product.images);
});

test("Sample removal preserves images", () => {
  const result = collectMediaUpdate(existing, {
    remove_sample_image: "on"
  });

  assert.equal(result.sample_image_url, "");
  assert.deepEqual(result.images, existing.images);
});

test("Gallery removal preserves main image", () => {
  const result = collectMediaUpdate(existing, {
    remove_gallery_image: ["0"]
  });

  assert.deepEqual(
    result.images,
    [existing.images[0]]
  );
});

test("Invalid uploaded filename rejected", () => {
  assert.throws(() => collectMediaUpdate(
    existing,
    {},
    {
      main_image: [{
        filename: "../../private/secret.pdf"
      }]
    }
  ));
});


test("New product accepts a main photo and multiple gallery photos", () => {
  const result = collectMediaUpdate({}, {}, {main_image:[file('jpg')], gallery_images:[file('png'),file('webp')]});
  assert.deepEqual(result.images.map(url=>url.split('.').pop()), ['jpg','png','webp']);
});

test("Replacing a gallery photo retains the main and unremoved gallery photos", () => {
  const product = {...existing, images:[...existing.images, 'https://example.com/side.jpg']};
  const result = collectMediaUpdate(product, {remove_gallery_image:'0'}, {gallery_images:[file('webp')]});
  assert.deepEqual(result.images.slice(0,2), [product.images[0],product.images[2]]);
  assert.match(result.images[2], /\.webp$/);
  assert.equal(product.images.length,3);
});

test("Public photos exclude legacy pattern PNGs and private or remote technical files", () => {
  const {publicGarmentMedia} = require('../services/productMediaIntegration');
  const valid = '/uploads/products/'+file('jpg').filename;
  const product = {finished_garment_images:[valid],images:['/images/gallery/01_Front_Pattern.png',valid,'/private/pattern.pdf','https://example.com/layout.png','/uploads/products/pattern.svg'],sample_image_url:'/private/chart.pdf'};
  const result = publicGarmentMedia(product);
  assert.deepEqual(result.images, ['',valid]);
  assert.equal(result.sample_image_url,'');
  assert.equal(product.images.length,5);
  assert.equal(publicGarmentMedia({images:[valid]}).images[0],'', 'Legacy uploaded PDF previews are unconfirmed');
  assert.equal(publicGarmentMedia({images:[valid],finished_garment_images:[valid]}).images[0],valid);
});


test("Isolated Admin upload lifecycle, failed-save preservation and public privacy", async () => {
  require('./isolatedTestGuard');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const mongoose = require('mongoose');
  const {MongoMemoryServer} = require('mongodb-memory-server');
  // The module above is already loaded: redirect its filesystem operations to a
  // disposable directory by reloading it before loading the real Admin router.
  const id = 'photo-test-' + Date.now();
  Object.assign(process.env, {AEP_ISOLATED_MEDIA_TEST:'1', AEP_MEDIA_TEST_ID:id,
    MONGOMS_RUNTIME_DOWNLOAD:'false', NODE_ENV:'development', SESSION_SECRET:'isolated-photo-test',
    ADMIN_USERNAME:'photo-test', ADMIN_PASSWORD:'isolated-photo-test', NOTIFICATIONS_WORKER_ENABLED:'false',
    SMTP_HOST:'',SMTP_USER:'',SMTP_PASS:'',RAZORPAY_KEY_ID:'',RAZORPAY_KEY_SECRET:'',DB_HOST:'127.0.0.1',DB_PORT:'1'});
  delete require.cache[require.resolve('../middleware/productMediaUpload')];
  delete require.cache[require.resolve('../services/productMediaIntegration')];
    const mongo = await bounded(MongoMemoryServer.create({binary:{version:'7.0.14'}}),8000,'MongoMemoryServer startup timed out after 8 seconds');
  let server;
  const root = path.resolve(__dirname,'../private/verification/isolated-media',id);
  process.env.PATTERN_FILES_DIR = path.join(root, 'patterns');
  try {
    process.env.MONGODB_URI = mongo.getUri();
    await mongoose.connect(mongo.getUri(), {serverSelectionTimeoutMS:8000});
    const Product = require('../models/mongo/Product');
    await Product.init();
    server = require('../server').listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    const origin = 'http://127.0.0.1:'+server.address().port;
    let cookie = '';
    async function request(url, body) {
      let response;
      try {
        response = await fetch(origin+url,{method:body?'POST':'GET',body,redirect:'manual',headers:cookie?{cookie}:{},signal:AbortSignal.timeout(8000)});
      } catch (error) {
        throw new Error(`Isolated Admin request timed out or failed: ${url} (${error.name})`,{cause:error});
      }
      const setCookie = response.headers.get('set-cookie');
      if(setCookie)cookie=setCookie.split(';')[0];
      return response;
    }
    assert.equal((await request('/admin/login',new URLSearchParams({username:'photo-test',password:'isolated-photo-test'}))).status,302);
    const html = await (await request('/admin/products/new')).text();
    const csrf = html.match(/name="_csrf" value="([^"]+)"/)[1];
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ZkAAAAASUVORK5CYII=','base64');
    function form(slug='photo-fixture') {
      const data = new FormData();
      for(const [key,value] of Object.entries({_csrf:csrf,name:'Photo fixture',slug,admin_action:'activate',base_price:'123'}))data.set(key,value);
      return data;
    }
    function photo(data,field,name='garment.png',bytes=Buffer.concat([png,Buffer.from(name)]),type='image/png') {data.append(field,new Blob([bytes],{type}),name);}
    let data=form();photo(data,'main_image');photo(data,'gallery_images','back.png');photo(data,'gallery_images','side.png');
    assert.equal((await request('/admin/products',data)).status,302);
    let product=await Product.findOne({slug:'photo-fixture'}).lean();
    assert.equal(product.images.length,3);
    assert.deepEqual(product.finished_garment_images,product.images);
    const original=[...product.images], edit='/admin/products/'+product._id+'/edit';
    const slots=require('../services/optionIllustrations').slots;
    const otherProduct=await Product.create({name:'Other options',slug:'other-options'});
    for(const [key] of slots) {
      const before=await Product.findById(product._id).lean();
      data=form();data.set('admin_action','save');photo(data,'option_image_'+key,key+'.png');
      assert.equal((await request(edit,data)).status,302);
      const draft=await Product.findById(product._id).select('+editor_draft').lean();
      assert.deepEqual(draft.option_images,before.option_images);
      const uploaded=draft.editor_draft.option_images[key];
      assert.equal((await request(edit,form())).status,302);
      for(let refresh=0;refresh<2;refresh++)assert((await (await request('/product/photo-fixture')).text()).includes(uploaded));
      data=form();photo(data,'option_image_'+key,'replace.png');
      assert.equal((await request(edit,data)).status,302);
      const replaced=await Product.findById(product._id).lean();assert.notEqual(replaced.option_images[key],uploaded);
      data=form();data.set('admin_action','save');data.set('remove_option_image_'+key,'on');
      assert.equal((await request(edit,data)).status,302);
      assert.deepEqual((await Product.findById(product._id).lean()).option_images,replaced.option_images);
      assert.equal((await request(edit,form())).status,302);
      const removed=await Product.findById(product._id).lean();assert.equal(removed.option_images[key],'');
      for(const [k] of slots)if(k!==key)assert.equal(removed.option_images[k],replaced.option_images[k]);
      assert.deepEqual(removed.images,original);assert.equal((await request(uploaded)).status,200);
      data=form();photo(data,'option_image_'+key,'fake.png',Buffer.from('fake'));
      assert.equal((await request(edit,data)).status,400);
    }
    assert.equal((await Product.findById(otherProduct._id).lean()).option_images,undefined);
    await Product.updateOne({_id:product._id},{$set:{trial_price:100,available_sizes:['S','M'],pattern_options:{trial:true,printable:false,physical:false}}});
    const cartPost=(url,body)=>fetch(origin+url,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});
    const selection={product_id:String(product._id),quantity:0,printable_selected:false,selected_sizes:['S'],trial_quantity:1};
    for(const q of [3,4])assert.equal((await cartPost('/cart/add',{...selection,trial_quantity:q})).status,400);
    assert.equal((await cartPost('/cart/add',selection)).status,200);
    assert.equal((await cartPost('/cart/add',selection)).status,200);
    assert.equal((await cartPost('/cart/add',selection)).status,400);
    const cartHtml=await (await request('/cart')).text();
    const itemId=cartHtml.match(/data-item-id="([^"]+)"/)[1];
    for(const trial_quantity of [2,3,4,-1])assert.equal((await cartPost('/cart/update',{itemId,trial_quantity})).status,400);
    assert.equal((await cartPost('/cart/update',{itemId,trial_quantity:1})).status,200,'Rejected updates preserve the prior cart');
    const Customer=require('../models/mongo/Customer');
    const customer=await Customer.create({name:'Isolated quantity test',email:'quantity@example.test'});
    const checkout=require('../controllers/checkoutController');
    for(const items of [[{...selection,trial_quantity:3}],[{...selection,trial_quantity:4}],[{...selection,trial_quantity:2},selection]]) {
      let status=200,payload;
      const res={status(n){status=n;return this;},json(v){payload=v;return this;}};
      await checkout.postCheckout({body:{items},session:{customerId:String(customer._id)}},res,e=>{throw e;});
      assert.equal(status,400);assert.match(payload.error,/Maximum 2/);
    }
    assert.equal(await require('../models/mongo/Order').countDocuments(),0,'Rejected checkout never creates an order');

    assert.equal((await cartPost('/cart/add',{...selection,selected_sizes:['M'],trial_quantity:2})).status,200);

    assert.equal((await request(original[0])).status,200);
    data=form();photo(data,'main_image','replacement.png');
    assert.equal((await request(edit,data)).status,302);
    product=await Product.findById(product._id).lean();
    assert.notEqual(product.images[0],original[0]);assert.deepEqual(product.images.slice(1),original.slice(1));
    data=form();data.set('remove_gallery_image','0');photo(data,'gallery_images','detail.png');
    assert.equal((await request(edit,data)).status,302);
    product=await Product.findById(product._id).lean();
    assert.equal(product.images[1],original[2]);assert.equal(product.images.length,3);
    const saved=[...product.images];
    data=form();photo(data,'gallery_images','renamed.png',Buffer.concat([png,Buffer.from('side.png')]));
    assert.equal((await request(edit,data)).status,302);
    assert.deepEqual((await Product.findById(product._id).lean()).images,saved);
    data=form();data.set('admin_action','save');data.set('remove_main_image','on');data.set('remove_gallery_image','0');
    assert.equal((await request(edit,data)).status,302);
    const mediaDraft=await Product.findById(product._id).select('+editor_draft').lean();
    assert.deepEqual(mediaDraft.images,saved);
    assert.deepEqual(mediaDraft.editor_draft.images,['',saved[2]]);
    assert((await (await request(edit)).text()).includes('data-saved=""'));
    assert.equal((await request(edit,form())).status,302);
    assert.deepEqual((await Product.findById(product._id).lean()).images,['',saved[2]]);
    assert.equal((await request(saved[0])).status,200,'Removed files remain available to shared references');
    const unrelated = await Product.create({name:'Unchanged photo fixture',slug:'unchanged-photo-fixture',images:['https://example.com/other-product.jpg'],finished_garment_images:['https://example.com/other-product.jpg']});
    const unrelatedImages = (await Product.findById(unrelated._id).lean()).images;
    data=form();data.set('admin_action','save');photo(data,'main_image','persistence-main.png');
    assert.equal((await request(edit,data)).status,302,'Save main photo draft');
    let draftState=await Product.findById(product._id).select('+editor_draft').lean();
    const mainPhoto=draftState.editor_draft.images[0];
    assert.equal(draftState.images[0],'','Draft save must leave published main photo unchanged');
    assert(mainPhoto && mainPhoto!==draftState.images[0]);
    let customerPage=await (await request('/product/photo-fixture')).text();
    assert(!customerPage.includes(mainPhoto),'Customer page must not show an unpublished main photo');
    assert.equal((await request(edit,form())).status,302,'Publish main photo draft');
    let published=await Product.findById(product._id).lean();
    assert.equal(published.images[0],mainPhoto);
    customerPage=await (await request('/product/photo-fixture')).text();
    assert(customerPage.includes(mainPhoto),'Customer page must show published main photo');
    customerPage=await (await request('/product/photo-fixture')).text();
    assert(customerPage.includes(mainPhoto),'Refreshed customer page must retain published main photo');
    data=form();data.set('admin_action','save');data.set('remove_main_image','on');
    assert.equal((await request(edit,data)).status,302,'Save main photo deletion draft');
    assert.equal((await Product.findById(product._id).lean()).images[0],mainPhoto,'Draft deletion must leave published main photo unchanged');
    assert((await (await request('/product/photo-fixture')).text()).includes(mainPhoto));
    assert.equal((await request(edit,form())).status,302,'Publish main photo deletion');
    published=await Product.findById(product._id).lean();
    assert.equal(published.images[0],'');
    customerPage=await (await request('/product/photo-fixture')).text();
    assert(!customerPage.includes(mainPhoto),'Deleted main photo must be absent after publish and refresh');
    data=form();data.set('admin_action','save');photo(data,'gallery_images','persistence-gallery.png');
    assert.equal((await request(edit,data)).status,302,'Save gallery photo draft');
    draftState=await Product.findById(product._id).select('+editor_draft').lean();
    const galleryPhoto=draftState.editor_draft.images.at(-1);
    assert(!draftState.images.includes(galleryPhoto),'Draft save must leave published gallery unchanged');
    assert.equal((await request(edit,form())).status,302,'Publish gallery photo draft');
    published=await Product.findById(product._id).lean();
    assert(published.images.includes(galleryPhoto));
    customerPage=await (await request('/product/photo-fixture')).text();
    assert(customerPage.includes(galleryPhoto),'Customer page must show published gallery photo');
    const galleryIndex=published.images.indexOf(galleryPhoto)-1;
    data=form();data.set('admin_action','save');data.set('remove_gallery_image',String(galleryIndex));
    assert.equal((await request(edit,data)).status,302,'Save gallery deletion draft');
    assert((await Product.findById(product._id).lean()).images.includes(galleryPhoto),'Draft deletion must leave published gallery unchanged');
    assert((await (await request('/product/photo-fixture')).text()).includes(galleryPhoto));
    assert.equal((await request(edit,form())).status,302,'Publish gallery deletion');
    published=await Product.findById(product._id).lean();
    assert(!published.images.includes(galleryPhoto));
    customerPage=await (await request('/product/photo-fixture')).text();
    assert(!customerPage.includes(galleryPhoto),'Deleted gallery photo must be absent after publish and refresh');
    assert.deepEqual(published.images,['',saved[2]],'Other photos on this product must remain unchanged');
    assert.deepEqual((await Product.findById(unrelated._id).lean()).images,unrelatedImages,'Other product media must remain unchanged');
    await Product.updateOne({_id:product._id},{$set:{images:saved}});
    const ProductFile = require('../models/mongo/ProductFile');
    await Product.updateOne({_id:product._id},{$set:{available_sizes:['M']}});
    const uploadDraft = async (format,purpose,size='') => {
      const upload = new FormData();
      for(const [key,value] of Object.entries({_csrf:csrf,stage:'1',format,purpose,size}))upload.set(key,value);
      upload.append('file',new Blob([Buffer.from('%PDF-1.4\nDraft fixture')],{type:'application/pdf'}),'draft.pdf');
      const response = await request('/admin/products/'+product._id+'/direct-file',upload);
      assert.equal(response.status,200);
      return response.json();
    };
    const stagedDocument = await uploadDraft('techpack','tech_pack');
    const stagedPattern = await uploadDraft('pdf','pattern','M');
    assert.equal(await ProductFile.countDocuments({product_id:product._id}),0,'Draft upload does not create a public product file');
    assert.equal((await Product.findById(product._id).select('+digital_file_map').lean()).digital_file_map.length,0);
    const documentPreview = await request('/admin/products/'+product._id+'/document/'+stagedDocument.fileId);
    assert.equal(documentPreview.status,200);
    assert.equal(await documentPreview.text(),'%PDF-1.4\nDraft fixture');
    assert.equal((await fetch(origin+'/admin/products/'+product._id+'/document/'+stagedDocument.fileId,{redirect:'manual'})).status,302);
    assert.equal((await request('/admin/products/'+product._id+'/document/'+stagedPattern.fileId)).status,200);
    data=form();data.set('admin_action','save');data.set('name','தமிழ் draft');data.set('main_image_link','https://example.com/draft.webp');data.set('video_link','https://example.com/fit.webm');
    assert.equal((await request(edit,data)).status,302);
    const drafted = await Product.findById(product._id).select('+editor_draft').lean();
    assert.deepEqual(drafted.images,saved,'Saving a draft must preserve live images');
    assert.equal(drafted.name,'Photo fixture');
    assert.equal(drafted.editor_draft.name,'தமிழ் draft');
    const previewResponse = await request('/admin/products/'+product._id+'/preview');
    assert.equal(previewResponse.status,200);
    const previewHtml = await previewResponse.text();
    assert(previewHtml.includes('தமிழ் draft') && previewHtml.includes('https://example.com/draft.webp') && previewHtml.includes('https://example.com/fit.webm'));
    assert.equal((await fetch(origin+'/admin/products/'+product._id+'/preview',{redirect:'manual'})).status,302);
    assert.equal((await fetch(origin+'/?content_preview=1',{redirect:'manual'})).status,403);
    const appearanceHtml = await (await request('/admin/settings/appearance')).text();
    const appearanceCsrf = appearanceHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    const appearanceForm = new URLSearchParams({_csrf:appearanceCsrf,content_action:'draft',homepage_heading:'தமிழ் draft headline'});
    assert.equal((await request('/admin/settings/appearance',appearanceForm)).status,302);
    assert((await (await request('/?content_preview=1')).text()).includes('தமிழ் draft headline'));
    assert(!(await (await request('/')).text()).includes('தமிழ் draft headline'),'Appearance draft must not leak through the shared settings cache');
    appearanceForm.set('content_action','publish');
    assert.equal((await request('/admin/settings/appearance',appearanceForm)).status,302);
    assert((await (await request('/')).text()).includes('தமிழ் draft headline'));
    const contentHtml = await (await request('/admin/content?page=products.ejs')).text();
    const contentCsrf = contentHtml.match(/name="_csrf" value="([^"]+)"/)[1];
    const entries = require('../services/websiteContent').catalog().filter(entry=>entry.page==='products.ejs');
    const contentForm = new URLSearchParams({_csrf:contentCsrf,page:'products.ejs',action:'save'});
    for (const entry of entries) contentForm.set('text_'+entry.key,entry.value);
    contentForm.set('text_'+entries[0].key,'தமிழ் Z');
    assert.equal((await request('/admin/content',contentForm)).status,302);
    const Content = require('../models/mongo/WebsiteContent');
    let stored = await Content.findOne({key:'default'}).lean();
    assert.equal(stored.draft[entries[0].key],'தமிழ் Z');
    assert.equal(stored.published?.[entries[0].key],undefined);
    contentForm.set('action','publish');
    assert.equal((await request('/admin/content',contentForm)).status,302);
    stored = await Content.findOne({key:'default'}).lean();
    assert.equal(stored.published[entries[0].key],'தமிழ் Z');
    contentForm.set('action','restore');
    assert.equal((await request('/admin/content',contentForm)).status,302);
    stored = await Content.findOne({key:'default'}).lean();
    assert.equal(stored.draft[entries[0].key],entries[0].value);
    assert.equal(stored.published[entries[0].key],'தமிழ் Z','Restore must not publish');
    contentForm.set('_csrf','invalid');
    assert.equal((await request('/admin/content',contentForm)).status,403);
    assert.equal((await request(edit,form())).status,302);
    assert.equal(await ProductFile.countDocuments({product_id:product._id}),1,'Publish applies staged documents');
    assert.equal((await Product.findById(product._id).select('+digital_file_map').lean()).digital_file_map.length,1);
    assert.equal((await Product.findById(product._id).lean()).images[0],'https://example.com/draft.webp','Explicit publish applies saved draft media');
    // Restore the original uploaded reference through the model for subsequent failure-preservation checks.
    await Product.updateOne({_id:product._id},{$set:{images:saved}});
    data=form();photo(data,'main_image','fake.png',Buffer.from('not png'));
    assert.equal((await request(edit,data)).status,400);
    assert.deepEqual((await Product.findById(product._id).lean()).images,saved);
    data=form();photo(data,'main_image','pattern.pdf',Buffer.from('%PDF-1.7'),'application/pdf');
    assert.equal((await request(edit,data)).status,400);
    await Product.create({name:'Duplicate fixture',slug:'duplicate-photo-fixture'});
    data=form('duplicate-photo-fixture');photo(data,'main_image');
    assert.equal((await request(edit,data)).status,400);
    assert.deepEqual((await Product.findById(product._id).lean()).images,saved);
    assert.equal((await request(saved[0])).status,200);
    assert.equal((await Product.findById(product._id).lean()).base_price,123);
    data=form();data.set('_csrf','invalid');photo(data,'main_image');
    assert.equal((await request(edit,data)).status,403);
    await Product.updateOne({_id:product._id},{$set:{active:true,status:'active',images:['/images/gallery/01_Front_Pattern.png','/private/pattern.pdf'],digital_file:'secret-pattern.pdf'}});
    const page=await (await request('/product/photo-fixture')).text();
    assert(page.includes('Finished garment photo coming soon'));
    assert(!page.includes('/images/gallery/')&&!page.includes('secret-pattern.pdf'));
    assert.equal((await request('/images/gallery/01_Front_Pattern.png')).status,404);
    assert.equal((await request('/private/pattern.pdf')).status,404);
    assert.equal((await request('/downloads/invalid')).status,404);
    data=form('unpublished-fixture');data.set('admin_action','save');
    assert.equal((await request('/admin/products',data)).status,302);
    const unpublished = await Product.findOne({slug:'unpublished-fixture'}).lean();
    assert.equal(unpublished.active,false);assert.equal(unpublished.status,'draft');
    assert.equal((await request('/product/unpublished-fixture')).status,404);
    assert.equal((await request('/admin/products/'+unpublished._id+'/preview')).status,200);
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));
    await mongoose.disconnect();await mongo.stop();
    const parent=path.resolve(__dirname,'../private/verification/isolated-media');
    assert(root.startsWith(parent+path.sep));
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('Main removal keeps the gallery position across subsequent saves', () => {
  const removed = collectMediaUpdate(existing, {remove_main_image:'on'});
  assert.deepEqual(removed.images, ['',existing.images[1]]);
  assert.deepEqual(collectMediaUpdate(removed).images,removed.images);
  assert.deepEqual(collectMediaUpdate(removed,{remove_gallery_image:'0'}).images,[]);
});
test('Duplicate HTTPS links keep the first occurrence and gallery order', () => {
  const result=collectMediaUpdate(existing,{gallery_image_links:existing.images.join('\n')+'\nhttps://example.com/new.png\nhttps://example.com/new.png'});
  assert.deepEqual(result.images,[...existing.images,'https://example.com/new.png']);
});

test('optionIllustrations prioritizes uploaded images, merges partial drafts cleanly, and versions custom URLs', () => {
  const oi = require('../services/optionIllustrations');
  const uuidUrl = '/uploads/products/12345678-1234-4234-8234-1234567890ab.png';
  const merged = oi.mergeOptionImages(
    { trial: uuidUrl, measurement: '/uploads/products/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg' },
    { digital_1: '/uploads/products/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp' }
  );
  assert.equal(merged.trial, uuidUrl);
  assert.equal(merged.measurement, '/uploads/products/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg');
  assert.equal(merged.digital_1, '/uploads/products/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp');

  const resolved = oi.resolve({ option_images: { digital_1: `${uuidUrl}?v=999`, physical: '/images/options/img5_pattern_hard.jpg', trial: null, tech_pack: '' } });
  assert.equal(resolved.digital_1, uuidUrl);
  assert.equal(resolved.physical, '/images/options/img5_pattern_hard.jpg');
  assert.equal(resolved.trial, '/images/options/trial_fit_sample.jpg');
  assert.equal(resolved.tech_pack, '');

  const ts = new Date('2026-12-20T04:00:00Z');
  assert.equal(oi.versionedUrl(uuidUrl, { updatedAt: ts }), `${uuidUrl}?v=${ts.getTime()}`);
  assert.equal(oi.versionedUrl('/images/options/tech_pack.jpg', { updatedAt: ts }), '/images/options/tech_pack.jpg');
});

test('Chrome E2E: option illustrations upload, Save Draft, Publish, cache-bust replace, remove, and partial draft merge', async () => {
  require('./isolatedTestGuard');
  const fs = require('node:fs');
  const fsp = require('node:fs/promises');
  const path = require('node:path');
  const mongoose = require('mongoose');
  const { MongoMemoryServer } = require('mongodb-memory-server');

  const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache/_npx');
  const pwDir = fs.existsSync(cache)
    ? fs.readdirSync(cache).map(d => path.join(cache, d, 'node_modules/playwright')).find(d => fs.existsSync(path.join(d, 'package.json')))
    : '';
  assert.ok(pwDir, 'Playwright must be available in npx cache for browser verification');

  const id = 'opt-e2e-' + Date.now();
  const root = path.resolve(__dirname, '../private/verification/isolated-media', id);
  Object.assign(process.env, {
    AEP_ISOLATED_MEDIA_TEST: '1',
    AEP_MEDIA_TEST_ID: id,
    MONGOMS_RUNTIME_DOWNLOAD: 'false',
    NODE_ENV: 'development',
    SESSION_SECRET: 'isolated-opt-e2e',
    ADMIN_USERNAME: 'opt-admin',
    ADMIN_PASSWORD: 'isolated-opt-password',
    NOTIFICATIONS_WORKER_ENABLED: 'false',
    SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
    RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '',
    DB_HOST: '127.0.0.1', DB_PORT: '1',
    PATTERN_FILES_DIR: path.join(root, 'patterns')
  });
  delete require.cache[require.resolve('../middleware/productMediaUpload')];
  delete require.cache[require.resolve('../services/productMediaIntegration')];
  delete require.cache[require.resolve('../routes/admin')];
  delete require.cache[require.resolve('../server')];

  const mongo = await bounded(MongoMemoryServer.create({ binary: { version: '7.0.14' } }), 8000, 'MongoMemoryServer timeout');
  let server;
  let browser;
  const fixtureFiles = [];
  try {
    process.env.MONGODB_URI = mongo.getUri();
    await mongoose.connect(mongo.getUri(), { serverSelectionTimeoutMS: 8000 });
    const Product = require('../models/mongo/Product');
    await Product.init();
    server = require('../server').listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;

    const product = await Product.create({
      name: 'Option Illustration Fixture Shirt',
      slug: 'option-illustration-fixture',
      status: 'active',
      active: true,
      base_price: 299,
      physical_price: 499,
      trial_price: 999,
      tech_pack_price: 199,
      mini_marker_price: 149,
      available_sizes: ['S', 'M'],
      pattern_options: { printable: true, physical: true, trial: true }
    });
    delete require.cache[require.resolve('../services/digitalDeliveryService')];
    const delivery = require('../services/digitalDeliveryService');
    const samplePdfBytes = Buffer.from('%PDF-1.4\n%EOF\n');
    for (const sz of ['S', 'M']) {
      await delivery.uploadSizeFile(product._id, 'pdf', sz, `fixture-${sz}.pdf`, samplePdfBytes);
    }

    await fsp.mkdir(root, { recursive: true });
    // Minimal valid 1x1 PNGs with unique trailing chunks so distinct uploads produce unique files.
    const pngBase = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ZkAAAAASUVORK5CYII=', 'base64');
    const makePng = async name => {
      const p = path.join(root, name);
      await fsp.writeFile(p, Buffer.concat([pngBase, Buffer.from(name)]));
      fixtureFiles.push(p);
      return p;
    };

    const { chromium } = require(pwDir);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));

    await page.goto(origin + '/admin/login');
    await page.fill('input[name="username"]', 'opt-admin');
    await page.fill('input[name="password"]', 'isolated-opt-password');
    await Promise.all([
      page.waitForURL('**/admin'),
      page.click('button[type="submit"]')
    ]);

    const editUrl = `${origin}/admin/products/${product._id}/edit`;
    const customerUrl = `${origin}/product/option-illustration-fixture`;
    const targetSlots = ['digital_1', 'digital_2', 'measurement', 'tech_pack', 'physical', 'mini_marker', 'trial'];

    // Step 1: Upload all 7 option slots and Save Draft -> live page still shows fallbacks, preview shows uploads
    await page.goto(editUrl);
    for (const key of targetSlots) {
      const imgPath = await makePng(`${key}-v1.png`);
      await page.setInputFiles(`input[name="option_image_${key}"]`, imgPath);
      const previewSrc = await page.getAttribute(`img[data-slot-preview="${key}"]`, 'src');
      assert.match(previewSrc, /^blob:/, `Admin card updates inline preview immediately for ${key}`);
    }
    await Promise.all([
      page.waitForNavigation(),
      page.click('button[value="save"]')
    ]);

    const afterDraftLiveHtml = await (await fetch(customerUrl)).text();
    assert.match(afterDraftLiveHtml, /soft_copy_bundle_cad\.jpg/);
    assert.match(afterDraftLiveHtml, /measurement_chart\.jpg/);
    assert.match(afterDraftLiveHtml, /tech_pack\.jpg/);

    // Verify Admin Draft Preview shows custom uploads instead of static fallbacks
    const previewRes = await context.request.get(`${origin}/admin/products/${product._id}/preview`);
    assert.equal(previewRes.status(), 200);
    const previewHtml = await previewRes.text();
    const draftDoc = await Product.findById(product._id).select('+editor_draft').lean();
    for (const key of targetSlots) {
      assert.match(draftDoc.editor_draft.option_images[key], /^\/uploads\/products\/[a-f0-9-]{36}\.png$/);
      assert.ok(previewHtml.includes(draftDoc.editor_draft.option_images[key]), `Draft preview renders ${key} upload`);
    }

    // Step 2: Publish & verify customer page prioritizes all 7 uploaded images with cache-buster & no-store header
    await page.goto(editUrl);
    await Promise.all([
      page.waitForNavigation(),
      page.click('button[value="activate"]')
    ]);
    const publishedDoc = await Product.findById(product._id).lean();
    await page.goto(`${origin}/product/${publishedDoc.slug}`);
    for (const key of targetSlots) {
      const storedUrl = publishedDoc.option_images[key];
      assert.match(storedUrl, /^\/uploads\/products\/[a-f0-9-]{36}\.png$/, `Clean path persisted in DB for ${key}`);
      const renderedSrc = await page.locator(`img[src^="${storedUrl}"]`).getAttribute('src');
      assert.ok(renderedSrc && renderedSrc.includes('?v='), `Rendered image ${key} includes cache-buster ?v=`);
      const imgRes = await context.request.get(`${origin}${renderedSrc}`);
      assert.equal(imgRes.status(), 200);
      assert.match(imgRes.headers()['cache-control'] || '', /no-store/, '/uploads/products sends no-store Cache-Control');
    }
    // Hard reload customer page preserves published uploads (not overwritten by static fallbacks)
    await page.reload({ waitUntil: 'networkidle' });
    const postReloadHtml = await page.content();
    for (const fallbackFile of ['soft_copy_bundle_cad.jpg', 'soft_copy_bundle_roll.jpg', 'measurement_chart.jpg', 'tech_pack.jpg', 'img5_pattern_hard.jpg', 'img6_mini_marker.jpg', 'trial_fit_sample.jpg']) {
      assert.ok(!postReloadHtml.includes(`/images/options/${fallbackFile}`), `Fallback ${fallbackFile} does not override published upload`);
    }

    // Step 3: Verify partial editor_draft.option_images never clobbers published slots on Save/Publish
    const replacementPng = await makePng('measurement-partial-v2.png');
    await Product.updateOne({ _id: product._id }, { $set: { 'editor_draft.option_images': { digital_1: publishedDoc.option_images.digital_1 } } });
    await page.goto(editUrl);
    await page.setInputFiles('input[name="option_image_measurement"]', replacementPng);
    await Promise.all([
      page.waitForNavigation(),
      page.click('button[value="activate"]')
    ]);
    const afterPartialReplace = await Product.findById(product._id).lean();
    assert.notEqual(afterPartialReplace.option_images.measurement, publishedDoc.option_images.measurement, 'Measurement replaced with new URL');
    for (const key of targetSlots.filter(k => k !== 'measurement')) {
      assert.equal(afterPartialReplace.option_images[key], publishedDoc.option_images[key], `Unedited slot ${key} preserved across partial draft`);
    }

    // Step 4: Remove one slot (digital_2) & publish, verifying only that slot clears while others persist
    await page.goto(editUrl);
    await page.check('input[name="remove_option_image_digital_2"]');
    await Promise.all([
      page.waitForNavigation(),
      page.click('button[value="activate"]')
    ]);
    const afterRemove = await Product.findById(product._id).lean();
    assert.equal(afterRemove.option_images.digital_2, '');
    assert.equal(afterRemove.option_images.digital_1, afterPartialReplace.option_images.digital_1);
    assert.equal(afterRemove.option_images.tech_pack, afterPartialReplace.option_images.tech_pack);
    assert.deepEqual(pageErrors, [], 'Zero uncaught browser errors');
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    const parent = path.resolve(__dirname, '../private/verification/isolated-media');
    if (root.startsWith(parent + path.sep)) await fsp.rm(root, { recursive: true, force: true });
  }
});
