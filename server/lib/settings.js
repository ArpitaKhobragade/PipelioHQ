import crypto from 'node:crypto';
import { APP_SECRET } from './config.js';
import { query } from './db.js';

const KEY = crypto.createHash('sha256').update(APP_SECRET).digest();

export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'enc:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
export function decrypt(blob) {
  if (!blob || !blob.startsWith('enc:')) return blob;
  try {
    const buf = Buffer.from(blob.slice(4), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}

// secret keys may also come from the environment (env wins when the DB value is empty)
// The Serper key is NEVER stored in the database or editable in the UI: it is read only from the SERPER_API_KEY environment variable.
export const serperKey = () => String(process.env.SERPER_API_KEY || '').trim();
export const SECRET_KEYS = {
  ai_key: 'ANTHROPIC_API_KEY',
  google_client_secret: 'GOOGLE_CLIENT_SECRET',
  google_refresh_token: null,
};
export const PLAIN_ENV = {
  google_client_id: 'GOOGLE_CLIENT_ID',
  sheet_id: 'GOOGLE_SHEET_ID',
  ai_model: 'AI_MODEL',
};
export const DEFAULTS = {
  ai_model: 'claude-haiku-5-5',
  ai_enabled: true, // only does anything when an Anthropic key is saved; optional
  results_per_search: 10, // results requested in the ONE Serper search per company (check your plan: larger values may cost more credits)
  concurrency: 3,
  search_delay_ms: 250,
  max_pages_per_site: 6,
  respect_robots: true,
  min_confidence: 45,
  search_cache_days: 0, // 0 = cached search responses never expire; they are only bypassed by a deliberate fresh search
  search_cost_per_1k: 0,
  auto_sync: true,
  sheet_tab: 'Leads',
  sheet_id: '',
  google_email: '',
  google_client_id: '',
};
const BOOL = new Set(['ai_enabled', 'respect_robots', 'auto_sync']);
const NUM = new Set(['results_per_search', 'concurrency', 'search_delay_ms', 'max_pages_per_site', 'min_confidence', 'search_cache_days', 'search_cost_per_1k']);
export const EDITABLE = new Set([...Object.keys(SECRET_KEYS).filter((k) => k !== 'google_refresh_token'), ...Object.keys(DEFAULTS).filter((k) => !['google_email'].includes(k))]);

let cache = null;
let cacheAt = 0;

export async function loadSettings(force = false) {
  if (!force && cache && Date.now() - cacheAt < 3000) { cache.serper_key = serperKey(); return cache; }
  const rows = await query('SELECT key, value, secret FROM settings');
  const out = { ...DEFAULTS };
  for (const [k, env] of Object.entries(PLAIN_ENV)) if (process.env[env]) out[k] = process.env[env];
  for (const r of rows) {
    let v = r.secret ? decrypt(r.value) : r.value;
    if (v === null || v === '') continue;
    if (BOOL.has(r.key)) v = v === 'true';
    else if (NUM.has(r.key)) v = Number(v);
    out[r.key] = v;
  }
  for (const [k, env] of Object.entries(SECRET_KEYS)) if (!out[k] && env && process.env[env]) out[k] = process.env[env];
  out.serper_key = serperKey(); // environment only; any value saved by an older version is ignored
  if (rows.some((r) => r.key === 'serper_key')) await query("DELETE FROM settings WHERE key='serper_key'").catch(() => {});
  cache = out;
  cacheAt = Date.now();
  return out;
}

export async function setSetting(key, value) {
  const secret = key in SECRET_KEYS;
  if (value === null || value === undefined || value === '') {
    await query('DELETE FROM settings WHERE key=$1', [key]);
  } else {
    const stored = secret ? encrypt(value) : String(value);
    await query(
      `INSERT INTO settings(key,value,secret,updated_at) VALUES($1,$2,$3,now())
       ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, secret=EXCLUDED.secret, updated_at=now()`,
      [key, stored, secret]
    );
  }
  cache = null;
}

// Public view: secrets are never returned, only whether they are set.
export async function publicSettings() {
  const s = await loadSettings(true);
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = s[k];
  const secrets = {};
  for (const k of Object.keys(SECRET_KEYS)) {
    if (k === 'google_refresh_token') continue;
    secrets[k] = s[k] ? { set: true, hint: '••••' + String(s[k]).slice(-4) } : { set: false };
  }
  return { values: out, secrets };
}
