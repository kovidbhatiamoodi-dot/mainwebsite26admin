// Admin accounts: scrypt password hashes, and opaque session tokens in an httpOnly cookie (only their sha256 is stored).
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';
import { users, sessions } from './db.js';

const scrypt = promisify(crypto.scrypt);
export const COOKIE = 'mi_admin';
export const MIN_PASSWORD = 10;

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
export async function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const key = await scrypt(pw, Buffer.from(salt, 'base64'), 64);
  const want = Buffer.from(hash, 'base64');
  return want.length === key.length && crypto.timingSafeEqual(key, want);
}
// compared against when the email is unknown, so a wrong email takes as long as a wrong password
const DUMMY = await hashPassword(crypto.randomBytes(12).toString('hex'));

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const cookieOpts = () => ({ httpOnly: true, sameSite: 'strict', secure: config.production, path: '/', maxAge: config.sessionDays * 864e5 });

export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters`;
  if (pw.length > 200) return 'Password is too long';
  return null;
}

// --- login throttling: 10 failed attempts per IP (and per email) per 15 minutes
const fails = new Map();
const WINDOW = 15 * 60e3, LIMIT = 10;
const tooMany = (k) => { const f = fails.get(k); return !!f && f.until > Date.now() && f.n >= LIMIT; };
const fail = (k) => { const f = fails.get(k); if (!f || f.until < Date.now()) fails.set(k, { n: 1, until: Date.now() + WINDOW }); else f.n++; };
setInterval(() => { const t = Date.now(); for (const [k, f] of fails) if (f.until < t) fails.delete(k); sessions.prune(); }, 10 * 60e3).unref();

export async function login(req, res) {
  const email = String(req.body?.email ?? '').trim().toLowerCase(), password = String(req.body?.password ?? '');
  const keys = [`ip:${req.ip}`, `em:${email}`];
  if (keys.some(tooMany)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const user = email && users.byEmail(email);
  const ok = await checkPassword(password, user ? user.password_hash : DUMMY);
  if (!user || !ok) { keys.forEach(fail); return res.status(401).json({ error: 'Wrong email or password' }); }
  keys.forEach((k) => fails.delete(k));
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.create(sha(token), user.id, new Date(Date.now() + config.sessionDays * 864e5).toISOString());
  res.cookie(COOKIE, token, cookieOpts());
  res.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
}

export function logout(req, res) {
  const t = req.cookies?.[COOKIE];
  if (t) sessions.remove(sha(t));
  res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
  res.json({ ok: true });
}

/** Middleware: requires a signed-in admin. Also requires the X-Admin header on writes, which a cross-site form cannot send (CSRF). */
export function requireAdmin(req, res, next) {
  const t = req.cookies?.[COOKIE];
  const s = t && sessions.find(sha(t));
  if (!s) return res.status(401).json({ error: 'Not signed in' });
  if (req.method !== 'GET' && req.get('X-Admin') !== '1') return res.status(403).json({ error: 'Missing X-Admin header' });
  req.user = { id: s.id, email: s.email, name: s.name, role: s.role };
  req.sessionHash = sha(t);
  next();
}

export async function changePassword(req, res) {
  const { current, next: pw } = req.body ?? {};
  const user = users.byId(req.user.id);
  if (!(await checkPassword(String(current ?? ''), user.password_hash))) return res.status(400).json({ error: 'Current password is wrong' });
  const p = passwordProblem(pw);
  if (p) return res.status(400).json({ error: p });
  users.setPassword(user.id, await hashPassword(pw));
  sessions.removeForUser(user.id, req.sessionHash);   // sign out everywhere else
  res.json({ ok: true });
}

/** On start: with no admin yet, create one from ADMIN_EMAIL / ADMIN_PASSWORD in .env. */
export async function bootstrapAdmin() {
  if (users.count() > 0 || !config.bootstrapAdmin) return;
  const { email, password } = config.bootstrapAdmin;
  const p = passwordProblem(password);
  if (p) { console.error(`[admin] ADMIN_PASSWORD rejected: ${p}`); return; }
  users.create(email.toLowerCase(), 'Admin', await hashPassword(password));
  console.log(`[admin] created the first admin account: ${email}. You can remove ADMIN_PASSWORD from .env now.`);
}
