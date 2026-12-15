const mongoose = require('mongoose');

const PaymentSchema = new mongoose.Schema(
  {
    orders: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order'
      }
    ],
    primaryOrderIdStr: {
      type: String,
      required: true
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    businesses: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Business'
      }
    ],
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    razorpayPaymentId: {
      type: String,
      sparse: true,
      index: true
    },
    razorpaySignature: {
      type: String
    },
    amount: {
      type: Number,
      required: true
    },
    amountPaise: {
      type: Number,
      required: true
    },
    currency: {
      type: String,
      default: 'INR'
    },
    status: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded'],
      default: 'pending'
    },
    paymentMethod: {
      type: String,
      default: 'Razorpay'
    },
    bank: {
      type: String,
      default: ''
    },
    wallet: {
      type: String,
      default: ''
    },
    vpa: {
      type: String,
      default: ''
    },
    errorCode: {
      type: String,
      default: ''
    },
    errorDescription: {
      type: String,
      default: ''
    },
    paidAt: {
      type: Date
    },
    refundId: {
      type: String
    },
    refundStatus: {
      type: String
    },
    refundAmount: {
      type: Number
    },
    refundedAt: {
      type: Date
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('Payment', PaymentSchema);
