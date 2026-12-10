const crypto = require('crypto');
const fs = require('fs');
const { BSON } = require('mongodb');
const { BLOB_COLUMNS } = require('./transform');
const { binaryBufferView } = require('./safetyChecks');
const { MAGIC, HEADER_LENGTH, TAG_LENGTH } = require('./secureFile');

const BINARY_SOURCE_FIELDS = {
  data: 'data',
  thumbnail_data: 'thumbnailData',
  section_data: 'sectionData',
  hero_data: 'heroData',
};

function verificationError(collection, reason) {
  const error = new Error(`Encrypted backup verification failed for ${collection}: ${reason}`);
  error.code = 'MIGRATION_BACKUP_VERIFY_FAILED';
  return error;
}

function readExactly(fd, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const bytesRead = fs.readSync(fd, buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('Invalid encrypted file');
    offset += bytesRead;
  }
  return buffer;
}

function wipeImageBinaryFields(document) {
  if (!document || typeof document !== 'object') return;
  for (const field of Object.values(BINARY_SOURCE_FIELDS)) {
    const value = document[field];
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) value.fill(0);
    else if (value && value._bsontype === 'Binary' && Buffer.isBuffer(value.buffer)) value.buffer.fill(0);
  }
}

function verifyImageLine(line, collection, binaryMetrics) {
  let text = null;
  let document = null;
  try {
    text = line.toString('utf8');
    document = BSON.EJSON.parse(text, { relaxed: false });
    if (!document || typeof document !== 'object') throw verificationError(collection, 'invalid image document');

    for (const [column, field] of Object.entries(BINARY_SOURCE_FIELDS)) {
      const value = document[field];
      if (value === null || value === undefined) continue;
      const bytes = binaryBufferView(value);
      if (!bytes) throw verificationError(collection, `non-binary value in ${column}`);
      binaryMetrics.bytes[column] += bytes.length;
      binaryMetrics.hashes[column].update(bytes);
    }
  } catch (error) {
    if (error && error.code === 'MIGRATION_BACKUP_VERIFY_FAILED') throw error;
    throw verificationError(collection, 'invalid EJSON image record');
  } finally {
    wipeImageBinaryFields(document);
    document = null;
    text = null;
  }
}

async function verifyEncryptedBackupFile(filename, key, collection, expected) {
  let fd;
  let input;
  let decipher;
  const pendingParts = [];
  let pendingLength = 0;
  let documentCount = 0;
  let plaintextBytes = 0;
  const plaintextHash = crypto.createHash('sha256');
  const binaryMetrics = {
    bytes: Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0])),
    hashes: Object.fromEntries(BLOB_COLUMNS.map((column) => [column, crypto.createHash('sha256')])),
  };

  const clearPending = () => {
    for (const part of pendingParts) part.fill(0);
    pendingParts.length = 0;
    pendingLength = 0;
  };

  const processLine = (line) => {
    try {
      if (line.length === 0) throw verificationError(collection, 'empty EJSON line');
      if (collection === 'productimages') verifyImageLine(line, collection, binaryMetrics);
      documentCount += 1;
    } finally {
      line.fill(0);
    }
  };

  const consumeChunk = (chunk) => {
    try {
      let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf(0x0a, offset);
        if (newline < 0) break;
        const segment = chunk.subarray(offset, newline);
        const lineParts = pendingParts.slice();
        if (segment.length) lineParts.push(segment);
        const line = Buffer.concat(lineParts, pendingLength + segment.length);
        clearPending();
        processLine(line);
        offset = newline + 1;
      }
      if (offset < chunk.length) {
        const remainder = Buffer.from(chunk.subarray(offset));
        pendingParts.push(remainder);
        pendingLength += remainder.length;
      }
    } finally {
      chunk.fill(0);
    }
  };

  try {
    fd = fs.openSync(filename, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < HEADER_LENGTH + TAG_LENGTH || !Number.isSafeInteger(expected.bytes) ||
        size !== expected.bytes + HEADER_LENGTH + TAG_LENGTH) {
      throw verificationError(collection, 'encrypted file size mismatch');
    }
    const header = readExactly(fd, HEADER_LENGTH, 0);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw verificationError(collection, 'invalid encrypted file header');
    }
    const iv = header.subarray(MAGIC.length);
    const tag = readExactly(fd, TAG_LENGTH, size - TAG_LENGTH);
    decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);

    const ciphertextLength = size - HEADER_LENGTH - TAG_LENGTH;
    if (ciphertextLength === 0) {
      decipher.final();
    } else {
      input = fs.createReadStream(filename, { start: HEADER_LENGTH, end: size - TAG_LENGTH - 1 });
      for await (const encryptedChunk of input) {
        const chunk = decipher.update(encryptedChunk);
        if (chunk.length) {
          plaintextHash.update(chunk);
          plaintextBytes += chunk.length;
          consumeChunk(chunk);
        }
      }
      const final = decipher.final();
      if (final.length) {
        plaintextHash.update(final);
        plaintextBytes += final.length;
        consumeChunk(final);
      }
    }

    if (pendingLength !== 0) throw verificationError(collection, 'final EJSON line is incomplete');
    if (documentCount !== expected.count) throw verificationError(collection, 'document count mismatch');
    if (plaintextBytes !== expected.bytes) throw verificationError(collection, 'decrypted byte length mismatch');
    if (plaintextHash.digest('hex') !== expected.sha256) throw verificationError(collection, 'EJSON SHA-256 mismatch');

    let binarySha256Verified = false;
    if (collection === 'productimages') {
      if (!expected.binaryBytesByColumn || !expected.binarySha256ByColumn) {
        throw verificationError(collection, 'source binary metrics are unavailable');
      }
      const actualHashes = Object.fromEntries(
        Object.entries(binaryMetrics.hashes).map(([column, hash]) => [column, hash.digest('hex')])
      );
      for (const column of BLOB_COLUMNS) {
        if (binaryMetrics.bytes[column] !== expected.binaryBytesByColumn[column]) {
          throw verificationError(collection, `${column} byte length mismatch`);
        }
        if (actualHashes[column] !== expected.binarySha256ByColumn[column]) {
          throw verificationError(collection, `${column} binary SHA-256 mismatch`);
        }
      }
      binarySha256Verified = true;
    }

    return {
      documents: documentCount,
      ejsonBytes: plaintextBytes,
      ejsonSha256: 'match',
      ...(binarySha256Verified ? {
        binaryBytesByColumn: binaryMetrics.bytes,
        binarySha256: 'match',
      } : {}),
    };
  } catch (error) {
    if (error && error.code === 'MIGRATION_BACKUP_VERIFY_FAILED') throw error;
    throw verificationError(collection, 'decryption or authentication failed');
  } finally {
    clearPending();
    if (input) input.destroy();
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { verifyEncryptedBackupFile };
