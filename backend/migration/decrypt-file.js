#!/usr/bin/env node
require('dotenv').config();
const { decryptFile, parseEncryptionKey } = require('./lib/secureFile');

const [, , source, destination] = process.argv;
if (!source || !destination) {
  console.error('Usage: node migration/decrypt-file.js <encrypted-file> <new-plaintext-file>');
  process.exit(2);
}

(async () => {
  try {
    await decryptFile(source, destination, parseEncryptionKey());
  } catch (error) {
    console.error(`Decryption failed: ${error && error.name ? error.name : 'Error'}`);
    if (error && error.code === 'MIGRATION_KEY_INVALID') {
      console.error('Configure MIGRATION_BACKUP_KEY as 64 hexadecimal characters.');
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Decrypted file written to ${destination}`);
})();
