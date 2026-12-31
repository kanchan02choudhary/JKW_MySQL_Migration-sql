import { useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { Check } from 'lucide-react'
import { useAuth } from '../admin/context/AuthContext'
import { FLOW, LABELS } from './utils'

export function RequireCustomer({ children }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <p className="container max-w-container py-24 text-ink-soft/60">Loading...</p>
  if (!user || user.role !== 'user') return <Navigate to="/account" replace state={{ from: location.pathname + location.search }} />
  return children
}

export function OrderTracker({ order }) {
  if (order.status === 'cancelled') return <p className="rounded-xl bg-red-50 text-red-700 px-4 py-3 text-sm">Order cancelled{order.cancelReason ? `: ${order.cancelReason}` : ''}</p>
  const current = FLOW.indexOf(order.status)
  return (
    <ol className="grid gap-3 md:grid-cols-7">
      {FLOW.map((step, i) => (
        <li key={step} aria-current={i === current ? 'step' : undefined} className="flex md:flex-col items-center gap-2 md:text-center">
          <span className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-xs font-semibold ${i <= current ? 'bg-ink text-white' : 'bg-cream text-ink-soft/60'} ${i === current ? 'ring-4 ring-gold/30' : ''}`}>{i < current ? <Check size={15} /> : i + 1}</span>
          <span className={`text-xs ${i === current ? 'font-semibold text-ink' : 'text-ink-soft/60'}`}>{LABELS[step]}</span>
        </li>
      ))}
    </ol>
  )
}

export function ReasonModal({ title, message, busy, onClose, onConfirm, children }) {
  const [reason, setReason] = useState('')
  return (
    <div className="fixed inset-0 z-[999] flex items-center justify-center bg-black/50 px-4">
      <div role="dialog" aria-modal="true" aria-label={title} className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
        <h3 className="font-semibold text-lg text-ink">{title}</h3>
        <p className="text-sm text-slate-500 mt-1">{message}</p>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder="Reason for cancellation" className="mt-4 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" />
        {children}
        <div className="flex justify-end gap-3 mt-4">
          <button onClick={onClose} disabled={busy} className="px-4 py-2 text-sm rounded-lg border border-slate-200">Keep order</button>
          <button onClick={() => onConfirm(reason.trim())} disabled={busy || !reason.trim()} className="px-4 py-2 text-sm rounded-lg bg-red-600 text-white disabled:opacity-50">{busy ? 'Cancelling...' : 'Cancel order'}</button>
        </div>
      </div>
    </div>
  )
}
