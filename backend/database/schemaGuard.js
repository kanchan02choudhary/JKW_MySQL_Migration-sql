const REQUIRED_TABLES = Object.freeze([
  'admins',
  'users',
  'products',
  'product_images',
  'product_image_chunks',
  'site_media',
  'site_settings',
  'leads',
]);

function missingRequiredTables(existingTables) {
  const existing = new Set(existingTables);
  return REQUIRED_TABLES.filter((table) => !existing.has(table));
}

module.exports = { REQUIRED_TABLES, missingRequiredTables };
