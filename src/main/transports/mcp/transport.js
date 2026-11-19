// @ts-check
'use strict';
const http = require('node:http');

/**
 * Bind the MCP HTTP server to 127.0.0.1:<port>, or reject with the bind error.
 *
 * There is deliberately no fallback to another port here. Saved client
 * configs keep sending `Authorization: Bearer <token>` to the configured
 * port, so silently moving would hand the token to whichever program holds
 * that port. McpServerLifecycleService decides what to do with a taken port
 * (it rotates the token before moving and tells the user).
 *
 * @param {{ requestHandler: http.RequestListener, port: number }} args
 */
async function createTransport({ requestHandler, port }) {
  const server = http.createServer(requestHandler);
  await new Promise((resolve, reject) => {
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(undefined);
    };
    const onError = (/** @type {any} */ err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    server,
    port: actualPort,
    // server.close() alone only stops accepting; it waits for every open
    // connection (e.g. a client parked on an SSE stream) to end on its own.
    close: () => {
      server.closeAllConnections();
      return new Promise((res) => server.close(() => res()));
    }
  };
}

module.exports = { createTransport };
