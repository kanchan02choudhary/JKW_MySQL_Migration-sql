const crypto = require('crypto');
const { Buffer, constants: bufferConstants } = require('buffer');

async function* chunksFor(conn, imageId, column, batchSize = 8) {
  let lastSeq = -1;
  let expectedSeq = 0;
  while (true) {
    const [rows] = await conn.execute(
      'SELECT seq, chunk FROM product_image_chunks WHERE image_id = ? AND col = ? AND seq > ? ORDER BY seq LIMIT ?',
      [imageId, column, lastSeq, batchSize]
    );
    if (!rows.length) return;
    for (const row of rows) {
      const seq = Number(row.seq);
      if (seq !== expectedSeq) throw new Error(`Image chunk sequence is incomplete for ${column}`);
      lastSeq = seq;
      expectedSeq += 1;
      yield row.chunk;
    }
  }
}

async function totalChunkBytes(conn, imageId, column) {
  const [[row]] = await conn.execute(
    'SELECT COALESCE(SUM(OCTET_LENGTH(chunk)), 0) AS total FROM product_image_chunks WHERE image_id = ? AND col = ?',
    [imageId, column]
  );
  const total = Number(row.total);
  if (!Number.isSafeInteger(total) || total < 0 || total > bufferConstants.MAX_LENGTH) {
    throw new Error(`Stored image size is not safely representable for ${column}`);
  }
  return total;
}

async function readChunkedBlob(conn, imageId, column) {
  const total = await totalChunkBytes(conn, imageId, column);
  const result = Buffer.allocUnsafe(total);
  let offset = 0;
  for await (const chunk of chunksFor(conn, imageId, column)) {
    if (offset + chunk.length > total) throw new Error(`Stored image chunks exceed expected size for ${column}`);
    chunk.copy(result, offset);
    offset += chunk.length;
  }
  if (offset !== total) throw new Error(`Stored image chunks are incomplete for ${column}`);
  return result;
}

async function fingerprintChunkedBlob(conn, imageId, column) {
  const hash = crypto.createHash('sha256');
  let length = 0;
  for await (const chunk of chunksFor(conn, imageId, column)) {
    hash.update(chunk);
    length += chunk.length;
  }
  return { length, sha256: hash.digest('hex') };
}

module.exports = { chunksFor, totalChunkBytes, readChunkedBlob, fingerprintChunkedBlob };
