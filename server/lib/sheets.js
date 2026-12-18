import crypto from 'node:crypto';
import { ENDPOINTS, PUBLIC_URL } from './config.js';
import { query, one } from './db.js';
import { loadSettings, setSetting } from './settings.js';
import { getJson, googleFetch } from './providers.js';
import { chunk } from './util.js';

export const HEADERS = ['Lead ID', 'Person Name', 'Designation', 'Category', 'Company Name', 'Company Website', 'Industry', 'Location', 'Company LinkedIn URL', 'Company Followers', 'Person LinkedIn URL', 'Employment Status', 'Verification Status', 'Confidence', 'Outreach Status', 'Date Sent', 'Source URL', 'Last Updated'];
const LAST_COL = 'R';
const ID_COL = 'A';
const STATUS_LABEL = { not_contacted: 'Not Contacted', queued: 'Queued', sent: 'Sent', skipped: 'Skipped', already_connected: 'Already Connected', already_pending: 'Already Pending' };
const iso = (d) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '');

export const redirectUri = () => `${PUBLIC_URL}/api/google/callback`;
export const SCOPES = ['https://www.googleapis.com/auth/spreadsheets', 'openid', 'email'];

// ---------- OAuth ----------
const states = new Map();
export async function authUrl(userId) {
  const s = await loadSettings(true);
  if (!s.google_client_id || !s.google_client_secret) throw new Error('Save your Google OAuth client ID and secret first.');
  const state = crypto.randomBytes(16).toString('hex');
  states.set(state, { userId, exp: Date.now() + 10 * 60 * 1000 });
  return `${ENDPOINTS.googleAuth}?${new URLSearchParams({
    client_id: s.google_client_id, redirect_uri: redirectUri(), response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', state,
  })}`;
}
export async function handleCallback(code, state, userId) {
  const st = states.get(state);
  states.delete(state);
  if (!st || st.exp < Date.now() || st.userId !== userId) throw new Error('Invalid or expired OAuth state. Start the connection again.');
  const s = await loadSettings(true);
  const tok = await getJson(ENDPOINTS.googleToken, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: s.google_client_id, client_secret: s.google_client_secret, redirect_uri: redirectUri(), grant_type: 'authorization_code' }),
  }, 25000, 'google').catch((e) => { throw /invalid_client/.test(e.raw || '') ? new Error('Google rejected the OAuth client ID/secret. Re-enter them and try again.') : /redirect_uri_mismatch/.test(e.raw || '') ? new Error(`Redirect URI mismatch. Add exactly ${redirectUri()} to the OAuth client's Authorized redirect URIs.`) : e; });
  if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app from your Google account permissions and connect again.');
  await setSetting('google_refresh_token', tok.refresh_token);
  access = { token: tok.access_token, exp: Date.now() + (tok.expires_in - 60) * 1000 };
  try {
    const u = await getJson(ENDPOINTS.googleUserinfo, { headers: { authorization: `Bearer ${tok.access_token}` } });
    await setSetting('google_email', u.email || '');
  } catch { /* email is cosmetic */ }
}
export async function disconnect() {
  await setSetting('google_refresh_token', '');
  await setSetting('google_email', '');
  access = null;
}
let access = null;
async function accessToken() {
  if (access && access.exp > Date.now()) return access.token;
  const s = await loadSettings(true);
  if (!s.google_refresh_token) throw new Error('Google account is not connected.');
  const tok = await getJson(ENDPOINTS.googleToken, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: s.google_refresh_token, client_id: s.google_client_id, client_secret: s.google_client_secret, grant_type: 'refresh_token' }),
  }, 25000, 'google').catch((e) => { throw /invalid_grant/.test(e.raw || '') ? Object.assign(new Error('Google authorization expired or was revoked. Reconnect your Google account in Settings → Google Sheets.'), { code: 'AUTH' }) : /invalid_client/.test(e.raw || '') ? Object.assign(new Error('Google rejected the OAuth client ID/secret. Re-enter them in Settings → Google Sheets.'), { code: 'AUTH' }) : e; });
  access = { token: tok.access_token, exp: Date.now() + (tok.expires_in - 60) * 1000 };
  return access.token;
}
async function api(path, opts = {}) {
  const t = await accessToken();
  return googleFetch(`${ENDPOINTS.sheets}${path}`, { ...opts, headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', ...(opts.headers || {}) } }, 'sheets');
}
export const parseSheetId = (v) => (String(v || '').match(/\/d\/([a-zA-Z0-9_-]+)/) || String(v || '').match(/^([a-zA-Z0-9_-]{20,})$/) || [])[1] || null;

export async function createSpreadsheet(title) {
  const j = await api('', { method: 'POST', body: JSON.stringify({ properties: { title } }) });
  return { id: j.spreadsheetId, url: j.spreadsheetUrl };
}

// ---------- row building ----------
const EMP_LABEL = { current: 'Current', former: 'Former', uncertain: 'Uncertain' };
const CAT_LABEL = { founder: 'Founder', co_founder: 'Co-founder', executive: 'Executive', director: 'Director', hr: 'HR', recruiter: 'Recruiter', employee: 'Employee', other: 'Other' };
function toRow(r) {
  return [
    String(r.id), r.full_name, r.designation || '', CAT_LABEL[r.category] || 'Other', r.company_name || r.domain || '', r.website || '', r.industry || '', r.location || r.company_location || '',
    r.company_linkedin || '', r.linkedin_followers ?? 'Not Available', r.linkedin_url || '', EMP_LABEL[r.employment] || 'Uncertain', r.match_status === 'confirmed' ? 'Confirmed' : 'Uncertain',
    r.confidence ?? '', STATUS_LABEL[r.outreach_status] || r.outreach_status, iso(r.sent_at), r.source_url || '', iso(r.updated_at),
  ].map((v) => (typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v));
}

// ---------- sync ----------
let syncing = false;
let fails = 0;
let nextAttempt = 0;
const q = (tab) => `'${String(tab).replace(/'/g, "''")}'`;

export async function pendingCount() { return (await one('SELECT count(*)::int AS n FROM people WHERE sheet_dirty')).n; }

export async function isConnected() {
  const s = await loadSettings();
  return !!(s.google_refresh_token && s.sheet_id);
}

export async function syncNow({ manual = false } = {}) {
  if (syncing) return { status: 'busy' };
  const s = await loadSettings(true);
  if (!s.google_refresh_token || !s.sheet_id) return { status: 'not_configured' };
  syncing = true;
  let claimed = [];
  try {
    let added = 0, updated = 0;
    const tab = s.sheet_tab || 'Leads';
    // ensure tab + header
    let meta = await api(`/${s.sheet_id}?fields=sheets.properties(title,sheetId)`);
    const existing = (meta.sheets || []).find((x) => x.properties.title === tab);
    if (existing) {
      const h0 = await api(`/${s.sheet_id}/values/${encodeURIComponent(`${q(tab)}!A1:Z1`)}`);
      const cur = h0.values?.[0] || [];
      if (cur.length && JSON.stringify(cur) !== JSON.stringify(HEADERS)) {
        // an older column layout: keep it untouched under another name and write a fresh tab (the database is the source of truth)
        const stamp = new Date().toISOString().slice(0, 10);
        await api(`/${s.sheet_id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: [{ updateSheetProperties: { properties: { sheetId: existing.properties.sheetId, title: `${tab} (old layout ${stamp})`.slice(0, 99) }, fields: 'title' } }] }) });
        await markAllDirty();
        meta = { sheets: [] };
      }
    }
    if (!(meta.sheets || []).some((x) => x.properties.title === tab)) {
      await api(`/${s.sheet_id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: tab } } }] }) });
    }
    const head = await api(`/${s.sheet_id}/values/${encodeURIComponent(`${q(tab)}!A1:${LAST_COL}1`)}`);
    if (JSON.stringify(head.values?.[0] || []) !== JSON.stringify(HEADERS)) {
      await api(`/${s.sheet_id}/values/${encodeURIComponent(`${q(tab)}!A1:${LAST_COL}1`)}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [HEADERS] }) });
    }
    while (true) {
      // claim a batch: rows changed after this point are flagged dirty again by their writers
      claimed = (await query(`UPDATE people SET sheet_dirty=false WHERE id IN (SELECT id FROM people WHERE sheet_dirty ORDER BY id LIMIT 500) RETURNING id`)).map((r) => r.id);
      if (!claimed.length) break;
      const rows = await query(
        `SELECT p.*, c.name AS company_name, c.domain, c.website, c.industry, c.location AS company_location, c.linkedin_url AS company_linkedin, c.linkedin_followers
         FROM people p JOIN companies c ON c.id=p.company_id WHERE p.id = ANY($1::int[]) ORDER BY p.id`, [claimed]);
      const idCol = await api(`/${s.sheet_id}/values/${encodeURIComponent(`${q(tab)}!${ID_COL}2:${ID_COL}`)}`);
      const rowOf = new Map();
      (idCol.values || []).forEach((v, i) => { if (v[0] && !rowOf.has(v[0])) rowOf.set(v[0], i + 2); });
      const upd = [], app = [];
      for (const r of rows) (rowOf.has(String(r.id)) ? upd : app).push(r);
      for (const part of chunk(upd, 200)) {
        await api(`/${s.sheet_id}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: part.map((r) => ({ range: `${q(tab)}!A${rowOf.get(String(r.id))}:${LAST_COL}${rowOf.get(String(r.id))}`, values: [toRow(r)] })) }) });
        updated += part.length;
      }
      for (const part of chunk(app, 200)) {
        await api(`/${s.sheet_id}/values/${encodeURIComponent(`${q(tab)}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: part.map(toRow) }) });
        added += part.length;
      }
      await query(`UPDATE people SET sheet_synced_at=now() WHERE id = ANY($1::int[])`, [claimed]);
      claimed = [];
      if (rows.length < 500) break;
    }
    fails = 0; nextAttempt = 0;
    if (added || updated || manual) await query('INSERT INTO sync_log(status,message,added,updated) VALUES($1,$2,$3,$4)', ['ok', `Synced ${added + updated} rows`, added, updated]);
    return { status: 'ok', added, updated };
  } catch (e) {
    if (claimed.length) await query('UPDATE people SET sheet_dirty=true WHERE id = ANY($1::int[])', [claimed]);
    fails++;
    nextAttempt = Date.now() + Math.min(5 * 60_000, 15_000 * 2 ** fails);
    await query('INSERT INTO sync_log(status,message) VALUES($1,$2)', ['error', e.message.slice(0, 400)]);
    return { status: 'error', error: e.message };
  } finally { syncing = false; }
}

export async function markAllDirty() { await query('UPDATE people SET sheet_dirty=true'); }

let kickTimer = null;
export function kickSync() {
  clearTimeout(kickTimer);
  kickTimer = setTimeout(async () => { const s = await loadSettings(); if (s.auto_sync) syncNow(); }, 1500);
}

export function startSyncScheduler() {
  setInterval(async () => {
    try {
      const s = await loadSettings();
      if (!s.auto_sync || !s.google_refresh_token || !s.sheet_id || Date.now() < nextAttempt) return;
      if (await pendingCount()) await syncNow();
    } catch { /* logged in sync_log */ }
  }, 10_000).unref();
}

export async function syncState() {
  const s = await loadSettings();
  const last = await one('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1');
  const lastOk = await one(`SELECT created_at FROM sync_log WHERE status='ok' ORDER BY id DESC LIMIT 1`);
  return {
    connected: !!s.google_refresh_token, email: s.google_email || null, sheet_id: s.sheet_id || null,
    sheet_url: s.sheet_id ? `https://docs.google.com/spreadsheets/d/${s.sheet_id}` : null, tab: s.sheet_tab,
    pending: await pendingCount(), syncing, last, last_ok_at: lastOk?.created_at || null, retry_at: nextAttempt || null, consecutive_failures: fails,
  };
}

// Real requests used by the "Test connection" buttons.
export async function testGoogle() {
  const s = await loadSettings(true);
  if (!s.google_client_id || !s.google_client_secret) throw new Error('Enter and save the OAuth client ID and secret first.');
  if (!s.google_refresh_token) throw new Error('Client credentials are saved but no Google account is connected yet. Press “Connect Google account”.');
  access = null;
  await accessToken(); // real token refresh against Google
  return `Google authorization is valid${s.google_email ? ` for ${s.google_email}` : ''}.`;
}
export async function testSheets() {
  const s = await loadSettings(true);
  if (!s.google_refresh_token) throw new Error('Connect your Google account first.');
  if (!s.sheet_id) throw new Error('Choose or create a spreadsheet first.');
  const meta = await api(`/${s.sheet_id}?fields=properties.title,sheets.properties.title`);
  const tab = s.sheet_tab || 'Leads';
  const has = (meta.sheets || []).some((x) => x.properties.title === tab);
  return `Spreadsheet “${meta.properties.title}” is reachable. Worksheet “${tab}” ${has ? 'exists' : 'will be created on the first sync'}.`;
}
