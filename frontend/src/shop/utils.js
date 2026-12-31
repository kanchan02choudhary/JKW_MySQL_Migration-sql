import api, { API_BASE_URL } from '../config/api'

const ORIGIN = API_BASE_URL.replace(/\/api\/?$/, '')
export const fileUrl = (path) => (!path ? '' : path.startsWith('http') ? path : `${ORIGIN}${path}`)
export const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const unitLabel = (unit, qty = 1) => (unit === 'piece' ? (qty === 1 ? 'Piece' : 'Pieces') : (qty === 1 ? 'Meter' : 'Meters'))
export const FLOW = ['placed', 'confirmed', 'processing', 'packed', 'shipped', 'out_for_delivery', 'delivered']
export const LABELS = { placed: 'Order Placed', confirmed: 'Order Confirmed', processing: 'Processing', packed: 'Packed', shipped: 'Shipped', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', cancelled: 'Cancelled' }
export const REFUND_LABELS = { initiated: 'Refund in progress', initiating: 'Awaiting Razorpay confirmation', pending: 'Refund in progress', processed: 'Refund completed', failed: 'Refund failed' }
export const errorText = (err, fallback = 'Something went wrong. Please try again.') => err.response?.data?.message || fallback
export const formatDate = (d) => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })

// Protected files (invoice, CSV) need the auth header, so they are fetched and opened as blobs.
export async function openFile(url, filename) {
  const tab = filename ? null : window.open('', '_blank')
  try {
    const { data } = await api.get(url, { responseType: 'blob' })
    const href = URL.createObjectURL(data)
    if (tab) tab.location = href
    else {
      const a = document.createElement('a')
      a.href = href
      a.download = filename || 'document'
      document.body.appendChild(a); a.click(); a.remove()
    }
    setTimeout(() => URL.revokeObjectURL(href), 60000)
  } catch (err) { tab?.close(); throw err }
}

function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://checkout.razorpay.com/v1/checkout.js'
    s.onload = resolve
    s.onerror = () => { s.remove(); reject(new Error('Could not load the payment window. Check your connection.')) }
    document.body.appendChild(s)
  })
}

// Resolves to { result: 'success' | 'pending' | 'cancelled' | 'failed', message }.
// "success" is only returned after the server has verified the payment.
export async function payOrder(orderId, onVerifying) {
  await loadRazorpay()
  const { data } = await api.post('/payments/create-order', { orderId })
  return new Promise((resolve) => {
    let failure = null
    const checkout = new window.Razorpay({
      key: data.keyId, amount: data.amount, currency: data.currency, order_id: data.razorpayOrderId,
      name: 'JKW Textiles', description: data.order.orderNumber, theme: { color: '#1A1A70' },
      prefill: { name: data.order.customerName, email: data.order.customerEmail, contact: data.order.customerPhone },
      handler: async (response) => {
        onVerifying?.()
        try {
          const res = await api.post('/payments/verify', { orderId, ...response })
          if (res.data.pending) resolve({ result: 'pending' })
          else resolve(res.data.order.status === 'cancelled' ? { result: 'failed', message: res.data.order.cancelReason } : { result: 'success' })
        } catch {
          resolve({ result: 'pending' }) // money may have left the account; the webhook will settle it
        }
      },
      modal: { ondismiss: () => resolve(failure ? { result: 'failed', message: failure } : { result: 'cancelled' }) },
    })
    checkout.on('payment.failed', (response) => {
      failure = response.error?.description || 'Payment failed.'
      api.post('/payments/failed', { orderId, razorpay_payment_id: response.error?.metadata?.payment_id }).catch(() => {})
    })
    checkout.open()
  })
}
