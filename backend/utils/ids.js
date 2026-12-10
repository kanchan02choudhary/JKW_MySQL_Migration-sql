const crypto = require('crypto');

// Existing JKW data uses MongoDB ObjectId strings (24 hex chars) as IDs. They are embedded in image URLs
// (/api/images/<id>), JWT tokens and product/colour documents, so the MySQL version keeps the SAME ID format:
// migrated rows keep their exact original ID, and new rows get an ObjectId-compatible ID generated here.
const HEX24 = /^[0-9a-fA-F]{24}$/;

const processRandom = crypto.randomBytes(5);
let counter = crypto.randomBytes(3).readUIntBE(0, 3);

function newId() {
  const ts = Buffer.alloc(4);
  ts.writeUInt32BE(Math.floor(Date.now() / 1000));
  counter = (counter + 1) & 0xffffff;
  const c = Buffer.alloc(3);
  c.writeUIntBE(counter, 0, 3);
  return Buffer.concat([ts, processRandom, c]).toString('hex');
}

function isObjectId(value) {
  return typeof value === 'string' && HEX24.test(value);
}

// Mirrors the old Mongoose CastError behaviour so the error middleware still answers 400 "Invalid ID format".
function assertObjectId(value) {
  if (!isObjectId(value)) {
    const err = new Error('Invalid ID format');
    err.name = 'CastError';
    throw err;
  }
  return value.toLowerCase();
}

module.exports = { newId, isObjectId, assertObjectId, HEX24 };
