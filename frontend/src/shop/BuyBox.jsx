import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageCircle, ShoppingBag, Minus, Plus } from 'lucide-react'
import { useSiteSettings } from '../context/SiteSettingsContext'
import { money, unitLabel } from './utils'

export default function BuyBox({ product, colour }) {
  const navigate = useNavigate()
  const { company } = useSiteSettings()
  const pricing = product.pricing
  const [quantity, setQuantity] = useState(String(pricing?.moq || 1))
  const number = (company.whatsapp || company.phones[0]).replace(/\D/g, '')
  const qty = Number(quantity)
  const unitPrice = Number(pricing?.salePrice ?? pricing?.price ?? 0)
  const hasPrice = unitPrice > 0
  const buyOn = !!pricing?.buyEnabled
  const canOrder = buyOn && hasPrice

  let problem = ''
  if (canOrder) {
    if (product.stock < pricing.moq) problem = 'Currently out of stock'
    else if (!(qty >= pricing.moq)) problem = `Minimum order is ${pricing.moq} ${unitLabel(pricing.unit, pricing.moq)}`
    else if (qty > product.stock) problem = `Only ${product.stock} ${unitLabel(pricing.unit, product.stock)} available`
    else if (pricing.unit === 'piece' && !Number.isInteger(qty)) problem = 'Enter a whole number of pieces'
    else if (product.colors?.length && !colour) problem = 'Select a colour to continue'
  }
  const step = (d) => setQuantity(String(Math.max(pricing.moq, Math.round(((qty || 0) + d) * 100) / 100)))
  const enquiry = `Hello JKW Textiles, I am interested in ${product.name}${colour ? ` (${colour})` : ''}${canOrder ? `, quantity ${quantity} ${unitLabel(pricing.unit, qty)}` : ''}. ${window.location.href}`

  return (
    <div className="flex flex-col gap-4 pt-4 border-t border-ink/10">
      {hasPrice && (
        <p className="flex flex-wrap items-baseline gap-2">
          <span className="font-display font-black text-3xl text-ink">{money(unitPrice)}</span>
          {pricing.salePrice != null && <s className="text-ink-soft/50">{money(pricing.price)}</s>}
          <span className="text-sm text-ink-soft/60">/ {unitLabel(pricing.unit)}</span>
        </p>
      )}
      {buyOn && !hasPrice && (
        <div role="status" className="rounded-2xl bg-cream-light p-4">
          <p className="font-semibold text-ink">Price not available yet</p>
          <p className="text-sm text-ink-soft/70">Online payment is not open for this fabric. Send us a WhatsApp enquiry for the current price.</p>
        </div>
      )}
      {canOrder && (
        <>
          <p className="text-sm text-ink-soft/60">Minimum order: {pricing.moq} {unitLabel(pricing.unit, pricing.moq)} · In stock: {product.stock} {unitLabel(pricing.unit, product.stock)}</p>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center border border-ink/20 rounded-full">
              <button type="button" aria-label="Decrease quantity" onClick={() => step(-1)} className="p-3"><Minus size={15} /></button>
              <input aria-label="Quantity" type="number" min={pricing.moq} max={product.stock} step={pricing.unit === 'piece' ? 1 : 0.01} value={quantity} onChange={(e) => setQuantity(e.target.value)} className="w-20 text-center bg-transparent outline-none" />
              <button type="button" aria-label="Increase quantity" onClick={() => step(1)} className="p-3"><Plus size={15} /></button>
            </div>
            <p className="text-ink">Total: <strong className="text-xl">{money(Math.round(unitPrice * (qty || 0) * 100) / 100)}</strong></p>
          </div>
          {problem && <p role="status" className="text-sm text-red-600">{problem}</p>}
        </>
      )}
      <div className="flex flex-wrap gap-3">
        {buyOn && (
          <button type="button" disabled={!hasPrice || !!problem} onClick={() => navigate(`/checkout/${product.slug}?qty=${qty}${colour ? `&colour=${encodeURIComponent(colour)}` : ''}`)} className="pill-btn disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-ink">
            Buy Now <span className="pill-icon"><ShoppingBag size={16} /></span>
          </button>
        )}
        <a href={`https://wa.me/${number}?text=${encodeURIComponent(enquiry)}`} target="_blank" rel="noreferrer" className="pill-btn-outline">
          WhatsApp Enquiry <span className="pill-icon"><MessageCircle size={16} /></span>
        </a>
      </div>
    </div>
  )
}
