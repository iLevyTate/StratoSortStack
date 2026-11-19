// @ts-check
const path = require('path');
const { deepSanitizeForExport } = require('../../shared/exportRedaction');

const TEXT_LOG_EXTENSIONS = new Set(['.log', '.txt', '.json', '.jsonl', '.ndjson']);

/**
 * Log fields that carried model output or document text in builds before
 * those logs switched to a length and fingerprint (responsePreview,
 * cleanedPreview, responseEnd, ...). Log files written by those builds are
 * still on disk, so an export drops the text from any such string field.
 */
const MODEL_TEXT_FIELD_PATTERN = /^(preview|response(Head|End|Tail))$|Preview$/;
const MODEL_TEXT_PLACEHOLDER = '[omitted: model or document text]';

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function stripModelTextFields(value) {
  if (Array.isArray(value)) return value.map(stripModelTextFields);
  if (value === null || typeof value !== 'object') return value;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] =
      typeof child === 'string' && MODEL_TEXT_FIELD_PATTERN.test(key)
        ? MODEL_TEXT_PLACEHOLDER
        : stripModelTextFields(child);
  }
  return out;
}

/** @param {string} filePath */
function isTextLogFile(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return false;
  }
  const extension = path.extname(filePath).toLowerCase();
  return TEXT_LOG_EXTENSIONS.has(extension);
}

/** @param {string} line */
function sanitizeLogLine(line) {
  if (typeof line !== 'string' || line.length === 0) {
    return line;
  }

  const trimmed = line.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return JSON.stringify(deepSanitizeForExport(stripModelTextFields(parsed)));
      }
    } catch {
      // Not valid JSON, sanitize as plain text line.
    }
  }

  return deepSanitizeForExport(line);
}

/** @param {string} content */
function sanitizeLogContent(content) {
  if (typeof content !== 'string' || content.length === 0) {
    return content;
  }

  // Preserve original line endings while sanitizing each textual line.
  return content.replace(/[^\r\n]+/g, (line) => /** @type {string} */ (sanitizeLogLine(line)));
}

module.exports = {
  isTextLogFile,
  sanitizeLogContent,
  _sanitizeLogLine: sanitizeLogLine
};
