// Money is rounded in paise before totals are combined. Courier is never taxable here.
const paise = value => {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid configured price.');
  return Math.round(amount * 100);
};
const dualSizeService = require('./dualSizeService');

function isMeasurementDoc(file) {
  return Boolean(file && (file.purpose === 'specs' || file.upload_slot === 'measurement' || file.upload_slot === 'measurement_pdf'));
}

function digitalBundlePaise(product, item) {
  if (item.printable_selected === false) return 0;
  const selected = Array.isArray(item.selected_sizes) ? item.selected_sizes : [];
  const usesTiers = product.digital_tier_enabled === true
    || product.large_size_digital_price != null
    || (Array.isArray(product.digital_size_prices) && product.digital_size_prices.length > 0);
  if (usesTiers && selected.length > 0) {
    return selected.reduce((sum, size) => {
      const override = (product.digital_size_prices || []).find(row => dualSizeService.isSizeMatch(row.size, size, '', product));
      if (override && override.price != null) return sum + paise(override.price);
      if (dualSizeService.isExtendedSize(size, product) && product.large_size_digital_price != null) {
        return sum + paise(product.large_size_digital_price);
      }
      return sum + paise(product.base_price);
    }, 0);
  }
  const extraSizes = Math.max(0, selected.length - 1);
  return paise(product.base_price) + extraSizes * paise(product.additional_size_price);
}

function filePricePaise(file, item, product = null) {
  const basePaise = paise(file.file_price);
  if (!file.price_per_selected_size) return basePaise;
  const selected = Array.isArray(item.selected_sizes) ? item.selected_sizes : [];
  if (!selected.length) return 0;
  const largePrice = file.large_size_file_price != null
    ? file.large_size_file_price
    : (isMeasurementDoc(file) && product?.measurement_large_price != null ? product.measurement_large_price : null);
  if (largePrice == null) return basePaise * selected.length;
  const largePaise = paise(largePrice);
  return selected.reduce((sum, size) => sum + (dualSizeService.isExtendedSize(size, product || item) ? largePaise : basePaise), 0);
}
function itemPrice(product, files, addons, item) {
  const trialError = require('./trialQuantity').validateItems([item]);
  if (trialError) throw new Error(trialError);
  const {isMarker}=require('./markerOptions');
  const quantity = Number(item.quantity ?? 1);
  const digital = digitalBundlePaise(product, item) + files.filter(f=>!isMarker(f)).reduce((n,f)=>n+filePricePaise(f,item,product),0) + (files.some(isMarker) ? paise(product.mini_marker_price) : 0);
  const addon = addons.reduce((n,a)=>n+paise(a.price),0);
  const chosen=item.selected_sizes || [];
  const physicalChosen = (Array.isArray(item.physical_sizes) && item.physical_sizes.length) ? item.physical_sizes : chosen;
  const physicalQty = Number(item.physical_quantity ?? (Array.isArray(item.physical_sizes) ? item.physical_sizes.length : 0));
  const usesPhysicalTiers = Boolean(product.size_prices?.length) || product.large_size_physical_price != null;
  const physical = physicalQty > 0 && physicalChosen.length && usesPhysicalTiers
    ? Math.round(physicalChosen.reduce((sum,size)=>{
        const customRow = (product.size_prices || []).find(row=>dualSizeService.isSizeMatch(row.size,size,'',product));
        if (customRow && customRow.price != null) return sum + paise(customRow.price);
        if (dualSizeService.isExtendedSize(size, product) && product.large_size_physical_price != null) {
          return sum + paise(product.large_size_physical_price);
        }
        return sum + paise(product.physical_price);
      },0) * physicalQty / physicalChosen.length)
    : physicalQty * paise(product.physical_price);
  const trial = Number(item.trial_quantity || 0) * paise(product.trial_price);
  return {digital:(digital*quantity + addon*Math.max(1,quantity))/100, addons:addon*Math.max(1,quantity)/100, physical:physical/100, trial:trial/100,
    unit:(digital+addon)/100, total:(digital*quantity+addon*Math.max(1,quantity)+physical+trial)/100};
}
async function taxRate() {
  const Model = require('../models/mongo/TaxSettings');
  const settings = await Model.findOne({key:'default'}).lean() || new Model().toObject();
  const rate = settings.enabled === false ? 0 : Number(settings.percentage);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Invalid configured tax rate.');
  return rate;
}
function totals(subtotal, courierCharge=0, rate=18) {
  const base=paise(subtotal),courier=paise(courierCharge),gst=Math.round(base*rate/100),amount=base+courier+gst;
  if(!Number.isSafeInteger(amount))throw new Error('Invalid order total.');
  return {subtotal:base/100,courier:courier/100,tax:gst/100,total:amount/100,amount};
}
module.exports = {filePricePaise,itemPrice,totals,taxRate};
