// Catches routes that don't match anything
function notFound(req, res, next) {
  res.status(404);
  next(new Error(`Route not found: ${req.originalUrl}`));
}

// Which unique index (by name in database/schema.sql) corresponds to which API field.
const UNIQUE_FIELDS = {
  uq_admins_email: 'email', uq_users_email: 'email', uq_products_slug: 'slug', uq_products_sku: 'sku',
  uq_site_media_key: 'key', uq_site_settings_key: 'key',
};

function duplicateField(err) {
  const match = /for key '(?:[\w]+\.)?([\w]+)'/.exec(err.sqlMessage || err.message || '');
  return (match && UNIQUE_FIELDS[match[1]]) || 'Field';
}

// Centralized error handler — never leaks stack traces / SQL / internals to the client
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  let statusCode = res.statusCode && res.statusCode !== 200 ? res.statusCode : 500;
  let message = err.message || 'Something went wrong. Please try again.';
  if (err.status) statusCode = err.status;

  if (err.code === 'LIMIT_FILE_SIZE') { statusCode = 400; message = 'Image is too large. Maximum size is 5MB per image.'; }
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') { statusCode = 400; message = 'Too many images uploaded. Use up to 6 main photos and 24 colour photos.'; }

  // Invalid ID format (raised by utils/ids.assertObjectId)
  if (err.name === 'CastError') {
    statusCode = 400;
    message = 'Invalid ID format';
  }

  // Validation error (raised by the models; same messages as before)
  if (err.name === 'ValidationError') {
    statusCode = 400;
    message = Object.values(err.errors).map((e) => e.message).join(', ');
  }

  // MySQL errors
  if (err.code === 'ER_DUP_ENTRY') {
    statusCode = 400;
    message = `${duplicateField(err)} already exists`;
  } else if (err.code === 'ER_DATA_TOO_LONG' || err.code === 'ER_WARN_DATA_OUT_OF_RANGE') {
    statusCode = 400;
    message = 'One of the values is too long or out of range.';
  } else if (err.code === 'ER_NET_PACKET_TOO_LARGE') {
    statusCode = 413;
    message = 'The upload is too large for the database server.';
  } else if (['ECONNREFUSED', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR', 'ER_ACCESS_DENIED_ERROR'].includes(err.code)) {
    statusCode = 503;
    message = 'The database is temporarily unavailable. Please try again shortly.';
  } else if (err.sqlMessage || (typeof err.code === 'string' && err.code.startsWith('ER_'))) {
    statusCode = 500;
    message = 'Something went wrong. Please try again.'; // do not expose SQL details
  }

  console.error('Request failed:', {
    name: err.name || 'Error',
    code: typeof err.code === 'string' ? err.code : undefined,
  });

  res.status(statusCode).json({
    success: false,
    message,
  });
}

module.exports = { notFound, errorHandler };
