// @ts-check
'use strict';

// DNS-rebinding guard. A web page can point its own hostname at 127.0.0.1
// and then reach this server from the browser; the request still carries
// that hostname in the Host header. Only the two names a local MCP client
// uses for this server are accepted, with the port the connection actually
// arrived on (read from the socket, so this needs no port wiring and is
// right whichever port the server bound).
function createHostGuard() {
  return function hostGuard(
    /** @type {any} */ req,
    /** @type {any} */ res,
    /** @type {any} */ next
  ) {
    const port = req.socket?.localPort;
    const host = String(req.headers?.host || '').toLowerCase();
    if (port && (host === `127.0.0.1:${port}` || host === `localhost:${port}`)) return next();
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: 'HOST_FORBIDDEN' } }));
  };
}

module.exports = { createHostGuard };
