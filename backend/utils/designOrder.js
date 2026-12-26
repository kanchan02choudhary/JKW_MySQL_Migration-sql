/**
 * JKW Textiles: product design order.
 *
 * Uses the product NAME only, so it keeps working when subcategories are
 * merged into "Checks" / "Stripes".
 *
 * HOW IT IS USED
 * The rules below are turned into SQL and evaluated by the database BEFORE
 * LIMIT/OFFSET. New and renamed products are classified automatically, with no
 * extra columns and no backfill. Edit the rules here only.
 */

// First match wins, so keep this order. Fabric type is checked before pattern
// words because many Dobby names also contain "Stripe" or "Check".
const DESIGN_RULES = [
  [7, /^Dobby\b/i],
  [8, /^Jacquard\b/i],
  [9, /^Schiffli\b/i],
  [10, /^(Dyed|Plain|Cotton Flex Dyed)\b/i],
  [1, /stripe/i],                                // Stripes, including pinstripe
  [2, /tom tom|gingham check|buffalo plaid/i],   // Tom Tom checks
  [5, /madras/i],                                // Madras checks
  [3, /mini checks?|micro check/i],              // Mini checks
  [4, /window ?pane/i],                          // Window pane checks
  [6, /plaid/i],                                 // Other plaids
];

// Longer names first, so "Fine Vertical Multi-Stripe" is not read as "Multi-Stripe".
const STRIPE_RULES = [
  [5, /fine vertical multi-stripe/i],
  [13, /fine horizontal multi-stripe/i],
  [4, /vertical multi-stripe/i],
  [12, /horizontal multi-stripe/i],
  [14, /fine multi-stripe/i],
  [15, /fine wavy stripe/i],
  [3, /fine vertical stripe/i],
  [8, /fine horizontal stripe/i],
  [9, /micro horizontal stripe/i],
  [10, /subtle horizontal stripe/i],
  [11, /horizontal pinstripe/i],
  [2, /vertical broad stripe/i],
  [7, /horizontal broad stripe/i],
  [1, /vertical stripe/i],
  [6, /horizontal stripe/i],
  [16, /multi colou?r stripes/i],
];

const LAST = 99; // anything that matches no rule goes to the end

function firstMatch(rules, name) {
  const rule = rules.find(([, pattern]) => pattern.test(name));
  return rule ? rule[0] : LAST;
}

function getDesignOrder(productName) {
  const name = String(productName || "").trim();
  const designOrder = firstMatch(DESIGN_RULES, name);
  const stripeOrder = designOrder === 1 ? firstMatch(STRIPE_RULES, name) : 0;
  return { designOrder, stripeOrder };
}

// The same rules as SQL. \b is rewritten so that older MySQL versions accept it too.
const sqlPattern = (pattern) => `'${pattern.source.replace(/\\b/g, '([^[:alnum:]_]|$)')}'`;

const sqlFirstMatch = (rules) => `CASE ${rules
  .map(([rank, pattern]) => `WHEN TRIM(name) REGEXP ${sqlPattern(pattern)} THEN ${rank}`)
  .join(' ')} ELSE ${LAST} END`;

const DESIGN_RANK = sqlFirstMatch(DESIGN_RULES);
const STRIPE_RANK = `CASE WHEN (${DESIGN_RANK}) = 1 THEN ${sqlFirstMatch(STRIPE_RULES)} ELSE 0 END`;

const NEWEST_FIRST = 'created_at DESC, id DESC';
const DESIGN_ORDER = `${DESIGN_RANK}, ${STRIPE_RANK}, ${NEWEST_FIRST}`;

module.exports = { getDesignOrder, DESIGN_ORDER, NEWEST_FIRST };
