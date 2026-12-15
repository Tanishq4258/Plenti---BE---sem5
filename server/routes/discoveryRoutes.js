const express = require('express');
const { serviceRegistry } = require('../services/serviceRegistry');

const router = express.Router();

// @desc    List all registered services and live health status
// @route   GET /api/discovery/services
// @access  Public
router.get('/services', async (req, res) => {
  const probe = req.query.probe === 'true';
  const services = probe
    ? await serviceRegistry.checkHealthAll()
    : serviceRegistry.listServices();

  res.status(200).json({
    success: true,
    count: services.length,
    data: services
  });
});

// @desc    Register or send heartbeat for a domain microservice
// @route   POST /api/discovery/register
// @access  Internal / Public
router.post('/register', (req, res) => {
  try {
    const record = serviceRegistry.register(req.body);
    return res.status(200).json({
      success: true,
      message: `Service ${record.name} registered`,
      data: record
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

module.exports = router;
