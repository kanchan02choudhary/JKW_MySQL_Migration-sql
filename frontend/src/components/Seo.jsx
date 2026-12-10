import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { DEFAULT_SEO, PAGE_SEO, OG_IMAGE_PATH } from '../data/seo'

function setMeta(attr, key, content) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`)
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute(attr, key)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

export function applySeo({ title, description, image }) {
  const origin = window.location.origin
  const url = `${origin}${window.location.pathname}`
  const img = image ? (image.startsWith('http') ? image : `${origin}${image}`) : `${origin}${OG_IMAGE_PATH}`
  document.title = title
  setMeta('name', 'description', description)
  setMeta('property', 'og:type', 'website')
  setMeta('property', 'og:site_name', 'JKW Textiles')
  setMeta('property', 'og:title', title)
  setMeta('property', 'og:description', description)
  setMeta('property', 'og:url', url)
  setMeta('property', 'og:image', img)
  setMeta('name', 'twitter:card', 'summary_large_image')
  setMeta('name', 'twitter:title', title)
  setMeta('name', 'twitter:description', description)
  setMeta('name', 'twitter:image', img)
}

// Rendered once in Layout: sets title + Open Graph tags per route.
// Fabric detail pages (/fabrics/:slug) set their own via <Seo title=... />.
export default function Seo({ title, description, image }) {
  const { pathname } = useLocation()
  const isFabricDetail = pathname.startsWith('/fabrics/')
  useEffect(() => {
    if (title) {
      applySeo({ title, description: description || DEFAULT_SEO.description, image })
    } else if (!isFabricDetail) {
      const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
      applySeo(PAGE_SEO[clean] || { title: `Page not found | JKW Textiles`, description: DEFAULT_SEO.description })
    }
  }, [pathname, title, description, image, isFabricDetail])
  return null
}
