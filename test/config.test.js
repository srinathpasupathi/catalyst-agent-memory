'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const lock = require('../appsail/package-lock.json');
const pkg = require('../appsail/package.json');
const { readSpaces, findSpace } = require('../appsail/spaces');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Node 20 can install 0.0.x of these packages without an error.
test('the lockfile has 1.x of every @zcatalyst package', () => {
  const found = Object.entries(lock.packages).filter(([name]) => name.includes('node_modules/@zcatalyst/'));
  assert.ok(found.length >= 2);
  for (const [name, { version }] of found) assert.match(version, /^1\./, name);
});

test('dependencies are pinned to exact versions', () => {
  for (const version of Object.values(pkg.dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);
});

test('one bad entry in MEMORY_SPACES makes the whole setting unusable', () => {
  const ok = `home=${sha('a')}`;
  assert.equal(readSpaces(` ${ok} , work=${sha('b')},`).length, 2);
  for (const bad of [undefined, '', 'replace-me', `${ok},work=${sha('b').slice(1)}`, `Home=${sha('b')}`, `a b=${sha('b')}`,
    `-=${sha('b')}`, `x'y=${sha('b')}`, `${ok},home=${sha('b')}`, `${ok},work=${sha('a')}`, `${ok},work=plain-token`]) {
    assert.throws(() => readSpaces(bad), /MEMORY_SPACES/, String(bad));
  }
});

test('the script prints an entry that opens the space with its token', () => {
  const script = path.join(__dirname, '../scripts/new-space.js');
  const out = execFileSync(process.execPath, [script, 'home'], { encoding: 'utf8' });
  const token = /^ {2}([0-9a-f]{64})$/m.exec(out)[1];
  const spaces = readSpaces(/^ {2}(home=\S+)$/m.exec(out)[1]);
  assert.equal(findSpace(spaces, `Bearer ${token}`), 'home');
  assert.equal(findSpace(spaces, `Bearer ${sha(token)}`), null);
  assert.equal(spawnSync(process.execPath, [script, 'Not OK']).status, 1);
});
