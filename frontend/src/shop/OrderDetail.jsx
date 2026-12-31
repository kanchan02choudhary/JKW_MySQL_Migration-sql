import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { CheckCircle2, Clock, XCircle } from 'lucide-react'
import api from '../config/api'
import { OrderTracker, ReasonModal } from './components'
import { errorText, fileUrl, formatDate, money, openFile, payOrder, REFUND_LABELS, unitLabel } from './utils'

export default function OrderDetail() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const [order, setOrder] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const load = useCallback(() => api.get(`/orders/${id}`).then(({ data }) => setOrder(data.order)).catch((e) => setError(errorText(e))), [id])

  // Refresh so that status changes and webhook confirmations appear without reloading.
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t) }, [load])

  async function run(fn) {
    setBusy(true); setError('')
    try { await fn() } catch (e) { setError(errorText(e, e.message)) }
    await load()
    setBusy(false)
  }
  const pay = () => run(async () => { const r = await payOrder(id); setParams({ payment: r.result }, { replace: true }) })

  if (!order) return <section className="container max-w-4xl py-24"><p className={error ? 'text-red-600' : 'text-ink-soft/60'}>{error || 'Loading order...'}</p></section>
  const item = order.items[0]
  const paid = order.paymentStatus === 'paid'
  const canPay = order.status === 'placed' && ['pending', 'failed'].includes(order.paymentStatus)
  const outcome = params.get('payment')
  const banner = outcome && (paid && order.status !== 'cancelled'
    ? [CheckCircle2, 'bg-emerald-50 text-emerald-800', 'Payment successful', 'Thank you! Your order is confirmed.']
    : outcome === 'pending' ? [Clock, 'bg-amber-50 text-amber-800', 'Payment is being confirmed', 'Please do not pay again. This page updates automatically.']
      : canPay ? [XCircle, 'bg-red-50 text-red-800', outcome === 'cancelled' ? 'Payment cancelled' : 'Payment failed', location.state?.message || 'No order confirmation was made. You can try again.']
        : order.status === 'cancelled' ? [XCircle, 'bg-red-50 text-red-800', 'Order not completed', order.cancelReason] : null)
  const Icon = banner?.[0]

  return (
    <section className="container max-w-4xl py-12 md:py-16 flex flex-col gap-6">
      <Link to="/orders" className="text-sm underline">Back to My Orders</Link>
      {banner && <div role="status" className={`rounded-2xl p-5 flex gap-3 ${banner[1]}`}><Icon className="shrink-0" /><div><p className="font-semibold">{banner[2]}</p><p className="text-sm">{banner[3]}</p></div></div>}
      <div><h1 className="display-heading text-3xl">{order.orderNumber}</h1><p className="text-sm text-ink-soft/60">{formatDate(order.createdAt)}</p></div>
      <OrderTracker order={order} />
      {error && <p role="alert" className="text-red-600 text-sm">{error}</p>}
      <div className="flex gap-4 border border-ink/10 rounded-2xl p-5">
        {item.imageUrl && <img src={fileUrl(item.imageUrl)} alt={item.productName} className="w-24 h-24 rounded-xl object-cover" />}
        <div className="text-sm"><p className="font-semibold">{item.productName}</p>{item.colour && <p>{item.colour}</p>}<p>{item.quantity} {unitLabel(item.unit, item.quantity)} × {money(item.unitPrice)}</p><p>Delivery: {money(order.deliveryCharge)}</p><p className="text-base font-bold">Total: {money(order.total)}</p></div>
      </div>
      <div className="grid sm:grid-cols-2 gap-4 text-sm">
        <div className="border border-ink/10 rounded-2xl p-5"><h2 className="font-semibold mb-1">Delivery details</h2><p>{order.customerName}</p><p>{order.address}</p><p>{order.city}, {order.state} - {order.pincode}</p><p>{order.customerPhone}</p></div>
        <div className="border border-ink/10 rounded-2xl p-5"><h2 className="font-semibold mb-1">Payment</h2><p className="capitalize">{order.paymentStatus}</p>{order.razorpayPaymentId && <p className="break-all">ID: {order.razorpayPaymentId}</p>}{order.refundStatus !== 'none' && <p className="mt-1 font-medium">{REFUND_LABELS[order.refundStatus]}</p>}</div>
      </div>
      <div className="flex flex-wrap gap-3">
        {canPay && <button onClick={pay} disabled={busy} className="pill-btn !pr-6 !py-2.5 disabled:opacity-60">{busy ? 'Please wait...' : 'Pay Now'}</button>}
        {(paid || order.paymentStatus === 'refunded') && <button onClick={() => run(() => openFile(`/orders/${id}/invoice`, `invoice-${order.orderNumber}.pdf`))} disabled={busy} className="border border-ink/25 rounded-full px-5 py-2.5 text-sm">Download Invoice (PDF)</button>}
        {order.canCancel && <button onClick={() => setCancelling(true)} disabled={busy} className="border border-red-300 text-red-700 rounded-full px-5 py-2.5 text-sm">Cancel Order</button>}
      </div>
      {cancelling && <ReasonModal title="Cancel this order?" message={paid ? 'A refund to your original payment method will be requested.' : 'No payment has been captured for this order.'} busy={busy} onClose={() => setCancelling(false)} onConfirm={(reason) => run(async () => { try { await api.post(`/orders/${id}/cancel`, { reason }) } finally { setCancelling(false) } })} />}
    </section>
  )
}
