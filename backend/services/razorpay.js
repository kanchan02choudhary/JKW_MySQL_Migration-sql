const crypto = require('crypto');

let client = null;

function getClient() {
  if (client) return client;
  const { RAZORPAY_KEY_ID: key_id, RAZORPAY_KEY_SECRET: key_secret } = process.env;
  if (!key_id || !key_secret) {
    const err = new Error('Online payment is not configured yet. Please contact us on WhatsApp.');
    err.status = 503;
    throw err;
  }
  const Razorpay = require('razorpay');
  client = new Razorpay({ key_id, key_secret });
  return client;
}

// Used by automated tests only.
const setClient = (fake) => { client = fake; };

function hmacMatches(payload, signature, secret) {
  if (!secret || typeof signature !== 'string') return false;
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(payload).digest('hex'));
  const given = Buffer.from(signature);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

const verifyCheckoutSignature = (orderId, paymentId, signature) =>
  hmacMatches(`${orderId}|${paymentId}`, signature, process.env.RAZORPAY_KEY_SECRET);
const verifyWebhookSignature = (rawBody, signature) =>
  hmacMatches(rawBody, signature, process.env.RAZORPAY_WEBHOOK_SECRET);

module.exports = { getClient, setClient, verifyCheckoutSignature, verifyWebhookSignature };
