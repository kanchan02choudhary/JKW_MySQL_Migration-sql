import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../config/api'
import AdminLayout from '../components/AdminLayout'
import { errorText, formatDate, LABELS, money, openFile, unitLabel } from '../../shop/utils'

const STATS = [['total', 'Total Orders'], ['newOrders', 'New (24h)'], ['pendingPayments', 'Pending Payments'], ['confirmed', 'Confirmed'], ['processing', 'Processing'], ['shipped', 'Shipped'], ['outForDelivery', 'Out for Delivery'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['revenue', 'Total Revenue']]
const input = 'border border-slate-200 rounded-lg px-3 py-2 text-sm bg-white'

export default function Orders() {
  const [filters, setFilters] = useState({ search: '', status: '', payment: '', from: '', to: '' })
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')

  const load = useCallback(() => api.get('/admin/orders', { params: { ...filters, page } })
    .then((res) => { setData(res.data); setError('') }).catch((e) => setError(errorText(e))), [filters, page])
  useEffect(() => { const t = setTimeout(load, 250); const poll = setInterval(load, 30000); return () => { clearTimeout(t); clearInterval(poll) } }, [load])

  const set = (name) => (e) => { setFilters({ ...filters, [name]: e.target.value }); setPage(1) }
  const exportCsv = () => openFile(`/admin/orders/export?${new URLSearchParams(filters)}`, 'orders.csv').catch(() => setError('Export failed.'))

  return (
    <AdminLayout>
      <div className="flex items-center justify-between mb-6"><h1 className="font-bold text-2xl text-ink">Orders Management</h1><button onClick={exportCsv} className="bg-ink text-white text-sm rounded-lg px-4 py-2.5">Export CSV</button></div>
      {error && <p role="alert" className="text-red-600 text-sm mb-4">{error}</p>}
      {data && <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-4">{STATS.map(([key, label]) => <div key={key} className="bg-white border border-slate-200 rounded-xl p-4"><p className="text-xs text-slate-500">{label}</p><p className="text-xl font-bold text-ink">{key === 'revenue' ? money(data.stats[key]) : data.stats[key]}</p></div>)}</div>}
      {data?.stats.lowStock.length > 0 && <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-4 text-sm"><strong>Low stock: </strong>{data.stats.lowStock.map((p) => <Link key={p.id} to={`/admin/products/edit/${p.id}`} className="underline mr-3">{p.name} ({p.stock})</Link>)}</div>}
      <div className="flex flex-wrap gap-3 mb-4">
        <input value={filters.search} onChange={set('search')} placeholder="Order ID, name, email or mobile" className={`${input} flex-1 min-w-[220px]`} />
        <select aria-label="Order status" value={filters.status} onChange={set('status')} className={input}><option value="">All statuses</option>{Object.entries(LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Payment status" value={filters.payment} onChange={set('payment')} className={input}><option value="">All payments</option>{['pending', 'paid', 'failed', 'refunded'].map((v) => <option key={v} value={v}>{v}</option>)}</select>
        <input aria-label="From date" type="date" value={filters.from} onChange={set('from')} className={input} />
        <input aria-label="To date" type="date" value={filters.to} onChange={set('to')} className={input} />
      </div>
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead className="bg-slate-50 text-slate-500 text-xs uppercase"><tr>{['Order ID', 'Customer', 'Email', 'Mobile', 'Product', 'Qty', 'Total', 'Payment', 'Status', 'Date', 'Action'].map((h) => <th key={h} className="text-left px-3 py-3">{h}</th>)}</tr></thead>
          <tbody>
            {!data && !error && <tr><td colSpan={11} className="text-center py-8 text-slate-400">Loading...</td></tr>}
            {data?.orders.length === 0 && <tr><td colSpan={11} className="text-center py-8 text-slate-400">No orders found.</td></tr>}
            {data?.orders.map((o) => {
              const item = o.items[0]
              return <tr key={o._id} className="border-t border-slate-100">
                <td className="px-3 py-3 font-medium">{o.orderNumber}</td><td className="px-3">{o.customerName}</td><td className="px-3">{o.customerEmail}</td><td className="px-3">{o.customerPhone}</td>
                <td className="px-3 max-w-[200px] truncate">{item.productName}</td><td className="px-3">{item.quantity} {unitLabel(item.unit, item.quantity)}</td><td className="px-3">{money(o.total)}</td>
                <td className="px-3 capitalize">{o.paymentStatus}</td><td className="px-3">{LABELS[o.status]}</td><td className="px-3">{formatDate(o.createdAt)}</td>
                <td className="px-3"><Link to={`/admin/orders/${o._id}`} className="underline">View</Link></td>
              </tr>
            })}
          </tbody>
        </table>
      </div>
      {data?.pagination.pages > 1 && <div className="flex items-center justify-center gap-3 mt-4 text-sm"><button disabled={page <= 1} onClick={() => setPage(page - 1)} className={`${input} disabled:opacity-40`}>Previous</button><span>Page {page} of {data.pagination.pages}</span><button disabled={page >= data.pagination.pages} onClick={() => setPage(page + 1)} className={`${input} disabled:opacity-40`}>Next</button></div>}
    </AdminLayout>
  )
}
