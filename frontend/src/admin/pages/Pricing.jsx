import { useCallback, useEffect, useState } from 'react'
import api from '../../config/api'
import AdminLayout from '../components/AdminLayout'
import Toast from '../components/Toast'
import { errorText } from '../../shop/utils'

const input = 'border border-slate-200 rounded-lg px-2 py-1.5 text-sm bg-white'
const toRow = (p) => ({ price: p.pricing?.price ?? '', salePrice: p.pricing?.salePrice ?? '', priceUnit: p.pricing?.unit || 'meter', moq: p.pricing?.moq ?? 1, buyEnabled: !!p.pricing?.buyEnabled, stock: p.stock })

export default function Pricing() {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [data, setData] = useState(null)
  const [changes, setChanges] = useState({})
  const [selected, setSelected] = useState([])
  const [bulk, setBulk] = useState({ price: '', salePrice: '', priceUnit: '', moq: '', stock: '', buyEnabled: '' })
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState(null)

  const load = useCallback(() => api.get('/products/admin/all', { params: { page, search, limit: 50 } })
    .then((res) => setData(res.data)).catch((e) => setToast({ type: 'error', message: errorText(e) })), [page, search])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])

  const rowFor = (p) => changes[p._id] || toRow(p)
  const edit = (p, patch) => setChanges((c) => ({ ...c, [p._id]: { ...(c[p._id] || toRow(p)), ...patch } }))
  const applyBulk = () => {
    const patch = Object.fromEntries(Object.entries(bulk).filter(([, v]) => v !== ''))
    if ('buyEnabled' in patch) patch.buyEnabled = patch.buyEnabled === 'true'
    data.products.filter((p) => selected.includes(p._id)).forEach((p) => edit(p, patch))
  }
  async function save() {
    setSaving(true)
    try {
      await api.patch('/admin/pricing/bulk', { items: Object.entries(changes).map(([productId, v]) => ({ productId, ...v })) })
      setChanges({}); setSelected([]); await load(); setToast({ type: 'success', message: 'Prices saved' })
    } catch (e) { setToast({ type: 'error', message: errorText(e) }) }
    setSaving(false)
  }
  const count = Object.keys(changes).length
  const products = data?.products || []

  return (
    <AdminLayout>
      <div className="flex items-center justify-between mb-4"><h1 className="font-bold text-2xl text-ink">Bulk Pricing</h1><button onClick={save} disabled={!count || saving} className="bg-ink text-white text-sm rounded-lg px-4 py-2.5 disabled:opacity-50">{saving ? 'Saving...' : `Save ${count} change(s)`}</button></div>
      <p className="text-sm text-slate-500 mb-4">Only the values you type are saved. A blank price stays &quot;Price not added&quot;.</p>
      <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); setSelected([]) }} placeholder="Search by name..." className={`${input} w-full mb-3`} />
      <div className="flex flex-wrap gap-2 mb-3 items-center bg-white border border-slate-200 rounded-xl p-3">
        <span className="text-sm">{selected.length} selected:</span>
        {[['price', 'Price'], ['salePrice', 'Sale'], ['moq', 'MOQ'], ['stock', 'Stock']].map(([k, label]) => <input key={k} type="number" min="0" placeholder={label} value={bulk[k]} onChange={(e) => setBulk({ ...bulk, [k]: e.target.value })} className={`${input} w-24`} />)}
        <select aria-label="Unit" value={bulk.priceUnit} onChange={(e) => setBulk({ ...bulk, priceUnit: e.target.value })} className={input}><option value="">Unit</option><option value="meter">Per Meter</option><option value="piece">Per Piece</option></select>
        <select aria-label="Buy Now" value={bulk.buyEnabled} onChange={(e) => setBulk({ ...bulk, buyEnabled: e.target.value })} className={input}><option value="">Buy Now</option><option value="true">Enable</option><option value="false">Disable</option></select>
        <button onClick={applyBulk} disabled={!selected.length} className={`${input} disabled:opacity-50`}>Fill selected rows</button>
      </div>
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-3 py-3"><input type="checkbox" aria-label="Select all" checked={products.length > 0 && selected.length === products.length} onChange={(e) => setSelected(e.target.checked ? products.map((p) => p._id) : [])} /></th>{['Product', 'Price (₹)', 'Sale (₹)', 'Unit', 'MOQ', 'Stock', 'Buy Now'].map((h) => <th key={h} className="text-left px-2 py-3">{h}</th>)}</tr></thead>
          <tbody>
            {!data && <tr><td colSpan={8} className="text-center py-8 text-slate-400">Loading...</td></tr>}
            {data && !products.length && <tr><td colSpan={8} className="text-center py-8 text-slate-400">No products found.</td></tr>}
            {products.map((p) => {
              const r = rowFor(p)
              return <tr key={p._id} className={`border-t border-slate-100 ${changes[p._id] ? 'bg-amber-50' : ''}`}>
                <td className="px-3 py-2 text-center"><input type="checkbox" aria-label={`Select ${p.name}`} checked={selected.includes(p._id)} onChange={(e) => setSelected(e.target.checked ? [...selected, p._id] : selected.filter((x) => x !== p._id))} /></td>
                <td className="px-2 min-w-[220px]">{p.name}{p.pricing?.price == null && <span className="ml-2 text-xs text-amber-700">Price not added</span>}</td>
                {['price', 'salePrice'].map((k) => <td key={k} className="px-2"><input type="number" min="0" step="0.01" value={r[k]} onChange={(e) => edit(p, { [k]: e.target.value })} className={`${input} w-24`} /></td>)}
                <td className="px-2"><select value={r.priceUnit} onChange={(e) => edit(p, { priceUnit: e.target.value })} className={input}><option value="meter">Meter</option><option value="piece">Piece</option></select></td>
                {['moq', 'stock'].map((k) => <td key={k} className="px-2"><input type="number" min="0" value={r[k]} onChange={(e) => edit(p, { [k]: e.target.value })} className={`${input} w-20`} /></td>)}
                <td className="px-2"><input type="checkbox" checked={r.buyEnabled} onChange={(e) => edit(p, { buyEnabled: e.target.checked })} /></td>
              </tr>
            })}
          </tbody>
        </table>
      </div>
      {data?.pagination.pages > 1 && <div className="flex justify-center items-center gap-3 mt-4 text-sm"><button disabled={page <= 1} onClick={() => { setPage(page - 1); setSelected([]) }} className={`${input} disabled:opacity-40`}>Previous</button><span>Page {page} of {data.pagination.pages}</span><button disabled={page >= data.pagination.pages} onClick={() => { setPage(page + 1); setSelected([]) }} className={`${input} disabled:opacity-40`}>Next</button></div>}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </AdminLayout>
  )
}
