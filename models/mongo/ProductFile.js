const { Schema, model } = require('mongoose');

const ProductFileSchema = new Schema({
  product_id: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  import_source_key: { type: String, default: undefined },
  upload_slot:{type:String,enum:[
    'techpack','measurement','marker','basic_pattern_pdf',
    'dxf_pdf','dxf_zip',
    'hpgl_pdf','hpgl_zip',
    'plt_pdf','plt_zip',
    'pdf_zip',
    'techpack_pdf','techpack_zip',
    'measurement_pdf','measurement_csv','measurement_zip',
    'basic_measurement_pdf','basic_measurement_csv','basic_measurement_zip',
    'marker_pdf','marker_zip',
    'physical_pdf','optimized_marker_pdf','soft_copy_preview_pdf','measurement_sample_pdf','techpack_sample_pdf',
  ],default:undefined},
  free_basic_approved: { type: Boolean, default: false },
  free_basic_size: { type: String, default: '' },
  file_name: { type: String, required: true },
  watermark_pdf:{type:Boolean,default:false},
  purpose: {type:String,enum:['other','dxf','tech_pack','specs'],default:'other'},
  file_type: { type: String, required: true },
  file_price: { type: Number, default: 0, min: 0, max: 1000000 },
  large_size_file_price: { type: Number, default: null, min: 0, max: 1000000 },
  price_per_selected_size: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  digital_file:{type:String,select:false},
}, { timestamps: true });

module.exports = model('ProductFile', ProductFileSchema);
