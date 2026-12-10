// Per-page titles + descriptions. Used by <Seo /> (browser tab / client side) and by
// scripts/prerender-meta.mjs, which writes static per-page HTML at build time so WhatsApp,
// LinkedIn etc. (which do not run JavaScript) show the right title and preview image.
export const SITE_NAME = 'JKW Textiles'
export const OG_IMAGE_PATH = '/og-image.jpg'

export const DEFAULT_SEO = {
  title: 'JKW Textiles \u2014 Fabric Sourcing Simplified',
  description: 'JKW Textiles \u2014 greige, yarn-dyed, dobby / schiffli/jacquard, dyed and printed fabrics, sourced and developed for fashion brands.',
}

export const PAGE_SEO = {
  '/': DEFAULT_SEO,
  '/about': {
    title: 'About Us | JKW Textiles',
    description: 'Know JKW Textiles, a Jaipur-based fabric sourcing partner for fashion brands and manufacturers.',
  },
  '/fabrics': {
    title: 'Fabrics Collection | JKW Textiles',
    description: 'Browse greige, yarn-dyed, dobby / schiffli/Jacquard, dyed and printed fabrics in cotton, linen and rayon.',
  },
  '/services': {
    title: 'Services | JKW Textiles',
    description: 'Custom fabric development, dyeing, printing and sourcing support from JKW Textiles.',
  },
  '/contact': {
    title: 'Contact Us | JKW Textiles',
    description: 'Get in touch with JKW Textiles, Sanganer, Jaipur. Call +91 94140 70975 or email jkwtextile@gmail.com.',
  },
  '/resources': {
    title: 'Resources | JKW Textiles',
    description: 'Catalogues, shade cards and resources from JKW Textiles.',
  },
  '/privacy-policy': {
    title: 'Privacy Policy | JKW Textiles',
    description: 'How JKW Textiles collects, uses and protects your information.',
  },
  '/terms': {
    title: 'Terms of Service | JKW Textiles',
    description: 'Terms of service for using the JKW Textiles website.',
  },
}
