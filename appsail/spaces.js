'use strict';
const crypto = require('node:crypto');

// Lower case only: "=" in ZCQL ignores upper and lower case, so Work and work would share notes.
const SPACE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

// MEMORY_SPACES looks like "home=<sha256 of a token>,work=<sha256 of another token>".
// One wrong entry closes the whole server. Guessing what it meant could mix up two spaces.
function readSpaces(text) {
  const spaces = (text || '').split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [, name, hash] = /^([^=]+)=([0-9a-f]{64})$/.exec(part) || [];
    if (!name || !SPACE_NAME.test(name)) throw new Error('MEMORY_SPACES must look like name=sha256,name=sha256');
    return { name, hash: Buffer.from(hash, 'hex') };
  });
  if (!spaces.length) throw new Error('MEMORY_SPACES is empty');
  if (new Set(spaces.map((s) => s.name)).size !== spaces.length) throw new Error('MEMORY_SPACES has a name twice');
  if (new Set(spaces.map((s) => s.hash.toString('hex'))).size !== spaces.length) throw new Error('MEMORY_SPACES has a token twice');
  return spaces;
}

// Returns the name of the space this Authorization header opens, or null.
function findSpace(spaces, authorization) {
  const token = /^Bearer +(\S+)$/i.exec(authorization || '')?.[1];
  if (!token) return null;
  const given = crypto.createHash('sha256').update(token).digest();
  return spaces.find((space) => crypto.timingSafeEqual(space.hash, given))?.name ?? null;
}

module.exports = { SPACE_NAME, readSpaces, findSpace };
