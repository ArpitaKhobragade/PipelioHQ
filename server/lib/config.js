import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PORT = Number(process.env.PORT || 3000);
export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
export const DATABASE_URL = process.env.DATABASE_URL || '';
export const IS_PROD = process.env.NODE_ENV === 'production';
export const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  if (IS_PROD && DATABASE_URL) {
    throw new Error('APP_SECRET must be set in production (it encrypts API keys stored in the database).');
  }
  const file = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}
export const APP_SECRET = loadSecret();

// Upstream endpoints. Overridable so integration tests can point at local stand-ins.
export const ENDPOINTS = {
  serper: process.env.SERPER_BASE || 'https://google.serper.dev',
  anthropic: process.env.ANTHROPIC_BASE || 'https://api.anthropic.com',
  googleAuth: process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
  googleToken: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  googleUserinfo: process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
  sheets: process.env.GOOGLE_SHEETS_BASE || 'https://sheets.googleapis.com/v4/spreadsheets',
};
// Only for local development/testing against localhost sites. Never enable on a public deployment.
export const ALLOW_PRIVATE_HOSTS = process.env.ALLOW_PRIVATE_HOSTS === 'true';
