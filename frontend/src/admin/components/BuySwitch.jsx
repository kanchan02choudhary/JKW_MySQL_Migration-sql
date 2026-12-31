export default function BuySwitch({ checked, onChange, disabled = false, label = 'Enable Buy Now' }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2 shrink-0 disabled:opacity-50">
      <span className={`relative h-6 w-11 rounded-full transition-colors ${checked ? 'bg-emerald-600' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
      </span>
      <span className="w-7 text-left text-xs font-semibold text-slate-700">{checked ? 'ON' : 'OFF'}</span>
    </button>
  )
}
