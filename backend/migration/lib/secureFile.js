const crypto = require('crypto');
const fs = require('fs');
const { pipeline } = require('stream/promises');

const MAGIC = Buffer.from('JKWENC1\0', 'ascii');
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + IV_LENGTH;

function writeFully(fd, value) {
  let offset = 0;
  while (offset < value.length) {
    const written = fs.writeSync(fd, value, offset, value.length - offset);
    if (written <= 0) throw new Error('Unable to write encrypted migration file');
    offset += written;
  }
}

function parseEncryptionKey(env = process.env) {
  const value = typeof env === 'string' ? env : env.MIGRATION_BACKUP_KEY;
  if (!/^[\da-fA-F]{64}$/.test(String(value || ''))) {
    const error = new Error('MIGRATION_BACKUP_KEY must be configured as 64 hexadecimal characters');
    error.code = 'MIGRATION_KEY_INVALID';
    throw error;
  }
  return Buffer.from(value, 'hex');
}

class EncryptedFileWriter {
  constructor(filename, key) {
    this.filename = filename;
    this.fd = fs.openSync(filename, 'wx', 0o600);
    this.iv = crypto.randomBytes(IV_LENGTH);
    this.cipher = crypto.createCipheriv('aes-256-gcm', key, this.iv);
    this.closed = false;
    writeFully(this.fd, Buffer.concat([MAGIC, this.iv]));
  }

  write(value) {
    if (this.closed) throw new Error('Encrypted file is already closed');
    const input = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    const encrypted = this.cipher.update(input);
    if (encrypted.length) writeFully(this.fd, encrypted);
  }

  close() {
    if (this.closed) return;
    const final = this.cipher.final();
    if (final.length) writeFully(this.fd, final);
    writeFully(this.fd, this.cipher.getAuthTag());
    fs.closeSync(this.fd);
    this.closed = true;
  }

  abort() {
    if (!this.closed) {
      try { fs.closeSync(this.fd); } catch (_) { /* already closed */ }
      this.closed = true;
    }
    try { fs.unlinkSync(this.filename); } catch (_) { /* partial output may already be gone */ }
  }
}

function decryptBuffer(encrypted, key) {
  if (encrypted.length < HEADER_LENGTH + TAG_LENGTH || !encrypted.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid encrypted migration file');
  }
  const iv = encrypted.subarray(MAGIC.length, HEADER_LENGTH);
  const ciphertext = encrypted.subarray(HEADER_LENGTH, encrypted.length - TAG_LENGTH);
  const tag = encrypted.subarray(encrypted.length - TAG_LENGTH);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function readExactly(fd, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const bytesRead = fs.readSync(fd, buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('Invalid encrypted migration file');
    offset += bytesRead;
  }
  return buffer;
}

async function decryptFile(source, destination, key) {
  const encryptedFd = fs.openSync(source, 'r');
  let outputFd = null;
  let outputCreated = false;
  try {
    const size = fs.fstatSync(encryptedFd).size;
    if (size < HEADER_LENGTH + TAG_LENGTH) throw new Error('Invalid encrypted migration file');
    const header = readExactly(encryptedFd, HEADER_LENGTH, 0);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Invalid encrypted migration file');
    const iv = header.subarray(MAGIC.length);
    const tag = readExactly(encryptedFd, TAG_LENGTH, size - TAG_LENGTH);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);

    outputFd = fs.openSync(destination, 'wx', 0o600);
    outputCreated = true;
    const ciphertextLength = size - HEADER_LENGTH - TAG_LENGTH;
    if (ciphertextLength === 0) {
      decipher.final();
      fs.closeSync(outputFd);
      outputFd = null;
      return;
    }

    const input = fs.createReadStream(source, { start: HEADER_LENGTH, end: size - TAG_LENGTH - 1 });
    const output = fs.createWriteStream(destination, { fd: outputFd, autoClose: true });
    outputFd = null;
    await pipeline(input, decipher, output);
  } catch (error) {
    if (outputFd !== null) {
      try { fs.closeSync(outputFd); } catch (_) { /* preserve the original error */ }
    }
    if (outputCreated) {
      try { fs.unlinkSync(destination); } catch (_) { /* preserve the original error */ }
    }
    throw error;
  } finally {
    fs.closeSync(encryptedFd);
  }
}

module.exports = { EncryptedFileWriter, parseEncryptionKey, decryptBuffer, decryptFile, MAGIC, HEADER_LENGTH, TAG_LENGTH };
