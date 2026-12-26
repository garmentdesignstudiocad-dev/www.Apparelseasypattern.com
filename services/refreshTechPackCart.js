// Session carts are snapshots. Refresh Tech Pack lines from published database prices
// before showing cart/checkout, using the same pricing function as checkout submission.
const Product = require('../models/mongo/Product');
const ProductFile = require('../models/mongo/ProductFile');
const Addon = require('../models/mongo/Addon');
const pricing = require('./orderPricing');
const marker = require('./markerOptions');
module.exports = async function refreshTechPackCart(cart) {
  for (const item of cart) {
    const ids = (item.selected_files || []).map(file => file.id);
    if (!ids.length) continue;
    const files = await ProductFile.find({ _id: { $in: ids }, product_id: item.product_id, active: true }).lean();
    if (!files.some(file => /^techpack(?:_|$)/.test(file.upload_slot || '') || file.purpose === 'tech_pack')) continue;
    const product = await Product.findById(item.product_id).lean();
    const addons = await Addon.find({ _id: { $in: (item.selected_addons || []).map(addon => addon.id) }, product_id: item.product_id, active: true }).lean();
    if (!product || product.active === false || files.length !== ids.length || addons.length !== (item.selected_addons || []).length) continue;
    const price = pricing.itemPrice(product, files, addons, item);
    item.selected_files = files.map(file => ({ id: String(file._id), file_name: file.file_name, file_type: file.file_type,
      file_price: marker.filePrice(product, files, file),
      large_size_file_price: file.large_size_file_price != null ? Number(file.large_size_file_price) : null,
      price_per_selected_size: !marker.isMarker(file) && file.price_per_selected_size === true }));
    item.itemUnitTotal = price.unit;
    item.total = price.total;
  }
  return cart;
};
