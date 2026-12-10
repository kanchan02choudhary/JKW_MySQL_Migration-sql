const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { BSON } = require('mongodb');
const { ORDER, BLOB_COLUMNS } = require('./transform');
const { binaryBufferView, missingCollections, backupDiskRequirement, availableDiskBytes } = require('./safetyChecks');
const { parseEncryptionKey } = require('./secureFile');
const { writeEncryptedBackup } = require('./encryptedBackup');
const { loadBackendEnv, requireSourceDatabaseName, selectSourceDatabase } = require('./sourceConfig');
const { REVIEW_COLLECTIONS } = require('./ignoredCollections');
const { withMongoReadRetry, streamFindWithRetry } = require('./mongoReadRetry');

const REQUIRED_BACKUP_COLLECTIONS = Object.freeze([...ORDER, ...REVIEW_COLLECTIONS]);
const IMAGE_BINARY_FIELDS = {
  data: 'data',
  thumbnail_data: 'thumbnailData',
  section_data: 'sectionData',
  hero_data: 'heroData',
};

async function scanBackupCollections(db, collections, retryOptions = {}) {
  const expected = {};
  let totalEjsonBytes = 0;

  for (const name of collections) {
    const collection = db.collection(name);
    const sourceCount = await withMongoReadRetry(() => collection.countDocuments({}), retryOptions);
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    let scanned = 0;
    const binaryBytesByColumn = name === 'productimages'
      ? Object.fromEntries(BLOB_COLUMNS.map((column) => [column, 0]))
      : null;
    const binaryHashes = name === 'productimages'
      ? Object.fromEntries(BLOB_COLUMNS.map((column) => [column, crypto.createHash('sha256')]))
      : null;

    for await (const document of streamFindWithRetry(collection, {}, {
      batchSize: name === 'productimages' ? 1 : 100,
      ...retryOptions,
    })) {
      const line = Buffer.from(`${BSON.EJSON.stringify(document, { relaxed: false })}\n`, 'utf8');
      try {
        hash.update(line);
        bytes += line.length;
        totalEjsonBytes += line.length;
        scanned += 1;
        if (binaryHashes) {
          for (const [column, field] of Object.entries(IMAGE_BINARY_FIELDS)) {
            const binary = binaryBufferView(document[field]);
            if (binary) {
              binaryBytesByColumn[column] += binary.length;
              binaryHashes[column].update(binary);
            }
          }
        }
      } finally {
        line.fill(0);
      }
    }

    if (scanned !== sourceCount) {
      throw new Error(`MongoDB collection changed during backup preflight: ${name}`);
    }
    expected[name] = {
      count: scanned,
      bytes,
      sha256: hash.digest('hex'),
      ...(binaryHashes ? {
        binaryBytesByColumn,
        binarySha256ByColumn: Object.fromEntries(
          Object.entries(binaryHashes).map(([column, columnHash]) => [column, columnHash.digest('hex')])
        ),
      } : {}),
    };
  }

  return { expected, totalEjsonBytes };
}

async function runBackupOnly(dependencies = {}) {
  const environment = dependencies.env || process.env;
  if (dependencies.loadEnvironment) await dependencies.loadEnvironment();
  const databaseName = requireSourceDatabaseName(environment);
  const uri = environment.MONGODB_URI || environment.MONGO_URI;
  if (!uri) throw new Error('Set MONGODB_URI (or MONGO_URI) to the MongoDB source.');

  const key = (dependencies.parseEncryptionKey || parseEncryptionKey)(environment);
  const stamp = (dependencies.now ? dependencies.now() : new Date()).toISOString().replace(/[:.]/g, '-');
  const backupRoot = path.resolve(dependencies.backupDir || path.join('migration-backup', `backup-only-${stamp}`));
  const fileSystem = dependencies.fs || fs;
  if (fileSystem.existsSync(backupRoot)) {
    const error = new Error('Backup destination already exists; choose a new backup directory.');
    error.code = 'MIGRATION_BACKUP_PATH_EXISTS';
    throw error;
  }

  const MongoClientFactory = dependencies.createMongoClient ||
    ((connectionUri, options) => new (require('mongodb').MongoClient)(connectionUri, options));
  const client = MongoClientFactory(uri, {
    readPreference: 'secondaryPreferred',
    appName: 'jkw-backup-only',
    retryReads: true,
    connectTimeoutMS: 15000,
    serverSelectionTimeoutMS: 30000,
    socketTimeoutMS: 0,
  });
  const log = dependencies.log || (() => {});
  const backupWriter = dependencies.writeEncryptedBackup || writeEncryptedBackup;

  try {
    const sourceDb = selectSourceDatabase(client, databaseName);
    await withMongoReadRetry(() => client.connect(), dependencies.mongoRetry);
    log('MongoDB database: "test"');
    const existing = await withMongoReadRetry(
      async () => (await sourceDb.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name),
      dependencies.mongoRetry
    );
    const missing = missingCollections(REQUIRED_BACKUP_COLLECTIONS, existing);
    if (missing.length) {
      const error = new Error(`Missing required backup collection(s): ${missing.join(', ')}`);
      error.code = 'MIGRATION_BACKUP_COLLECTION_MISSING';
      throw error;
    }

    const { expected, totalEjsonBytes } = await scanBackupCollections(
      sourceDb,
      REQUIRED_BACKUP_COLLECTIONS,
      dependencies.mongoRetry
    );
    const diskRequirement = backupDiskRequirement(totalEjsonBytes, REQUIRED_BACKUP_COLLECTIONS.length);
    const availableBytes = (dependencies.getAvailableDiskBytes || availableDiskBytes)(backupRoot);
    if (availableBytes < diskRequirement.requiredBytes) {
      const error = new Error('Insufficient local disk space for encrypted backup.');
      error.code = 'MIGRATION_BACKUP_DISK_INSUFFICIENT';
      throw error;
    }

    const groups = [
      { name: 'migration', collections: ORDER },
      { name: 'ignored-archive', collections: REVIEW_COLLECTIONS },
    ];
    const verifications = {};
    for (const group of groups) {
      const groupExpected = Object.fromEntries(group.collections.map((name) => [name, expected[name]]));
      const result = await backupWriter(
        sourceDb,
        group.collections,
        path.join(backupRoot, group.name),
        key,
        groupExpected,
        log,
        dependencies.mongoRetry
      );
      if (!result || !result.verification || result.verification.status !== 'verified') {
        const error = new Error(`Encrypted backup verification did not pass for ${group.name}.`);
        error.code = 'MIGRATION_BACKUP_VERIFY_FAILED';
        throw error;
      }
      verifications[group.name] = result.verification;
    }

    fileSystem.writeFileSync(
      path.join(backupRoot, 'BACKUP_VERIFIED.json'),
      JSON.stringify({
        formatVersion: 1,
        status: 'verified',
        groups: groups.map((group) => group.name),
      }, null, 2),
      { flag: 'wx', mode: 0o600 }
    );

    return {
      backupRoot,
      databaseName,
      disk: { requiredBytes: diskRequirement.requiredBytes, availableBytes },
      groups: groups.map((group) => ({
        name: group.name,
        collections: group.collections,
        counts: Object.fromEntries(group.collections.map((name) => [name, expected[name].count])),
        verification: verifications[group.name],
      })),
    };
  } finally {
    key.fill(0);
    await client.close();
  }
}

module.exports = {
  REQUIRED_BACKUP_COLLECTIONS,
  scanBackupCollections,
  runBackupOnly,
};
