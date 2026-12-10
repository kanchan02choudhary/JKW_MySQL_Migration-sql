const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { BSON } = require('mongodb');
const { EncryptedFileWriter, HEADER_LENGTH, TAG_LENGTH } = require('./secureFile');
const { verifyEncryptedBackupFile } = require('./backupVerifier');
const { assertSourceDatabase } = require('./sourceConfig');
const { streamFindWithRetry } = require('./mongoReadRetry');

function backupFailure(collection, reason) {
  const error = new Error(`Encrypted backup verification failed for ${collection}: ${reason}`);
  error.code = 'MIGRATION_BACKUP_VERIFY_FAILED';
  return error;
}

async function writeEncryptedBackup(db, collections, dir, key, expected, log = () => {}, retryOptions = {}) {
  assertSourceDatabase(db);
  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { recursive: false, mode: 0o700 });
  const counts = {};
  const verification = { status: 'verified', collections: {} };

  for (const name of collections) {
    const filename = path.join(dir, `${name}.jsonl.enc`);
    const stagingFilename = `${filename}.partial`;
    const writer = new EncryptedFileWriter(stagingFilename, key);
    const hash = crypto.createHash('sha256');
    let count = 0;
    let promoted = false;
    try {
      for await (const doc of streamFindWithRetry(db.collection(name), {}, {
        batchSize: name === 'productimages' ? 1 : 100,
        ...retryOptions,
      })) {
        const line = Buffer.from(`${BSON.EJSON.stringify(doc, { relaxed: false })}\n`, 'utf8');
        try {
          writer.write(line);
          hash.update(line);
        } finally {
          line.fill(0);
        }
        count += 1;
      }
      if (count !== expected[name].count) {
        throw backupFailure(name, 'source document count changed since preflight');
      }
      if (hash.digest('hex') !== expected[name].sha256) {
        throw backupFailure(name, 'source EJSON changed since preflight');
      }
      writer.close();
      if (fs.statSync(stagingFilename).size !== expected[name].bytes + HEADER_LENGTH + TAG_LENGTH) {
        throw backupFailure(name, 'encrypted file size mismatch');
      }

      const verified = await verifyEncryptedBackupFile(stagingFilename, key, name, expected[name]);
      fs.renameSync(stagingFilename, filename);
      promoted = true;
      counts[name] = count;
      verification.collections[name] = verified;
    } catch (error) {
      if (!promoted) writer.abort();
      throw error;
    }
    log(`  encrypted backup verified ${name.padEnd(14)} ${count} documents`);
  }

  fs.writeFileSync(
    path.join(dir, 'VERIFIED.json'),
    JSON.stringify({
      formatVersion: 1,
      status: 'verified',
      collections: counts,
    }, null, 2),
    { flag: 'wx', mode: 0o600 }
  );
  return { counts, verification };
}

module.exports = { writeEncryptedBackup };
