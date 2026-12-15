const express = require('express');
const router = express.Router();
const {
  getPaymentConfig,
  createPaymentOrder,
  verifyPayment,
  reportPaymentFailure,
  retryPayment,
  handleWebhook,
  adminRefund,
  getAdminPayments
} = require('../controllers/paymentController');
const { protect, authorize } = require('../middleware/auth');

// Public config (client-safe Key ID only) & Razorpay signed webhook
router.get('/config', getPaymentConfig);
router.post('/webhook', handleWebhook);

// Customer-only Razorpay payment flow
router.post('/create-order', protect, authorize('customer'), createPaymentOrder);
router.post('/verify', protect, authorize('customer'), verifyPayment);
router.post('/failure', protect, authorize('customer'), reportPaymentFailure);
router.post('/retry', protect, authorize('customer'), retryPayment);

// Admin-only transaction oversight & refunds
router.get('/admin/all', protect, authorize('admin'), getAdminPayments);
router.post('/refund', protect, authorize('admin'), adminRefund);

module.exports = router;
