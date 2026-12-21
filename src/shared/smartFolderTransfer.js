// @ts-check
// Portable Smart Folder configuration. No filesystem or Electron dependencies.
const {
  validateSmartFolderName,
  namesAreEquivalent,
  isInvalidWindowsPathComponent
} = require('./smartFolderNameValidation');
const { isUncategorizedFolder } = require('./uncategorizedFolder');
const {
  NAMING_CONVENTIONS,
  CASE_CONVENTIONS,
  SEPARATOR_PATTERN
} = require('./validationConstants');

const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 1000;
const FIELDS = ['name', 'path', 'description', 'keywords'];
const NAMING_FIELDS = ['namingConvention', 'dateFormat', 'caseConvention', 'separator'];
const CSV_TEMPLATE =
  'name,path,description,keywords\r\nInvoices,Finance/Invoices,"Vendor bills and receipts","invoice;receipt"\r\nResearch,Research,"Research papers and notes",research\r\n';

/**
 * @typedef {{name: string, path: string, description: string, keywords: string[]}} TransferFolder
 * @typedef {{name: string, path: string, description?: string, keywords?: string[], category?: string, isDefault?: boolean}} ExistingFolder
 * @typedef {{namingConvention: string, dateFormat: string, caseConvention: string, separator: string}} NamingDefaults
 * @typedef {{row: number, folder?: TransferFolder, status: 'ready' | 'skipped' | 'invalid' | 'added' | 'failed', message: string}} ImportRow
 */

/** @param {string} text */
function parseCsv(text) {
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let field = '',
    quoted = false,
    closed = false;
  function finishField() {
    row.push(field);
    field = '';
    closed = false;
    if (row.length > 4) throw new Error('CSV has too many columns.');
  }
  function finishRow() {
    finishField();
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    if (rows.length > MAX_ROWS + 1) throw new Error('Too many CSV rows.');
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else field += ch;
    } else if (ch === ',') finishField();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      finishRow();
    } else if (closed) throw new Error('Unexpected character after quoted CSV field.');
    else if (ch === '"') {
      if (field) throw new Error('Unexpected quote in CSV field.');
      quoted = true;
    } else field += ch;
  }
  if (quoted) throw new Error('Unclosed CSV quote.');
  if (row.length || field || closed) finishRow();
  const header = (rows.shift() || []).map((value) => value.trim().toLowerCase());
  if (
    !header.includes('name') ||
    !header.includes('path') ||
    new Set(header).size !== header.length ||
    header.some((key) => !FIELDS.includes(key))
  ) {
    throw new Error('CSV needs unique name,path columns; description and keywords are optional.');
  }
  return rows.map((values, i) => {
    if (values.length !== header.length)
      throw new Error('CSV record ' + (i + 2) + ' has the wrong number of columns.');
    /** @type {Record<string, any>} */
    const record = Object.fromEntries(header.map((key, j) => [key, values[j]]));
    if (typeof record.keywords === 'string')
      record.keywords = record.keywords
        .split(';')
        .map((v) => v.trim())
        .filter(Boolean);
    return record;
  });
}

/** @param {any} raw - untrusted configuration input. @returns {NamingDefaults | null} */
function validateNaming(raw) {
  if (raw === undefined) return null;
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== NAMING_FIELDS.length ||
    NAMING_FIELDS.some((key) => typeof raw[key] !== 'string') ||
    !NAMING_CONVENTIONS.includes(raw.namingConvention) ||
    !CASE_CONVENTIONS.includes(raw.caseConvention) ||
    !['YYYY-MM-DD', 'MM-DD-YYYY', 'DD-MM-YYYY', 'YYYYMMDD'].includes(raw.dateFormat) ||
    !SEPARATOR_PATTERN.test(raw.separator)
  )
    throw new Error('Invalid file naming defaults.');
  return {
    namingConvention: raw.namingConvention,
    dateFormat: raw.dateFormat,
    caseConvention: raw.caseConvention,
    separator: raw.separator
  };
}

/** @param {unknown} text @returns {{folders: any[], naming: NamingDefaults | null}} */
function parseConfig(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_BYTES) {
    throw new Error('Configuration must be UTF-8 text, at most 1 MiB.');
  }
  const source = text.replace(/^\uFEFF/, '').trim();
  if (!source) throw new Error('Configuration is empty.');
  let folders,
    naming = null;
  if (source.startsWith('{') || source.startsWith('[')) {
    const data = JSON.parse(source);
    if (
      !data ||
      data.format !== 'stratosort-smart-folders' ||
      data.version !== 1 ||
      !Array.isArray(data.folders)
    )
      throw new Error('Unsupported Smart Folder JSON format/version.');
    folders = data.folders;
    naming = validateNaming(data.namingDefaults);
  } else folders = parseCsv(source);
  if (folders.length > MAX_ROWS) throw new Error('Maximum 1000 folders per configuration.');
  if (!folders.length && !naming) throw new Error('No folder records found.');
  return { folders, naming };
}

/** @param {string} value */
function isAbsolute(value) {
  return /^(?:[A-Za-z]:[\\/]|\/(?!\/)|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(value);
}

/** @param {unknown} value @param {string} root */
function resolvePath(value, root) {
  if (typeof value !== 'string' || !value.trim() || [...value].some((ch) => ch.charCodeAt(0) < 32))
    throw new Error('Path is required.');
  const raw = value.trim();
  if (raw.split(/[\\/]/).some((part) => part === '..' || part === '.'))
    throw new Error('Path traversal is not allowed.');
  if (/^[\\/]{2}[?.][\\/]/.test(raw) || /^[A-Za-z]:[^\\/]/.test(raw))
    throw new Error('Device and drive-relative paths are not allowed.');
  if (isAbsolute(raw)) return raw;
  if (/^[\\/]|:/.test(raw)) throw new Error('Invalid relative destination.');
  if (!root || !isAbsolute(root)) throw new Error('Choose a base directory for relative paths.');
  const sep = /^[A-Za-z]:|^\\/.test(root) ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + sep + raw.replace(/[\\/]+/g, sep);
}

/** @param {string} path */
function pathKey(path) {
  const key = String(path || '')
    .normalize('NFC')
    .replace(/[\\/]+/g, '/')
    .replace(/\/$/, '');
  return /^[A-Za-z]:|^[\\/]{2}/.test(path) ? key.toLowerCase() : key;
}

/**
 * @param {any[]} records - untrusted folder records, validated below.
 * @param {ExistingFolder[]} existing
 * @param {string} root
 * @returns {ImportRow[]}
 */
function planImport(records, existing, root) {
  const occupied = [...existing];
  return records.map((raw, index) => {
    const row = index + 1;
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new Error('Invalid folder record.');
      if (Object.keys(raw).some((key) => !FIELDS.includes(key)))
        throw new Error('Unknown folder configuration field.');
      const v = validateSmartFolderName(raw.name);
      if (!v.valid || v.warning || v.sanitizedName.length > 255)
        throw new Error(v.error || v.warning || 'Name too long.');
      if (isUncategorizedFolder({ name: v.sanitizedName }))
        throw new Error('The built-in Uncategorized folder cannot be imported.');
      const path = resolvePath(raw.path, root);
      if (path.length > 2048) throw new Error('Path too long.');
      // Check after resolution so relative rows inherit the selected base's path rules.
      if (/^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(path)) {
        const parts = path.replace(/^[A-Za-z]:/, '').split(/[\\/]/);
        if (parts.some(isInvalidWindowsPathComponent))
          throw new Error(
            'Invalid Windows path. Check for reserved names, invalid characters or trailing dots and spaces.'
          );
      }
      const description = raw.description === undefined ? '' : raw.description;
      const keywords = raw.keywords === undefined ? [] : raw.keywords;
      if (
        typeof description !== 'string' ||
        description.length > 1000 ||
        !Array.isArray(keywords) ||
        keywords.length > 200 ||
        keywords.some((/** @type {unknown} */ k) => typeof k !== 'string' || k.length > 200)
      )
        throw new Error('Invalid description or keywords.');
      const folder = { name: v.sanitizedName, path, description, keywords };
      const conflict = occupied.find(
        (f) =>
          String(f.name).toLowerCase() === folder.name.toLowerCase() ||
          pathKey(f.path) === pathKey(path) ||
          namesAreEquivalent(f.name, folder.name)
      );
      if (conflict)
        return { row, folder, status: 'skipped', message: 'Conflicts with ' + conflict.name };
      occupied.push(folder);
      return { row, folder, status: 'ready', message: '' };
    } catch (error) {
      return {
        row,
        status: 'invalid',
        message: error instanceof Error ? error.message : String(error)
      };
    }
  });
}

/** @param {ExistingFolder[]} folders @param {NamingDefaults | null} [namingDefaults] */
function exportConfig(folders, namingDefaults) {
  return (
    JSON.stringify(
      {
        format: 'stratosort-smart-folders',
        version: 1,
        folders: folders
          .filter((f) => !isUncategorizedFolder(f))
          .map((f) => ({
            name: f.name,
            path: f.path,
            description: f.description || '',
            keywords: Array.isArray(f.keywords) ? f.keywords : []
          })),
        ...(namingDefaults ? { namingDefaults: validateNaming(namingDefaults) } : {})
      },
      null,
      2
    ) + '\n'
  );
}

/** IPC failures can be strings or structured errors. Never render the error object or its details.
 * @param {unknown} error
 * @returns {string}
 */
function addFailureMessage(error) {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : error;
  return typeof message === 'string' && message.trim() ? message : 'Folder was not added.';
}

// Serial execution lets the canonical main-process add handler revalidate
// against current state for every row. Never retry a rejected IPC implicitly.
/**
 * @param {ImportRow[]} plan
 * @param {(folder: TransferFolder) => Promise<{success?: boolean, error?: unknown}>} add
 * @param {(results: ImportRow[]) => void} [onProgress]
 * @returns {Promise<ImportRow[]>}
 */
async function applyImport(plan, add, onProgress = () => {}) {
  const results = [];
  for (const item of plan) {
    let result = item;
    if (item.status === 'ready') {
      try {
        const response = await add(item.folder);
        result = {
          ...item,
          status: response?.success ? 'added' : 'failed',
          message: response?.success ? '' : addFailureMessage(response?.error)
        };
      } catch {
        result = {
          ...item,
          status: 'failed',
          message: 'Add could not be confirmed. Refresh before retrying.'
        };
      }
    }
    results.push(result);
    onProgress(results.slice());
  }
  return results;
}

module.exports = {
  MAX_BYTES,
  MAX_ROWS,
  CSV_TEMPLATE,
  parseConfig,
  planImport,
  exportConfig,
  applyImport
};
