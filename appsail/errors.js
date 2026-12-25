'use strict';

// A message that is safe to show to the MCP client. `details` goes along with it.
class MemoryError extends Error {
  constructor(message, details) {
    super(message);
    this.details = details;
  }
}

// Log only these fields. An SDK error can carry request headers, tokens included.
function describeError(err) {
  const { statusCode, code, message } = err || {};
  return JSON.stringify({ statusCode, code, message: String(message ?? 'no message').slice(0, 300) });
}

module.exports = { MemoryError, describeError };
