#!/usr/bin/env node
const { MongoClient } = require('mongodb');
const { loadBackendEnv } = require('./lib/sourceConfig');
const { runBackupOnly } = require('./lib/backupOnlyWorkflow');

async function main() {
  const result = await runBackupOnly({
    env: process.env,
    createMongoClient: (uri, options) => new MongoClient(uri, options),
    loadEnvironment: loadBackendEnv,
  });
  console.log(`Encrypted backup verified: ${result.backupRoot}`);
  for (const group of result.groups) {
    console.log(`${group.name}: ${group.collections.length} collections verified`);
    for (const [collection, count] of Object.entries(group.counts)) {
      console.log(`  ${collection}: ${count} documents`);
    }
  }
  console.log(`Required disk: ${result.disk.requiredBytes} bytes; available: ${result.disk.availableBytes} bytes`);
}

if (require.main === module) {
  main().catch((error) => {
    const code = error && error.code ? ` (${error.code})` : '';
    console.error(`BACKUP ONLY ABORTED: ${error && error.name ? error.name : 'unexpected error'}${code}`);
    if (error && error.code === 'MIGRATION_SOURCE_DATABASE_INVALID') {
      console.error('Set MONGODB_DB=test to select the required MongoDB source database.');
    }
    if (error && error.code === 'MIGRATION_KEY_INVALID') {
      console.error('Configure MIGRATION_BACKUP_KEY as 64 hexadecimal characters.');
    }
    if (error && error.message && error.code !== 'MIGRATION_KEY_INVALID') console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
