const express = require('express');
const router = express.Router();
const {
  getListings,
  getListingById,
  createListing,
  updateListing,
  deleteListing,
  updateStock
} = require('../controllers/listingController');
const { protect, authorize } = require('../middleware/auth');
const {
  cacheResponse,
  buildListingsCacheKey,
  buildListingByIdCacheKey
} = require('../middleware/cache');

router.get('/', cacheResponse(buildListingsCacheKey, 60), getListings);
router.get('/:id', cacheResponse(buildListingByIdCacheKey, 60), getListingById);
router.post('/', protect, authorize('business', 'admin'), createListing);
router.put('/:id', protect, authorize('business', 'admin'), updateListing);
router.delete('/:id', protect, authorize('business', 'admin'), deleteListing);
router.patch('/:id/stock', protect, authorize('business', 'admin'), updateStock);

module.exports = router;
