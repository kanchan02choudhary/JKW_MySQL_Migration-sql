import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../../config/api'
import AdminLayout from '../components/AdminLayout'
import ConfirmModal from '../components/ConfirmModal'
import Toast from '../components/Toast'
import { OrderTracker, ReasonModal } from '../../shop/components'
import { errorText, fileUrl, formatDate, LABELS, money, openFile, REFUND_LABELS, unitLabel } from '../../shop/utils'

const Card = ({ title, children }) => <section className="bg-white border border-slate-200 rounded-xl p-5 text-sm"><h2 className="font-semibold text-ink mb-3">{title}</h2>{children}</section>
const button = 'border border-slate-200 rounded-lg px-4 py-2 text-sm bg-white disabled:opacity-50'

export default function AdminOrderDetail() {
  const { id } = useParams()
  const [order, setOrder] = useState(null)
  const [status, setStatus] = useState('')
  const [modal, setModal] = useState('')
  const [refundToo, setRefundToo] = useState(true)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState(null)
  const fail = useCallback((e) => setToast({ type: 'error', message: errorText(e) }), [])
  useEffect(() => { api.get(`/admin/orders/${id}`).then(({ data }) => setOrder(data.order)).catch(fail) }, [id, fail])

  async function act(request, message) {
    setBusy(true)
    try { const { data } = await request(); setOrder(data.order); setStatus(''); setToast({ type: 'success', message }) } catch (e) { fail(e) }
    setModal(''); setBusy(false)
  }
  if (!order) return <AdminLayout><p className="text-slate-400 text-sm">Loading...</p><Toast toast={toast} onClose={() => setToast(null)} /></AdminLayout>
  const item = order.items[0]
  const canRefund = order.status === 'cancelled' && order.paymentStatus === 'paid'

  return (
    <AdminLayout>
      <Link to="/admin/orders" className="text-sm underline">Back to Orders</Link>
      <div className="flex flex-wrap items-center justify-between gap-3 my-4">
        <div><h1 className="font-bold text-2xl text-ink">{order.orderNumber}</h1><p className="text-sm text-slate-500">{formatDate(order.createdAt)} · {LABELS[order.status]} · Payment {order.paymentStatus}</p></div>
        <div className="flex gap-2">
          <button className={button} onClick={() => openFile(`/admin/orders/${id}/invoice`).catch(fail)}>Print Invoice</button>
          <button className={button} onClick={() => openFile(`/admin/orders/${id}/invoice`, `invoice-${order.orderNumber}.pdf`).catch(fail)}>Download PDF</button>
          {order.canCancel && <button className={`${button} text-red-600`} onClick={() => setModal('cancel')}>Cancel Order</button>}
          {canRefund && <button disabled={busy} className={button} onClick={() => setModal('refund')}>{order.refundStatus === 'initiated' ? 'Check refund' : 'Initiate refund'}</button>}
        </div>
      </div>
      <div className="bg-white border border-slate-200 rounded-xl p-5 mb-4"><OrderTracker order={order} />
        <div className="flex flex-wrap gap-2 mt-4">
          <select aria-label="New status" value={status} onChange={(e) => setStatus(e.target.value)} className={button}>
            <option value="">Change status...</option>
            {Object.entries(LABELS).map(([k, v]) => <option key={k} value={k} disabled={k !== order.nextStatus && !(k === 'cancelled' && order.canCancel)}>{v}</option>)}
          </select>
          <button disabled={!status || busy} className="bg-ink text-white rounded-lg px-4 py-2 text-sm disabled:opacity-50" onClick={() => (status === 'cancelled' ? setModal('cancel') : act(() => api.patch(`/admin/orders/${id}/status`, { status }), 'Status updated'))}>Update Status</button>
          {!order.nextStatus && order.status !== 'cancelled' && order.paymentStatus !== 'paid' && <span className="text-xs text-slate-500 self-center">Waiting for payment before the order can move forward.</span>}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Customer"><p>{order.customerName}</p><p>{order.customerEmail}</p><p>{order.customerPhone}</p><p className="mt-2">{order.address}, {order.city}, {order.state} - {order.pincode}</p>{order.notes && <p className="mt-2"><strong>Notes:</strong> {order.notes}</p>}{order.cancelReason && <p className="mt-2 text-red-600"><strong>Cancelled by {order.cancelledBy}:</strong> {order.cancelReason}</p>}</Card>
        <Card title="Product">
          <div className="flex gap-3">{item.imageUrl && <img src={fileUrl(item.imageUrl)} alt={item.productName} className="w-24 h-24 rounded-lg object-cover" />}<div><p className="font-medium">{item.productName}</p>{item.colour && <p>{item.colour}</p>}<p>{item.quantity} {unitLabel(item.unit, item.quantity)} × {money(item.unitPrice)}</p></div></div>
          <p className="mt-3">Subtotal: {money(order.subtotal)}</p><p>Delivery: {money(order.deliveryCharge)}</p><p className="font-bold">Total: {money(order.total)}</p>
        </Card>
        <Card title="Payment transactions">
          <p className="break-all">Razorpay order: {order.razorpayOrderId || '-'}</p><p className="break-all">Payment ID: {order.razorpayPaymentId || '-'}</p>
          {order.payments.map((p) => <p key={p.razorpayPaymentId} className="mt-2 break-all">{formatDate(p.createdAt)} · {p.razorpayPaymentId} · {money(p.amount)} · {p.status}{p.error ? ` (${p.error})` : ''}</p>)}
          {order.payments.length === 0 && <p className="text-slate-400 mt-2">No payment attempts recorded.</p>}
          {order.refunds.map((r) => <p key={r.id} className="mt-2 break-all"><strong>{REFUND_LABELS[r.status]}</strong> · {money(r.amount)} · {r.razorpayRefundId || 'no refund ID yet'}{r.error ? ` (${r.error})` : ''}</p>)}
        </Card>
        <Card title="Order timeline">{order.history.map((h) => <p key={h.id} className="mb-1">{formatDate(h.createdAt)} · {LABELS[h.status] || h.status.replace(/_/g, ' ')} · {h.changedBy}{h.note ? ` · ${h.note}` : ''}</p>)}</Card>
      </div>
      {modal === 'cancel' && <ReasonModal title="Cancel this order?" message="The customer will be emailed." busy={busy} onClose={() => setModal('')} onConfirm={(reason) => act(() => api.post(`/admin/orders/${id}/cancel`, { reason, refund: refundToo }), 'Order cancelled')}>
        {order.paymentStatus === 'paid' && <label className="flex gap-2 items-center text-sm mt-3"><input type="checkbox" checked={refundToo} onChange={(e) => setRefundToo(e.target.checked)} /> Refund {money(order.total)} through Razorpay</label>}
      </ReasonModal>}
      <ConfirmModal open={modal === 'refund'} title="Refund payment" message={`Send or check the ${money(order.total)} refund with Razorpay?`} onCancel={() => setModal('')} onConfirm={() => { setModal(''); act(() => api.post(`/admin/orders/${id}/refund`), 'Refund status updated') }} />
      <Toast toast={toast} onClose={() => setToast(null)} />
    </AdminLayout>
  )
}
