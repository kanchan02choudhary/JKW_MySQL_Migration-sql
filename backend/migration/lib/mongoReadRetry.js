const TRANSIENT_ERROR_NAMES = new Set([
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoServerSelectionError',
  'MongoPoolClearedError',
  'PoolClearedOnNetworkError',
]);
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
]);
const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 250;

function isTransientMongoNetworkError(error) {
  const visited = new Set();
  let current = error;
  while (current && !visited.has(current)) {
    visited.add(current);
    if (TRANSIENT_ERROR_NAMES.has(current.name) ||
        TRANSIENT_ERROR_NAMES.has(current.constructor && current.constructor.name) ||
        TRANSIENT_NETWORK_CODES.has(current.code)) {
      return true;
    }
    if (typeof current.hasErrorLabel === 'function' &&
        (current.hasErrorLabel('RetryableReadError') || current.hasErrorLabel('TransientTransactionError'))) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withMongoReadRetry(operation, options = {}) {
  const maxRetries = options.maxRetries === undefined ? MAX_RETRIES : options.maxRetries;
  const initialDelayMs = options.initialDelayMs === undefined ? INITIAL_RETRY_DELAY_MS : options.initialDelayMs;
  const wait = options.delay || delay;
  let retries = 0;
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientMongoNetworkError(error) || retries >= maxRetries) throw error;
      retries += 1;
      await wait(initialDelayMs * (2 ** (retries - 1)));
    }
  }
}

async function* streamFindWithRetry(collection, filter = {}, options = {}) {
  const maxRetries = options.maxRetries === undefined ? MAX_RETRIES : options.maxRetries;
  const initialDelayMs = options.initialDelayMs === undefined ? INITIAL_RETRY_DELAY_MS : options.initialDelayMs;
  const wait = options.delay || delay;
  const sort = options.sort || { _id: 1 };
  const batchSize = options.batchSize || 100;
  let lastId;
  let retries = 0;

  while (true) {
    let cursor;
    try {
      const query = lastId === undefined ? filter : { ...filter, _id: { $gt: lastId } };
      cursor = collection.find(query, options.findOptions);
      if (sort) cursor.sort(sort);
      if (batchSize) cursor.batchSize(batchSize);
      for await (const document of cursor) {
        if (document._id === undefined) throw new Error('MongoDB cursor document is missing _id.');
        lastId = document._id;
        yield document;
      }
      return;
    } catch (error) {
      if (cursor && typeof cursor.close === 'function') {
        try { await cursor.close(); } catch (_) { /* preserve the cursor error */ }
      }
      if (!isTransientMongoNetworkError(error) || retries >= maxRetries) throw error;
      retries += 1;
      await wait(initialDelayMs * (2 ** (retries - 1)));
    }
  }
}

module.exports = {
  MAX_RETRIES,
  isTransientMongoNetworkError,
  withMongoReadRetry,
  streamFindWithRetry,
};
