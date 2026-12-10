const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { BLOB_COLUMNS } = require('./transform');

function missingCollections(required, existing) {
  const available = new Set(existing);
  return required.filter((name) => !available.has(name));
}

function binaryBufferView(value) {
  if (!value) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value._bsontype === 'Binary' && value.buffer) {
    const position = Number.isSafeInteger(value.position) ? value.position : value.buffer.length;
    return value.buffer.subarray(0, Math.min(position, value.buffer.length));
  }
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

function compareIds(sourceIds, targetIds) {
  const source = new Set([...sourceIds].map(String));
  const target = new Set([...targetIds].map(String));
  return {
    missing: [...source].filter((id) => !target.has(id)).sort(),
    unexpected: [...target].filter((id) => !source.has(id)).sort(),
  };
}

function compareBlob(expected, actual) {
  if (expected === null || expected === undefined) {
    return actual === null || actual === undefined ? { status: 'match' } : { status: 'unexpected_data' };
  }
  if (!actual) return { status: 'missing_data', expectedLength: expected.length };
  const expectedHash = crypto.createHash('sha256').update(expected).digest('hex');
  const hashMismatch = actual.sha256 !== expectedHash;
  if (actual.length !== expected.length) {
    return { status: 'length_mismatch', expectedLength: expected.length, actualLength: actual.length, hashMismatch };
  }
  if (hashMismatch) return { status: 'hash_mismatch' };
  return { status: 'match' };
}

function imageMetrics(row, inlineLimit, chunkLimit) {
  const binaryBytesByColumn = {};
  const estimatedChunkRowsByColumn = {};
  let totalBinaryBytes = 0;
  let imageBytes = 0;
  let estimatedChunkRows = 0;
  if (!Number.isSafeInteger(chunkLimit) || chunkLimit < 1) throw new Error('Image chunk limit must be a positive safe integer');

  for (const column of BLOB_COLUMNS) {
    const blob = row[column];
    const bytes = blob ? blob.length : 0;
    binaryBytesByColumn[column] = bytes;
    totalBinaryBytes += bytes;
    imageBytes += bytes;
    const chunks = bytes > inlineLimit ? Math.ceil(bytes / chunkLimit) : 0;
    estimatedChunkRowsByColumn[column] = chunks;
    estimatedChunkRows += chunks;
  }

  return { binaryBytesByColumn, imageBytes, totalBinaryBytes, estimatedChunkRowsByColumn, estimatedChunkRows };
}

function createImageAccumulator() {
  const binaryBytesByColumn = Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0]));
  const maxBytesByColumn = Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0]));
  const estimatedChunkRowsByColumn = Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0]));
  return { imageCount: 0, totalBinaryBytes: 0, maxIndividualImageBytes: 0, binaryBytesByColumn, maxBytesByColumn, estimatedChunkRowsByColumn, estimatedChunkRows: 0 };
}

function addImageMetrics(accumulator, metrics) {
  accumulator.imageCount += 1;
  accumulator.totalBinaryBytes += metrics.totalBinaryBytes;
  accumulator.maxIndividualImageBytes = Math.max(accumulator.maxIndividualImageBytes, metrics.imageBytes);
  accumulator.estimatedChunkRows += metrics.estimatedChunkRows;
  for (const column of BLOB_COLUMNS) {
    accumulator.binaryBytesByColumn[column] += metrics.binaryBytesByColumn[column];
    accumulator.maxBytesByColumn[column] = Math.max(accumulator.maxBytesByColumn[column], metrics.binaryBytesByColumn[column]);
    accumulator.estimatedChunkRowsByColumn[column] += metrics.estimatedChunkRowsByColumn[column];
  }
}

function backupDiskRequirement(ejsonBytes, fileCount, margin = 0.1) {
  const encryptedOverhead = fileCount * 36;
  const estimatedBytes = ejsonBytes + encryptedOverhead;
  return {
    estimatedBytes,
    requiredBytes: Math.ceil(estimatedBytes * (1 + margin)),
    marginPercent: Math.round(margin * 100),
  };
}

function availableDiskBytes(targetPath) {
  let existing = path.resolve(targetPath);
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error('No existing parent directory for backup path');
    existing = parent;
  }
  const stats = fs.statfsSync(existing, { bigint: true });
  return Number(stats.bavail * stats.bsize);
}

module.exports = {
  missingCollections, binaryBufferView, compareIds, compareBlob, imageMetrics, createImageAccumulator, addImageMetrics,
  backupDiskRequirement, availableDiskBytes,
};
