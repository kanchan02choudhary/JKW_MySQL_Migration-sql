// The webhook route is mounted separately in server.js because it needs the raw request body.
const express = require('express');
const c = require('../controllers/orderController');
const { requireAuth, requireCustomer } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(requireAuth, requireCustomer);
router.post('/create-order', c.createPayment);
router.post('/verify', c.verifyPayment);
router.post('/failed', c.paymentFailed);
module.exports = router;
