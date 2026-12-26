// All data rules live here. An entry never stores "confirmed" or "waitlisted":
// the first <slot_limit> entries by join order are confirmed, the rest wait.
// So capacity cannot be exceeded, and a freed slot is filled the instant it opens.
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');

const MAX_ENTRIES = 2000;

class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const clean = (v, max) =>
  String(v ?? '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);

// "  Priya  S " and "priya s" are the same person.
const nameKey = (name) => name.normalize('NFKC').toLowerCase();

function parseLimit(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ENTRIES)
    throw new AppError(400, `Slot limit must be a whole number from 1 to ${MAX_ENTRIES}.`);
  return n;
}

function requireName(v) {
  const name = clean(v, 60);
  if (!name) throw new AppError(400, 'Enter your name.');
  return name;
}

function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 10000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS lists (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, details TEXT NOT NULL,
      slot_limit INTEGER CHECK (slot_limit > 0), admin_key TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS organizers (
      list_id TEXT NOT NULL REFERENCES lists(id), user TEXT NOT NULL,
      PRIMARY KEY (list_id, user)
    );
    CREATE TABLE IF NOT EXISTS entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      list_id TEXT NOT NULL REFERENCES lists(id),
      owner TEXT NOT NULL,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      UNIQUE (list_id, owner),
      UNIQUE (list_id, name_key)
    );
  `);
  const q = (sql) => db.prepare(sql);
  const newId = (bytes) => randomBytes(bytes).toString('base64url');

  // Takes the write lock up front, so check-then-write is safe even across processes.
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  function getList(id) {
    const list = q('SELECT * FROM lists WHERE id = ?').get(id);
    if (!list) throw new AppError(404, 'This list does not exist.');
    return list;
  }
  const entriesOf = (id) => q('SELECT * FROM entries WHERE list_id = ? ORDER BY seq').all(id);
  const isOrganizer = (id, user) => !!q('SELECT 1 FROM organizers WHERE list_id = ? AND user = ?').get(id, user);
  const bump = (id) => q('UPDATE lists SET version = version + 1 WHERE id = ?').run(id);
  const nameTaken = () => new AppError(409, 'That name is already on the list. If it is someone else, add an initial.');

  function ownEntry(listId, entryId, user) {
    const e = q('SELECT * FROM entries WHERE id = ? AND list_id = ?').get(entryId, listId);
    if (!e) throw new AppError(404, 'That entry is no longer on the list.');
    if (e.owner !== user) throw new AppError(403, 'You can only change your own entry.');
    return e;
  }

  return {
    create(user, { title, details, limit }) {
      const t = clean(title, 100);
      if (!t) throw new AppError(400, 'Give the list a title.');
      const slot = parseLimit(limit);
      const id = newId(9);
      return tx(() => {
        q('INSERT INTO lists (id, title, details, slot_limit, admin_key) VALUES (?,?,?,?,?)')
          .run(id, t, clean(details, 300), slot, newId(18));
        q('INSERT INTO organizers VALUES (?,?)').run(id, user);
        return id;
      });
    },

    // Idempotent: repeating a join (double tap, retry) returns the same entry.
    join(listId, user, rawName) {
      const name = requireName(rawName);
      return tx(() => {
        getList(listId);
        if (q('SELECT 1 FROM entries WHERE list_id = ? AND owner = ?').get(listId, user))
          return { already: true };
        if (q('SELECT 1 FROM entries WHERE list_id = ? AND name_key = ?').get(listId, nameKey(name)))
          throw nameTaken();
        if (q('SELECT COUNT(*) AS n FROM entries WHERE list_id = ?').get(listId).n >= MAX_ENTRIES)
          throw new AppError(409, 'This list is full.');
        q('INSERT INTO entries (id, list_id, owner, name, name_key, joined_at) VALUES (?,?,?,?,?,?)')
          .run(newId(9), listId, user, name, nameKey(name), new Date().toISOString());
        bump(listId);
        return { already: false };
      });
    },

    rename(listId, entryId, user, rawName) {
      const name = requireName(rawName);
      tx(() => {
        getList(listId);
        ownEntry(listId, entryId, user);
        if (q('SELECT 1 FROM entries WHERE list_id = ? AND name_key = ? AND id <> ?').get(listId, nameKey(name), entryId))
          throw nameTaken();
        q('UPDATE entries SET name = ?, name_key = ? WHERE id = ?').run(name, nameKey(name), entryId);
        bump(listId);
      });
    },

    leave(listId, entryId, user) {
      tx(() => {
        getList(listId);
        ownEntry(listId, entryId, user);
        q('DELETE FROM entries WHERE id = ?').run(entryId);
        bump(listId);
      });
    },

    setLimit(listId, user, rawLimit) {
      const limit = parseLimit(rawLimit);
      tx(() => {
        const list = getList(listId);
        if (!isOrganizer(listId, user)) throw new AppError(403, 'Only the organizer can change the limit.');
        const count = entriesOf(listId).length;
        const confirmed = list.slot_limit === null ? count : Math.min(count, list.slot_limit);
        if (limit !== null && limit < confirmed)
          throw new AppError(409, `${confirmed} people are already confirmed, so the limit cannot go below that.`);
        q('UPDATE lists SET slot_limit = ? WHERE id = ?').run(limit, listId);
        bump(listId);
      });
    },

    claim(listId, user, key) {
      if (getList(listId).admin_key !== key) throw new AppError(403, 'That organizer link is not valid.');
      q('INSERT OR IGNORE INTO organizers VALUES (?,?)').run(listId, user);
    },

    version: (id) => q('SELECT version FROM lists WHERE id = ?').get(id)?.version,

    // What one particular viewer sees. Owner ids are never sent to clients.
    view(listId, user) {
      db.exec('BEGIN'); // one consistent read
      try {
        const list = getList(listId);
        const organizer = isOrganizer(listId, user);
        const all = entriesOf(listId).map((e) => ({ id: e.id, name: e.name, joinedAt: e.joined_at, mine: e.owner === user }));
        const cut = list.slot_limit ?? all.length;
        return {
          id: list.id, title: list.title, details: list.details, limit: list.slot_limit,
          version: list.version, organizer,
          ...(organizer && { adminKey: list.admin_key }),
          confirmed: all.slice(0, cut), waitlist: all.slice(cut),
        };
      } finally {
        db.exec('COMMIT');
      }
    },

    close: () => db.close(),
  };
}

module.exports = { openStore, AppError };
