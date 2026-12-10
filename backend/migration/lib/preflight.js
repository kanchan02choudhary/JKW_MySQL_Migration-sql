const crypto = require('crypto');
const { BSON } = require('mongodb');
const { transform, idOf, BLOB_COLUMNS } = require('./transform');
const { binaryBufferView, imageMetrics, createImageAccumulator, addImageMetrics } = require('./safetyChecks');
const { withMongoReadRetry, streamFindWithRetry } = require('./mongoReadRetry');

function binaryLength(value) {
  return binaryBufferView(value)?.length || 0;
}

const BINARY_SOURCE_FIELDS = {
  data: 'data',
  thumbnail_data: 'thumbnailData',
  section_data: 'sectionData',
  hero_data: 'heroData',
};

async function scanSource(db, collections, context, { inlineLimit, chunkLimit }, retryOptions = {}) {
  const summary = { backupEjsonBytes: 0, collections: {} };

  for (const name of collections) {
    const coll = db.collection(name);
    const sourceCount = await withMongoReadRetry(() => coll.countDocuments({}), retryOptions);
    const stats = {
      source: sourceCount,
      scanned: 0,
      transformable: 0,
      failures: [],
      warnings: [],
      backupEjsonBytes: 0,
      ...(name === 'productimages' ? createImageAccumulator() : {}),
    };
    const backupHash = crypto.createHash('sha256');
    const binaryHashes = name === 'productimages'
      ? Object.fromEntries(BLOB_COLUMNS.map((column) => [column, crypto.createHash('sha256')]))
      : null;

    for await (const doc of streamFindWithRetry(coll, {}, {
      batchSize: name === 'productimages' ? 1 : 100,
      ...retryOptions,
    })) {
      stats.scanned += 1;
      const lineBuffer = Buffer.from(`${BSON.EJSON.stringify(doc, { relaxed: false })}\n`, 'utf8');
      try {
        const lineBytes = lineBuffer.length;
        backupHash.update(lineBuffer);
        stats.backupEjsonBytes += lineBytes;
        summary.backupEjsonBytes += lineBytes;

        if (name === 'productimages') {
          for (const [column, field] of Object.entries(BINARY_SOURCE_FIELDS)) {
            const bytes = binaryBufferView(doc[field]);
            if (bytes) binaryHashes[column].update(bytes);
          }
          addImageMetrics(stats, imageMetrics({
            data: { length: binaryLength(doc.data) },
            thumbnail_data: { length: binaryLength(doc.thumbnailData) },
            section_data: { length: binaryLength(doc.sectionData) },
            hero_data: { length: binaryLength(doc.heroData) },
          }, inlineLimit, chunkLimit));
        }
      } finally {
        lineBuffer.fill(0);
      }

      try {
        const result = transform[name](doc, context);
        stats.transformable += 1;
        if (result.warnings.length) stats.warnings.push({ id: result.row.id, warnings: result.warnings });
      } catch (error) {
        let id = String(doc._id);
        try { id = idOf(doc); } catch (_) { /* retain the source ID representation for the report */ }
        stats.failures.push({ id, error: `transform: ${error.message}` });
      }
    }

    if (stats.scanned !== sourceCount) {
      throw new Error(`MongoDB collection changed during preflight: ${name} (counted ${sourceCount}, scanned ${stats.scanned})`);
    }
    stats.backupSha256 = backupHash.digest('hex');
    if (binaryHashes) {
      stats.binarySha256ByColumn = Object.fromEntries(
        Object.entries(binaryHashes).map(([column, hash]) => [column, hash.digest('hex')])
      );
    }
    summary.collections[name] = stats;
  }

  return summary;
}

module.exports = { scanSource };
