// Design display order for product listings (from JKW_Textiles_Design_Order.xlsx).
// Computed by the database at query time, BEFORE LIMIT/OFFSET: new and edited products are classified
// automatically, and no column, migration or backfill is needed.
// Fabric type is checked first: many Dobby names also contain the word "Stripe".

const YARN = "(category = 'Yarn Dyed' OR (category = 'Dyed' AND REPLACE(subcategory, ' ', '') = 'yarndyed'))";
const DOBBY_GROUP = "category IN ('Dobby / Schiffli/Jacquard', 'Dobby / Schiffli')";
const SUB = 'TRIM(subcategory)';

// 1-10 as in the "Design Order" sheet. 11 = matches no rule (shown at the end, never hidden).
const DESIGN_RANK = `CASE
  WHEN ${YARN} THEN CASE
    WHEN subcategory LIKE '%stripe%' THEN 1
    WHEN ${SUB} IN ('Gingham Check', 'Buffalo Plaid') OR name LIKE '%Tom Tom%' THEN 2
    WHEN ${SUB} = 'Micro Check' OR name LIKE '%Mini Checks%' THEN 3
    WHEN ${SUB} IN ('Windowpane Check', 'Micro Windowpane Check') THEN 4
    WHEN name LIKE '%Madras%' THEN 5
    WHEN ${SUB} IN ('Plaid Check', 'Micro Plaid') THEN 6
    ELSE 11 END
  WHEN ${DOBBY_GROUP} THEN CASE ${SUB}
    WHEN 'Dobby' THEN 7
    WHEN 'Jacquard' THEN 8
    WHEN 'Schiffli' THEN 9
    ELSE 11 END
  WHEN category = 'Dyed' THEN 10
  ELSE 11 END`;

// "Stripe Order" sheet. A new stripe type that is not listed goes after the listed ones.
const STRIPE_TYPES = [
  'Vertical Stripe', 'Vertical Broad Stripe', 'Fine Vertical Stripe', 'Vertical Multi-Stripe',
  'Fine Vertical Multi-Stripe', 'Horizontal Stripe', 'Horizontal Broad Stripe', 'Fine Horizontal Stripe',
  'Micro Horizontal Stripe', 'Subtle Horizontal Stripe', 'Horizontal Pinstripe', 'Horizontal Multi-Stripe',
  'Fine Horizontal Multi-Stripe', 'Fine Multi-Stripe', 'Fine Wavy Stripe', 'Stripes',
];
const STRIPE_RANK = `CASE WHEN ${YARN} AND subcategory LIKE '%stripe%'
  THEN COALESCE(NULLIF(FIELD(${SUB}, ${STRIPE_TYPES.map((s) => `'${s}'`).join(', ')}), 0), ${STRIPE_TYPES.length + 1})
  ELSE 0 END`;

const NEWEST_FIRST = 'created_at DESC, id DESC';
const DESIGN_ORDER = `${DESIGN_RANK}, ${STRIPE_RANK}, ${NEWEST_FIRST}`;

module.exports = { DESIGN_ORDER, NEWEST_FIRST };
