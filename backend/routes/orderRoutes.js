const express = require('express');
const c = require('../controllers/orderController');
const { requireAuth, requireCustomer } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(requireAuth, requireCustomer);
router.post('/quote', c.quote);
router.post('/', c.create);
router.get('/my-orders', c.myOrders);
router.get('/:id', c.getOne);
router.get('/:id/invoice', c.invoice);
router.post('/:id/cancel', c.cancel);
module.exports = router;
