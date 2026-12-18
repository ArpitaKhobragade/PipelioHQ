import crypto from 'node:crypto';
import { APP_SECRET, PUBLIC_URL } from './config.js';
import { query, one } from './db.js';

const TTL = 30 * 24 * 3600 * 1000;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const h = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(h, Buffer.from(hash, 'hex'));
}
const sign = (s) => crypto.createHmac('sha256', APP_SECRET).update(s).digest('base64url');
export function makeToken(userId) {
  const body = `${userId}.${Date.now() + TTL}`;
  return `${body}.${sign(body)}`;
}
export function readToken(tok) {
  const parts = String(tok || '').split('.');
  if (parts.length !== 3) return null;
  const body = `${parts[0]}.${parts[1]}`;
  const a = Buffer.from(sign(body)), b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(parts[1]) < Date.now()) return null;
  return Number(parts[0]);
}
export function parseCookies(h) {
  const out = {};
  for (const p of String(h || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}
export function setSessionCookie(res, userId) {
  const secure = PUBLIC_URL.startsWith('https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `ff_session=${makeToken(userId)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TTL / 1000}${secure}`);
}
export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'ff_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}

export async function requireAuth(req, res, next) {
  const id = readToken(parseCookies(req.headers.cookie).ff_session);
  const user = id ? await one('SELECT id,email FROM users WHERE id=$1', [id]) : null;
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  req.user = user;
  next();
}

const attempts = new Map();
export function rateLimitLogin(req, res, next) {
  const k = req.ip;
  const now = Date.now();
  const rec = (attempts.get(k) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (rec.length >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  rec.push(now);
  attempts.set(k, rec);
  next();
}

export async function seedAdminFromEnv() {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) return;
  const u = await one('SELECT id FROM users LIMIT 1');
  if (!u) await query('INSERT INTO users(email,password_hash) VALUES($1,$2)', [ADMIN_EMAIL.toLowerCase(), hashPassword(ADMIN_PASSWORD)]);
}
