'use strict';
const http = require('node:http');
const { createTransport } = require('../../../src/main/transports/mcp/transport');

describe('transport', () => {
  test('binds to 127.0.0.1 only', async () => {
    const handler = (req, res) => {
      res.writeHead(200);
      res.end('ok');
    };
    const t = await createTransport({ requestHandler: handler, port: 0 });
    const addr = t.server.address();
    expect(addr.address).toBe('127.0.0.1');
    expect(typeof addr.port).toBe('number');
    await t.close();
  });

  test('close() resolves while a client still holds an open response', async () => {
    const t = await createTransport({
      requestHandler: (_, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.flushHeaders();
      },
      port: 0
    });
    const res = await new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: t.port, path: '/' }, resolve);
      req.on('error', () => {});
    });
    res.on('error', () => {});
    res.resume();

    const startedAt = Date.now();
    await t.close();
    expect(Date.now() - startedAt).toBeLessThan(1000);
  }, 3000);

  // Saved client configs send the bearer token to the configured port, so
  // the transport must never move to another port on its own.
  test('a port held by another program rejects with EADDRINUSE instead of moving', async () => {
    const blocker = http.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => blocker.once('listening', r));
    const blocked = blocker.address().port;
    await expect(
      createTransport({ requestHandler: (_, res) => res.end(), port: blocked })
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    blocker.close();
  });

  describe('bind errors on the preferred port', () => {
    const realCreateServer = http.createServer;

    // Each server's listen() fails with the next code in `codes`, then binds
    // for real once the list runs out.
    function failListen(codes) {
      jest.spyOn(http, 'createServer').mockImplementation((...args) => {
        const server = realCreateServer(...args);
        const realListen = server.listen.bind(server);
        const pending = [...codes];
        server.listen = (...listenArgs) => {
          const code = pending.shift();
          if (!code) return realListen(...listenArgs);
          process.nextTick(() =>
            server.emit('error', Object.assign(new Error(`listen ${code}`), { code }))
          );
          return server;
        };
        return server;
      });
    }

    afterEach(() => jest.restoreAllMocks());

    test.each(['EACCES', 'EADDRINUSE'])('%s rejects without trying another port', async (code) => {
      failListen([code]);
      await expect(
        createTransport({ requestHandler: (_, res) => res.end(), port: 53827 })
      ).rejects.toMatchObject({ code });
      expect(http.createServer).toHaveBeenCalledTimes(1);
    });

    test('other bind errors reject too', async () => {
      failListen(['EADDRNOTAVAIL']);
      await expect(
        createTransport({ requestHandler: (_, res) => res.end(), port: 53827 })
      ).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
      expect(http.createServer).toHaveBeenCalledTimes(1);
    });
  });
});
