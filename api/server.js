/* eslint-env node */
/**
 * Vercel Function entrypoint for SPY X SF.
 *
 * Vercel routes `/api/server/*` (including our Socket.IO endpoint
 * `/api/server/socket.io`) to this function. Exporting the Node HTTP server is
 * the pattern Vercel documents for WebSockets in Node.js functions. The server
 * does not listen on a port here; the platform handles the listening socket.
 */
const { server } = require('../server/index.js');

module.exports = server;
