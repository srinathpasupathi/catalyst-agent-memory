'use strict';
// Makes a token for one memory space. Only its hash goes into the config.
const crypto = require('node:crypto');
const { SPACE_NAME } = require('../appsail/spaces');

const name = process.argv[2] || '';
if (!SPACE_NAME.test(name)) {
  console.error('Usage: npm run new-space -- NAME   (lower case letters, digits and -, 1 to 32 characters)');
  process.exit(1);
}
const token = crypto.randomBytes(32).toString('hex');
console.log(`Token, for the MCP client only. It is not shown again:\n  ${token}\n`);
console.log(`Entry for MEMORY_SPACES in appsail/app-config.json:\n  ${name}=${crypto.createHash('sha256').update(token).digest('hex')}`);
