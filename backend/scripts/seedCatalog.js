// Imports the supplied JKW textile photo set as INDIVIDUAL catalogue records (SKU JKW-ITEM-001 ...).
// Run: npm run seed:catalog
// NON-DESTRUCTIVE: it only adds records whose SKU does not exist yet. (The MongoDB version deleted and re-created
// every JKW-ITEM-* product, which would discard admin edits - that behaviour was intentionally removed.)
// Not needed after a MongoDB migration: those products are already in the migrated data.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { connectDB, closeDB, getPool } = require('../config/db');
const Product = require('../models/Product');

const MANIFEST = path.join(__dirname, '..', 'catalog', 'catalogManifest.json');

async function seed() {
  if (!fs.existsSync(MANIFEST)) throw new Error(`Catalog manifest not found: ${MANIFEST}`);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  await connectDB();

  const [rows] = await getPool().query("SELECT sku FROM products WHERE sku LIKE 'JKW-ITEM-%'");
  const have = new Set(rows.map((r) => r.sku));
  let added = 0;

  for (const item of manifest) {
    const sku = `JKW-ITEM-${String(item.index).padStart(3, '0')}`;
    if (have.has(sku)) continue;
    const image = `/catalog-images/${encodeURIComponent(item.filename)}`;
    await Product.create({
      name: item.name,
      description: `${item.fabricType} fabric with a ${item.designType.toLowerCase()} design in ${item.colorName}. Classified from the supplied JKW Textiles swatch photo.`,
      category: item.fabricType,
      subcategory: item.designType,
      spec: `Fabric: ${item.fabricType} | Design: ${item.designType} | Colour: ${item.colorName}`,
      stock: 0,
      sku,
      featured: item.index <= 8,
      status: 'active',
      tags: item.tags,
      images: [image],
      colors: [{ name: item.colorName, hex: item.hex, images: [image] }],
    });
    added += 1;
  }

  console.log(`Catalog import complete: ${added} added, ${manifest.length - added} already present.`);
  await closeDB();
}

seed().catch((err) => {
  console.error('Catalog import failed:', err.message);
  process.exit(1);
});
