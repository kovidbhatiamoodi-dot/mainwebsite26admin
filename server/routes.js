import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { config } from './config.js';
import { COLLECTIONS, isCollection } from './schema.js';
import { db, items, users } from './db.js';
import { buildWorkbook, readWorkbook } from './excel.js';
import { validate, referencesTo, shown, festTime } from './validate.js';
import { contentChanged, plan, syncNow } from './appSync.js';
import { login, logout, requireAdmin, changePassword, hashPassword, passwordProblem } from './auth.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const collectionParam = (req, res, next) => (isCollection(req.params.collection) ? next() : res.status(404).json({ error: 'Unknown collection' }));

// ---------------------------------------------------------------- public (the website)
export const publicApi = express.Router();

publicApi.use((req, res, next) => {
  const origin = req.get('Origin');
  if (config.corsOrigins.includes('*')) res.set('Access-Control-Allow-Origin', '*');
  else if (origin && config.corsOrigins.includes(origin)) res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
  // no browser cache so admin edits and reordering show up immediately on reload
  res.set('Cache-Control', 'no-store');
  next();
});

const absolute = (req, v) => (typeof v === 'string' && v.startsWith('/') ? `${config.publicUrl || `${req.protocol}://${req.get('host')}`}${v}` : v);

/** Visible items of one collection, in order, flattened: { id, order, ...fields }. Upload paths become absolute links. */
function publicList(req, name) {
  const c = COLLECTIONS[name];
  let list = items.list(name, { visibleOnly: true });
  if (c.orderable === false) list = [...list].sort((a, b) => c.sortBy.map((k) => String(a.data[k] ?? '').localeCompare(String(b.data[k] ?? ''))).find((d) => d) || 0);
  return list.map((it, i) => {
    const out = { id: it.id, order: i };
    for (const [k, f] of Object.entries(c.fields)) if (it.data[k] !== undefined && shown(f, it.data)) out[k] = f.type === 'image' ? absolute(req, it.data[k]) : it.data[k];
    // past midnight the hours count on (00:30 -> 24:30), so the timeline keeps a late event on its own day
    for (const k of ['start', 'end']) if (c.fields[k]?.type === 'time' && out[k]) out[k] = festTime(out[k]);
    return out;
  });
}

// several collections at once, e.g. /api/public/bundle?c=days,venues,schedule (one request for a page that needs them all)
publicApi.get('/bundle', (req, res) => {
  const names = String(req.query.c ?? '').split(',').filter(isCollection);
  if (!names.length) return res.status(400).json({ error: 'Pass ?c=collection,collection' });
  const out = {};
  let updatedAt = null;
  for (const n of names) { out[n] = publicList(req, n); const t = items.lastUpdate(n); if (t && (!updatedAt || t > updatedAt)) updatedAt = t; }
  res.json({ ...out, updatedAt });
});

publicApi.get('/:collection', collectionParam, (req, res) => {
  res.json({ items: publicList(req, req.params.collection), updatedAt: items.lastUpdate(req.params.collection) });
});

// ---------------------------------------------------------------- auth
export const authApi = express.Router();
authApi.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
authApi.post('/login', wrap(login));
authApi.post('/logout', logout);
authApi.get('/me', requireAdmin, (req, res) => res.json({ user: req.user }));
authApi.post('/password', requireAdmin, wrap(changePassword));

// ---------------------------------------------------------------- admin
export const adminApi = express.Router();
adminApi.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, requireAdmin);

// A limited account reaches its own pages and image uploads, nothing else: everything is refused unless listed here.
const ROLES = { sponsors: ['sponsors', 'sponsorTiers'], events: ['events', 'days', 'venues'] };
const canSee = (user, collection) => user.role === 'all' || !!ROLES[user.role]?.includes(collection);
adminApi.use((req, res, next) => {
  if (req.user.role === 'all') return next();
  const [, first, collection] = req.path.split('/');
  if (first === 'schema' || first === 'stats' || first === 'upload' || (first === 'c' && canSee(req.user, collection)) || (first === 'app-sync' && req.user.role === 'events')) return next();
  res.status(403).json({ error: `This login can only edit ${req.user.role}` });
});

adminApi.get('/schema', (req, res) => res.json({ collections: Object.fromEntries(Object.entries(COLLECTIONS).filter(([n]) => canSee(req.user, n))) }));

// item counts for the dashboard
adminApi.get('/stats', (req, res) => {
  res.json(Object.fromEntries(Object.keys(COLLECTIONS).filter((n) => canSee(req.user, n)).map((n) => { const l = items.list(n); return [n, { total: l.length, hidden: l.filter((i) => i.hidden).length, updatedAt: items.lastUpdate(n) }]; })));
});

// --- uploads
const TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif', 'image/svg+xml': '.svg' };
fs.mkdirSync(config.uploadsDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadsDir,
    filename: (req, file, cb) => cb(null, `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}${TYPES[file.mimetype]}`),
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(TYPES[file.mimetype] ? null : Object.assign(new Error('Only PNG, JPG, WebP, GIF, AVIF or SVG images'), { status: 400 }), !!TYPES[file.mimetype]),
});
// the first bytes must match the claimed type (a renamed .exe is refused)
function sniff(file) {
  const b = Buffer.alloc(32);
  const fd = fs.openSync(file.path, 'r'); fs.readSync(fd, b, 0, 32, 0); fs.closeSync(fd);
  const hex = b.toString('hex'), ascii = b.toString('latin1');
  switch (file.mimetype) {
    case 'image/png': return hex.startsWith('89504e47');
    case 'image/jpeg': return hex.startsWith('ffd8ff');
    case 'image/gif': return ascii.startsWith('GIF8');
    case 'image/webp': return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP';
    case 'image/avif': return ascii.slice(4, 8) === 'ftyp';
    case 'image/svg+xml': return /<svg|<\?xml/i.test(fs.readFileSync(file.path, 'utf8').slice(0, 1000));
    default: return false;
  }
}
adminApi.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  if (!sniff(req.file)) { fs.rmSync(req.file.path, { force: true }); return res.status(400).json({ error: 'That file is not the image it claims to be' }); }
  res.json({ url: `/uploads/${path.basename(req.file.path)}` });
});

// --- users
adminApi.get('/users', (req, res) => res.json({ users: users.list() }));
adminApi.post('/users', wrap(async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase(), name = String(req.body?.name ?? '').trim().slice(0, 100);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email' });
  const p = passwordProblem(req.body?.password);
  if (p) return res.status(400).json({ error: p });
  if (users.byEmail(email)) return res.status(409).json({ error: 'That email already has an account' });
  const id = users.create(email, name, await hashPassword(req.body.password), Object.hasOwn(ROLES, req.body?.role ?? '') ? req.body.role : 'all');
  res.status(201).json({ id });
}));
adminApi.delete('/users/:id', (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ error: "You can't delete your own account" });
  if (!users.remove(req.params.id)) return res.status(404).json({ error: 'No such user' });
  res.json({ ok: true });
});

// --- the app's event list: what differs, and making it match
adminApi.get('/app-sync', wrap(async (req, res) => res.json(await plan())));
adminApi.post('/app-sync', wrap(async (req, res) => res.json(await syncNow())));

// --- content
// once a change has been saved, send it to the app too (when APP_SYNC=auto)
adminApi.use('/c/:collection', (req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 300) contentChanged(req.params.collection); });
  next();
});
adminApi.get('/c/:collection', collectionParam, (req, res) => res.json({ items: items.list(req.params.collection) }));

adminApi.post('/c/:collection', collectionParam, (req, res) => {
  const { data, errors } = validate(req.params.collection, req.body?.data);
  if (errors) return res.status(422).json({ error: 'Some fields need fixing', errors });
  res.status(201).json({ item: items.create(req.params.collection, data, { hidden: !!req.body?.hidden, user: req.user.email }) });
});

adminApi.put('/c/:collection/:id', collectionParam, (req, res) => {
  const { collection, id } = req.params;
  if (!items.exists(collection, id)) return res.status(404).json({ error: 'Not found' });
  const { data, errors } = validate(collection, req.body?.data, id);
  if (errors) return res.status(422).json({ error: 'Some fields need fixing', errors });
  res.json({ item: items.update(collection, id, data, { hidden: req.body?.hidden, user: req.user.email }) });
});

// show / hide without re-sending the fields
adminApi.patch('/c/:collection/:id', collectionParam, (req, res) => {
  const { collection, id } = req.params;
  const cur = items.get(collection, id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  res.json({ item: items.update(collection, id, cur.data, { hidden: !!req.body?.hidden, user: req.user.email }) });
});

adminApi.delete('/c/:collection/:id', collectionParam, (req, res) => {
  const { collection, id } = req.params;
  const refs = referencesTo(collection, id);
  if (refs.length) return res.status(409).json({ error: `Still used by ${refs.map((r) => `${r.count} in ${r.label}`).join(', ')}. Change or delete those first.` });
  if (!items.remove(collection, id)) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

adminApi.post('/c/:collection/reorder', collectionParam, (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return res.status(400).json({ error: 'ids must be a list' });
  items.reorder(req.params.collection, ids);
  res.json({ items: items.list(req.params.collection) });
});

// --- Excel: a template (or an export of what is there now) to fill in, and the import of a filled-in file
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
adminApi.get('/c/:collection/excel', collectionParam, wrap(async (req, res) => {
  const withData = req.query.data === '1';
  const buf = await buildWorkbook(req.params.collection, { withData });
  const name = `${req.params.collection}-${withData ? 'export' : 'template'}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  res.set({ 'Content-Type': XLSX, 'Content-Disposition': `attachment; filename="${name}"` }).send(Buffer.from(buf));
}));

const sheetUpload = multer({
  storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, /\.xlsx$/i.test(file.originalname)),
});
// ?dryRun=1 only checks and reports; without it the rows are saved, all or nothing (any row with a problem: nothing is saved)
adminApi.post('/c/:collection/import', collectionParam, sheetUpload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose an .xlsx file (Excel). Save .xls or .csv files as .xlsx first.' });
  if (req.file.buffer.subarray(0, 2).toString('latin1') !== 'PK') return res.status(400).json({ error: 'That is not an .xlsx file' });
  const { collection } = req.params;
  const { rows, problems } = await readWorkbook(collection, req.file.buffer);
  const summary = { create: rows.filter((r) => r.action === 'create').length, update: rows.filter((r) => r.action === 'update').length, error: rows.filter((r) => r.action === 'error').length };
  const report = rows.map(({ data, id, ...r }) => r);
  if (problems.length) return res.status(422).json({ error: problems.join(' '), problems, rows: report, summary });
  if (req.query.dryRun === '1') return res.json({ rows: report, summary });
  if (summary.error) return res.status(422).json({ error: `${summary.error} row(s) need fixing; nothing was saved`, rows: report, summary });
  db.transaction(() => {
    for (const r of rows) {
      if (r.action === 'update') items.update(collection, r.id, r.data, { user: req.user.email });
      else items.create(collection, r.data, { user: req.user.email });
    }
  })();
  res.json({ rows: report, summary, saved: true });
}));
