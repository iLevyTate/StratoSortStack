// @ts-check
/**
 * In-app support contact and runtime diagnostics helpers for the About screen.
 */

/**
 * @typedef {{
 *   appName?: string,
 *   appVersion?: string,
 *   platform?: string,
 *   arch?: string,
 *   osRelease?: string,
 *   electronVersion?: string,
 *   chromeVersion?: string,
 *   nodeVersion?: string,
 *   isPackaged?: boolean,
 *   buildSha?: string,
 *   mediaStack?: any
 * }} RuntimeInfo
 */

const SUPPORT_EMAIL = 'contact@kennedyappliedsciences.com';
// Commercial licenses are bought on the website's buy page (checkout by
// Paddle); docs/COMMERCIAL.md links the same place. The price is shown in the
// License card, so keep it in step with the site and that doc.
const COMMERCIAL_PRICE = '$79 per seat per year';
const COMMERCIAL_LICENSE_URL = 'https://stratosort.com/buy.html';

/**
 * @param {string} [platform]
 * @param {string} [arch]
 * @param {string} [osRelease]
 * @returns {string}
 */
function formatPlatform(platform, arch, osRelease) {
  const platformLabel =
    platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform || 'Unknown';
  const release = osRelease ? ` ${osRelease}` : '';
  return `${platformLabel} (${arch})${release}`;
}

/**
 * @param {any} [mediaStack]
 * @returns {string}
 */
function describeWhisperStack(mediaStack) {
  const whisper = mediaStack?.whisper;
  if (!whisper) {
    const reason = mediaStack?.reason;
    if (reason === 'whisper-service-not-registered') return 'Not initialized yet';
    return 'Unavailable';
  }
  if (!whisper.loaded) {
    if (whisper.modelPresent === false) {
      return 'Not installed';
    }
    const model = whisper.modelFilename ? ` · ${whisper.modelFilename}` : '';
    return `Ready${model}`;
  }
  const variant = whisper.resolvedVariant || 'default';
  const backend = whisper.backend || 'cpu';
  const model = whisper.modelFilename ? ` · ${whisper.modelFilename}` : '';
  return `${variant} on ${backend}${model}`;
}

/**
 * @param {RuntimeInfo} [info]
 * @returns {string}
 */
function buildSupportReportBody(info = {}) {
  return [
    'Please describe what happened and how to reproduce it.',
    '',
    '## What happened',
    '',
    '## Steps to reproduce',
    '',
    '1.',
    '2.',
    '3.',
    '',
    '## Expected vs actual',
    '',
    '## Runtime',
    '',
    `- App: ${info?.appName || 'StratoSort Stack'} ${info?.appVersion || ''}`.trim(),
    `- Platform: ${formatPlatform(info?.platform, info?.arch, info?.osRelease)}`,
    `- Electron: ${info?.electronVersion || 'unknown'}`,
    `- Chrome: ${info?.chromeVersion || 'unknown'}`,
    `- Node: ${info?.nodeVersion || 'unknown'}`,
    `- Build: ${info?.isPackaged ? 'packaged' : 'dev'}${info?.buildSha ? ` (${info.buildSha})` : ''}`,
    `- Whisper: ${describeWhisperStack(info?.mediaStack)}`,
    '',
    '## Logs',
    '',
    'Attach the most recent log from Settings → About → Open logs folder (or use Settings → Diagnostics → Export logs for a redacted archive).'
  ].join('\n');
}

/**
 * @param {RuntimeInfo} [info]
 * @returns {string}
 */
function buildVersionString(info) {
  if (!info) return '';
  return [
    `${info.appName || 'StratoSort Stack'} ${info.appVersion || ''}`.trim(),
    `Platform: ${formatPlatform(info.platform, info.arch, info.osRelease)}`,
    `Electron ${info.electronVersion || '?'} · Chrome ${info.chromeVersion || '?'} · Node ${info.nodeVersion || '?'}`,
    info.isPackaged ? 'Build: packaged' : 'Build: dev',
    info.buildSha ? `SHA: ${info.buildSha}` : null,
    `Whisper: ${describeWhisperStack(info.mediaStack)}`
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * @param {RuntimeInfo} [info]
 * @returns {string}
 */
function buildSupportMailtoUrl(info = {}) {
  const versionLabel = info?.appVersion ? `v${info.appVersion}` : 'unknown version';
  const subject = encodeURIComponent(`StratoSort Stack support (${versionLabel})`);
  const body = encodeURIComponent(buildSupportReportBody(info));
  return `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}

module.exports = {
  SUPPORT_EMAIL,
  COMMERCIAL_PRICE,
  COMMERCIAL_LICENSE_URL,
  formatPlatform,
  describeWhisperStack,
  buildSupportReportBody,
  buildVersionString,
  buildSupportMailtoUrl
};
