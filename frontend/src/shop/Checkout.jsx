import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import api from '../config/api'
import { useAuth } from '../admin/context/AuthContext'
import { errorText, fileUrl, money, payOrder, unitLabel } from './utils'

const FIELDS = [['fullName', 'Full name', 'name'], ['email', 'Email address', 'email', 'email'], ['phone', 'Mobile number', 'tel', 'tel'], ['address', 'Complete address', 'street-address'], ['city', 'City', 'address-level2'], ['state', 'State', 'address-level1'], ['pincode', 'PIN code', 'postal-code']]

// Mirrors the server rules in backend/services/orderService.js (the server always re-checks).
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i

function validate(form) {
  const v = Object.fromEntries(Object.entries(form).map(([k, x]) => [k, String(x ?? '').trim()]))
  const errors = {}
  if (v.fullName.length < 2) errors.fullName = 'Enter your full name.'
  if (!v.email) errors.email = 'Email address is required.'
  else if (v.email.length > 191 || !EMAIL.test(v.email)) errors.email = 'Enter a valid email address, for example name@example.com.'
  if (!/^(\+91|91|0)?[6-9]\d{9}$/.test(v.phone.replace(/[\s-]/g, ''))) errors.phone = 'Enter a valid 10 digit mobile number.'
  if (v.address.length < 10) errors.address = 'Enter your complete address.'
  if (!v.city) errors.city = 'Enter your city.'
  if (!v.state) errors.state = 'Enter your state.'
  if (!/^[1-9]\d{5}$/.test(v.pincode)) errors.pincode = 'Enter a valid 6 digit PIN code.'
  return errors
}

export default function Checkout() {
  const { slug } = useParams()
  const [params] = useSearchParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [form, setForm] = useState({ fullName: user.name || '', email: user.email || '', phone: user.phone || '', address: '', city: '', state: '', pincode: '', notes: '' })
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [status, setStatus] = useState('')
  // One key per set of details: retrying reuses the same order instead of creating another.
  const attempt = useRef({ key: '', signature: '' })
  const quantity = params.get('qty')
  const colour = params.get('colour') || ''

  useEffect(() => {
    api.get(`/products/${slug}`)
      .then(({ data: p }) => api.post('/orders/quote', { productId: p.product._id, quantity, colour }))
      .then((res) => setData(res.data))
      .catch((err) => setError(errorText(err)))
    // Pre-fill the last delivery address.
    api.get('/orders/my-orders').then(({ data: d }) => {
      const last = d.orders[0]
      if (last) setForm((f) => ({ ...f, phone: f.phone || last.customerPhone, address: f.address || last.address, city: f.city || last.city, state: f.state || last.state, pincode: f.pincode || last.pincode }))
    }).catch(() => {})
  }, [slug, quantity, colour])

  async function submit(e) {
    e.preventDefault(); setError(''); setStatus('')
    const errors = validate(form)
    setFieldErrors(errors)
    const first = Object.keys(errors)[0]
    if (first) return e.target.elements.namedItem(first)?.focus()
    setStatus('Creating your order...')
    try {
      const body = { ...form, productId: data.product._id, quantity, colour }
      const signature = JSON.stringify(body)
      if (attempt.current.signature !== signature) attempt.current = { signature, key: `${Date.now()}-${Math.random().toString(36).slice(2, 12)}` }
      const { data: created } = await api.post('/orders', { ...body, checkoutKey: attempt.current.key })
      const id = created.order._id
      if (created.order.paymentStatus === 'paid') return navigate(`/orders/${id}`, { replace: true })
      setStatus('Opening secure payment...')
      const outcome = await payOrder(id, () => setStatus('Verifying your payment...'))
      return navigate(`/orders/${id}?payment=${outcome.result}`, { replace: true, state: { message: outcome.message } })
    } catch (err) {
      setError(errorText(err, err.message))
      setStatus('')
    }
  }

  if (!data) return <section className="container max-w-container py-24">{error ? <><p role="alert" className="text-red-600">{error}</p><Link to={`/fabrics/${slug}`} className="pill-btn mt-5">Back to fabric</Link></> : <p className="text-ink-soft/60">Loading checkout...</p>}</section>
  const { quote, product } = data
  const line = (label, value, bold) => <div className={`flex justify-between ${bold ? 'text-lg font-bold border-t border-ink/10 pt-3' : 'text-sm'}`}><span>{label}</span><span>{value}</span></div>

  return (
    <section className="container max-w-container py-12 md:py-16">
      <h1 className="display-heading text-4xl mb-8">Checkout</h1>
      <form noValidate onSubmit={submit} className="grid gap-8 lg:grid-cols-[1fr_380px]">
        <div className="grid gap-4 sm:grid-cols-2 content-start">
          {FIELDS.map(([name, label, autoComplete, type = 'text']) => (
            <label key={name} className={`flex flex-col gap-1 text-sm text-ink-soft ${name === 'address' ? 'sm:col-span-2' : ''}`}>{label}
              <input required name={name} type={type} autoComplete={autoComplete} value={form[name]} aria-invalid={!!fieldErrors[name]} aria-describedby={fieldErrors[name] ? `${name}-error` : undefined}
                onChange={(e) => { setForm({ ...form, [name]: e.target.value }); setFieldErrors((x) => ({ ...x, [name]: undefined })) }}
                className={`border rounded-xl px-4 py-3 ${fieldErrors[name] ? 'border-red-500' : 'border-ink/15'}`} />
              {fieldErrors[name] && <span id={`${name}-error`} role="alert" className="text-xs text-red-600">{fieldErrors[name]}</span>}
            </label>
          ))}
          <label className="flex flex-col gap-1 text-sm text-ink-soft sm:col-span-2">Order notes (optional)
            <textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="border border-ink/15 rounded-xl px-4 py-3" />
          </label>
        </div>
        <aside className="bg-cream-light rounded-[28px] p-6 h-fit flex flex-col gap-4">
          <h2 className="font-semibold">Order summary</h2>
          <div className="flex gap-4">
            {product.image && <img src={fileUrl(product.image)} alt="" className="w-20 h-20 rounded-xl object-cover" />}
            <div className="text-sm"><p className="font-medium">{product.name}</p>{data.colour && <p>{data.colour}</p>}<p>{quote.quantity} {unitLabel(quote.unit, quote.quantity)} × {money(quote.unitPrice)}</p></div>
          </div>
          {line('Subtotal', money(quote.subtotal))}
          {line('Delivery', quote.delivery ? money(quote.delivery) : 'Free')}
          {line('Total payable', money(quote.total), true)}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <button disabled={!!status} className="pill-btn justify-center !py-3 disabled:opacity-70">
            {status ? <><Loader2 size={16} className="animate-spin" /> {status}</> : `Pay Now ${money(quote.total)}`}
          </button>
          <p className="text-xs text-ink-soft/60">Payments are processed by Razorpay. See our <Link to="/terms" className="underline">terms</Link>.</p>
        </aside>
      </form>
    </section>
  )
}
