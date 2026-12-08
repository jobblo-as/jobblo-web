const express = require('express');
const router = express.Router();
const subscriptionRebuildInProgress = require('../middleware/subscriptionRebuildInProgress');
const subscriptionV2Controller = require('../controllers/subscriptionV2Controller');
const { authenticate, requireAdmin } = require('../middleware/auth');

router.get('/', subscriptionV2Controller.getPlanCatalogue);
router.post('/', subscriptionRebuildInProgress);
// Entitlements (name/type/isActive locked; clients match plans by name); create/delete stay off.
router.put('/:id', authenticate, requireAdmin, subscriptionV2Controller.updatePlanEntitlements);
// Price: new Stripe Prices first, refused while the plan has live subscribers (planPricing.js).
router.put('/:id/price', authenticate, requireAdmin, subscriptionV2Controller.updatePlanPrice);
router.delete('/:id', subscriptionRebuildInProgress);

module.exports = router;
