const express = require('express');
const router = express.Router();
const {
  createOrder,
  getMyOrders,
  getStoreOrders,
  updateOrderStatus,
  verifyPickupCode,
  getAllOrders,
  cancelOrder
} = require('../controllers/orderController');
const { protect, authorize } = require('../middleware/auth');

router.get('/', protect, authorize('admin'), getAllOrders);
router.post('/', protect, createOrder);
router.get('/my-orders', protect, getMyOrders);
router.get('/store-orders', protect, authorize('business', 'admin'), getStoreOrders);
router.patch('/:id/status', protect, authorize('business', 'admin'), updateOrderStatus);
router.patch('/:id/cancel', protect, cancelOrder);
router.post('/verify-code', protect, authorize('business', 'admin'), verifyPickupCode);

module.exports = router;
