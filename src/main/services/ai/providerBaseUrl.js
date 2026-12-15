// @ts-check
'use strict';

const PROVIDER_BASE_URL_RULE =
  'baseUrl must use https or be a true localhost URL, with no username or password in it';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Single source of truth for which provider base URLs may receive a bearer
 * key. Only https, or plain http to a true loopback host, is allowed. The
 * hostname is parsed rather than prefix-matched: `http://localhost.attacker`
 * and `http://127.0.0.1@evil.com/` both start with a loopback-looking string
 * but resolve to a remote host. IPv6 brackets are stripped because the WHATWG
 * parser has emitted `[::1]` and `::1` across Node versions. A URL with
 * embedded user:password is refused: fetch cannot send it (every request
 * fails) and its error text would carry the password.
 * @param {unknown} url
 * @returns {boolean}
 */
function isAllowedProviderBaseUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol !== 'http:') return false;
  return LOOPBACK_HOSTS.has(parsed.hostname.replace(/^\[|\]$/g, ''));
}

/**
 * The origin (scheme://host:port) a provider base URL sends requests to, or
 * null when the value is not a parseable URL. A stored API key is bound to
 * this origin: the key is only ever handed to a provider whose base URL has
 * the same origin as the one it was saved for.
 * @param {unknown} url
 * @returns {string|null}
 */
function providerOrigin(url) {
  if (typeof url !== 'string' || url.length === 0) return null;
  try {
    const { origin } = new URL(url);
    return origin && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

module.exports = { PROVIDER_BASE_URL_RULE, isAllowedProviderBaseUrl, providerOrigin };
