const test = require('node:test');
const assert = require('node:assert/strict');
const { PRODUCT_CATEGORIES, getProductCategoryFilter } = require('../constants/productCategories');
const Product = require('../models/Product');

const currentCategory = 'Dobby / Schiffli/Jacquard';
const legacyCategory = 'Dobby / Schiffli';

test('allows creating and updating products with either Dobby / Schiffli category value', () => {
  assert.ok(PRODUCT_CATEGORIES.includes(currentCategory));
  assert.ok(PRODUCT_CATEGORIES.includes(legacyCategory));

  // Product.validate() is pure (no database access), the MySQL equivalent of Mongoose's document.validate().
  assert.doesNotThrow(() => Product.validate(Product.normalize({ name: 'Category compatibility test', category: currentCategory })));
  assert.doesNotThrow(() => Product.validate(Product.normalize({ name: 'Category compatibility test', category: legacyCategory })));
});

test('rejects unknown categories, empty names and negative stock with the old messages', () => {
  assert.throws(() => Product.validate(Product.normalize({ name: 'x', category: 'Nope' })), /not a valid enum value for path `category`/);
  assert.throws(() => Product.validate(Product.normalize({ name: '  ', category: 'Cotton' })), /Path `name` is required/);
  assert.throws(() => Product.validate(Product.normalize({ name: 'x', category: 'Cotton', stock: -1 })), /less than minimum allowed value/);
});

test('public and admin category filters match both current and legacy products', () => {
  const expected = { $in: [currentCategory, legacyCategory] };
  assert.deepEqual(getProductCategoryFilter(currentCategory), expected);
  assert.deepEqual(getProductCategoryFilter(legacyCategory), expected);
});

test('unrelated product categories retain exact-match filtering', () => {
  assert.equal(getProductCategoryFilter('Cotton'), 'Cotton');
});
