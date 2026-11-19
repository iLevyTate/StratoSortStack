// @ts-check
'use strict';

/**
 * Integrity check for a vision runtime (llama-server) downloaded into
 * userData. The download is verified against a SHA-256 pinned in code, but
 * the extracted files then sit in a user-writable folder: anything that
 * replaced llama-server or one of its libraries afterwards would be run by
 * the app. So the verified archive is kept beside the extracted files, and
 * before every spawn the archive is hashed against the pin again and every
 * file it contains is compared with the extracted copy.
 *
 * A full pass decompresses the archives, so a passing result is remembered
 * for this process together with the size, mtime and ctime of every file it
 * covered; the next spawn only re-stats them and repeats the full pass when
 * anything changed.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const tar = require('tar');

/**
 * @typedef {Object} PinnedArchive
 * @property {string} archivePath The downloaded archive, kept after extraction
 * @property {'zip'|'tar.gz'} archiveType
 * @property {string} expectedSha256 The digest pinned in code for this archive
 * @property {string} extractedTo The directory the archive was extracted into
 */

/** @type {Map<string, { signature: string, files: string[] }>} */
const _verified = new Map();

/** @param {string} filePath */
async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(undefined));
  });
  return hash.digest('hex');
}

/** @param {string} p */
function samePath(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * SHA-256 of every regular file entry, keyed by entry path.
 * @param {PinnedArchive} archive
 * @returns {Promise<Map<string, string>>}
 */
async function hashArchiveEntries(archive) {
  /** @type {Map<string, string>} */
  const entries = new Map();
  if (archive.archiveType === 'zip') {
    const zip = new AdmZip(archive.archivePath);
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      entries.set(
        entry.entryName,
        crypto.createHash('sha256').update(entry.getData()).digest('hex')
      );
    }
    return entries;
  }
  if (archive.archiveType === 'tar.gz') {
    /** @type {Promise<void>[]} */
    const pending = [];
    await tar.t({
      file: archive.archivePath,
      onReadEntry: (/** @type {any} */ entry) => {
        if (entry.type !== 'File') return;
        const hash = crypto.createHash('sha256');
        pending.push(
          new Promise((resolve) => {
            entry.on('data', (/** @type {Buffer} */ chunk) => hash.update(chunk));
            entry.on('end', () => {
              entries.set(entry.path, hash.digest('hex'));
              resolve();
            });
          })
        );
      }
    });
    await Promise.all(pending);
    return entries;
  }
  throw new Error(`unsupported archive type: ${archive.archiveType}`);
}

/** @param {string[]} files */
async function statSignature(files) {
  const parts = [];
  for (const file of files) {
    const st = await fs.promises.stat(file);
    parts.push(`${file}|${st.size}|${st.mtimeMs}|${st.ctimeMs}`);
  }
  return parts.join('\n');
}

/**
 * @param {{ archives: PinnedArchive[], binaryPath: string }} opts
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
async function verifyExtractedRuntime({ archives, binaryPath }) {
  if (!Array.isArray(archives) || archives.length === 0) {
    return { ok: false, reason: 'no pinned archive recorded for this runtime' };
  }
  const cacheKey = JSON.stringify([samePath(binaryPath), archives]);
  const cached = _verified.get(cacheKey);
  if (cached) {
    try {
      if ((await statSignature(cached.files)) === cached.signature) return { ok: true };
    } catch {
      /* a file went missing: the full pass below reports it */
    }
    _verified.delete(cacheKey);
  }

  /** @type {string[]} */
  const covered = [];
  let binaryCovered = false;
  for (const archive of archives) {
    const expected = String(archive.expectedSha256 || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) {
      return { ok: false, reason: `no pinned digest for ${path.basename(archive.archivePath)}` };
    }
    let actual;
    try {
      actual = await sha256File(archive.archivePath);
    } catch {
      return { ok: false, reason: `archive ${path.basename(archive.archivePath)} is missing` };
    }
    if (actual !== expected) {
      return {
        ok: false,
        reason: `archive ${path.basename(archive.archivePath)} does not match its pin`
      };
    }
    covered.push(archive.archivePath);

    let entries;
    try {
      entries = await hashArchiveEntries(archive);
    } catch (error) {
      return { ok: false, reason: `archive could not be read: ${error?.message}` };
    }
    const root = path.resolve(archive.extractedTo);
    for (const [entryName, entrySha] of entries) {
      const target = path.resolve(root, entryName);
      const rel = path.relative(root, target);
      if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
        return { ok: false, reason: `archive entry escapes its folder: ${entryName}` };
      }
      let onDisk;
      try {
        onDisk = await sha256File(target);
      } catch {
        return { ok: false, reason: `extracted file is missing: ${rel}` };
      }
      if (onDisk !== entrySha) {
        return { ok: false, reason: `extracted file was modified: ${rel}` };
      }
      covered.push(target);
      if (samePath(target) === samePath(binaryPath)) binaryCovered = true;
    }
  }
  if (!binaryCovered) {
    return { ok: false, reason: 'the runtime binary is not part of a pinned archive' };
  }
  try {
    _verified.set(cacheKey, { signature: await statSignature(covered), files: covered });
  } catch {
    /* not cached: the next spawn verifies in full again */
  }
  return { ok: true };
}

function _resetIntegrityCache() {
  _verified.clear();
}

module.exports = { verifyExtractedRuntime, sha256File, _resetIntegrityCache };
