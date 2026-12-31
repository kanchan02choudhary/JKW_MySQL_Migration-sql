const FLOW = ['placed', 'confirmed', 'processing', 'packed', 'shipped', 'out_for_delivery', 'delivered'];
const LABELS = {
  placed: 'Order Placed', confirmed: 'Order Confirmed', processing: 'Processing', packed: 'Packed',
  shipped: 'Shipped', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', cancelled: 'Cancelled',
};
const rank = (s) => FLOW.indexOf(s);

// Admin moves one step at a time, and only for paid orders.
function nextStatus(order) {
  if (order.status === 'cancelled' || order.paymentStatus !== 'paid') return null;
  return FLOW[rank(order.status) + 1] || null;
}

// Customers may cancel before the cutoff status. The cutoff can never be later than "shipped".
function customerCanCancel(status, env = process.env) {
  const configured = rank(env.ORDER_CANCEL_CUTOFF || 'shipped');
  const cutoff = configured < 0 ? rank('shipped') : Math.min(configured, rank('shipped'));
  return status !== 'cancelled' && rank(status) >= 0 && rank(status) < cutoff;
}

const adminCanCancel = (status) => !['cancelled', 'delivered'].includes(status);

module.exports = { FLOW, LABELS, rank, nextStatus, customerCanCancel, adminCanCancel };
