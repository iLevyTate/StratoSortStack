// @ts-check
'use strict';

const crypto = require('node:crypto');

/**
 * A log-safe description of model output or document text: its length and a
 * short SHA-256 fingerprint. Model output echoes the document it was asked
 * about, and the log file is what Diagnostics exports, so the text itself is
 * never logged. The fingerprint still tells repeated failures on the same
 * output apart.
 * @param {unknown} text
 * @param {string} [prefix] field-name prefix: 'response' gives responseLength / responseSha256
 * @returns {Record<string, number|string>}
 */
function describeTextForLog(text, prefix = 'response') {
  const safe = typeof text === 'string' ? text : String(text || '');
  return {
    [`${prefix}Length`]: safe.length,
    [`${prefix}Sha256`]: crypto.createHash('sha256').update(safe).digest('hex').slice(0, 12)
  };
}

module.exports = { describeTextForLog };
