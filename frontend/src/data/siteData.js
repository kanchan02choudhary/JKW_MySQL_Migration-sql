// ============================================================
// JKW TEXTILES — SITE DATA
// Replace any value flagged "REPLACE:" with real JKW Textiles
// information before going to production.
// ============================================================

export const COMPANY = {
  name: 'JKW Textiles',
  legalName: 'JKW Textiles', // REPLACE: full registered legal name if different
  tagline: 'Simplifying sourcing for fashion\u2019s finest.',
  phones: ['+91 94140 70975', '+91 98282 70975'],
  email: 'jkwtextile@gmail.com',
  whatsapp: '+919414070975',
  // Official business address supplied for the website.
  address: {
    line1: 'JKW Textiles Pvt Ltd, Plot No. X-66A, Shyam Market, First Floor',
    line2: 'Near Mansarovar Flyover, Mahaveer Nagar, New Sanganer Road',
    city: 'Sanganer, Jaipur',
    state: 'Rajasthan',
    pin: '302029',
    country: 'India',
  },
  owner: {
    name: '[REPLACE: Owner / Founder Name]',
    title: 'Founder & Director',
  },
  socials: [
    { label: 'Instagram', href: 'https://www.instagram.com/jkw.textile/' },
    { label: 'Facebook', href: 'https://www.facebook.com/people/JKW-Textile/61592154050319/' },
  ],
  hours: 'Monday to Saturday, 10 am \u2013 07 pm IST',
}

// Primary nav (order as per client): Greige Fabric, Yarn Dyed, Dobby / Schiffli / Jacquard, Dyed, Printed.
// Links use ?category=<group>&sub=<fabric type / pattern>. Products in the admin panel should use the same
// "Fabric Type" (group) and "Design / Pattern" (sub) values for the filters to match.
const fabricLink = (category, sub) =>
  `/fabrics?category=${encodeURIComponent(category)}${sub ? `&sub=${encodeURIComponent(sub)}` : ''}`

export const NAV_LINKS = [
  {
    label: 'Greige Fabric',
    to: fabricLink('Greige'),
    dropdown: [
      { label: 'Cotton', to: fabricLink('Greige', 'Cotton') },
      { label: 'Linen', to: fabricLink('Greige', 'Linen') },
      { label: 'Rayon', to: fabricLink('Greige', 'Rayon') },
    ],
  },
  {
    label: 'Yarn Dyed',
    to: fabricLink('Yarn Dyed'),
    dropdown: [
      { label: 'Stripes', to: fabricLink('Yarn Dyed', 'Stripes') },
      { label: 'Checks', to: fabricLink('Yarn Dyed', 'Checks') },
      { label: 'Printed', to: fabricLink('Yarn Dyed', 'Printed') },
    ],
  },
  {
    label: 'Dyed',
    to: fabricLink('Dyed'),
    dropdown: [
      { label: 'Cotton', to: fabricLink('Dyed', 'Cotton') },
      { label: 'Rayon', to: fabricLink('Dyed', 'Rayon') },
      { label: 'Linen', to: fabricLink('Dyed', 'Linen') },
    ],
  },
  {
    label: 'Printed',
    to: fabricLink('Printed'),
    dropdown: [
      { label: 'Cotton', to: fabricLink('Printed', 'Cotton') },
      { label: 'Rayon', to: fabricLink('Printed', 'Rayon') },
      { label: 'Linen', to: fabricLink('Printed', 'Linen') },
    ],
  },
  {
    label: 'Dobby / Schiffli / Jacquard',
    to: fabricLink('Dobby / Schiffli/Jacquard'),
    dropdown: [
      { label: 'Dobby', to: fabricLink('Dobby / Schiffli/Jacquard', 'Dobby') },
      { label: 'Schiffli', to: fabricLink('Dobby / Schiffli/Jacquard', 'Schiffli') },
      { label: 'Jacquard', to: fabricLink('Dobby / Schiffli/Jacquard', 'Jacquard') },
    ],
  },
]


// Mega dropdowns (desktop). Only menus with a dropdown need an entry.
const COTTON_IMG = '/dropdown-menu/dyeable-cotton.webp'
const LINEN_IMG = '/dropdown-menu/dyeable-linen.webp'
const RAYON_IMG = '/dropdown-menu/dyeable-rayon.webp'

export const MEGA_MENU = {
  'Greige Fabric': {
    eyebrow: '/ GREIGE FABRIC',
    title: 'Greige Fabric',
    description: 'Raw, undyed base fabrics ready for your own dyeing, printing and finishing.',
    cta: 'Explore Greige',
    items: [
      { key: 'mega-greige-cotton', label: 'Cotton', meta: 'Soft \u2022 breathable \u2022 versatile', to: fabricLink('Greige', 'Cotton'), image: COTTON_IMG },
      { key: 'mega-greige-linen', label: 'Linen', meta: 'Natural \u2022 lightweight \u2022 textured', to: fabricLink('Greige', 'Linen'), image: LINEN_IMG },
      { key: 'mega-greige-rayon', label: 'Rayon', meta: 'Fluid \u2022 soft \u2022 premium drape', to: fabricLink('Greige', 'Rayon'), image: RAYON_IMG },
    ],
  },
  'Yarn Dyed': {
    eyebrow: '/ COLOUR & PATTERN',
    title: 'Yarn Dyed Fabrics',
    description: 'Woven-in colour: stripes, checks and printed yarn-dyed fabrics with depth and consistency.',
    cta: 'Explore Yarn Dyed',
    items: [
      { key: 'mega-yarn-stripes', label: 'Stripes', meta: 'Classic \u2022 clean \u2022 woven colour', to: fabricLink('Yarn Dyed', 'Stripes'), image: '/dropdown-menu/yarn-dyed.webp' },
      { key: 'mega-yarn-checks', label: 'Checks', meta: 'Timeless \u2022 textured \u2022 versatile', to: fabricLink('Yarn Dyed', 'Checks'), image: '/dropdown-menu/yarn-reactive-dyed.webp' },
      { key: 'mega-yarn-printed', label: 'Printed', meta: 'Yarn dyed \u2022 print detail', to: fabricLink('Yarn Dyed', 'Printed'), image: '/dropdown-menu/custom-colour.webp' },
    ],
  },
  'Dobby / Schiffli / Jacquard': {
    eyebrow: '/ DOBBY / SCHIFFLI / JACQUARD',
    title: 'Dobby / Schiffli / Jacquard',
    description: 'Explore detailed woven textures and decorative fabrics across our Dobby, Schiffli and Jacquard collection.',
    cta: 'Explore the Collection',
    ctaTo: fabricLink('Dobby / Schiffli/Jacquard'),
    items: [
      { key: 'mega-dobby-dobby', label: 'Dobby', meta: 'Textured \u2022 detailed \u2022 versatile', to: fabricLink('Dobby / Schiffli/Jacquard', 'Dobby'), image: '/dropdown-menu/Dobbay.jpeg' },
      { key: 'mega-dobby-schiffli', label: 'Schiffli', meta: 'Decorative \u2022 delicate \u2022 distinctive', to: fabricLink('Dobby / Schiffli/Jacquard', 'Schiffli'), image: '/dropdown-menu/Schiffli.jpeg' },
      { key: 'mega-dobby-jacquard', label: 'Jacquard', meta: 'Woven pattern \u2022 rich texture \u2022 refined', to: fabricLink('Dobby / Schiffli/Jacquard', 'Jacquard'), image: '/dropdown-menu/Jacquard.jpeg' },
    ],
  },
  Dyed: {
    eyebrow: '/ DYED FABRIC',
    title: 'Dyed Fabrics',
    description: 'Piece-dyed fabrics with rich, even colour and production-ready finishes.',
    cta: 'Explore Dyed',
    items: [
      { key: 'mega-dyed-cotton', label: 'Cotton', meta: 'Rich colour \u2022 durable finish', to: fabricLink('Dyed', 'Cotton'), image: COTTON_IMG },
      { key: 'mega-dyed-rayon', label: 'Rayon', meta: 'Fluid \u2022 vibrant \u2022 soft hand', to: fabricLink('Dyed', 'Rayon'), image: RAYON_IMG },
      { key: 'mega-dyed-linen', label: 'Linen', meta: 'Natural \u2022 earthy \u2022 breathable', to: fabricLink('Dyed', 'Linen'), image: LINEN_IMG },
    ],
  },
  Printed: {
    eyebrow: '/ PRINTED FABRIC',
    title: 'Printed Fabrics',
    description: 'Printed fabrics across cotton, rayon and linen for contemporary collections.',
    cta: 'Explore Printed',
    items: [
      { key: 'mega-printed-cotton', label: 'Cotton', meta: 'Crisp \u2022 detailed \u2022 versatile', to: fabricLink('Printed', 'Cotton'), image: '/dropdown-menu/digital-printing.webp' },
      { key: 'mega-printed-rayon', label: 'Rayon', meta: 'Fluid \u2022 vivid \u2022 premium drape', to: fabricLink('Printed', 'Rayon'), image: '/dropdown-menu/block-printing.webp' },
      { key: 'mega-printed-linen', label: 'Linen', meta: 'Textured \u2022 natural \u2022 artisanal', to: fabricLink('Printed', 'Linen'), image: '/dropdown-menu/custom-dyeing.webp' },
    ],
  },
}

export const SIMPLE_NAV_LINKS = [
  { label: 'Home', to: '/' },
  { label: 'About', to: '/about' },
  { label: 'Fabrics', to: '/fabrics' },
  { label: 'Services', to: '/services' },
  { label: 'Contact', to: '/contact' },
]

// Footer pill navigation — mirrors reference footer's row of link pills
export const FOOTER_PILLS = [
  { label: 'About Us', to: '/about' },
  { label: 'Fabrics', to: '/fabrics' },
  { label: 'Services', to: '/services' },
  { label: 'Contact Us', to: '/contact' },
]

export const FOOTER_LEGAL = [
  { label: 'Privacy Policy', to: '/privacy-policy' },
  { label: 'Terms of Service', to: '/terms' },
]
