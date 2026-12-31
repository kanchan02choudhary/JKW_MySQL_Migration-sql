require('dotenv').config();

const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const { connectDB } = require('./config/db');
const { REQUIRED_TABLES, missingRequiredTables } = require('./database/schemaGuard');
const { notFound, errorHandler } = require('./middleware/errorMiddleware');
const {
  getProductImage,
  getCatalogThumbnail,
} = require('./controllers/productController');

const Product = require('./models/Product');
const ProductImage = require('./models/ProductImage');
const SiteMedia = require('./models/SiteMedia');
const SiteSettings = require('./models/SiteSettings');

const authRoutes = require('./routes/authRoutes');
const productRoutes = require('./routes/productRoutes');
const leadRoutes = require('./routes/leadRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const mediaRoutes = require('./routes/mediaRoutes');
const orderRoutes = require('./routes/orderRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const adminOrderRoutes = require('./routes/adminOrderRoutes');
const { webhook: razorpayWebhook } = require('./controllers/orderController');
const orderEmails = require('./services/orderEmails');

/* =========================================================
   OPTIONAL FIRST-INSTALL SEEDING  (AUTO_SEED=true)

   The MongoDB version ran these seed routines on every start and some of them DELETED products/images.
   For the MySQL version they are OFF by default and never delete anything: on a database that was
   migrated from MongoDB they must not run (the data already exists). Enable AUTO_SEED=true only for a
   brand-new, empty installation.
   ========================================================= */

async function seedHomeMediaIfNeeded() {
  const VERSION = 2;
  const keys = Array.from({ length: 10 }, (_, i) => `home-gallery-${i + 1}`);

  const settings = await SiteSettings.findGlobal();
  if (settings?.homeMediaVersion === VERSION) return;

  const mediaDir = path.join(__dirname, '..', 'frontend', 'public', 'home-gallery');
  if (!fs.existsSync(mediaDir)) return;

  const existing = new Set((await SiteMedia.findByKeys(keys)).map((doc) => doc.key));
  let seeded = 0;

  for (let i = 0; i < keys.length; i += 1) {
    if (existing.has(keys[i])) continue; // never overwrite an image that is already set
    const filename = `home-textile-${String(i + 1).padStart(2, '0')}.webp`;
    const filePath = path.join(mediaDir, filename);
    if (!fs.existsSync(filePath)) continue;

    const imageId = await ProductImage.insertImage(require('./config/db').getPool(), {
      data: fs.readFileSync(filePath),
      contentType: 'image/webp',
      filename,
    });

    await SiteMedia.upsert({
      key: keys[i],
      label: `Home — Textile Gallery ${String(i + 1).padStart(2, '0')}`,
      group: 'Home Page',
      alt: 'JKW Textiles fabric collection',
      url: `/api/images/${imageId}`,
      imageId,
    });
    seeded += 1;
  }

  await SiteSettings.updateGlobal({ homeMediaVersion: VERSION });
  console.log(`Seeded ${seeded} JKW homepage textile gallery images.`);
}

// Keys must match the menu item keys in frontend/src/data/siteData.js (and the Navigation slots in mediaSlots.js).
async function seedMegaMenuMediaIfNeeded() {
  const VERSION = 2;
  const items = [
    ['mega-greige-cotton', 'Navigation — Greige / Cotton', 'dyeable-cotton.webp'],
    ['mega-greige-linen', 'Navigation — Greige / Linen', 'dyeable-linen.webp'],
    ['mega-greige-rayon', 'Navigation — Greige / Rayon', 'dyeable-rayon.webp'],
    ['mega-yarn-stripes', 'Navigation — Yarn Dyed / Stripes', 'yarn-dyed.webp'],
    ['mega-yarn-checks', 'Navigation — Yarn Dyed / Checks', 'yarn-reactive-dyed.webp'],
    ['mega-yarn-printed', 'Navigation — Yarn Dyed / Printed', 'custom-colour.webp'],
    ['mega-dyed-cotton', 'Navigation — Dyed / Cotton', 'dyeable-cotton.webp'],
    ['mega-dyed-rayon', 'Navigation — Dyed / Rayon', 'dyeable-rayon.webp'],
    ['mega-dyed-linen', 'Navigation — Dyed / Linen', 'dyeable-linen.webp'],
    ['mega-printed-cotton', 'Navigation — Printed / Cotton', 'digital-printing.webp'],
    ['mega-printed-rayon', 'Navigation — Printed / Rayon', 'block-printing.webp'],
    ['mega-printed-linen', 'Navigation — Printed / Linen', 'custom-dyeing.webp'],
  ];

  const settings = await SiteSettings.findGlobal();
  if (settings?.megaMenuMediaVersion === VERSION) return;

  const sourceDirs = [
    path.join(__dirname, 'seed-assets', 'dropdown-menu'),
    path.join(__dirname, '..', 'frontend', 'public', 'dropdown-menu'),
  ];

  const existing = new Set((await SiteMedia.findByKeys(items.map(([key]) => key))).map((doc) => doc.key));
  const pool = require('./config/db').getPool();
  let seeded = 0;

  for (const [key, label, filename] of items) {
    if (existing.has(key)) continue;
    const dir = sourceDirs.find((d) => fs.existsSync(path.join(d, filename)));
    if (!dir) continue;

    // One separate image record per key, so replacing/resetting one slot never affects another.
    const imageId = await ProductImage.insertImage(pool, {
      data: fs.readFileSync(path.join(dir, filename)),
      contentType: 'image/webp',
      filename,
    });
    await SiteMedia.upsert({ key, label, group: 'Navigation', alt: label, url: `/api/images/${imageId}`, imageId });
    seeded += 1;
  }

  await SiteSettings.updateGlobal({ megaMenuMediaVersion: VERSION });
  console.log(`Seeded ${seeded} navigation dropdown images.`);
}

async function migrateCompanyAddressIfNeeded() {
  const ADDRESS = {
    line1: 'JKW Textiles Pvt Ltd, Plot No. X-66A, Shyam Market, First Floor',
    line2: 'Near Mansarovar Flyover, Mahaveer Nagar, New Sanganer Road',
    city: 'Sanganer, Jaipur',
    state: 'Rajasthan',
    pin: '302029',
    country: 'India',
  };

  const settings = await SiteSettings.findGlobal();
  if (!settings) {
    await SiteSettings.createGlobal({ company: { address: ADDRESS } });
    return;
  }

  const current = settings.company?.address || {};
  const isPlaceholder = !current.line1 || String(current.line1).includes('[REPLACE:');
  if (isPlaceholder) {
    await SiteSettings.updateGlobal({ company: { ...(settings.company || {}), address: ADDRESS } });
    console.log('Updated JKW company address from the supplied business card.');
  }
}

// Only for an EMPTY products table. Never deletes anything.
async function seedCatalogIfMissing() {
  const manifestPath = path.join(__dirname, 'catalog', 'catalogManifest.json');
  if (!fs.existsSync(manifestPath)) return;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest) || manifest.length === 0) return;
  if ((await Product.count()) > 0) return;

  for (const item of manifest) {
    const image = `/catalog-images/${encodeURIComponent(item.filename)}`;
    await Product.create({
      name: item.name,
      description: `${item.fabricType} fabric with a ${item.designType.toLowerCase()} design in ${item.colorName}. Classified from the supplied JKW Textiles swatch photo.`,
      category: item.fabricType,
      subcategory: item.designType,
      spec: `Fabric: ${item.fabricType} | Design: ${item.designType} | Colour: ${item.colorName}`,
      stock: 0,
      sku: `JKW-ITEM-${String(item.index).padStart(3, '0')}`,
      featured: item.index <= 8,
      status: 'active',
      tags: item.tags,
      images: [image],
      colors: [{ name: item.colorName, hex: item.hex, images: [image] }],
    });
  }
  console.log(`Auto-imported ${manifest.length} individual JKW textile photo records.`);
}

/* =========================================================
   PREPARE CRITICAL IMAGE VARIANTS (non-destructive: only fills variants that are missing)
   ========================================================= */

async function prepareCriticalImageVariants() {
  const keys = [
    'home-hero',
    'mega-greige-cotton', 'mega-greige-linen', 'mega-greige-rayon',
    'mega-yarn-stripes', 'mega-yarn-checks', 'mega-yarn-printed',
    'mega-dyed-cotton', 'mega-dyed-rayon', 'mega-dyed-linen',
    'mega-printed-cotton', 'mega-printed-rayon', 'mega-printed-linen',
  ];

  const media = await SiteMedia.findByKeys(keys);
  let generated = 0;

  for (const item of media) {
    if (!item.imageId) continue;
    const isHero = item.key === 'home-hero';
    const column = isHero ? 'hero_data' : 'section_data';

    const missing = await ProductImage.missingVariantIds([item.imageId], column);
    if (!missing.length) continue;

    const original = await ProductImage.readBlob(item.imageId, 'data');
    if (!original) continue;

    const responsive = await sharp(original)
      .rotate()
      .resize(isHero ? { width: 1600, height: 1000, fit: 'inside', withoutEnlargement: true } : { width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 86, effort: 4 })
      .toBuffer();

    await ProductImage.saveVariantIfMissing(item.imageId, column, responsive, 'image/webp');
    generated += 1;
  }

  if (generated) console.log(`Prepared ${generated} critical image variants.`);
}


/* =========================================================
   EXPRESS APP
   ========================================================= */

const app = express();


/* =========================================================
   CORS CONFIGURATION - FIXED
   ========================================================= */

const allowedOrigins = [
  'https://jkwtextiles.com',
  'https://www.jkwtextiles.com',
  'https://jkwtextiles.in',
  'https://www.jkwtextiles.in',
  'http://localhost:5173',
  'http://localhost:3000',
  // Extra allowed origins (comma separated), e.g. a temporary GoDaddy preview domain while testing.
  ...String(process.env.CLIENT_URL || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean),
];

const corsOptions = {
  origin: function (origin, callback) {
    console.log(
      'Incoming CORS Origin:',
      origin
    );

    // Allow requests without Origin header
    // Example: Postman, server-to-server, health checks
    if (!origin) {
      return callback(null, true);
    }

    const cleanOrigin = origin
      .trim()
      .replace(/\/$/, '');

    if (
      allowedOrigins.includes(cleanOrigin)
    ) {
      console.log(
        'CORS Allowed:',
        cleanOrigin
      );

      return callback(null, true);
    }

    console.error(
      'CORS BLOCKED:',
      cleanOrigin
    );

    return callback(
      new Error(
        `Not allowed by CORS: ${cleanOrigin}`
      )
    );
  },

  credentials: true,

  methods: [
    'GET',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'OPTIONS',
  ],

  allowedHeaders: [
    'Content-Type',
    'Authorization',
  ],

  optionsSuccessStatus: 204,
};


/* =========================================================
   MAIN CORS MIDDLEWARE
   ========================================================= */

app.use(cors(corsOptions));


/* =========================================================
   PREFLIGHT / OPTIONS REQUESTS
   ========================================================= */

app.options('*', cors(corsOptions));


/* =========================================================
   BASIC MIDDLEWARE
   ========================================================= */

// Razorpay signs the raw body, so this must come before the JSON parser.
app.post('/api/payments/webhook', express.raw({ type: '*/*', limit: '1mb' }), razorpayWebhook);

app.use(
  express.json({
    limit: '2mb',
  })
);

app.use(
  express.urlencoded({
    extended: true,
    limit: '2mb',
  })
);

if (
  process.env.NODE_ENV !== 'production'
) {
  app.use(morgan('dev'));
}


/* =========================================================
   FAVICON
   ========================================================= */

// Prevent unnecessary "Route not found: /favicon.ico"
app.get(
  '/favicon.ico',
  (req, res) => {
    res.status(204).end();
  }
);


/* =========================================================
   STATIC FILES
   ========================================================= */

// Legacy/local images
app.use(
  '/uploads',
  express.static(
    path.join(__dirname, 'uploads'),
    {
      maxAge: '30d',
    }
  )
);


// Catalogue thumbnail endpoint
app.get(
  '/catalog-images/:filename',
  getCatalogThumbnail
);


// Bundled JKW textile catalogue photos
app.use(
  '/catalog-images',
  express.static(
    path.join(
      __dirname,
      'catalog-images'
    ),
    {
      maxAge: '30d',
    }
  )
);


/* =========================================================
   BASIC API ROUTES
   ========================================================= */

app.get(
  '/',
  (req, res) => {
    res.json({
      success: true,
      message:
        'JKW Textiles API is running',
    });
  }
);

app.get(
  '/api/health',
  (req, res) => {
    res.json({
      success: true,
      message: 'API is running',
    });
  }
);

app.get(
  '/api/images/:id',
  getProductImage
);


/* =========================================================
   API ROUTES
   ========================================================= */

app.use(
  '/api/auth',
  authRoutes
);

app.use(
  '/api/products',
  productRoutes
);

app.use(
  '/api/leads',
  leadRoutes
);

app.use(
  '/api/dashboard',
  dashboardRoutes
);

app.use(
  '/api/settings',
  settingsRoutes
);

app.use(
  '/api/media',
  mediaRoutes
);


app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/admin', adminOrderRoutes);


/* =========================================================
   ERROR HANDLING
   ========================================================= */

app.use(notFound);

app.use(errorHandler);


/* =========================================================
   SERVER START
   ========================================================= */

const PORT = process.env.PORT || 5000;

async function start() {
  try {
    await connectDB();
    const { getPool } = require('./config/db');
    const [tables] = await getPool().query(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (${REQUIRED_TABLES.map(() => '?').join(',')})`,
      REQUIRED_TABLES
    );
    const missingTables = missingRequiredTables(tables.map((table) => table.t));
    if (missingTables.length > 0) {
      console.error(`Database schema is incomplete. Missing tables: ${missingTables.join(', ')}. Import database/schema.sql first (see docs/DEPLOYMENT.md).`);
      process.exit(1);
    }
    const productCount = await Product.count();
    console.log(`Database ready: ${productCount} products.`);
    if (productCount === 0 && String(process.env.AUTO_SEED).toLowerCase() !== 'true') {
      console.warn('WARNING: the products table is empty. If this site is being migrated from MongoDB, run the migration before going live.');
    }
  } catch (err) {
    console.error('MySQL connection failed:', err.message);
    process.exit(1);
  }

  app.listen(PORT, '0.0.0.0', () => console.log(`Server running on port ${PORT}`));
  try { await require('./config/db').getPool().query('SELECT 1 FROM orders, product_pricing, email_outbox, refunds LIMIT 1'); orderEmails.startWorker(); }
  catch (err) { console.error('Online ordering is not ready. Run: npm run db:migrate -', err.message); }

  // Background tasks (never block startup).
  const run = async (label, fn) => { try { await fn(); } catch (err) { console.error(`${label} skipped:`, err.message); } };
  if (String(process.env.AUTO_SEED).toLowerCase() === 'true') {
    await run('Catalog auto-import', seedCatalogIfMissing);
    await run('Homepage media seed', seedHomeMediaIfNeeded);
    await run('Dropdown media seed', seedMegaMenuMediaIfNeeded);
    await run('Company address migration', migrateCompanyAddressIfNeeded);
  }
  await run('Critical image optimization', prepareCriticalImageVariants);
}

start();
