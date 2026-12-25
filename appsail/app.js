'use strict';

const express = require('express');
const { createMcpHandler } = require('@modelcontextprotocol/server');
const { toNodeHandler } = require('@modelcontextprotocol/node');
const { createMemory } = require('./memory');
const { createMcpServer } = require('./mcp-server');
const { readSpaces, findSpace } = require('./spaces');
const { describeError } = require('./errors');

const rpcError = (res, status, code, message) =>
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });

// createStore(req, space) returns the note store for one request. Tests can pass their own.
function createApp({ createStore, env }) {
  const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  let spaces = null;
  try {
    spaces = readSpaces(env.MEMORY_SPACES);
  } catch (err) {
    console.error(`Nobody can sign in: ${err.message}`);
  }

  // Stateless: the SDK calls this function for every request, and nothing is kept in between.
  // AppSail can run several instances and stop idle ones.
  const onerror = (err) => console.error('MCP request failed:', describeError(err));
  const handleMcp = toNodeHandler(createMcpHandler(
    ({ authInfo }) => createMcpServer(authInfo.extra.memory),
    // The tools never change, so there is nothing to subscribe to. 0 refuses long-lived streams.
    { maxSubscriptions: 0, onerror },
  ), { onerror });

  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (req, res) => res.json({ ok: true }));

  // Browsers send Origin, MCP clients on a desktop don't. The MCP spec asks servers to check it.
  app.use('/mcp', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) return rpcError(res, 403, -32000, 'Origin not allowed');
    next();
  });

  // This check is the only thing between the internet and the notes: the store uses admin scope.
  // The token alone decides which space a request can reach. No tool takes a space as input.
  app.use('/mcp', (req, res, next) => {
    if (!spaces) return rpcError(res, 503, -32000, 'The server has no usable MEMORY_SPACES setting');
    const space = findSpace(spaces, req.headers.authorization);
    if (!space) {
      res.set('WWW-Authenticate', 'Bearer');
      return rpcError(res, 401, -32000, 'Missing or wrong bearer token');
    }
    // The SDK hands req.auth to the function above.
    req.auth = { token: '', clientId: space, scopes: [], extra: { memory: createMemory(() => createStore(req, space)) } };
    next();
  });

  app.post('/mcp', express.json({ limit: '64kb' }), (req, res) => handleMcp(req, res, req.body));

  // GET would open a long-lived stream and DELETE ends a session. This server has neither.
  app.all('/mcp', (req, res) => {
    res.set('Allow', 'POST');
    rpcError(res, 405, -32000, 'Use POST');
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.too.large') return rpcError(res, 413, -32000, 'Request is too large');
    if (err.status >= 400 && err.status < 500) return rpcError(res, 400, -32700, 'Body is not valid JSON');
    console.error('Request failed:', describeError(err));
    rpcError(res, 500, -32603, 'Internal error');
  });

  return app;
}

module.exports = { createApp };
