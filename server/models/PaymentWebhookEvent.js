const mongoose = require('mongoose');

const PaymentWebhookEventSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    eventType: {
      type: String,
      required: true
    },
    payload: {
      type: mongoose.Schema.Types.Mixed
    },
    processed: {
      type: Boolean,
      default: false
    },
    processedAt: {
      type: Date
    },
    errorMessage: {
      type: String,
      default: ''
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('PaymentWebhookEvent', PaymentWebhookEventSchema);
