// @ts-check
'use strict';
/**
 * Shared helpers for cloud AI provider implementations
 * (AnthropicProvider, OpenAICompatibleProvider).
 *
 * - `combineSignalsWithTimeout` produces an AbortSignal that fires if either
 *   the caller-provided signal aborts OR the timeout elapses. Required
 *   because Node's global `fetch` has no built-in request-level timeout: a
 *   server that opens the connection and never sends headers will hang the
 *   analysis queue indefinitely.
 * - `redactSensitive` strips Bearer tokens and known API-key shapes from
 *   provider-returned error strings before they get logged or attached to
 *   thrown errors. Some providers echo the Authorization header back in
 *   their 401 / 403 responses, which would otherwise land in user-visible
 *   logs and crash dumps.
 */

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

function combineSignalsWithTimeout(
  /** @type {any} */ callerSignal,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
) {
  const controller = new AbortController();
  let timer = null;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  const cancel = () => {
    if (timer) clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  };

  return { signal: controller.signal, cancel };
}

// Several files analyzed at once can reach the account's rate limit (429) or
// find the provider overloaded (529). Both say "try again shortly", so the
// request waits and retries instead of failing the file. Each wait is capped
// so every retry fits inside DEFAULT_REQUEST_TIMEOUT_MS.
const RETRYABLE_STATUSES = new Set([429, 529]);
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 20_000;

function retryWaitMs(/** @type {any} */ response, /** @type {number} */ attempt) {
  const header = (/** @type {string} */ name) => {
    try {
      return Number(response?.headers?.get?.(name));
    } catch {
      return NaN;
    }
  };
  const asMs = header('retry-after-ms');
  const asSeconds = header('retry-after');
  const asked = asMs > 0 ? asMs : asSeconds > 0 ? asSeconds * 1000 : 1000 * 2 ** attempt;
  return Math.min(asked, MAX_RETRY_WAIT_MS);
}

function waitUnlessAborted(
  /** @type {number} */ ms,
  /** @type {AbortSignal | undefined} */ signal
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(undefined);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Send a request, retrying a 429 or 529 up to MAX_RATE_LIMIT_RETRIES times.
 * Returns the last response, so the caller reports a lasting 429 as before.
 * A cancel during a wait rejects with the signal's reason.
 * @param {() => Promise<any>} send
 * @param {{ signal?: AbortSignal, sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>, onRetry?: (info: { status: number, attempt: number, waitMs: number }) => void }} [options]
 */
async function fetchWithRateLimitRetry(send, { signal, sleep = waitUnlessAborted, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await send();
    if (!RETRYABLE_STATUSES.has(response?.status) || attempt >= MAX_RATE_LIMIT_RETRIES) {
      return response;
    }
    const waitMs = retryWaitMs(response, attempt);
    try {
      await response.body?.cancel?.();
    } catch {
      /* the unread body only needs releasing */
    }
    onRetry?.({ status: response.status, attempt: attempt + 1, waitMs });
    await sleep(waitMs, signal);
  }
}

// Match Bearer tokens, OpenAI-style sk-..., Anthropic-style sk-ant-..., and
// generic "key: <val>" / "token: <val>" patterns. Replace the secret portion
// with a fixed redaction marker; preserve enough surrounding context that the
// error message remains useful for debugging.
const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._\-+/=]+/gi,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{12,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(api[_-]?key|x-api-key|authorization)\s*[:=]\s*[^\s,;"']+/gi
];

function redactSensitive(/** @type {any} */ value) {
  if (typeof value !== 'string' || value.length === 0) return value;
  let out = value;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '<redacted>');
  }
  return out;
}

module.exports = {
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_RATE_LIMIT_RETRIES,
  combineSignalsWithTimeout,
  fetchWithRateLimitRetry,
  redactSensitive
};
