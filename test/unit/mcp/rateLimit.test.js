'use strict';
const {
  createRateLimit,
  DEFAULT_LIMIT_PER_MIN
} = require('../../../src/main/transports/mcp/rateLimit');

describe('rateLimit', () => {
  const mockRes = () => ({
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k] = v;
    },
    writeHead(c, h) {
      this.statusCode = c;
      if (h) Object.assign(this.headers, h);
    },
    end(b) {
      this.body = b;
    }
  });

  const request = (sessionId, remoteAddress = '127.0.0.1') => ({
    headers: sessionId ? { 'mcp-session-id': sessionId } : {},
    socket: { remoteAddress }
  });

  // Freeze the clock so the bucket cannot refill between calls.
  let nowSpy;
  beforeEach(() => {
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  });
  afterEach(() => {
    nowSpy.mockRestore();
  });

  test('allows under the limit', () => {
    const mw = createRateLimit({ limitPerMin: 60 });
    const next = jest.fn();
    for (let i = 0; i < 60; i++) mw(request('s1'), mockRes(), next);
    expect(next).toHaveBeenCalledTimes(60);
  });

  test('rejects with 429 when over the limit', () => {
    const mw = createRateLimit({ limitPerMin: 5 });
    const next = jest.fn();
    const responses = [];
    for (let i = 0; i < 7; i++) {
      const res = mockRes();
      responses.push(res);
      mw(request('s1'), res, next);
    }
    expect(next).toHaveBeenCalledTimes(5);
    expect(responses[5].statusCode).toBe(429);
    expect(responses[5].headers['Retry-After']).toBeDefined();
  });

  test('the 61st request for one session id is 429 at limitPerMin 60', () => {
    const mw = createRateLimit({ limitPerMin: 60 });
    const next = jest.fn();
    for (let i = 0; i < 60; i++) mw(request('s1'), mockRes(), next);
    const res = mockRes();
    mw(request('s1'), res, next);
    expect(next).toHaveBeenCalledTimes(60);
    expect(res.statusCode).toBe(429);
  });

  // Opening more sessions must not multiply the limit for the token holder.
  test('every session id, new or old, draws from the one bucket', () => {
    const mw = createRateLimit({ limitPerMin: 2 });
    const next = jest.fn();
    mw(request('a'), mockRes(), next);
    mw(request('b'), mockRes(), next);
    const limited = mockRes();
    mw(request('c'), limited, next);
    expect(limited.statusCode).toBe(429);
    const initLimited = mockRes();
    mw(request(undefined), initLimited, next);
    expect(initLimited.statusCode).toBe(429);
    expect(next).toHaveBeenCalledTimes(2);
  });

  test('defaults to 120 requests a minute shared by all clients', () => {
    expect(DEFAULT_LIMIT_PER_MIN).toBe(120);
    const mw = createRateLimit();
    const next = jest.fn();
    for (let i = 0; i < 121; i++) mw(request(`s${i}`), mockRes(), next);
    expect(next).toHaveBeenCalledTimes(120);
  });

  test('the bucket refills over time', () => {
    const mw = createRateLimit({ limitPerMin: 60 });
    const next = jest.fn();
    for (let i = 0; i < 61; i++) mw(request('s1'), mockRes(), next);
    expect(next).toHaveBeenCalledTimes(60);
    nowSpy.mockReturnValue(1_700_000_000_000 + 1000);
    mw(request('s2'), mockRes(), next);
    expect(next).toHaveBeenCalledTimes(61);
  });

  test('header-less requests share one init bucket regardless of Authorization', () => {
    const mw = createRateLimit({ limitPerMin: 2 });
    const next = jest.fn();
    const withAuth = (value) => ({
      headers: { authorization: `Bearer ${value}` },
      socket: { remoteAddress: '127.0.0.1' }
    });
    mw(withAuth('one'), mockRes(), next);
    mw(withAuth('two'), mockRes(), next);
    const limited = mockRes();
    mw(withAuth('three'), limited, next);
    expect(limited.statusCode).toBe(429);
    expect(next).toHaveBeenCalledTimes(2);
  });
});
