// SQLite storage: one file (data/content.db). Every content item is a row holding its fields as JSON, so a new content type
// needs no migration. Back it up by copying the file (see README: `sqlite3 content.db ".backup ..."`).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new Database(process.env.DB_FILE || path.join(config.dataDir, 'content.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS items (
    id          TEXT PRIMARY KEY,
    collection  TEXT NOT NULL,
    data        TEXT NOT NULL,              -- the fields, as JSON
    position    INTEGER NOT NULL DEFAULT 0, -- manual order within the collection (lower first)
    hidden      INTEGER NOT NULL DEFAULT 0, -- 1: kept in the admin panel, not shown on the site
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_by  TEXT
  );
  CREATE INDEX IF NOT EXISTS items_collection ON items (collection, position);

  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,            -- sha256 of the cookie value: a leaked database does not leak live sessions
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
`);

// what an account may edit: 'all', or only the 'sponsors' or the 'events' pages
if (!db.pragma('table_info(users)').some((c) => c.name === 'role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'all'");

export const newId = () => crypto.randomBytes(9).toString('base64url');
const now = () => new Date().toISOString();

// Seed default sponsor tiers once when empty so existing sponsors with legacy tier ids keep working
if (!db.prepare("SELECT 1 FROM items WHERE collection = 'sponsorTiers' LIMIT 1").get()) {
  const ins = db.prepare('INSERT INTO items (id, collection, data, position, hidden) VALUES (?, ?, ?, ?, 0)');
  const defaults = [
    ['title', { name: 'Title Sponsor', size: 'title' }],
    ['cotitle', { name: 'Co-Title Sponsors', size: 'cotitle' }],
    ['noheading', { name: 'No heading', size: 'partner', heading: 'hide' }],   // logos with no title, straight after the co-titles
    ['partner', { name: 'Partners', size: 'partner' }],
    ['media', { name: 'Media Partners', size: 'partner' }],
  ];
  db.transaction(() => defaults.forEach(([id, data], i) => ins.run(id, 'sponsorTiers', JSON.stringify(data), i + 1)))();
}

const row = (r) => r && { id: r.id, data: JSON.parse(r.data), position: r.position, hidden: !!r.hidden, updatedAt: r.updated_at, updatedBy: r.updated_by };

const q = {
  list: db.prepare('SELECT * FROM items WHERE collection = ? ORDER BY position, created_at'),
  listVisible: db.prepare('SELECT * FROM items WHERE collection = ? AND hidden = 0 ORDER BY position, created_at'),
  get: db.prepare('SELECT * FROM items WHERE collection = ? AND id = ?'),
  exists: db.prepare('SELECT 1 FROM items WHERE collection = ? AND id = ?'),
  maxPos: db.prepare('SELECT COALESCE(MAX(position), -1) AS m FROM items WHERE collection = ?'),
  insert: db.prepare('INSERT INTO items (id, collection, data, position, hidden, updated_by) VALUES (?, ?, ?, ?, ?, ?)'),
  update: db.prepare('UPDATE items SET data = ?, hidden = ?, updated_at = ?, updated_by = ? WHERE collection = ? AND id = ?'),
  setPos: db.prepare('UPDATE items SET position = ? WHERE collection = ? AND id = ?'),
  del: db.prepare('DELETE FROM items WHERE collection = ? AND id = ?'),
  lastUpdate: db.prepare('SELECT MAX(updated_at) AS t FROM items WHERE collection = ?'),
};

export const items = {
  list: (c, { visibleOnly = false } = {}) => (visibleOnly ? q.listVisible : q.list).all(c).map(row),
  get: (c, id) => row(q.get.get(c, id)),
  exists: (c, id) => !!q.exists.get(c, id),
  lastUpdate: (c) => q.lastUpdate.get(c).t,
  create(c, data, { hidden = false, user } = {}) {
    const id = newId();
    q.insert.run(id, c, JSON.stringify(data), q.maxPos.get(c).m + 1, hidden ? 1 : 0, user ?? null);   // new items go to the end
    return items.get(c, id);
  },
  update(c, id, data, { hidden, user } = {}) {
    const cur = items.get(c, id);
    if (!cur) return null;
    q.update.run(JSON.stringify(data), (hidden ?? cur.hidden) ? 1 : 0, now(), user ?? null, c, id);
    return items.get(c, id);
  },
  remove: (c, id) => q.del.run(c, id).changes > 0,
  /** Sets the order: `ids` is the wanted order of (some of) the collection's items; they take the positions those items held. */
  reorder: db.transaction((c, ids) => {
    const all = q.list.all(c);
    const want = new Set(ids);
    if (want.size !== ids.length || ids.some((id) => !all.some((r) => r.id === id))) throw Object.assign(new Error('Unknown or repeated id in the new order'), { status: 400 });
    const slots = all.filter((r) => want.has(r.id)).map((r) => r.position).sort((a, b) => a - b);
    // positions may collide (e.g. after imports): renumber the whole collection first so every slot is distinct
    if (new Set(slots).size !== slots.length) { all.forEach((r, i) => q.setPos.run(i, c, r.id)); return items.reorder(c, ids); }
    ids.forEach((id, i) => q.setPos.run(slots[i], c, id));
  }),
};

export const users = {
  count: () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
  list: () => db.prepare('SELECT id, email, name, role, created_at AS createdAt FROM users ORDER BY created_at').all(),
  byEmail: (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email),
  byId: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
  create: (email, name, hash, role = 'all') => { const id = newId(); db.prepare('INSERT INTO users (id, email, name, password_hash, role) VALUES (?, ?, ?, ?, ?)').run(id, email, name, hash, role); return id; },
  setPassword: (id, hash) => db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id),
  remove: (id) => db.prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0,
};

export const sessions = {
  create: (hash, userId, expires) => db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hash, userId, expires),
  find: (hash) => db.prepare(`SELECT u.id, u.email, u.name, u.role, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`).get(hash, now()),
  remove: (hash) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash),
  removeForUser: (userId, exceptHash = '') => db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, exceptHash),
  prune: () => db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now()),
};
