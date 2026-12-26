const crypto=require('crypto'),path=require('path'),fs=require('fs/promises');
const Order=require('../models/mongo/Order');
const dual = require('./dualSizeService');
const matchesSize = (entry, size, product) => dual.isSizeMatch(entry.size, size, entry.format, product);
const physical=order=>order.items.some(item=>item.physical_quantity>0 || item.trial_quantity>0);
function root(){const dir=path.resolve(process.env.PATTERN_FILES_DIR || path.join(__dirname,'../private/patterns'));const publicDir=path.resolve(__dirname,'../public');if(dir===publicDir || dir.startsWith(publicDir+path.sep))throw new Error('Pattern files must be outside public.');return dir;}
async function privateRoot(){
  const base=await fs.realpath(root()),publicDir=await fs.realpath(path.join(__dirname,'../public'));
  const relative=path.relative(publicDir,base);
  if(!relative || (!relative.startsWith('..'+path.sep) && relative!=='..' && !path.isAbsolute(relative)))throw new Error('Pattern files must be outside public.');
  return base;
}
async function filePath(file){
  if(typeof file!=='string' || !/^[a-zA-Z0-9_.-]+$/.test(file) || file==='.' || file==='..')return null;
  try{const base=await privateRoot(),actual=await fs.realpath(path.join(base,file));if(!actual.startsWith(base+path.sep) || !(await fs.stat(actual)).isFile())return null;return actual;}catch{return null;}
}
// One immutable private binary per product, format and size. Replacement only
// changes the current mapping; already-issued orders retain their file version.
async function uploadSizeFile(productId,format,size,originalName,bytes,mime='') {
  const Product=require('../models/mongo/Product');
  const product=await Product.findById(productId).select('+digital_file_map').lean();
  const fail=message=>{throw Object.assign(new Error(message),{status:400});};
  if(!product)fail('Product not found.');
  if(!['dxf','hpgl','plt','pdf'].includes(format))fail('Choose a supported pattern format.');
  const ext=require('./digitalUploadValidation').validate(originalName,bytes,format,mime,30*1024*1024);
  const allProductSizes = [...new Set([...(product.available_sizes || []), ...(product.size_configs || []).map(s => s.alpha)])];
  const savedSize = allProductSizes.find(value => dual.isSizeMatch(value, size, format, product));
  if(!savedSize)fail('Choose a saved product size. Save size changes first.');
  size = dual.canonicalSize(size, product);
  const replacedSizes = [...new Set([size, ...(product.digital_file_map || []).filter(entry => matchesSize(entry, size, product)).map(entry => entry.size)])];
  await fs.mkdir(root(),{recursive:true});
  const directory=await privateRoot(),name=crypto.randomBytes(24).toString('hex')+ext;
  await fs.writeFile(path.join(directory,name),bytes,{flag:'wx',mode:0o600});
  try {
    const result=await Product.updateOne({_id:productId,$or:[{available_sizes:savedSize},{'size_configs.alpha':savedSize}]},[{$set:{digital_file_map:{$concatArrays:[{$filter:{input:{$ifNull:['$digital_file_map',[]]},as:'entry',cond:{$not:[{$and:[{$eq:['$$entry.format',{$literal:format}]},{$in:['$$entry.size',{$literal:replacedSizes}]}]}]}}},{$literal:[{format,size,file:name,original_name:originalName}]}]}}}],{updatePipeline:true});
    if(!result.matchedCount)fail('Product sizes changed. Reload the editor.');
  } catch(error) {await fs.unlink(path.join(directory,name)).catch(()=>{});throw error;}
  return {success:true,mapped:true,format,size,fileName:originalName,fileType:ext.slice(1)};
}
async function validateSelection(product,selectedFiles,item) {
  const unavailable='Selected digital files are not available for download. Contact the studio before checkout.';
  if(Number(item.quantity ?? 1)<=0)return '';
  if(item.printable_selected!==false){
    const sizes=Array.isArray(item.selected_sizes)?item.selected_sizes:[];
    if(sizes.length && (product.digital_file_map?.length || !product.digital_file)){
      const formats=Array.isArray(item.selected_formats)?item.selected_formats:[];
      if(!formats.length || formats.some(format=>!['dxf','hpgl','plt','pdf'].includes(format)))return unavailable;
      for(const size of new Set(sizes)){
        const sizeMatches=(product.digital_file_map || []).filter(entry=>formats.includes(entry.format) && matchesSize(entry,size,product));
        if(!sizeMatches.length || formats.some(format => sizeMatches.filter(entry=>entry.format===format).length > 1))return unavailable;
      }
      for(const format of new Set(formats)){
        const formatMatches=(product.digital_file_map || []).filter(entry=>entry.format===format && sizes.some(size=>matchesSize(entry,size,product)));
        if(!formatMatches.length)return unavailable;
        for(const entry of formatMatches){
          if(!['.'+format,'.zip'].includes(path.extname(entry.file).toLowerCase()) || !await filePath(entry.file))return unavailable;
        }
      }
    }else if(typeof product.digital_file==='string'){
      const ext=path.extname(product.digital_file).slice(1).toLowerCase();
      if(item.selected_formats?.length && (item.selected_formats.length!==1 || item.selected_formats[0]!==ext))return unavailable;
      if(!await filePath(product.digital_file))return unavailable;
    }else if(product.digital_file_map?.length || sizes.length || item.selected_formats?.length){
      return unavailable;
    }
  }else if(!selectedFiles.length)return unavailable;
  for(const file of selectedFiles)if(!file.digital_file || !await filePath(file.digital_file))return unavailable;
  return '';
}
async function availableBundleFormats(product, selectedSizes) {
  if (!product || !Array.isArray(selectedSizes) || !selectedSizes.length) return [];
  const available = [];
  for (const format of ['dxf', 'hpgl', 'plt', 'pdf']) {
    let hasFormat = false;
    for (const size of selectedSizes) {
      const match = (product.digital_file_map || []).filter(entry => entry.format === format && matchesSize(entry,size,product));
      if (match.length === 1 && ['.' + format, '.zip'].includes(path.extname(match[0].file).toLowerCase())) {
        hasFormat = true;
        break;
      }
    }
    if (hasFormat) {
      let filesOk = true;
      for (const size of selectedSizes) {
        const matches = (product.digital_file_map || []).filter(entry => entry.format === format && matchesSize(entry,size,product));
        if (matches.length > 1 || matches.some(entry => !['.' + format, '.zip'].includes(path.extname(entry.file).toLowerCase()))) { filesOk = false; break; }
        for (const m of matches) {
          if (!await filePath(m.file)) { filesOk = false; break; }
        }
        if (!filesOk) break;
      }
      if (filesOk) available.push(format);
    }
  }
  return available;
}

// Expose only verified format/size availability; never expose private filenames.
async function purchaseAvailability(product, files) {
  const formats = {};
  for (const format of ['dxf','hpgl','plt','pdf']) {
    formats[format] = [];
    for (const size of dual.canonicalizeSizes(product.available_sizes || [], product)) {
      if (!await validateSelection(product, [], {quantity:1, selected_formats:[format], selected_sizes:[size]})) formats[format].push(size);
    }
  }
  const readyFiles = [];
  for (const file of files) if (file.active !== false && await filePath(file.digital_file)) {
    const {digital_file, ...publicFile} = file;
    readyFiles.push(publicFile);
  }
  return {formats, files:readyFiles};
}
async function getSecurityDurations() {
  let secSettings = null;
  try {
    secSettings = await require('../models/mongo/DigitalSecuritySettings').findOne({ key: 'default' }).lean();
  } catch {}
  const dlHours = Math.min(48, Math.max(24, Number(secSettings?.download_link_hours || 24)));
  const onlineDays = Math.max(1, Number(secSettings?.online_access_days || 30));
  return { dlHours, onlineDays };
}

async function ensure(id){
  let order=await Order.findById(id).select('+download_token +download_assets').lean();
  if(!order || order.payment_status!=='paid' || !order.payment_verified_at || order.order_status==='cancelled' || !order.items.length)return null;
  if(!order.items.some(item=>Number(item.quantity ?? 1)>0))return null;
  if(order.download_token){
    if(!order.download_assets?.length)return null;
    for(const asset of order.download_assets)if(!await filePath(asset.file))return null;
    return order;
  }
  const assets=[];
  for(const item of order.items){
    if(Number(item.quantity ?? 1)===0)continue;
    const product=await require('../models/mongo/Product').findById(item.product_id).select('+digital_file +digital_file_map').lean();
    const files=[];
    if(item.printable_selected!==false && item.selected_sizes?.length){
      if (!product || await validateSelection(product, [], item)) return null;
      for(const size of [...new Set(item.selected_sizes)]){
        const sizeFormats = await availableBundleFormats(product, [size]);
        const formatsToDeliver = item.selected_formats?.length ? item.selected_formats.filter(f => sizeFormats.includes(f)) : sizeFormats;
        for(const format of formatsToDeliver){
          const match=(product?.digital_file_map || []).filter(entry=>entry.format===format && matchesSize(entry,size,product));
          if(match.length===1 && ['.'+format,'.zip'].includes(path.extname(match[0].file).toLowerCase())){
            files.push({name:match[0].original_name || product.name+' - '+format.toUpperCase()+' - '+size,file:match[0].file});
          }
        }
      }
    }else if(item.printable_selected!==false){
      // Legacy unsized purchases retain their explicitly configured base file.
      if(!product?.digital_file)return null;
      const ext=path.extname(product.digital_file).slice(1).toLowerCase();
      if(item.selected_formats?.length && (item.selected_formats.length!==1 || item.selected_formats[0]!==ext))return null;
      files.push({name:product.name,file:product.digital_file});
    }
    for(const selected of item.selected_files || []){
      const asset=await require('../models/mongo/ProductFile').findOne({_id:selected.id,product_id:item.product_id}).select('+digital_file').lean();
      if(!asset?.digital_file)return null;
      files.push({name:asset.file_name,file:asset.digital_file,watermark_pdf:asset.watermark_pdf===true && ['specs','tech_pack'].includes(asset.purpose) && path.extname(asset.digital_file).toLowerCase()==='.pdf'});
    }
    if(!files.length)return null;
    for(const asset of files){if(!await filePath(asset.file))return null;if(!assets.some(existing=>existing.file===asset.file))assets.push(asset);}
  }
  const { dlHours, onlineDays } = await getSecurityDurations();
  const issuedAt=new Date();
  const grant={download_token:crypto.randomBytes(32).toString('hex'),digital_delivery_issued_at:issuedAt,download_expires_at:new Date(issuedAt.getTime()+dlHours*3600000),online_access_expires_at:new Date(issuedAt.getTime()+onlineDays*86400000),download_assets:assets};
  await Order.updateOne({_id:id,payment_status:'paid',payment_verified_at:{$ne:null},order_status:{$ne:'cancelled'},download_token:{$exists:false}},{$set:grant,$addToSet:{notification_jobs:{key:'digital-ready',event:'digital_ready',status:'Download ready'}}});
  return Order.findById(id).select('+download_token +download_assets').lean();
}
async function reconcile(){
  for await(const order of Order.find({payment_status:'paid',payment_verified_at:{$ne:null},download_token:{$exists:false},order_status:{$ne:'cancelled'},'items.quantity':{$gt:0}}).select('_id').lean().cursor())await ensure(order._id);
}

async function reissue(id) {
  const order = await ensure(id);
  if (!order?.download_token || !order.download_assets?.length) return null;
  for (const asset of order.download_assets) if (!await filePath(asset.file)) return null;
  const { dlHours, onlineDays } = await getSecurityDurations();
  const issuedAt = new Date();
  const updated = await Order.findOneAndUpdate({ _id:id, payment_status:'paid', payment_verified_at:{$ne:null}, order_status:{$ne:'cancelled'}, download_token:order.download_token }, {
    $set:{download_token:crypto.randomBytes(32).toString('hex'),download_expires_at:new Date(issuedAt.getTime()+dlHours*3600000),online_access_expires_at:order.online_access_expires_at && order.online_access_expires_at > issuedAt ? order.online_access_expires_at : new Date(issuedAt.getTime()+onlineDays*86400000),digital_delivery_issued_at:issuedAt},
    $push:{notification_jobs:{key:crypto.randomUUID(),event:'digital_ready',status:'Download ready'}}
  }, {new:true}).select('+download_token +download_assets').lean();
  if (updated) await require('./notificationService').safeFlush('product_order',id);
  return updated;
}
async function manualGrant(id, customAssets) {
  // Manual delivery cannot extend an order to arbitrary private files.
  const order = await ensure(id);
  if (!order?.download_assets?.length) return null;
  if (customAssets && (!Array.isArray(customAssets) || customAssets.length !== order.download_assets.length || customAssets.some(asset => !order.download_assets.some(purchased => purchased.file === asset.file)))) return null;
  return reissue(id);
}

module.exports={purchaseAvailability,availableBundleFormats,uploadSizeFile,validateSelection,ensure,reconcile,reissue,manualGrant,root,privateRoot,filePath,physical};
