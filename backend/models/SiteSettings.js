const { getPool, toSqlDate, fromSqlDate, parseJson, toJson, legacyFields } = require('../config/db');
const { newId } = require('../utils/ids');

const exec = (conn) => conn || getPool();

// Defaults of the old Mongoose schema; applied when the settings document is first created.
const DEFAULTS = {
  company: {
    name: 'JKW Textiles',
    tagline: 'Simplifying sourcing for fashion’s finest.',
    email: 'jkwtextile@gmail.com',
    phones: ['+91 94140 70975', '+91 98282 70975'],
    whatsapp: '+919414070975',
    hours: 'Monday to Saturday, 10 am – 07 pm IST',
    address: {
      line1: 'JKW Textiles Pvt Ltd, Plot No. X-66A, Shyam Market, First Floor',
      line2: 'Near Mansarovar Flyover, Mahaveer Nagar, New Sanganer Road',
      city: 'Sanganer, Jaipur', state: 'Rajasthan', pin: '302029', country: 'India',
    },
    socials: { instagram: 'https://www.instagram.com/jkw.textile/', facebook: 'https://www.facebook.com/people/JKW-Textile/61592154050319/' },
  },
  hero: {
    eyebrow: 'Textile Sourcing & Manufacturing',
    title: 'Simplifying sourcing for fashion’s finest.',
    description: 'From fabric sourcing to production, one reliable partner for your next collection.',
  },
  resources: { enabled: true, label: 'Resources', description: 'Guides, sourcing notes and textile resources for brands.' },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function mergeDefaults(defaults, value) {
  if (!isObj(defaults)) return value === undefined ? defaults : value;
  const out = {};
  for (const k of Object.keys(defaults)) out[k] = mergeDefaults(defaults[k], isObj(value) ? value[k] : undefined);
  return out;
}

// The old schema was "strict": unknown nested keys were silently dropped when settings were saved.
function pickKnown(template, value) {
  if (!isObj(value)) return value;
  const out = {};
  for (const k of Object.keys(template)) {
    if (value[k] === undefined) continue;
    out[k] = isObj(template[k]) ? pickKnown(template[k], value[k]) : (Array.isArray(template[k]) ? [].concat(value[k]).map(String) : value[k]);
  }
  return out;
}
const sanitizeSection = (name, value) => (isObj(value) ? pickKnown(DEFAULTS[name], value) : value);

function hydrate(row) {
  if (!row) return null;
  const doc = { ...legacyFields(row.legacy_extra), _id: row.id, key: row.settings_key };
  for (const section of ['company', 'hero', 'resources']) {
    const v = parseJson(row[section], null);
    if (v !== null) doc[section] = v;
  }
  doc.homeMediaVersion = row.home_media_version ?? 0;
  doc.megaMenuMediaVersion = row.mega_menu_media_version ?? 0;
  doc.createdAt = fromSqlDate(row.created_at);
  doc.updatedAt = fromSqlDate(row.updated_at);
  return doc;
}

async function findGlobal(conn) {
  const [rows] = await exec(conn).execute("SELECT * FROM site_settings WHERE settings_key = 'global' LIMIT 1");
  return hydrate(rows[0]);
}

// Creates the global settings row; any missing field gets the schema default (like Mongoose did).
async function createGlobal(partial = {}, conn) {
  const merged = mergeDefaults(DEFAULTS, {
    company: sanitizeSection('company', partial.company), hero: sanitizeSection('hero', partial.hero), resources: sanitizeSection('resources', partial.resources),
  });
  const now = toSqlDate(new Date());
  await exec(conn).execute(
    `INSERT INTO site_settings (id, settings_key, company, hero, resources, home_media_version, mega_menu_media_version, created_at, updated_at)
     VALUES (?, 'global', ?, ?, ?, ?, ?, ?, ?)`,
    [newId(), toJson(merged.company), toJson(merged.hero), toJson(merged.resources),
      Number(partial.homeMediaVersion) || 0, Number(partial.megaMenuMediaVersion) || 0, now, now]);
  return findGlobal(conn);
}

// Equivalent of findOneAndUpdate({key:'global'}, {$set: fields}, {upsert:true, new:true}). `fields` may contain
// company/hero/resources (replaced as a whole, like $set) and the two media-version counters.
async function updateGlobal(fields, conn) {
  const existing = await findGlobal(conn);
  if (!existing) return createGlobal(fields, conn);
  const sets = [];
  const params = [];
  for (const section of ['company', 'hero', 'resources']) {
    if (fields[section] !== undefined) { sets.push(`${section} = ?`); params.push(toJson(sanitizeSection(section, fields[section]))); }
  }
  if (fields.homeMediaVersion !== undefined && Number.isFinite(Number(fields.homeMediaVersion))) { sets.push('home_media_version = ?'); params.push(Number(fields.homeMediaVersion)); }
  if (fields.megaMenuMediaVersion !== undefined && Number.isFinite(Number(fields.megaMenuMediaVersion))) { sets.push('mega_menu_media_version = ?'); params.push(Number(fields.megaMenuMediaVersion)); }
  sets.push('updated_at = ?'); params.push(toSqlDate(new Date()));
  await exec(conn).execute(`UPDATE site_settings SET ${sets.join(', ')} WHERE settings_key = 'global'`, params);
  return findGlobal(conn);
}

module.exports = { findGlobal, createGlobal, updateGlobal, DEFAULTS };
