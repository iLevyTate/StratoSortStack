'use strict';
const { createHostGuard } = require('../../../src/main/transports/mcp/hostGuard');

describe('hostGuard', () => {
  const mw = createHostGuard();
  const mockRes = () => {
    const r = { statusCode: 200, body: '' };
    r.writeHead = (code) => {
      r.statusCode = code;
    };
    r.end = (b) => {
      r.body = b;
    };
    return r;
  };
  const request = (host, localPort = 21000) => ({
    headers: host === undefined ? {} : { host },
    socket: { localPort }
  });

  test.each(['127.0.0.1:21000', 'localhost:21000', 'LOCALHOST:21000'])('allows %s', (host) => {
    const next = jest.fn();
    mw(request(host), mockRes(), next);
    expect(next).toHaveBeenCalled();
  });

  test.each([
    ['a rebinding hostname', 'attacker.example:21000'],
    [
      'a rebinding hostname on the right port with localhost inside',
      'localhost.attacker.example:21000'
    ],
    ['the right name on another port', '127.0.0.1:53827'],
    ['no port', 'localhost'],
    ['IPv6 loopback (the server binds 127.0.0.1 only)', '[::1]:21000'],
    ['an empty Host', '']
  ])('rejects %s with 403', (_label, host) => {
    const next = jest.fn();
    const res = mockRes();
    mw(request(host), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).error.message).toBe('HOST_FORBIDDEN');
  });

  test('rejects a request with no Host header', () => {
    const next = jest.fn();
    const res = mockRes();
    mw(request(undefined), res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  test('rejects when the socket port is unknown', () => {
    const next = jest.fn();
    const res = mockRes();
    mw({ headers: { host: '127.0.0.1:21000' }, socket: {} }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
});
