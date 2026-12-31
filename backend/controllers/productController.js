const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const Product = require('../models/Product');
const ProductImage = require('../models/ProductImage');
const Pricing = require('../models/Pricing');
const { parsePricing } = require('../services/pricing');
const { withTransaction } = require('../config/db');
const { isObjectId } = require('../utils/ids');

async function createThumbnail(data) {
  return sharp(data)
    .rotate()
    .resize({ width: 480, height: 600, fit: 'cover', withoutEnlargement: true })
    .webp({ quality: 84, effort: 4 })
    .toBuffer();
}

async function createResponsiveImage(data, variant) {
  const dimensions = variant === 'hero'
    ? { width: 1600, height: 1000 }
    : { width: 1200, height: 1200 };
  return sharp(data)
    .rotate()
    .resize({ ...dimensions, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 86, effort: 4 })
    .toBuffer();
}

function isStoredImageUrl(value) {
  return typeof value === 'string' && value.startsWith('/api/images/');
}

async function deleteStoredImages(imagePaths = [], conn) {
  const ids = imagePaths
    .filter(isStoredImageUrl)
    .map((value) => value.split('/').pop())
    .filter((id) => isObjectId(id));

  if (ids.length) await ProductImage.deleteByIds(ids, conn);

  imagePaths.filter((value) => typeof value === 'string' && value.startsWith('/uploads/')).forEach((img) => {
    const filePath = path.join(__dirname, '..', img.replace(/^\/+/, ''));
    fs.unlink(filePath, () => {});
  });
}

// CPU-heavy thumbnail work is done BEFORE a database transaction is opened.
async function prepareUploadedImages(files = []) {
  const prepared = [];
  for (const file of files) {
    const thumbnailData = file.mimetype === 'image/gif' ? undefined : await createThumbnail(file.buffer);
    prepared.push({
      data: file.buffer,
      thumbnailData,
      thumbnailContentType: thumbnailData ? 'image/webp' : undefined,
      contentType: file.mimetype,
      filename: file.originalname,
    });
  }
  return prepared;
}

async function saveUploadedImages(prepared = [], conn) {
  const urls = [];
  for (const image of prepared) {
    const id = await ProductImage.insertImage(conn, image);
    urls.push(`/api/images/${id}`);
  }
  return urls;
}

function parseJson(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function buildColors(rawColors, uploadedColorUrls) {
  const colors = Array.isArray(rawColors) ? rawColors : [];
  return colors
    .map((color) => {
      const existingImages = Array.isArray(color.images) ? color.images.filter(Boolean) : [];
      const newIndexes = Array.isArray(color.newImageIndexes) ? color.newImageIndexes : [];
      const addedImages = newIndexes.map((index) => uploadedColorUrls[index]).filter(Boolean);
      return {
        name: String(color.name || '').trim(),
        hex: String(color.hex || '#1A1A70').trim(),
        images: [...existingImages, ...addedImages],
      };
    })
    .filter((color) => color.name);
}

function allColorImages(colors = []) {
  return colors.flatMap((color) => color.images || []);
}

// GET /api/products
async function getProducts(req, res, next) {
  try {
    const { category, subcategory, search, featured, page = 1, limit = 12 } = req.query;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 12, 1), 100);
    const { products, total } = await Product.findPublic({ category, subcategory, search, featured }, pageNum, limitNum);
    res.json({ success: true, products: await Pricing.attach(products), pagination: { total, page: pageNum, pages: Math.ceil(total / limitNum) || 1 } });
  } catch (err) { next(err); }
}

async function getProductById(req, res, next) {
  try {
    const product = await Product.findByIdOrSlug(req.params.id);
    if (!product) return res.status(404).json({ success: false, message: 'Product not found' });
    res.json({ success: true, product: (await Pricing.attach([product]))[0] });
  } catch (err) { next(err); }
}

async function getAdminProducts(req, res, next) {
  try {
    const { category, status, search, page = 1, limit = 20 } = req.query;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const { products, total } = await Product.findAdmin({ category, status, search }, pageNum, limitNum);
    res.json({ success: true, products: await Pricing.attach(products), pagination: { total, page: pageNum, pages: Math.ceil(total / limitNum) || 1 } });
  } catch (err) { next(err); }
}

async function createProduct(req, res, next) {
  try {
    const mainFiles = req.files?.mainImages || [];
    const colorFiles = req.files?.colorImages || [];
    const [mainPrepared, colorPrepared] = await Promise.all([prepareUploadedImages(mainFiles), prepareUploadedImages(colorFiles)]);

    // One transaction: if the product is invalid, no orphan image rows are left behind.
    const product = await withTransaction(async (conn) => {
      const images = await saveUploadedImages(mainPrepared, conn);
      const colorUrls = await saveUploadedImages(colorPrepared, conn);
      const colors = buildColors(parseJson(req.body.colors, []), colorUrls);
      const created = await Product.create({
        name: req.body.name,
        description: req.body.description || '',
        category: req.body.category || 'Other',
        subcategory: req.body.subcategory || '',
        spec: req.body.spec || '',
        stock: Number(req.body.stock) || 0,
        sku: req.body.sku || undefined,
        featured: req.body.featured === 'true' || req.body.featured === true,
        status: req.body.status || 'active',
        tags: parseJson(req.body.tags, []).filter(Boolean),
        images,
        colors,
      }, conn);
      if (req.body.price !== undefined) await Pricing.save(created._id, parsePricing(req.body), conn);
      return created;
    });
    res.status(201).json({ success: true, message: 'Product added successfully', product });
  } catch (err) { next(err); }
}

async function updateProduct(req, res, next) {
  try {
    const mainFiles = req.files?.mainImages || [];
    const colorFiles = req.files?.colorImages || [];
    const [mainPrepared, colorPrepared] = await Promise.all([prepareUploadedImages(mainFiles), prepareUploadedImages(colorFiles)]);

    // One transaction: old images are only deleted if the whole update succeeds.
    const result = await withTransaction(async (conn) => {
      // Lock the row so a payment cannot change stock while this edit is being saved.
      if (isObjectId(req.params.id)) await conn.execute('SELECT id FROM products WHERE id = ? FOR UPDATE', [req.params.id]);
      const product = await Product.findById(req.params.id, conn);
      if (!product) return null;

      const [newMainImages, newColorUrls] = [await saveUploadedImages(mainPrepared, conn), await saveUploadedImages(colorPrepared, conn)];

      const keepImages = parseJson(req.body.keepImages, product.images || []);
      const keptMain = Array.isArray(keepImages) ? keepImages.filter(Boolean) : (product.images || []);
      const removedMain = (product.images || []).filter((img) => !keptMain.includes(img));

      const incomingColors = parseJson(req.body.colors, null);
      let colors = product.colors || [];
      let removedColorImages = [];
      if (incomingColors !== null) {
        colors = buildColors(incomingColors, newColorUrls);
        const newColorImages = allColorImages(colors);
        removedColorImages = allColorImages(product.colors || []).filter((img) => !newColorImages.includes(img));
      }

      const updated = await Product.update(req.params.id, {
        name: req.body.name,
        description: req.body.description || '',
        category: req.body.category || product.category,
        subcategory: req.body.subcategory || '',
        spec: req.body.spec || '',
        stock: req.body.stock === undefined ? product.stock : Number(req.body.stock) || 0,
        sku: req.body.sku || undefined,
        featured: req.body.featured === 'true' || req.body.featured === true,
        status: req.body.status || 'active',
        tags: parseJson(req.body.tags, product.tags || []).filter(Boolean),
        images: [...keptMain, ...newMainImages],
        colors,
        price: product.price,
        salePrice: product.salePrice,
      }, conn);
      if (req.body.price !== undefined) await Pricing.save(product._id, parsePricing(req.body), conn);
      await deleteStoredImages([...removedMain, ...removedColorImages], conn);
      return updated;
    });
    if (!result) return res.status(404).json({ success: false, message: 'Product not found' });
    res.json({ success: true, message: 'Product updated successfully', product: result });
  } catch (err) { next(err); }
}

async function deleteProduct(req, res, next) {
  try {
    const found = await withTransaction(async (conn) => {
      const product = await Product.findById(req.params.id, conn);
      if (!product) return false;
      await deleteStoredImages([...(product.images || []), ...allColorImages(product.colors || [])], conn);
      await Product.remove(req.params.id, conn);
      return true;
    });
    if (!found) return res.status(404).json({ success: false, message: 'Product not found' });
    res.json({ success: true, message: 'Product deleted successfully' });
  } catch (err) { next(err); }
}

async function sendOriginal(res, id) {
  const meta = await ProductImage.getMeta(id);
  res.type(meta.contentType);
  return res.send(await ProductImage.readBlob(id, 'data'));
}

async function getProductImage(req, res, next) {
  try {
    if (!isObjectId(req.params.id)) return res.status(400).end();
    const id = req.params.id.toLowerCase();
    const variant = req.query.variant;
    res.set('Cache-Control', 'public, max-age=31536000, immutable');

    const meta = await ProductImage.getMeta(id);
    if (!meta) return res.status(404).end();

    if (variant === 'card') {
      if (meta.contentType === 'image/gif') return sendOriginal(res, id);
      let thumbnailData = meta.hasThumbnail ? await ProductImage.readBlob(id, 'thumbnail_data') : null;
      if (!thumbnailData) {
        thumbnailData = await createThumbnail(await ProductImage.readBlob(id, 'data'));
        await ProductImage.saveVariantIfMissing(id, 'thumbnail_data', thumbnailData, 'image/webp');
      }
      res.type('image/webp');
      return res.send(thumbnailData);
    }

    if (variant === 'section' || variant === 'hero') {
      if (meta.contentType === 'image/gif') return sendOriginal(res, id);
      const column = variant === 'hero' ? 'hero_data' : 'section_data';
      const has = variant === 'hero' ? meta.hasHero : meta.hasSection;
      let imageData = has ? await ProductImage.readBlob(id, column) : null;
      if (!imageData) {
        imageData = await createResponsiveImage(await ProductImage.readBlob(id, 'data'), variant);
        await ProductImage.saveVariantIfMissing(id, column, imageData, 'image/webp');
      }
      res.type('image/webp');
      return res.send(imageData);
    }

    return sendOriginal(res, id);
  } catch (err) { next(err); }
}

async function getCatalogThumbnail(req, res, next) {
  if (req.query.variant !== 'card') return next();

  try {
    const filename = req.params.filename;
    if (path.basename(filename) !== filename) return res.status(400).end();

    const sourcePath = path.join(__dirname, '..', 'catalog-images', filename);
    if (!fs.existsSync(sourcePath)) return next();

    const thumbnailPath = path.join(__dirname, '..', 'catalog-thumbnails', `${filename}.webp`);
    res.set('Cache-Control', 'public, max-age=2592000');
    res.type('image/webp');
    if (fs.existsSync(thumbnailPath)) return res.sendFile(thumbnailPath);

    const thumbnailData = await createThumbnail(fs.readFileSync(sourcePath));
    return res.send(thumbnailData);
  } catch (err) { return next(err); }
}

module.exports = { getProducts, getProductById, getAdminProducts, createProduct, updateProduct, deleteProduct, getProductImage, getCatalogThumbnail };
