// Runs after `vite build`. WhatsApp / LinkedIn / Facebook crawlers do not execute JavaScript, so they only
// see what is in the HTML file. This writes one static HTML copy per page (dist/about/index.html, ...) with
// that page's own <title>, description and Open Graph tags. The SPA still boots normally from these files.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PAGE_SEO } from '../src/data/seo.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = resolve(root, 'dist')
const template = readFileSync(resolve(dist, 'index.html'), 'utf8')

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const siteUrl = ((template.match(/<meta property="og:url" content="([^"]*?)\/?"/) || [])[1] || '').replace(/\/$/, '')

function build(path, { title, description }) {
  const url = `${siteUrl}${path === '/' ? '/' : path}`
  let html = template
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`)
  html = html.replace(/(<meta name="description" content=")[^"]*(")/, `$1${esc(description)}$2`)
  html = html.replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${esc(title)}$2`)
  html = html.replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${esc(description)}$2`)
  html = html.replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
  html = html.replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${esc(title)}$2`)
  html = html.replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${esc(description)}$2`)
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
  return html
}

let count = 0
for (const [path, seo] of Object.entries(PAGE_SEO)) {
  if (path === '/') continue // dist/index.html already carries the home page tags
  const dir = resolve(dist, path.replace(/^\//, ''))
  mkdirSync(dir, { recursive: true })
  writeFileSync(resolve(dir, 'index.html'), build(path, seo))
  count++
}
console.log(`prerender-meta: wrote ${count} page(s) with their own title + Open Graph tags`)
