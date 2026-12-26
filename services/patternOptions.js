// Missing option settings retain the legacy purchase contract for existing records.
const sizes = ['XS','S','M','L','XL','2XL','3XL','4XL','5XL'];
const publicFilter = {active:true, status:{$ne:'draft'}};
function availability(product) {
  return {printable:product.pattern_options?.printable !== false, physical:product.pattern_options?.physical !== false, trial:product.pattern_options?.trial !== false};
}
function printable(item) { return item.printable_selected !== false; }
function validate(product, files, item) {
  const dual = require('./dualSizeService');
  if (dual.hasExplicitConfigs(product) || dual.isShirt(product)) {
    for (const key of ['selected_sizes', 'physical_sizes', 'mini_marker_sizes']) if (Array.isArray(item[key])) item[key] = dual.canonicalizeSizes(item[key], product);
    if (item.trial_sizes) {
      const canonical = {};
      for (const [size, qty] of Object.entries(item.trial_sizes)) { const key = dual.canonicalSize(size, product); canonical[key] = Number(canonical[key] || 0) + Number(qty); }
      item.trial_sizes = canonical;
    }
    product = {...(product.toObject ? product.toObject() : product), available_sizes: dual.canonicalizeSizes(product.available_sizes, product), size_prices: (product.size_prices || []).map(row => ({size: dual.canonicalSize(row.size, product), price: row.price}))};
  }
  const markerError=require('./markerOptions').validateFiles(product,files,item);
  if(markerError)return markerError;
  const available=availability(product), selected=item.selected_sizes || [];
  const physicalSelected = (Array.isArray(item.physical_sizes) && item.physical_sizes.length) ? item.physical_sizes : null;
  const trialSizes = (item.trial_sizes && typeof item.trial_sizes === 'object' && Object.keys(item.trial_sizes).length)
    ? Object.keys(item.trial_sizes)
    : (physicalSelected || selected);
  const priced=value=>value!==null && value!=='' && Number.isFinite(Number(value)) && Number(value)>0;
  const digitalPriceFor = size => {
    const ov = (product.digital_size_prices || []).find(row => dual.isSizeMatch(row.size, size, '', product));
    if (ov && ov.price != null) return ov.price;
    if ((product.digital_tier_enabled === true || product.large_size_digital_price != null) && dual.isExtendedSize(size, product) && product.large_size_digital_price != null) {
      return product.large_size_digital_price;
    }
    return product.base_price;
  };
  if(Number(item.quantity ?? 1)>0 && printable(item) && (!priced(product.base_price) || (selected.length > 0 && (product.digital_tier_enabled === true || product.large_size_digital_price != null || product.digital_size_prices?.length) && !selected.every(size => priced(digitalPriceFor(size))))))return 'Digital pattern price is unavailable.';
  if(Number(item.quantity ?? 1)>0 && files.some(file=>!require('./markerOptions').isMarker(file) && !priced(file.file_price)))return 'Selected document price is unavailable.';
  const physicalPriceFor = size => {
    const row = product.size_prices?.find(r => dual.isSizeMatch(r.size, size, '', product));
    if (row && row.price != null) return row.price;
    if (dual.isExtendedSize(size, product) && product.large_size_physical_price != null) return product.large_size_physical_price;
    return product.physical_price;
  };
  if(Number(item.physical_quantity)>0 && !(item.physical_sizes?.length ? item.physical_sizes : selected).every(size=>priced(physicalPriceFor(size))))return 'Physical pattern price is unavailable.';
  if(Number(item.physical_quantity)>0 && !priced(product.physical_price) && !(item.physical_sizes?.length || selected.length))return 'Physical pattern price is unavailable.';
  if(Number(item.trial_quantity)>0 && trialSizes.length && !product.available_sizes?.length)return 'Trial sample sizes are not configured.';
  if(Number(item.trial_quantity)>0 && !priced(product.trial_price))return 'Trial sample price is unavailable.';
  if(Number(item.trial_quantity)>0 && product.available_sizes?.length && (!trialSizes.length || trialSizes.some(size=>!product.available_sizes.includes(size)) || (!item.trial_sizes && Number(item.trial_quantity)%trialSizes.length!==0)))return 'Select configured sizes and a whole-number sample quantity for each size.';
  if(physicalSelected && Number(item.trial_quantity)>0) {
    if(trialSizes.length !== physicalSelected.length || trialSizes.some(size => !physicalSelected.includes(size))) {
      return 'Trial sample sizes must match selected Hard Copy sizes.';
    }
  }
  const trialError = require('./trialQuantity').validateItems([item]);
  if (trialError) return trialError;
  if(Number(item.quantity ?? 1)>0 && printable(item) && product.available_sizes?.length && (!Array.isArray(item.selected_formats) || !item.selected_formats.length || item.selected_formats.some(format=>!['dxf','hpgl','plt','pdf'].includes(format))))return 'Select at least one valid digital format.';
  if(files.some(file=>file.price_per_selected_size && !require('./markerOptions').isMarker(file))) {
    if(!Array.isArray(item.selected_sizes) || !selected.length)return 'Select at least one size for per-size digital files.';
    if(selected.some(size=>typeof size!=='string' || !/^[a-zA-Z0-9 ._-]{1,40}$/.test(size.trim())) || new Set(selected.map(size=>size.trim().toLowerCase())).size!==selected.length)return 'Choose each size only once for per-size digital files.';
  }
  if(product.status==='draft' || product.status==='coming_soon')return 'This pattern is not available to purchase yet.';
  if(Number(item.quantity ?? 1)>0 && printable(item) && !available.printable)return 'Printable soft copy is unavailable.';
  if(Number(item.quantity ?? 1)>0 && !printable(item) && !files.length)return 'Select a digital option.';
  if(Number(item.physical_quantity)>0 && !available.physical)return 'Physical pattern is unavailable.';
  if(Number(item.trial_quantity)>0 && !available.trial)return 'Trial sample is unavailable.';
  if(Number(item.quantity ?? 1)>0 && (printable(item) || files.some(file=>!require('./markerOptions').isMarker(file) && file.price_per_selected_size)) && product.available_sizes?.length && (!selected.length || selected.some(size=>!product.available_sizes.includes(size))))return 'Select the configured sizes for this pattern.';
  if(selected.length && product.available_sizes?.length && selected.some(size=>!product.available_sizes.includes(size)))return 'Select the configured sizes for this pattern.';
  if(Number(item.physical_quantity)>0 && product.available_sizes?.length && !physicalSelected && (Array.isArray(item.physical_sizes) || !selected.length))return 'Select at least one size for physical patterns.';
  if(Number(item.physical_quantity)>0 && physicalSelected && product.available_sizes?.length && physicalSelected.some(size=>!product.available_sizes.includes(size)))return 'Select configured sizes for physical patterns.';
  if(Number(item.physical_quantity)>0 && physicalSelected && Number(item.physical_quantity)%physicalSelected.length!==0)return 'Choose a whole-number print quantity for each selected physical size.';
  if(!physicalSelected && product.available_sizes?.length && Number(item.physical_quantity)>0 && selected.length>0 && Number(item.physical_quantity)%selected.length!==0)return 'Physical and trial quantities must include each selected size.';
  if(!item.trial_sizes && product.available_sizes?.length && Number(item.trial_quantity)>0 && trialSizes.length>0 && Number(item.trial_quantity)%trialSizes.length!==0)return 'Physical and trial quantities must include each selected size.';
  return '';
}
function physicalUnit(product, selected=[]) {
  if(!selected.length)return Number(product.physical_price || 0);
  return selected.reduce((sum,size)=>sum+Number(product.size_prices?.find(row=>require('./dualSizeService').isSizeMatch(row.size,size,'',product))?.price ?? product.physical_price ?? 0),0)/selected.length;
}
function parse(body) {
  if(body.pattern_configuration!=='1')return {};
  const text=(key,max=300)=>require('./businessValidation').text(body,key,max);
  const category=text('category',80).toLowerCase();
  if(category && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(category))throw new Error('Use a category slug such as shirts or womens-dresses.');
  const status=text('status');if(!['active','draft','coming_soon'].includes(status))throw new Error('Choose a product status.');
  const dual = require('./dualSizeService');
  let size_configs;
  let available_sizes;
  let allConfiguredSizes;
  if (body.size_configs_json !== undefined && String(body.size_configs_json).trim() !== '') {
    const parsed = dual.parseSizeConfigs(body.size_configs_json);
    size_configs = parsed.size_configs;
    available_sizes = parsed.available_sizes;
    allConfiguredSizes = size_configs.map(s => s.alpha);
  } else {
    available_sizes = dual.canonicalizeSizes((text('available_sizes',500)).split(',').map(s=>s.trim()).filter(Boolean), body);
    if(available_sizes.some(s=>!/^[a-zA-Z0-9 ._/-]{1,40}$/.test(s)))throw new Error('Check available sizes.');
    allConfiguredSizes = available_sizes;
  }
  const size_prices=text('size_prices',3000).split(/\r?\n/).filter(Boolean).map(line=>{const [size,value,...rest]=line.split('=');const price=Number(value);const canon = dual.canonicalSize(size, size_configs ? { ...body, size_configs } : body); if(rest.length || !allConfiguredSizes.includes(canon) || !value?.trim() || !Number.isFinite(price) || price<0 || price>1000000)throw new Error('Use one configured size=price per line.');return {size:canon,price};});
  if(new Set(size_prices.map(s=>s.size)).size!==size_prices.length)throw new Error('Use each size price once.');
  const media={};for(const key of ['sample_image_url','video_url']){media[key]=text(key,2048);if(media[key] && !require('../config/appearance').safeUrl(media[key]))throw new Error('Use an HTTP(S) media URL.');}
  return {category,status,available_sizes,...(size_configs !== undefined ? { size_configs } : {}),size_prices,...media,featured:body.featured==='on',printable_dimensions:text('printable_dimensions',500),pattern_options:{printable:body.printable_enabled==='on',physical:body.physical_enabled==='on',trial:body.trial_enabled==='on'}};
}
module.exports={sizes,publicFilter,availability,printable,validate,physicalUnit,parse};
