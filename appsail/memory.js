'use strict';
// What saving, editing and forgetting mean. No Catalyst calls in here.
const crypto = require('node:crypto');
const { MemoryError } = require('./errors');

const LIMITS = {
  text: 2000, // characters in one note
  tag: 24,
  tags: 8,
  words: 3, // ZCQL takes 5 conditions in a WHERE, and the space and a tag need two of them
  word: 50,
  revisions: 100, // per note
  notes: 2000, // per space
};

// A letter with its marks is one unit in many scripts, so \p{M} belongs to the word.
// NFC, as in checkText: an accent can be part of its letter or a character after it, and LIKE sees
// two different texts. A capital I with a dot becomes i and a loose dot in lower case, so drop the dot.
const wordsIn = (text) => text.normalize('NFC').toLowerCase().replace(/i\u0307/g, 'i').match(/[\p{L}\p{N}\p{M}]+/gu) || [];

function searchWords(query) {
  const words = [...new Set(wordsIn(query))].filter((w) => w.length <= LIMITS.word).slice(0, LIMITS.words);
  if (!words.length) throw new MemoryError('Search needs at least one word or number.');
  return words;
}

// Control characters, characters that change the reading direction, and Unicode tags. People can't
// see them on a screen, but a model reads them, so they are a way to hide instructions in a note.
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/u;

function checkText(value) {
  const text = value.normalize('NFC').trim();
  if (!text) throw new MemoryError('A note needs some text.');
  // Checked here because the column would not refuse a long text by itself.
  if (text.length > LIMITS.text) throw new MemoryError(`A note can have ${LIMITS.text} characters. Save several short notes instead.`);
  if (!text.isWellFormed() || HIDDEN.test(text)) throw new MemoryError('The text has invisible control characters in it. Remove them and try again.');
  return text;
}

function checkTags(values) {
  const tags = [...new Set(values.map((tag) => tag.trim().toLowerCase()))];
  if (tags.length > LIMITS.tags) throw new MemoryError(`A note can have ${LIMITS.tags} tags.`);
  for (const tag of tags) checkTag(tag);
  return tags;
}

function checkTag(tag) {
  if (tag.length > LIMITS.tag || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(tag)) {
    throw new MemoryError(`A tag has 1 to ${LIMITS.tag} letters a to z and digits, with - between them.`);
  }
  return tag;
}

const cleanTag = (tag) => (tag === undefined ? null : checkTag(tag.trim().toLowerCase()));
const show = ({ id, revision, text, tags, updatedAt }) => ({ id, revision, text, tags, updated_at: new Date(updatedAt).toISOString() });
const randomHex = () => crypto.randomBytes(16).toString('hex');
// The same answer for a note that never existed, is gone, or belongs to another space.
const notFound = (id) => new MemoryError(`No note with id ${id}.`);

// getStore is called once, on first use, so listing the tools never touches Catalyst.
function createMemory(getStore) {
  let store;
  const open = () => (store ??= getStore());

  // Adds one revision. True when the row is ours, false when somebody else has this number.
  async function addRevision(db, row) {
    const writeToken = randomHex();
    let failure;
    try {
      await db.insert({ ...row, writeToken, updatedAt: Date.now() });
      return true;
    } catch (err) {
      failure = err;
    }
    // Look before giving up. The SDK sends a write again when the connection breaks, so a
    // duplicate error, or no answer at all, can be about our own row.
    const owner = await db.ownerOf(row.id, row.revision);
    if (owner === writeToken) return true;
    if (owner !== null) return false;
    throw failure;
  }

  return {
    async save({ text, tags = [] }) {
      const note = { id: randomHex(), revision: 1, text: checkText(text), tags: checkTags(tags) };
      const db = await open();
      // Saves that overlap can go over this by a few. It only keeps a runaway agent in check.
      if (await db.countNotes() >= LIMITS.notes) throw new MemoryError(`This space is full (${LIMITS.notes} notes). Forget some first.`);
      if (!(await addRevision(db, note))) throw new Error('A new random id was taken');
      return { saved: { id: note.id, revision: 1 } };
    },

    async search({ query, tag, limit }) {
      const words = searchWords(query);
      const wanted = cleanTag(tag);
      const notes = await (await open()).find({ words, tag: wanted, start: 1, limit });
      return { searched_for: words, notes: notes.map(show) };
    },

    async list({ tag, page, limit }) {
      const wanted = cleanTag(tag);
      const notes = await (await open()).find({ words: [], tag: wanted, start: (page - 1) * limit + 1, limit });
      return { page, notes: notes.map(show) };
    },

    // Two agents that both read revision 3 both try to add revision 4. The unique column lets one
    // of them in. The other gets the new text back and can decide what to do with it.
    async update({ id, revision, text, tags }) {
      if (text === undefined && tags === undefined) throw new MemoryError('Give a new text, new tags, or both.');
      const newText = text === undefined ? null : checkText(text);
      const newTags = tags === undefined ? null : checkTags(tags);
      const db = await open();

      const conflict = async () => {
        const now = await db.newest(id);
        if (!now) return notFound(id);
        return new MemoryError(
          `Not saved: the note is at revision ${now.revision} now, and you edited revision ${revision}. ` +
          'Merge your change into the note below and call update_note again with its revision.', { note: show(now) });
      };

      const current = await db.newest(id);
      if (!current) throw notFound(id);
      if (current.revision !== revision) throw await conflict();
      if (revision >= LIMITS.revisions) throw new MemoryError(`This note has ${LIMITS.revisions} revisions. Save the text as a new note and forget this one.`);

      const next = { id, revision: revision + 1, text: newText ?? current.text, tags: newTags ?? current.tags };
      if (!(await addRevision(db, next))) throw await conflict();

      // Did somebody forget the note while we were writing? They deleted what they saw, and our row
      // may have come after that. So look again, and take our row away.
      if (!(await db.newest(id))) {
        await db.deleteRevisions(id);
        throw notFound(id);
      }
      // Takes older revisions out of search. If this fails, find() still leaves them out.
      await db.retireBefore(id, next.revision).catch(() => {});
      return { updated: { id, revision: next.revision } };
    },

    // First a marker without any text, which hides the note at once and stops new revisions.
    // Then every row that has text. If the second part fails, calling this again finishes it.
    async forget({ id }) {
      const db = await open();
      if (!(await db.exists(id))) throw notFound(id);
      await db.insertMarker(id);
      const done = await db.deleteRevisions(id).catch(() => false);
      if (!done) throw new MemoryError('The note is hidden now, but not all of its text is deleted yet. Call forget_note again.');
      return { forgotten: { id } };
    },
  };
}

module.exports = { createMemory, searchWords, LIMITS };
