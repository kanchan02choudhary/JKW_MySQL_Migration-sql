const express = require('express');
const c = require('../controllers/orderController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(protect);
router.get('/orders', c.adminList);
router.get('/orders/export', c.adminExport);
router.get('/orders/:id', c.adminGet);
router.get('/orders/:id/invoice', c.adminInvoice);
router.patch('/orders/:id/status', c.adminStatus);
router.post('/orders/:id/cancel', c.adminCancel);
router.post('/orders/:id/refund', c.adminRefund);
router.patch('/pricing/bulk', c.bulkPricing);
module.exports = router;
