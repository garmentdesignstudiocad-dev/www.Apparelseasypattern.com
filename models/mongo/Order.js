const { Schema, model } = require('mongoose');

const { schema: OrderItemSchema } = require('./OrderItem');

const OrderSchema = new Schema(
  {
    ...require('./communicationFields'),
    courier_payment_separate: {type:Boolean,default:false},
    shipping_payment_status: {type:String,enum:['not_applicable','not_collected','paid_separately'],default:'not_applicable'},
    courier_booking_status: {type:String,enum:['not_required','not_booked','booked'],default:'not_required'},
    customer_snapshot: {name:String,email:String,phone:String},
    account_customer_id: {type:Schema.Types.ObjectId,ref:'Customer',index:true},
    shipping_address:String,shipping_city:String,shipping_state:String,
    courier_id:String,courier_name:String,
    customer_selected_courier:{type:Boolean,default:false},
    delivery_flow_version:Number,
    destination_region_id:String,destination_region:String,dispatch_location:String,
    tracking_number:{type:String,maxlength:100},tracking_url:String,dispatch_date:Date,
    shipping_status:{type:String,enum:['Confirmed','Preparing','Ready to Dispatch','Shipped','Delivered','Cancelled','Pending','Packed','In Transit','Returned'],default:'Pending'},
    shipping_version:{type:Number,default:0},shipping_notification_keys:{type:[String],default:[]},
    shipping_arranged_separately:{type:Boolean,default:false},
    download_token:{type:String,select:false},download_expires_at:Date,digital_delivery_issued_at:Date,
    online_access_expires_at:{type:Date,default:null},
    access_renewal_count:{type:Number,default:0},
    download_expiry_notified_at:{type:Date,default:null},
    online_expiry_notified_at:{type:Date,default:null},
    download_assets:{type:[new Schema({name:String,file:String,watermark_pdf:Boolean},{_id:false})],select:false,default:undefined},
    customer_id: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: true,
    },

    items: {
      type: [OrderItemSchema],
      default: [],
    },

    subtotal: {
      type: Number,
      default: 0,
    },
    original_subtotal: {
      type: Number,
      default: 0,
    },
    reward_points_redeemed: {
      type: Number,
      default: 0,
    },
    reward_discount_amount: {
      type: Number,
      default: 0,
    },
    reward_points_awarded: {
      type: Number,
      default: 0,
    },
    subscription_id: {
      type: Schema.Types.ObjectId,
      ref: 'CustomerSubscription',
      default: null,
    },
    subscription_plan_code: {
      type: String,
      default: '',
    },
    subscription_discount_percent: {
      type: Number,
      default: 0,
    },
    subscription_discount_amount: {
      type: Number,
      default: 0,
    },
    bundle_discount_amount: {
      type: Number,
      default: 0,
    },
    bundle_type: {
      type: String,
      default: '',
    },
    margin_protection_applied: {
      type: Boolean,
      default: false,
    },
    total_discount_capped: {
      type: Boolean,
      default: false,
    },
    high_value_free_product_id: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      default: null,
    },
    high_value_free_product_name: {
      type: String,
      default: '',
    },
    high_value_free_product_size: {
      type: String,
      default: '',
    },
    sample_credit_id: {
      type: Schema.Types.ObjectId,
      ref: 'SampleCredit',
      default: null,
    },
    sample_credit_amount: {
      type: Number,
      default: 0,
    },
    refunded_at: {
      type: Date,
      default: null,
    },

    addon_total: {
      type: Number,
      default: 0,
    },

    physical_total: {
      type: Number,
      default: 0,
    },

    trial_total: {
      type: Number,
      default: 0,
    },

    // Delivery
    delivery_charge: {
      type: Number,
    },
    free_delivery_applied: {
      type: Boolean,
      default: false,
    },

    delivery_pincode: {
      type: String,
      default: '',
    },
    delivery_zone: {
      type: String,
      default: '',
    },

    delivery_state: { type: String, default: '' },
    delivery_district: { type: String, default: '' },
    delivery_min_days: { type: Number },
    delivery_max_days: { type: Number },
    estimated_delivery_from: { type: Date },
    estimated_delivery_to: { type: Date },

    // GST / Tax
    tax_rate: {
      type: Number,
      default: 0,
    },

    tax_amount: {
      type: Number,
      default: 0,
    },

    grand_total: {
      type: Number,
      default: 0,
    },

    order_status: {
      type: String,
      default: 'pending',
    },

    payment_status: {
      type: String,
      default: 'unpaid',
    },

    payment_reference: {
      type: String,
    },
    // Keep the gateway order reference after payment, so callbacks can be retried safely.
    razorpay_order_id: { type: String, index: true },

    payment_gateway: {
      type: String,
      enum: ['razorpay'],
    },
  },
  {
    timestamps: true,
  }
);

OrderSchema.index({download_token:1},{unique:true,partialFilterExpression:{download_token:{$type:'string'}}});
module.exports = model('Order', OrderSchema);
