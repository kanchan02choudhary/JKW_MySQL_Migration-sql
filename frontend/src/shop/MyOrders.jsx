import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../config/api'
import { useAuth } from '../admin/context/AuthContext'
import { errorText, fileUrl, formatDate, LABELS, money, REFUND_LABELS, unitLabel } from './utils'

export default function MyOrders() {
  const { logout } = useAuth()
  const [orders, setOrders] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { api.get('/orders/my-orders').then(({ data }) => setOrders(data.orders)).catch((e) => setError(errorText(e))) }, [])
  return (
    <section className="container max-w-4xl py-12 md:py-16">
      <div className="flex items-center justify-between gap-4 mb-8"><h1 className="display-heading text-4xl">My Orders</h1><button onClick={logout} className="text-sm underline">Sign out</button></div>
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {!orders && !error && <p className="text-ink-soft/60">Loading your orders...</p>}
      {orders?.length === 0 && <div className="text-center py-16 bg-cream-light rounded-[28px]"><p className="mb-5">You have no orders yet.</p><Link to="/fabrics" className="pill-btn !pr-6 !py-2.5">Browse fabrics</Link></div>}
      <div className="flex flex-col gap-4">
        {orders?.map((o) => {
          const item = o.items[0]
          return (
            <Link key={o._id} to={`/orders/${o._id}`} className="flex gap-4 border border-ink/10 rounded-2xl p-4 hover:border-ink/30">
              {item.imageUrl && <img src={fileUrl(item.imageUrl)} alt="" className="w-20 h-20 rounded-xl object-cover" />}
              <div className="flex-1 min-w-0 text-sm">
                <p className="font-semibold truncate">{item.productName}</p>
                <p className="text-ink-soft/70">{o.orderNumber} · {formatDate(o.createdAt)}</p>
                <p>{item.quantity} {unitLabel(item.unit, item.quantity)} × {money(item.unitPrice)} = <strong>{money(o.total)}</strong></p>
                <p className="text-ink-soft/70">{LABELS[o.status]} · Payment {o.paymentStatus}{o.refundStatus !== 'none' ? ` · ${REFUND_LABELS[o.refundStatus]}` : ''}</p>
                <p className="text-ink-soft/70 truncate">{o.address}, {o.city} - {o.pincode}</p>
              </div>
            </Link>
          )
        })}
      </div>
    </section>
  )
}
