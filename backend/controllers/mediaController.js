const SiteMedia = require('../models/SiteMedia');
const ProductImage = require('../models/ProductImage');
const { withTransaction } = require('../config/db');

async function getMedia(req, res, next) {
  try {
    const docs = await SiteMedia.list();
    const media = {};
    docs.forEach((doc) => {
      media[doc.key] = { key: doc.key, label: doc.label, group: doc.group, url: doc.url, alt: doc.alt || '' };
    });
    res.json({ success: true, media });
  } catch (err) { next(err); }
}

async function getAdminMedia(req, res, next) {
  try {
    res.json({ success: true, media: await SiteMedia.list() });
  } catch (err) { next(err); }
}

async function upsertMedia(req, res, next) {
  try {
    const { key } = req.params;
    const { label = key, group = 'Website', alt = '' } = req.body;
    if (!req.file) return res.status(400).json({ success: false, message: 'Please select an image' });

    const saved = await withTransaction(async (conn) => {
      const old = await SiteMedia.findByKey(key, conn);
      const imageId = await ProductImage.insertImage(conn, {
        data: req.file.buffer,
        contentType: req.file.mimetype,
        filename: req.file.originalname,
      });
      const media = await SiteMedia.upsert({ key, label, group, alt, url: `/api/images/${imageId}`, imageId }, conn);
      if (old?.imageId) await ProductImage.deleteByIds([old.imageId], conn);
      return media;
    });
    res.json({ success: true, message: 'Website image updated', media: saved });
  } catch (err) { next(err); }
}

async function deleteMedia(req, res, next) {
  try {
    const found = await withTransaction(async (conn) => {
      const old = await SiteMedia.findByKey(req.params.key, conn);
      if (!old) return false;
      await SiteMedia.removeByKey(req.params.key, conn);
      if (old.imageId) await ProductImage.deleteByIds([old.imageId], conn);
      return true;
    });
    if (!found) return res.status(404).json({ success: false, message: 'Website image not found' });
    res.json({ success: true, message: 'Website image reset to default' });
  } catch (err) { next(err); }
}

module.exports = { getMedia, getAdminMedia, upsertMedia, deleteMedia };
