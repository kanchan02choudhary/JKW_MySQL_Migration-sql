// All money maths is done in integer paise. The browser never supplies a price or an amount.
const { ValidationError } = require('../utils/errors');

const UNITS = ['meter', 'piece'];
const paise = (v) => Math.round(Number(v) * 100);
const rupees = (p) => p / 100;
const twoDecimals = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

// Returns a clean pricing record. The Buy Now switch is independent of the price, so it is kept even when
// the price is blank (price: null). Returns null only when there is nothing at all to store.
function parsePricing(input) {
  const blank = (v) => v === undefined || v === null || String(v).trim() === '';
  const price = blank(input.price) ? null : Number(input.price);
  const buyEnabled = input.buyEnabled === true || input.buyEnabled === 'true';
  const salePrice = blank(input.salePrice) ? null : Number(input.salePrice);
  const unit = input.priceUnit || 'meter';
  const moq = blank(input.moq) ? 1 : Number(input.moq);
  const errors = [];
  const money = (n) => Number.isFinite(n) && n > 0 && n <= 10000000 && twoDecimals(n);
  if (price !== null && !money(price)) errors.push('Product price must be greater than 0 (up to 2 decimals).');
  if (salePrice !== null && price === null) errors.push('Enter the product price before adding a sale price.');
  else if (salePrice !== null && (!money(salePrice) || salePrice >= price)) errors.push('Sale price must be greater than 0 and lower than the product price.');
  if (!UNITS.includes(unit)) errors.push('Price unit must be Per Meter or Per Piece.');
  if (!(moq > 0 && moq <= 100000 && twoDecimals(moq))) errors.push('Minimum order quantity must be greater than 0.');
  if (unit === 'piece' && !Number.isInteger(moq)) errors.push('Minimum order quantity for pieces must be a whole number.');
  if (errors.length) throw new ValidationError(errors);
  if (price === null && !buyEnabled && unit === 'meter' && moq === 1) return null;
  return { price, salePrice, unit, moq, buyEnabled };
}

function deliveryPaise(subtotalPaise, env = process.env) {
  const charge = paise(env.DELIVERY_CHARGE || 0);
  const freeAbove = paise(env.FREE_DELIVERY_ABOVE || 0);
  return freeAbove > 0 && subtotalPaise >= freeAbove ? 0 : charge;
}

// Validates availability, MOQ and stock, then prices the line.
function quote(product, pricing, quantity) {
  const fail = (m) => { throw new ValidationError(m); };
  if (!product || product.status !== 'active') fail('This product is not available.');
  if (!pricing || !pricing.buyEnabled) fail('This product is not available for online purchase.');
  if (!(Number(pricing.salePrice ?? pricing.price) > 0)) fail('Price not available yet. Please contact us on WhatsApp.');
  const qty = Number(quantity);
  const unitName = pricing.unit === 'piece' ? 'piece(s)' : 'meter(s)';
  if (!(qty > 0) || !twoDecimals(qty)) fail('Enter a valid quantity.');
  if (pricing.unit === 'piece' && !Number.isInteger(qty)) fail('Pieces must be ordered in whole numbers.');
  if (qty < pricing.moq) fail(`Minimum order is ${pricing.moq} ${unitName}.`);
  if (qty > Number(product.stock)) fail(`Only ${product.stock} ${unitName} in stock.`);
  const unitPaise = paise(pricing.salePrice ?? pricing.price);
  const subtotal = Math.round((unitPaise * Math.round(qty * 100)) / 100);
  const delivery = deliveryPaise(subtotal);
  const total = subtotal + delivery;
  if (total < 100) fail('The order total must be at least Rs. 1.');
  return { quantity: qty, unit: pricing.unit, unitPrice: rupees(unitPaise), subtotal: rupees(subtotal), delivery: rupees(delivery), total: rupees(total) };
}

module.exports = { UNITS, paise, rupees, parsePricing, quote, deliveryPaise };
