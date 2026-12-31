import { useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../admin/context/AuthContext'
import { errorText } from './utils'

export default function Account() {
  const { user, login, register, logout } = useAuth()
  const location = useLocation()
  const [isNew, setIsNew] = useState(false)
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const from = location.state?.from
  if (user?.role === 'user') return <Navigate to={from || '/orders'} replace />

  async function submit(e) {
    e.preventDefault(); setError(''); setBusy(true)
    try { if (isNew) await register(form); else await login(form.email, form.password) }
    catch (err) { setError(errorText(err)) }
    finally { setBusy(false) }
  }
  const field = (name, label, type = 'text', extra = {}) => (
    <label className="flex flex-col gap-1 text-sm text-ink-soft">{label}
      <input type={type} required value={form[name]} onChange={(e) => setForm({ ...form, [name]: e.target.value })} className="border border-ink/15 rounded-xl px-4 py-3" {...extra} />
    </label>
  )
  return (
    <section className="container max-w-md py-16">
      <h1 className="display-heading text-4xl mb-6">{isNew ? 'Create account' : 'Sign in'}</h1>
      {user && <p className="mb-4 text-sm text-red-600">You are signed in as an admin. <button onClick={logout} className="underline">Sign out</button> to shop with a customer account.</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}
      <form onSubmit={submit} className="flex flex-col gap-4">
        {isNew && field('name', 'Full name')}
        {field('email', 'Email', 'email')}
        {isNew && field('phone', 'Mobile number', 'tel')}
        {field('password', 'Password', 'password', { minLength: 6 })}
        <button disabled={busy} className="pill-btn justify-center !py-3 disabled:opacity-60">{busy ? 'Please wait...' : isNew ? 'Create account' : 'Sign in'}</button>
      </form>
      <button onClick={() => { setIsNew(!isNew); setError('') }} className="mt-5 text-sm underline text-ink">{isNew ? 'I already have an account' : 'New here? Create an account'}</button>
      <p className="mt-4 text-sm text-ink-soft/60">Forgot your password? <Link to="/contact" className="underline">Contact us</Link>.</p>
    </section>
  )
}
