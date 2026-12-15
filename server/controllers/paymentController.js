const crypto = require('crypto');
const Razorpay = require('razorpay');
const Order = require('../models/Order');
const Listing = require('../models/Listing');
const Business = require('../models/Business');
const User = require('../models/User');
const Payment = require('../models/Payment');
const PaymentWebhookEvent = require('../models/PaymentWebhookEvent');
const Notification = require('../models/Notification');
const baseLogger = require('../config/logger');
const { invalidateOrderRelatedCaches } = require('../middleware/cache');

const logger = baseLogger.createServiceLogger('payment-controller');

function getRazorpayClient() {
  const key_id = process.env.RAZORPAY_KEY_ID || '';
  const key_secret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!key_id || !key_secret) {
    const err = new Error('Razorpay payment gateway is not configured on the server.');
    err.status = 503;
    throw err;
  }
  return new Razorpay({ key_id, key_secret });
}

function verifySignatureHmac(orderId, paymentId, signature) {
  const secret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!secret || !orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
  } catch {
    return false;
  }
}

function verifyWebhookHmac(rawBody, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
  if (!secret || !signature || !rawBody) return false;
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
  } catch {
    return false;
  }
}

// Helper: Generate unique human-readable order number
async function generateOrderNumber() {
  const rand = Math.floor(100 + Math.random() * 900);
  const count = await Order.countDocuments();
  return `PL-${8000 + count + 1}-${rand}`;
}

// Helper: Create notifications cleanly without failing transactions
async function safeNotify(payload) {
  try {
    await Notification.create(payload);
  } catch (e) {
    logger.warn('Notification creation failed', { error: e.message });
  }
}

// @desc    Get public Razorpay checkout config (NEVER exposes secret keys)
// @route   GET /api/payments/config
// @access  Public
exports.getPaymentConfig = (req, res) => {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const hasSecret = Boolean(process.env.RAZORPAY_KEY_SECRET);
  res.status(200).json({
    success: true,
    keyId,
    currency: process.env.RAZORPAY_CURRENCY || 'INR',
    isConfigured: Boolean(keyId && hasSecret),
    mode: keyId.startsWith('rzp_live_') ? 'live' : 'test'
  });
};

// @desc    Create Razorpay order from cart/item using server-side DB prices & atomic inventory lock
// @route   POST /api/payments/create-order
// @access  Private (Customer only)
exports.createPaymentOrder = async (req, res) => {
  const decrementedLocks = [];
  const createdOrderIds = [];

  try {
    const client = getRazorpayClient();
    const { items, listingId, quantity, notes } = req.body;

    // Normalize input into array of { listingId, quantity }
    let requestedItems = [];
    if (Array.isArray(items) && items.length > 0) {
      requestedItems = items.map(i => ({
        listingId: i.listingId || i.id,
        quantity: Math.max(1, parseInt(i.quantity, 10) || 1)
      }));
    } else if (listingId) {
      requestedItems = [
        { listingId, quantity: Math.max(1, parseInt(quantity, 10) || 1) }
      ];
    }

    if (requestedItems.length === 0) {
      return res.status(400).json({ success: false, message: 'No food items selected for checkout.' });
    }

    // Aggregate duplicate listingIds in request
    const mergedMap = new Map();
    for (const reqItem of requestedItems) {
      if (!reqItem.listingId) continue;
      mergedMap.set(reqItem.listingId, (mergedMap.get(reqItem.listingId) || 0) + reqItem.quantity);
    }

    // Group validated items by business so each restaurant receives its own Order
    const businessGroups = new Map();
    let grandTotal = 0;

    for (const [id, qty] of mergedMap.entries()) {
      // Atomic conditional decrement to prevent overselling
      const listing = await Listing.findOneAndUpdate(
        { _id: id, status: 'active', quantity: { $gte: qty } },
        { $inc: { quantity: -qty } },
        { new: true }
      ).populate('business', 'businessName address phone owner');

      if (!listing) {
        const existing = await Listing.findById(id);
        const msg = !existing
          ? 'One of the selected surplus items no longer exists.'
          : existing.status !== 'active'
          ? `"${existing.title}" is no longer available (${existing.status}).`
          : `Only ${existing.quantity} portion(s) remaining for "${existing.title}".`;
        throw Object.assign(new Error(msg), { status: 400 });
      }

      if (listing.quantity === 0) {
        listing.status = 'sold_out';
        await listing.save();
      }

      decrementedLocks.push({ id: listing._id, qty });

      const unitPrice = Number(listing.discountedPrice);
      if (isNaN(unitPrice) || unitPrice <= 0) {
        throw Object.assign(new Error(`Invalid pricing on "${listing.title}".`), { status: 400 });
      }

      grandTotal += unitPrice * qty;
      const bizId = listing.business._id.toString();
      if (!businessGroups.has(bizId)) {
        businessGroups.set(bizId, {
          business: listing.business,
          items: [],
          subtotal: 0,
          pickupWindow: `Today, ${listing.pickupStart || '18:00'} - ${listing.pickupEnd || '21:30'}`
        });
      }
      const grp = businessGroups.get(bizId);
      grp.items.push({
        listing: listing._id,
        title: listing.title,
        quantity: qty,
        price: unitPrice
      });
      grp.subtotal += unitPrice * qty;
    }

    const amountPaise = Math.round(grandTotal * 100);
    if (amountPaise < 100) {
      throw Object.assign(new Error('Minimum online payment amount is ₹1.00.'), { status: 400 });
    }

    // Create Order document(s) in PENDING payment state
    const createdOrders = [];
    for (const grp of businessGroups.values()) {
      const orderNumber = await generateOrderNumber();
      const pickupCode = Math.floor(1000 + Math.random() * 9000).toString();
      const order = await Order.create({
        orderId: orderNumber,
        customer: req.user.id,
        business: grp.business._id,
        items: grp.items,
        totalAmount: grp.subtotal,
        paymentStatus: 'pending',
        paymentMethod: 'Razorpay',
        orderStatus: 'pending',
        statusHistory: [{ status: 'pending', timestamp: new Date() }],
        pickupCode,
        pickupWindow: grp.pickupWindow,
        notes: notes || ''
      });
      createdOrders.push(order);
      createdOrderIds.push(order._id);
    }

    const primaryOrder = createdOrders[0];

    // Create official Razorpay Order server-side
    const razorpayOrder = await client.orders.create({
      amount: amountPaise,
      currency: process.env.RAZORPAY_CURRENCY || 'INR',
      receipt: primaryOrder.orderId,
      payment_capture: 1,
      notes: {
        primary_order_id: primaryOrder._id.toString(),
        order_number: primaryOrder.orderId,
        customer_id: req.user.id.toString(),
        customer_email: req.user.email,
        order_count: String(createdOrders.length)
      }
    });

    // Attach razorpayOrderId to all created orders
    await Order.updateMany(
      { _id: { $in: createdOrderIds } },
      { $set: { razorpayOrderId: razorpayOrder.id } }
    );

    // Create Payment ledger record
    await Payment.create({
      orders: createdOrderIds,
      primaryOrderIdStr: primaryOrder.orderId,
      customer: req.user.id,
      businesses: Array.from(businessGroups.keys()),
      razorpayOrderId: razorpayOrder.id,
      amount: grandTotal,
      amountPaise,
      currency: process.env.RAZORPAY_CURRENCY || 'INR',
      status: 'pending',
      paymentMethod: 'Razorpay'
    });

    const user = await User.findById(req.user.id);
    await invalidateOrderRelatedCaches().catch(() => {});

    res.status(201).json({
      success: true,
      data: {
        keyId: process.env.RAZORPAY_KEY_ID,
        razorpayOrderId: razorpayOrder.id,
        amount: grandTotal,
        amountPaise,
        currency: process.env.RAZORPAY_CURRENCY || 'INR',
        primaryOrderId: primaryOrder._id,
        orderIds: createdOrderIds,
        orderNumber: primaryOrder.orderId,
        customer: {
          name: user?.name || 'Customer',
          email: user?.email || '',
          phone: user?.phone || ''
        },
        summary: createdOrders.map(o => ({
          _id: o._id,
          orderId: o.orderId,
          totalAmount: o.totalAmount,
          pickupWindow: o.pickupWindow
        }))
      }
    });
  } catch (error) {
    // Rollback created orders and decremented stock on failure
    if (createdOrderIds.length > 0) {
      await Order.deleteMany({ _id: { $in: createdOrderIds } }).catch(() => {});
    }
    for (const lock of decrementedLocks) {
      await Listing.findByIdAndUpdate(lock.id, {
        $inc: { quantity: lock.qty },
        $set: { status: 'active' }
      }).catch(() => {});
    }
    res.status(error.status || 500).json({
      success: false,
      message: error.message || 'Unable to initiate Razorpay payment.'
    });
  }
};

// Helper to confirm orders after verified payment (shared by /verify and /webhook)
async function finalizeConfirmedPayment({ razorpayOrderId, razorpayPaymentId, razorpaySignature, rzpDetails = {} }) {
  const payment = await Payment.findOne({ razorpayOrderId });
  if (!payment) return { notFound: true };

  if (payment.status === 'paid') {
    const orders = await Order.find({ _id: { $in: payment.orders } })
      .populate('business', 'businessName address phone');
    return { alreadyPaid: true, payment, orders };
  }

  const method = rzpDetails.method || 'online';
  const now = new Date();

  payment.status = 'paid';
  payment.razorpayPaymentId = razorpayPaymentId;
  if (razorpaySignature) payment.razorpaySignature = razorpaySignature;
  payment.paymentMethod = method;
  payment.bank = rzpDetails.bank || '';
  payment.wallet = rzpDetails.wallet || '';
  payment.vpa = rzpDetails.vpa || '';
  payment.paidAt = now;
  await payment.save();

  const orders = await Order.find({ _id: { $in: payment.orders } }).populate('business', 'owner businessName address phone');

  for (const order of orders) {
    if (order.paymentStatus !== 'paid') {
      order.paymentStatus = 'paid';
      order.paymentMethod = `Razorpay (${String(method).toUpperCase()})`;
      order.razorpayPaymentId = razorpayPaymentId;
      if (razorpaySignature) order.razorpaySignature = razorpaySignature;
      order.paidAt = now;
      if (order.orderStatus === 'pending') {
        order.orderStatus = 'confirmed';
        order.statusHistory = order.statusHistory || [];
        order.statusHistory.push({ status: 'confirmed', timestamp: now });
      }
      await order.save();

      const totalQty = (order.items || []).reduce((s, i) => s + (i.quantity || 1), 0);
      const rescuedKg = Number((1.5 * totalQty).toFixed(1));

      // Update business and customer sustainability metrics
      await Business.findByIdAndUpdate(order.business._id, {
        $inc: {
          totalFoodRescuedKg: rescuedKg,
          totalOrdersCount: 1,
          totalEarnings: order.totalAmount
        }
      });

      await User.findByIdAndUpdate(order.customer, {
        $inc: {
          foodRescuedKg: rescuedKg,
          moneySaved: order.totalAmount
        }
      });

      // Notify business owner
      if (order.business && order.business.owner) {
        await safeNotify({
          user: order.business.owner,
          title: 'New Paid Order Received!',
          message: `Order ${order.orderId} (₹${order.totalAmount}) paid via ${order.paymentMethod}. Ready to prepare!`,
          type: 'order',
          relatedOrder: order._id
        });
      }

      // Notify customer
      await safeNotify({
        user: order.customer,
        title: 'Payment Verified & Order Confirmed!',
        message: `Order ${order.orderId} at ${order.business?.businessName || 'Partner Store'} is confirmed! Pickup PIN: ${order.pickupCode}`,
        type: 'payment',
        relatedOrder: order._id
      });
    }
  }

  await invalidateOrderRelatedCaches().catch(() => {});
  return { alreadyPaid: false, payment, orders };
}

// @desc    Verify Razorpay payment signature server-side
// @route   POST /api/payments/verify
// @access  Private (Customer only)
exports.verifyPayment = async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Missing Razorpay verification parameters.' });
    }

    const payment = await Payment.findOne({ razorpayOrderId: razorpay_order_id });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }

    if (payment.customer.toString() !== req.user.id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized to verify this payment.' });
    }

    // Prevent duplicate payment replay across different orders
    const replay = await Payment.findOne({
      razorpayPaymentId: razorpay_payment_id,
      _id: { $ne: payment._id }
    });
    if (replay) {
      return res.status(400).json({ success: false, message: 'Duplicate Razorpay payment ID detected.' });
    }

    if (payment.status === 'paid') {
      const existingOrders = await Order.find({ _id: { $in: payment.orders } })
        .populate('business', 'businessName address phone');
      return res.status(200).json({
        success: true,
        status: 'already_paid',
        message: 'Payment already verified and order confirmed.',
        data: { payment, orders: existingOrders }
      });
    }

    // Cryptographic HMAC-SHA256 verification using backend-only Secret Key
    const isValid = verifySignatureHmac(razorpay_order_id, razorpay_payment_id, razorpay_signature);
    if (!isValid) {
      payment.status = 'failed';
      payment.errorCode = 'INVALID_SIGNATURE';
      payment.errorDescription = 'Server-side HMAC signature verification failed.';
      await payment.save();
      await Order.updateMany({ _id: { $in: payment.orders } }, { $set: { paymentStatus: 'failed' } });
      return res.status(400).json({ success: false, message: 'Payment signature verification failed.' });
    }

    // Fetch payment details from Razorpay API safely
    let rzpDetails = {};
    try {
      const client = getRazorpayClient();
      rzpDetails = await client.payments.fetch(razorpay_payment_id);
    } catch {
      rzpDetails = {};
    }

    const result = await finalizeConfirmedPayment({
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
      rzpDetails
    });

    res.status(200).json({
      success: true,
      message: 'Payment verified successfully! Your surplus meal is confirmed.',
      data: {
        payment: result.payment,
        orders: result.orders
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Record payment failure or checkout dismissal
// @route   POST /api/payments/failure
// @access  Private (Customer only)
exports.reportPaymentFailure = async (req, res) => {
  try {
    const { razorpay_order_id, error_code, error_description } = req.body;
    if (!razorpay_order_id) {
      return res.status(400).json({ success: false, message: 'razorpay_order_id is required.' });
    }

    const payment = await Payment.findOne({ razorpayOrderId: razorpay_order_id });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }

    if (payment.customer.toString() !== req.user.id.toString()) {
      return res.status(403).json({ success: false, message: 'Unauthorized.' });
    }

    if (payment.status === 'paid') {
      return res.status(200).json({ success: true, message: 'Order is already paid.' });
    }

    payment.status = 'failed';
    payment.errorCode = error_code || 'PAYMENT_FAILED';
    payment.errorDescription = error_description || 'Checkout dismissed or payment declined.';
    await payment.save();

    await Order.updateMany(
      { _id: { $in: payment.orders }, paymentStatus: { $ne: 'paid' } },
      { $set: { paymentStatus: 'failed' } }
    );

    res.status(200).json({
      success: true,
      message: 'Payment failure recorded. You can retry payment from My Orders.'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Retry payment for an unpaid pending/failed order
// @route   POST /api/payments/retry
// @access  Private (Customer only)
exports.retryPayment = async (req, res) => {
  try {
    const { orderId } = req.body;
    const order = await Order.findById(orderId).populate('business', 'businessName');
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    if (order.customer.toString() !== req.user.id.toString()) {
      return res.status(403).json({ success: false, message: 'Unauthorized.' });
    }

    if (order.paymentStatus === 'paid') {
      return res.status(400).json({ success: false, message: 'This order is already paid.' });
    }

    if (order.orderStatus === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cancelled orders cannot be paid.' });
    }

    const client = getRazorpayClient();
    const amountPaise = Math.round(order.totalAmount * 100);
    let razorpayOrderId = order.razorpayOrderId;

    // Create a fresh Razorpay order if previous failed or missing
    if (!razorpayOrderId || order.paymentStatus === 'failed') {
      const rzpOrder = await client.orders.create({
        amount: amountPaise,
        currency: process.env.RAZORPAY_CURRENCY || 'INR',
        receipt: `${order.orderId}-R${Date.now().toString().slice(-4)}`,
        payment_capture: 1,
        notes: {
          primary_order_id: order._id.toString(),
          order_number: order.orderId,
          retry: 'true'
        }
      });
      razorpayOrderId = rzpOrder.id;
      order.razorpayOrderId = razorpayOrderId;
      order.paymentStatus = 'pending';
      await order.save();

      await Payment.create({
        orders: [order._id],
        primaryOrderIdStr: order.orderId,
        customer: req.user.id,
        businesses: [order.business._id],
        razorpayOrderId,
        amount: order.totalAmount,
        amountPaise,
        currency: process.env.RAZORPAY_CURRENCY || 'INR',
        status: 'pending',
        paymentMethod: 'Razorpay'
      });
    }

    const user = await User.findById(req.user.id);

    res.status(200).json({
      success: true,
      data: {
        keyId: process.env.RAZORPAY_KEY_ID,
        razorpayOrderId,
        amount: order.totalAmount,
        amountPaise,
        currency: process.env.RAZORPAY_CURRENCY || 'INR',
        primaryOrderId: order._id,
        orderNumber: order.orderId,
        customer: {
          name: user?.name || 'Customer',
          email: user?.email || '',
          phone: user?.phone || ''
        }
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Razorpay Webhook listener (HMAC-SHA256 verified & idempotent)
// @route   POST /api/payments/webhook
// @access  Public (Signed by Razorpay)
exports.handleWebhook = async (req, res) => {
  try {
    const signature = req.headers['x-razorpay-signature'] || '';
    const rawBody = req.rawBody || JSON.stringify(req.body);

    if (!verifyWebhookHmac(rawBody, signature)) {
      return res.status(400).json({ success: false, message: 'Invalid Razorpay webhook signature.' });
    }

    const eventData = req.body;
    const eventId = req.headers['x-razorpay-event-id'] || eventData.id || `${eventData.event}_${Date.now()}`;
    const eventType = eventData.event;

    if (!eventType) {
      return res.status(400).json({ success: false, message: 'Missing webhook event type.' });
    }

    const existing = await PaymentWebhookEvent.findOne({ eventId });
    if (existing && existing.processed) {
      return res.status(200).json({ status: 'already_processed' });
    }

    const log = existing || await PaymentWebhookEvent.create({
      eventId,
      eventType,
      payload: eventData
    });

    const payload = eventData.payload || {};

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const entity = payload.payment?.entity || {};
      if (entity.order_id && entity.id) {
        await finalizeConfirmedPayment({
          razorpayOrderId: entity.order_id,
          razorpayPaymentId: entity.id,
          rzpDetails: entity
        });
      }
    } else if (eventType === 'payment.failed') {
      const entity = payload.payment?.entity || {};
      if (entity.order_id) {
        const payment = await Payment.findOne({ razorpayOrderId: entity.order_id });
        if (payment && payment.status !== 'paid') {
          payment.status = 'failed';
          payment.errorCode = entity.error_code || 'PAYMENT_FAILED';
          payment.errorDescription = entity.error_description || '';
          await payment.save();
          await Order.updateMany(
            { _id: { $in: payment.orders }, paymentStatus: { $ne: 'paid' } },
            { $set: { paymentStatus: 'failed' } }
          );
        }
      }
    } else if (eventType === 'refund.processed') {
      const refundEntity = payload.refund?.entity || {};
      if (refundEntity.payment_id) {
        const now = new Date();
        await Payment.updateMany(
          { razorpayPaymentId: refundEntity.payment_id },
          {
            $set: {
              status: 'refunded',
              refundStatus: 'REFUNDED',
              refundId: refundEntity.id,
              refundAmount: (refundEntity.amount || 0) / 100,
              refundedAt: now
            }
          }
        );
        await Order.updateMany(
          { razorpayPaymentId: refundEntity.payment_id },
          {
            $set: {
              paymentStatus: 'refunded',
              orderStatus: 'cancelled',
              refundStatus: 'REFUNDED',
              refundId: refundEntity.id,
              refundedAt: now
            }
          }
        );
      }
    }

    log.processed = true;
    log.processedAt = new Date();
    await log.save();

    res.status(200).json({ status: 'ok' });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Admin issues full Razorpay refund & restores stock
// @route   POST /api/payments/refund
// @access  Private (Admin only)
exports.adminRefund = async (req, res) => {
  try {
    const { orderId, reason } = req.body;
    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found.' });
    }

    if (order.paymentStatus === 'refunded') {
      return res.status(400).json({ success: false, message: 'Order is already refunded.' });
    }
    if (order.paymentStatus !== 'paid') {
      return res.status(400).json({ success: false, message: `Cannot refund order with payment status: ${order.paymentStatus}.` });
    }
    if (!order.razorpayPaymentId) {
      return res.status(400).json({ success: false, message: 'No verified Razorpay payment ID found on this order.' });
    }

    const client = getRazorpayClient();
    const amountPaise = Math.round(order.totalAmount * 100);
    const refundResp = await client.payments.refund(order.razorpayPaymentId, {
      amount: amountPaise,
      notes: { orderId: order.orderId, reason: reason || 'Admin initiated refund' }
    });

    const refundId = refundResp.id || `rfnd_${order.orderId}`;
    const now = new Date();

    order.orderStatus = 'cancelled';
    order.paymentStatus = 'refunded';
    order.refundId = refundId;
    order.refundStatus = 'REFUNDED';
    order.refundAmount = order.totalAmount;
    order.refundedAt = now;
    order.cancellationReason = `Refunded by Admin: ${reason || 'Requested refund'}`;
    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({ status: 'cancelled', timestamp: now });
    await order.save();

    // Restore stock for items in order
    for (const item of order.items || []) {
      if (item.listing) {
        await Listing.findByIdAndUpdate(item.listing, {
          $inc: { quantity: item.quantity || 1 },
          $set: { status: 'active' }
        });
      }
    }

    await Payment.updateMany(
      { razorpayPaymentId: order.razorpayPaymentId },
      {
        $set: {
          status: 'refunded',
          refundStatus: 'REFUNDED',
          refundId,
          refundAmount: order.totalAmount,
          refundedAt: now
        }
      }
    );

    await safeNotify({
      user: order.customer,
      title: 'Razorpay Refund Processed',
      message: `Refund of ₹${order.totalAmount} for Order ${order.orderId} processed (Ref: ${refundId}).`,
      type: 'payment',
      relatedOrder: order._id
    });

    await invalidateOrderRelatedCaches().catch(() => {});

    res.status(200).json({
      success: true,
      message: `Refund processed successfully via Razorpay (${refundId}).`,
      data: { refundId, order }
    });
  } catch (error) {
    res.status(502).json({ success: false, message: `Razorpay refund error: ${error.message}` });
  }
};

// @desc    Admin monitor all Razorpay transactions
// @route   GET /api/payments/admin/all
// @access  Private (Admin only)
exports.getAdminPayments = async (req, res) => {
  try {
    const { status, search } = req.query;
    const query = {};
    if (status && status !== 'all') {
      query.status = status.toLowerCase();
    }
    if (search) {
      query.$or = [
        { primaryOrderIdStr: { $regex: search, $options: 'i' } },
        { razorpayOrderId: { $regex: search, $options: 'i' } },
        { razorpayPaymentId: { $regex: search, $options: 'i' } }
      ];
    }

    const payments = await Payment.find(query)
      .populate('customer', 'name email phone')
      .populate('orders', 'orderId orderStatus paymentStatus totalAmount')
      .populate('businesses', 'businessName')
      .sort({ createdAt: -1 })
      .limit(150);

    res.status(200).json({
      success: true,
      count: payments.length,
      data: payments
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
