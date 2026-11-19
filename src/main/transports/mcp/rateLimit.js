// @ts-check
'use strict';

// One token bucket for the whole server. The middleware runs AFTER auth, and
// there is a single bearer token, so every request here comes from someone
// holding it. A bucket per Mcp-Session-Id let that holder multiply the limit
// by opening more sessions (each initialize minted a fresh bucket), so the
// limit is now per token: all sessions and clients share it.
const DEFAULT_LIMIT_PER_MIN = 120;

function createRateLimit({ limitPerMin = DEFAULT_LIMIT_PER_MIN } = {}) {
  const bucket = { tokens: limitPerMin, last: Date.now() };

  return function rateLimit(
    /** @type {any} */ _req,
    /** @type {any} */ res,
    /** @type {any} */ next
  ) {
    const now = Date.now();
    const elapsedMin = (now - bucket.last) / 60000;
    bucket.tokens = Math.min(limitPerMin, bucket.tokens + elapsedMin * limitPerMin);
    bucket.last = now;
    if (bucket.tokens < 1) {
      const retryAfter = Math.ceil(60 / limitPerMin);
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(retryAfter) });
      res.end(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32004, message: 'Rate limit exceeded' } })
      );
      return;
    }
    bucket.tokens -= 1;
    next();
  };
}

module.exports = { createRateLimit, DEFAULT_LIMIT_PER_MIN };
