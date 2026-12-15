'use strict';

const {
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_RATE_LIMIT_RETRIES,
  combineSignalsWithTimeout,
  fetchWithRateLimitRetry,
  redactSensitive
} = require('../../../src/main/services/ai/providers/_providerHelpers');

function reply(status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null }
  };
}

describe('_providerHelpers', () => {
  // Several files analyzed at once can run into the account's rate limit. A
  // 429 used to fail the file outright; the provider now waits as asked and
  // tries again a few times.
  describe('fetchWithRateLimitRetry', () => {
    test('a 429 then a 200: waits the time the provider asked for and returns the 200', async () => {
      const send = jest
        .fn()
        .mockResolvedValueOnce(reply(429, { 'retry-after': '3' }))
        .mockResolvedValueOnce(reply(200));
      const sleep = jest.fn(async () => {});

      const response = await fetchWithRateLimitRetry(send, { sleep });

      expect(response.status).toBe(200);
      expect(send).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledWith(3000, undefined);
    });

    test('529 (Anthropic overloaded) is retried too', async () => {
      const send = jest.fn().mockResolvedValueOnce(reply(529)).mockResolvedValueOnce(reply(200));

      const response = await fetchWithRateLimitRetry(send, { sleep: async () => {} });

      expect(response.status).toBe(200);
    });

    test('without retry-after, waits longer each time', async () => {
      const send = jest.fn().mockResolvedValue(reply(429));
      const sleep = jest.fn(async () => {});

      await fetchWithRateLimitRetry(send, { sleep });

      const waits = sleep.mock.calls.map(([ms]) => ms);
      expect(waits).toHaveLength(MAX_RATE_LIMIT_RETRIES);
      expect(waits[1]).toBeGreaterThan(waits[0]);
      expect(waits[2]).toBeGreaterThan(waits[1]);
    });

    test('gives up after the last retry and returns the 429 for the caller to report', async () => {
      const send = jest.fn().mockResolvedValue(reply(429, { 'retry-after': '1' }));

      const response = await fetchWithRateLimitRetry(send, { sleep: async () => {} });

      expect(response.status).toBe(429);
      expect(send).toHaveBeenCalledTimes(MAX_RATE_LIMIT_RETRIES + 1);
    });

    test('a long retry-after is capped so the request timeout is not used up waiting', async () => {
      const send = jest
        .fn()
        .mockResolvedValueOnce(reply(429, { 'retry-after': '600' }))
        .mockResolvedValueOnce(reply(200));
      const sleep = jest.fn(async () => {});

      await fetchWithRateLimitRetry(send, { sleep });

      const [waitMs] = sleep.mock.calls[0];
      expect(waitMs * MAX_RATE_LIMIT_RETRIES).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS);
    });

    test('other errors (401, 500) are returned at once, not retried', async () => {
      for (const status of [401, 500]) {
        const send = jest.fn().mockResolvedValue(reply(status));
        const sleep = jest.fn(async () => {});
        const response = await fetchWithRateLimitRetry(send, { sleep });
        expect(response.status).toBe(status);
        expect(send).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
      }
    });

    test('a cancel during the wait stops without another request', async () => {
      const controller = new AbortController();
      const send = jest.fn().mockResolvedValue(reply(429, { 'retry-after': '5' }));
      const pending = fetchWithRateLimitRetry(send, { signal: controller.signal });
      await Promise.resolve();
      controller.abort(new Error('user cancelled'));

      await expect(pending).rejects.toBeDefined();
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  describe('redactSensitive', () => {
    test('redacts Bearer tokens', () => {
      expect(redactSensitive('Authorization: Bearer abc123.def-456/==')).toContain('<redacted>');
      expect(redactSensitive('Bearer sk_live_TOKEN')).not.toMatch(/sk_live_TOKEN/);
    });

    test('redacts OpenAI and Anthropic key shapes', () => {
      expect(redactSensitive('key sk-ABCDEFGHIJKL123')).toBe('key <redacted>');
      expect(redactSensitive('key sk-ant-ABCDEFGHIJKL123')).toBe('key <redacted>');
    });

    test('redacts Slack tokens', () => {
      expect(redactSensitive('xoxb-1234567890-abcdef')).toBe('<redacted>');
    });

    test('redacts api-key / authorization assignments', () => {
      expect(redactSensitive('x-api-key: supersecretvalue')).toBe('<redacted>');
      expect(redactSensitive('api_key=supersecretvalue')).toBe('<redacted>');
    });

    test('leaves benign strings untouched', () => {
      expect(redactSensitive('Request failed with status 500')).toBe(
        'Request failed with status 500'
      );
    });

    test('returns non-string and empty values unchanged', () => {
      expect(redactSensitive('')).toBe('');
      expect(redactSensitive(null)).toBeNull();
      expect(redactSensitive(42)).toBe(42);
      expect(redactSensitive(undefined)).toBeUndefined();
    });
  });

  describe('combineSignalsWithTimeout', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    test('exports a sane default timeout', () => {
      expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(120_000);
    });

    test('signal is already aborted when caller signal is already aborted', () => {
      const caller = AbortSignal.abort(new Error('caller gone'));
      const { signal, cancel } = combineSignalsWithTimeout(caller, 1000);
      expect(signal.aborted).toBe(true);
      cancel();
    });

    test('aborts when the caller signal aborts later', () => {
      const controller = new AbortController();
      const { signal, cancel } = combineSignalsWithTimeout(controller.signal, 60_000);
      expect(signal.aborted).toBe(false);
      controller.abort(new Error('user cancelled'));
      expect(signal.aborted).toBe(true);
      cancel();
    });

    test('aborts when the timeout elapses', () => {
      jest.useFakeTimers();
      const { signal, cancel } = combineSignalsWithTimeout(undefined, 5000);
      expect(signal.aborted).toBe(false);
      jest.advanceTimersByTime(5000);
      expect(signal.aborted).toBe(true);
      cancel();
    });

    test('cancel() prevents the timeout from firing', () => {
      jest.useFakeTimers();
      const { signal, cancel } = combineSignalsWithTimeout(undefined, 5000);
      cancel();
      jest.advanceTimersByTime(10_000);
      expect(signal.aborted).toBe(false);
    });

    test('no timer is armed for a non-finite or non-positive timeout', () => {
      jest.useFakeTimers();
      const { signal } = combineSignalsWithTimeout(undefined, 0);
      jest.advanceTimersByTime(1_000_000);
      expect(signal.aborted).toBe(false);
    });
  });
});
