const { withMongoReadRetry } = require('./mongoReadRetry');

const REVIEW_COLLECTIONS = Object.freeze([
  'contacts',
  'galleryimages',
  'testimonials',
  'appointments',
  'partnerapplications',
]);

function ignoredCollectionNames(existingNames, configuredCollections) {
  const configured = new Set(Object.keys(configuredCollections));
  return existingNames.filter((name) => !configured.has(name)).sort();
}

async function countReviewCollections(db, ignoredNames, retryOptions) {
  const ignored = new Set(ignoredNames);
  const counts = {};
  for (const name of REVIEW_COLLECTIONS) {
    if (ignored.has(name)) {
      counts[name] = await withMongoReadRetry(() => db.collection(name).countDocuments({}), retryOptions);
    }
  }
  return counts;
}

module.exports = { REVIEW_COLLECTIONS, ignoredCollectionNames, countReviewCollections };

