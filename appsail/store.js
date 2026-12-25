'use strict';

// The only file that talks to Catalyst. Table MemoryNotes has one row per revision of a note.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const TABLE = 'MemoryNotes';
const COLUMNS = 'note_id, rev, note_text, note_tags, updated_at';
const MARKER_REV = 1000000; // the last "revision" of a forgotten note. It has no text.
const UNLISTED = '-'; // in listed_in, for old revisions and markers. No space can have this name.
const CALL_TIMEOUT_MS = 8000;
const TRIES = 3;

// ZCQL has no bound parameters. So nothing goes into a query unless it fits one of these.
const SAFE = {
  space: /^[a-z0-9][a-z0-9-]{0,31}$/,
  id: /^[0-9a-f]{32}$/,
  word: /^[\p{L}\p{N}\p{M}]{1,50}$/u,
  tag: /^[a-z0-9-]{1,24}$/,
  int: /^\d{1,7}$/,
};
function safe(kind, value) {
  if (!SAFE[kind].test(String(value))) throw new Error(`Unsafe ${kind} for ZCQL`);
  return String(value);
}

const revKey = (id, rev) => `${safe('id', id)}.${rev === MARKER_REV ? 'end' : safe('int', rev)}`;
const isBusy = (err) => err?.statusCode === 429 || err?.code === 'TOO_MANY_REQUESTS';
const isDuplicate = (err) => err?.code === 'DUPLICATE_VALUE';

// SDK calls have no timeout of their own. Catalyst can answer 429 to a call that it did not run.
async function call(run) {
  for (let attempt = 1; ; attempt++) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Data Store did not answer in time')), CALL_TIMEOUT_MS);
    });
    try {
      return await Promise.race([run(), timeout]);
    } catch (err) {
      if (!isBusy(err) || attempt === TRIES) throw err;
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, (0.5 + Math.random()) * 200 * attempt));
  }
}

// Numbers come back as strings.
const toNote = (row) => ({
  id: row.note_id,
  revision: Number(row.rev),
  text: row.note_text,
  tags: (row.note_tags || '').split(',').filter(Boolean),
  updatedAt: Number(row.updated_at),
});

async function createStore(req, spaceName) {
  const space = safe('space', spaceName);
  // Admin scope: MCP clients send our own token, so there is no signed-in Catalyst user.
  // app.js has checked the token by now, and every query below is limited to its space.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  const query = async (zcql) =>
    ((await call(() => datastore.executeZCQLQuery(zcql))) || []).map((row) => row[TABLE]);
  const insertRow = (row) => call(() => datastore.table(TABLE).insertRow(row));
  const inNote = (id) => `space_id = '${space}' AND note_id = '${safe('id', id)}'`;

  return {
    async countNotes() {
      const [row] = await query(`SELECT COUNT(ROWID) FROM ${TABLE} WHERE listed_in = '${space}'`);
      return Number(row?.['COUNT(ROWID)'] ?? 0);
    },

    async exists(id) {
      return (await query(`SELECT rev FROM ${TABLE} WHERE ${inNote(id)} LIMIT 1`)).length > 0;
    },

    // The newest revision, or null if there is none or the note was forgotten.
    async newest(id) {
      const [row] = await query(`SELECT ${COLUMNS} FROM ${TABLE} WHERE ${inNote(id)} ORDER BY rev DESC LIMIT 1`);
      return row && Number(row.rev) !== MARKER_REV ? toNote(row) : null;
    },

    // rev_key is unique, so one insert per revision number can succeed.
    insert: ({ id, revision, text, tags, writeToken, updatedAt }) => insertRow({
      rev_key: revKey(id, revision),
      space_id: space,
      listed_in: space,
      note_id: id,
      rev: revision,
      note_text: text,
      note_tags: `,${tags.join(',')},`, // commas on both sides, so a whole tag can be found
      write_token: writeToken,
      updated_at: updatedAt,
    }),

    async ownerOf(id, revision) {
      const [row] = await query(`SELECT write_token FROM ${TABLE} WHERE rev_key = '${revKey(id, revision)}' LIMIT 1`);
      return row ? row.write_token : null;
    },

    // In ZCQL the LIKE wildcard is *, not %.
    async find({ words, tag, start, limit }) {
      const where = [`listed_in = '${space}'`];
      if (tag) where.push(`note_tags LIKE '*,${safe('tag', tag)},*'`);
      for (const word of words) where.push(`note_text LIKE '*${safe('word', word)}*'`);
      const notes = (await query(`SELECT ${COLUMNS} FROM ${TABLE} WHERE ${where.join(' AND ')} ` +
        `ORDER BY updated_at DESC LIMIT ${safe('int', start)}, ${safe('int', limit)}`)).map(toNote);
      if (!notes.length) return [];
      // listed_in is only a shortcut: a crash can leave an old revision listed. What counts is
      // whether the next revision, or the marker of a forgotten note, exists.
      const later = notes.flatMap(({ id, revision }) => [revKey(id, revision + 1), revKey(id, MARKER_REV)]);
      const found = new Set((await query(
        `SELECT rev_key FROM ${TABLE} WHERE rev_key IN (${later.map((key) => `'${key}'`).join(',')}) LIMIT 300`)).map((row) => row.rev_key));
      return notes.filter(({ id, revision }) => !found.has(revKey(id, revision + 1)) && !found.has(revKey(id, MARKER_REV)));
    },

    // Two of these at once do no harm: an old revision never becomes new again.
    retireBefore: (id, revision) =>
      query(`UPDATE ${TABLE} SET listed_in = '${UNLISTED}' WHERE ${inNote(id)} AND rev < ${safe('int', revision)}`),

    async insertMarker(id) {
      try {
        await insertRow({
          rev_key: revKey(id, MARKER_REV), space_id: space, listed_in: UNLISTED, note_id: id, rev: MARKER_REV,
          note_tags: ',', write_token: '-', updated_at: Date.now(),
        });
      } catch (err) {
        if (!isDuplicate(err)) throw err; // a duplicate means that the marker is there
      }
    },

    // One DELETE can leave rows behind, so repeat it until a SELECT finds none.
    async deleteRevisions(id) {
      const rows = `FROM ${TABLE} WHERE ${inNote(id)} AND rev < ${MARKER_REV}`;
      for (let round = 0; round < 5; round++) {
        if (!(await query(`SELECT ROWID ${rows} LIMIT 1`)).length) return true;
        await query(`DELETE ${rows}`);
      }
      return !(await query(`SELECT ROWID ${rows} LIMIT 1`)).length;
    },
  };
}

module.exports = { createStore };
