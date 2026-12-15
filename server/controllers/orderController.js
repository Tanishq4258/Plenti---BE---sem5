const Order = require('../models/Order');
const Listing = require('../models/Listing');
const Business = require('../models/Business');
const { invalidateOrderRelatedCaches } = require('../middleware/cache');

// @desc    Create new food rescue order (Cash on Pickup or direct order)
// @route   POST /api/orders
// @access  Private (Customer)
exports.createOrder = async (req, res) => {
  try {
    const { items, listingId, quantity, notes, paymentMethod } = req.body;

    let requestedItems = [];
    if (Array.isArray(items) && items.length > 0) {
      requestedItems = items.map(i => ({
        listingId: i.listingId || i.id,
        quantity: Math.max(1, parseInt(i.quantity, 10) || 1)
      }));
    } else if (listingId) {
      requestedItems = [{ listingId, quantity: Math.max(1, parseInt(quantity, 10) || 1) }];
    }

    if (requestedItems.length === 0) {
      return res.status(400).json({ success: false, message: 'No food items provided for reservation' });
    }

    const normalizedMethod =
      paymentMethod === 'CASH_ON_PICKUP' ||
      /cash/i.test(paymentMethod || '') ||
      /cash/i.test(notes || '')
        ? 'Cash on Pickup'
        : paymentMethod || 'Razorpay';

    const paymentStatus = normalizedMethod === 'Cash on Pickup' ? 'pending' : 'paid';

    const businessGroups = new Map();
    for (const reqItem of requestedItems) {
      const listing = await Listing.findById(reqItem.listingId);
      if (!listing) {
        return res.status(404).json({ success: false, message: 'Surplus listing not found' });
      }

      const orderQty = Number(reqItem.quantity) || 1;
      if (listing.quantity < orderQty) {
        return res.status(400).json({
          success: false,
          message: `Only ${listing.quantity} portion(s) remaining for ${listing.title}`
        });
      }

      listing.quantity -= orderQty;
      if (listing.quantity === 0) {
        listing.status = 'sold_out';
      }
      await listing.save();

      const bizId = listing.business.toString();
      if (!businessGroups.has(bizId)) {
        businessGroups.set(bizId, {
          businessId: listing.business,
          items: [],
          totalAmount: 0,
          totalQty: 0,
          pickupWindow: `Today, ${listing.pickupStart} - ${listing.pickupEnd}`
        });
      }
      const grp = businessGroups.get(bizId);
      grp.items.push({
        listing: listing._id,
        title: listing.title,
        quantity: orderQty,
        price: listing.discountedPrice
      });
      grp.totalAmount += listing.discountedPrice * orderQty;
      grp.totalQty += orderQty;
    }

    const baseCount = await Order.countDocuments();
    const createdOrders = [];
    let offset = 1;

    for (const grp of businessGroups.values()) {
      const orderId = `PL-${8000 + baseCount + offset}`;
      offset += 1;
      const pickupCode = Math.floor(1000 + Math.random() * 9000).toString();

      const order = await Order.create({
        orderId,
        customer: req.user.id,
        business: grp.businessId,
        items: grp.items,
        totalAmount: grp.totalAmount,
        paymentStatus,
        paymentMethod: normalizedMethod,
        paidAt: paymentStatus === 'paid' ? new Date() : undefined,
        orderStatus: 'pending',
        statusHistory: [{ status: 'pending', timestamp: new Date() }],
        pickupCode,
        pickupWindow: grp.pickupWindow,
        notes: notes || ''
      });

      await Business.findByIdAndUpdate(grp.businessId, {
        $inc: {
          totalFoodRescuedKg: 1.5 * grp.totalQty,
          totalOrdersCount: 1,
          totalEarnings: grp.totalAmount
        }
      });

      createdOrders.push(order);
    }

    await invalidateOrderRelatedCaches();

    res.status(201).json({
      success: true,
      message: 'Order placed successfully! Keep your 4-digit pickup code handy.',
      data: createdOrders[0],
      orders: createdOrders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get orders for current customer
// @route   GET /api/orders/my-orders
// @access  Private
exports.getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find({ customer: req.user.id })
      .populate('business', 'businessName address phone logo')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get orders for current merchant store
// @route   GET /api/orders/store-orders
// @access  Private (Business)
exports.getStoreOrders = async (req, res) => {
  try {
    const business = await Business.findOne({ owner: req.user.id });
    if (!business) {
      return res.status(404).json({ success: false, message: 'No business store found' });
    }

    const { status } = req.query;
    let query = { business: business._id };
    if (status && status !== 'all') {
      query.orderStatus = status;
    }

    const orders = await Order.find(query)
      .populate('customer', 'name email phone')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update order status (Accept, In Preparation, Ready, Complete, Cancel)
// @route   PATCH /api/orders/:id/status
// @access  Private (Business / Admin)
exports.updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body;
    const allowed = ['pending', 'confirmed', 'preparing', 'ready', 'completed', 'cancelled'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: `Invalid status: ${status}` });
    }

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    order.orderStatus = status;
    if (!order.statusHistory) {
      order.statusHistory = [];
    }
    order.statusHistory.push({ status, timestamp: new Date() });
    await order.save();
    await invalidateOrderRelatedCaches();

    res.status(200).json({
      success: true,
      message: `Order status updated to ${status}`,
      data: order
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get all orders across platform
// @route   GET /api/orders
// @access  Private (Admin)
exports.getAllOrders = async (req, res) => {
  try {
    const { status, search } = req.query;
    let query = {};
    if (status && status !== 'all') {
      query.orderStatus = status;
    }
    if (search) {
      query.$or = [
        { orderId: { $regex: search, $options: 'i' } },
        { pickupCode: { $regex: search, $options: 'i' } }
      ];
    }
    const orders = await Order.find(query)
      .populate('customer', 'name email phone')
      .populate('business', 'businessName category phone address')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Verify customer 4-digit pickup code at counter
// @route   POST /api/orders/verify-code
// @access  Private (Business)
exports.verifyPickupCode = async (req, res) => {
  try {
    const { orderId, pickupCode } = req.body;
    const business = await Business.findOne({ owner: req.user.id });

    const order = await Order.findOne({
      $or: [{ _id: orderId }, { orderId: orderId }],
      business: business._id
    });

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found for your store' });
    }

    if (order.pickupCode !== pickupCode.trim()) {
      return res.status(400).json({ success: false, message: 'Incorrect 4-digit pickup code!' });
    }

    order.orderStatus = 'completed';
    if (order.paymentStatus === 'pending' && order.paymentMethod === 'Cash on Pickup') {
      order.paymentStatus = 'paid';
      order.paidAt = new Date();
    }
    await order.save();
    await invalidateOrderRelatedCaches();

    res.status(200).json({
      success: true,
      message: 'Pickup code verified successfully! Order marked as Completed.',
      data: order
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Cancel unpaid customer reservation and restore listing stock
// @route   PATCH /api/orders/:id/cancel
// @access  Private (Customer owner or Admin)
exports.cancelOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (order.customer.toString() !== req.user.id.toString() && req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Not authorized to cancel this order' });
    }

    if (!['pending', 'confirmed'].includes(order.orderStatus)) {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel order in "${order.orderStatus}" stage`
      });
    }

    if (order.paymentStatus === 'paid') {
      return res.status(400).json({
        success: false,
        message: 'Paid orders require an admin refund to cancel'
      });
    }

    order.orderStatus = 'cancelled';
    order.cancellationReason = req.body?.reason || 'Cancelled by customer';
    order.statusHistory = order.statusHistory || [];
    order.statusHistory.push({ status: 'cancelled', timestamp: new Date() });
    await order.save();

    for (const item of order.items || []) {
      if (item.listing) {
        await Listing.findByIdAndUpdate(item.listing, {
          $inc: { quantity: item.quantity || 1 },
          $set: { status: 'active' }
        });
      }
    }

    await invalidateOrderRelatedCaches();

    res.status(200).json({
      success: true,
      message: 'Reservation cancelled and stock restored',
      data: order
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
