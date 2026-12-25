'use strict';

// A small stand-in for the Catalyst Data Store API. The tests point the real SDK at it, so they
// check the requests that the SDK sends. It copies what was seen on a live project: numbers come
// back as strings, "=" and LIKE ignore case but unique columns do not, LIMIT starts at 1, a query
// returns 300 rows at most, a DELETE removes 300 at most, a long Var Char is not refused, and an
// UPDATE finds its rows first and writes them later. It is not proof of how the live service behaves.
//
// The tables come from the README, so a wrong column there fails the tests.
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

function tablesFromReadme() {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
  const tables = {};
  for (const [, name, body] of readme.matchAll(/^ *`(\w+)`\n\n((?: *\|.*\n)+)/gm)) {
    const columns = {};
    for (const [, column, type, max, settings] of body.matchAll(/\| `(\w+)` \| ([A-Za-z ]+?)(?:, (\d+))? \|(.*)\|/g)) {
      columns[column] = { type, max: Number(max) || Infinity, unique: /Is Unique/.test(settings), mandatory: /Is Mandatory/.test(settings) };
    }
    tables[name] = { columns, rows: [] };
  }
  return tables;
}

const plain = (text) => String(text).normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
const fail = (status, error_code, message) => { throw { status, error_code, message }; };

// One token at a time: a quoted string, a word, a number or a sign.
const tokenize = (sql) => sql.match(/'(?:''|[^'])*'|[A-Za-z_]\w*(?:\(\w+\))?|\d+|<=|>=|\S/g) || [];

function parseWhere(tokens, table) {
  const tests = [];
  const value = (token) => (token[0] === "'" ? token.slice(1, -1).replaceAll("''", "'") : Number(token));
  const column = (name) => (name === 'ROWID' || table.columns[name] ? name : fail(400, 'INVALID_QUERY', `Unknown column ${name}`));
  while (tokens.length && !['ORDER', 'LIMIT'].includes(tokens[0])) {
    if (tests.length && tokens.shift() !== 'AND') fail(400, 'INVALID_QUERY', 'Expected AND');
    const name = column(tokens.shift());
    const operator = tokens.shift();
    if (operator === 'IN') {
      if (tokens.shift() !== '(') fail(400, 'INVALID_QUERY', 'Expected (');
      const list = [];
      for (let t = tokens.shift(); t !== ')'; t = tokens.shift()) if (t !== ',') list.push(plain(value(t)));
      tests.push((row) => list.includes(plain(row[name])));
    } else if (operator === 'LIKE') {
      const pattern = plain(value(tokens.shift())).replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
      const regex = new RegExp(`^${pattern}$`, 's');
      tests.push((row) => row[name] != null && regex.test(plain(row[name])));
    } else {
      const wanted = value(tokens.shift());
      const compare = {
        '=': (v) => (typeof wanted === 'number' ? Number(v) === wanted : plain(v) === plain(wanted)),
        '<': (v) => Number(v) < wanted, '<=': (v) => Number(v) <= wanted,
        '>': (v) => Number(v) > wanted, '>=': (v) => Number(v) >= wanted,
      }[operator] || fail(400, 'INVALID_QUERY', `Unknown operator ${operator}`);
      tests.push((row) => row[name] != null && compare(row[name]));
    }
  }
  if (tests.length > 5) fail(400, 'INVALID_QUERY', 'More than five conditions');
  return (row) => tests.every((test) => test(row));
}

async function runQuery(sql, tables) {
  const tokens = tokenize(sql);
  const find = (name) => tables[name] || fail(404, 'INVALID_ID', 'No such resource with the given id exists');
  const expect = (word) => { if (tokens.shift() !== word) fail(400, 'INVALID_QUERY', `Expected ${word}: ${sql}`); };
  const verb = tokens.shift();
  const wrap = (name, row) => ({ [name]: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v ?? null])) });

  if (verb === 'SELECT') {
    const columns = [];
    for (let t = tokens.shift(); t !== 'FROM'; t = tokens.shift()) if (t !== ',') columns.push(t);
    const name = tokens.shift();
    const table = find(name);
    for (const c of columns) if (!/^(COUNT\(ROWID\)|ROWID)$/.test(c) && !table.columns[c]) fail(400, 'INVALID_QUERY', `Unknown column ${c}`);
    let rows = table.rows;
    if (tokens[0] === 'WHERE') { tokens.shift(); rows = rows.filter(parseWhere(tokens, table)); }
    if (columns[0] === 'COUNT(ROWID)') return [{ [name]: { 'COUNT(ROWID)': String(rows.length) } }];
    if (tokens[0] === 'ORDER') {
      tokens.shift(); expect('BY');
      const by = tokens.shift();
      const sign = tokens.shift() === 'DESC' ? -1 : 1;
      rows = [...rows].sort((a, b) => sign * (Number(a[by]) - Number(b[by])));
    }
    let start = 1;
    let count = 300;
    if (tokens[0] === 'LIMIT') {
      tokens.shift();
      count = Number(tokens.shift());
      if (tokens[0] === ',') { tokens.shift(); start = Math.max(1, count); count = Number(tokens.shift()); }
      if (count > 300) fail(400, 'INVALID_QUERY', 'ZCQL CANNOT HAVE MORE THAN 300 ROWS in LIMIT');
    }
    if (tokens.length) fail(400, 'INVALID_QUERY', `Left over: ${tokens.join(' ')}`);
    return rows.slice(start - 1, start - 1 + count).map((row) => wrap(name, Object.fromEntries(columns.map((c) => [c, row[c]]))));
  }
  if (verb === 'DELETE') {
    expect('FROM');
    const name = tokens.shift();
    const table = find(name);
    expect('WHERE');
    const gone = table.rows.filter(parseWhere(tokens, table)).slice(0, 300);
    table.rows = table.rows.filter((row) => !gone.includes(row));
    return [{ [name]: { DELETED_ROWS_COUNT: gone.length } }];
  }
  if (verb === 'UPDATE') {
    const name = tokens.shift();
    const table = find(name);
    expect('SET');
    const changes = {};
    while (tokens[0] !== 'WHERE') {
      const column = tokens.shift();
      if (column === ',') continue;
      if (!table.columns[column]) fail(400, 'INVALID_QUERY', `Unknown column ${column}`);
      expect('=');
      const value = tokens.shift();
      changes[column] = value[0] === "'" ? value.slice(1, -1) : Number(value);
    }
    expect('WHERE');
    const rows = table.rows.filter(parseWhere(tokens, table));
    await new Promise(setImmediate); // a conditional UPDATE is not a lock
    for (const row of rows) Object.assign(row, changes);
    return rows.map((row) => wrap(name, row));
  }
  return fail(400, 'INVALID_QUERY', sql);
}

function insert(table, input) {
  for (const column of Object.keys(input)) if (!table.columns[column]) fail(400, 'INVALID_INPUT', `Unknown column ${column}`);
  // Row IDs are not in the order of insertion.
  const row = { ROWID: String(crypto.randomInt(1e12, 9e12)) };
  for (const [name, { type, max, unique, mandatory }] of Object.entries(table.columns)) {
    let value = input[name] ?? null;
    if (value === null && mandatory) fail(403, 'MANDATORY_MISSING', name);
    if (value !== null && /Int/.test(type) && !Number.isInteger(value)) fail(400, 'INVALID_INPUT', name);
    if (typeof value === 'string') value = value.slice(0, max);
    if (unique && table.rows.some((other) => other[name] === value)) fail(409, 'DUPLICATE_VALUE', `Duplicate value for ${name}`);
    row[name] = value;
  }
  table.rows.push(row);
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? null : String(v)]));
}

async function startFakeCatalyst() {
  // before(call): return true when you answered yourself. dropReply(call): do the work, then cut
  // the connection instead of answering.
  const fake = { tables: tablesFromReadme(), queries: [], requests: [], before: null, dropReply: null };

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const call = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
    call.reply = (status, data) => {
      if (fake.dropReply?.(call)) return req.socket.resetAndDestroy();
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: status < 300 ? 'success' : 'failure', data }));
    };
    fake.requests.push(call);
    if (fake.before && (await fake.before(call))) return;
    try {
      if (req.headers.authorization !== 'Zoho-oauthtoken fake-admin-token') fail(401, 'INVALID_TOKEN', 'Not the admin token');
      if (req.url.endsWith('/query')) {
        fake.queries.push(call.body.query);
        return call.reply(200, await runQuery(call.body.query, fake.tables));
      }
      const table = fake.tables[/\/table\/(\w+)\/row$/.exec(req.url)?.[1]];
      if (!table) fail(404, 'INVALID_ID', 'No such resource with the given id exists');
      if (req.method !== 'POST') fail(405, 'METHOD', 'Unsupported');
      return call.reply(200, call.body.map((row) => insert(table, row)));
    } catch (err) {
      if (!err.error_code) console.log('fake failed', err);
      return call.reply(err.status || 500, { error_code: err.error_code || 'FAKE', message: err.message });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The SDK reads its API address from this variable.
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.reset = () => {
    for (const table of Object.values(fake.tables)) table.rows = [];
    fake.queries.length = 0;
    fake.requests.length = 0;
    fake.before = null;
    fake.dropReply = null;
  };
  fake.stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return fake;
}

// What Catalyst adds to each request before it reaches your code.
const catalystHeaders = {
  'x-zc-projectid': '1',
  'x-zc-project-key': 'test',
  'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'fake-admin-token',
  'x-zc-user-type': 'admin',
};

module.exports = { startFakeCatalyst, catalystHeaders };
