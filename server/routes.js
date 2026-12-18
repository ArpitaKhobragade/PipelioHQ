import express from 'express';
import multer from 'multer';
import { query, one, driver } from './lib/db.js';
import { loadSettings, setSetting, publicSettings, EDITABLE, SECRET_KEYS } from './lib/settings.js';
import { hashPassword, verifyPassword, setSessionCookie, clearSessionCookie, requireAuth, rateLimitLogin, parseCookies, readToken } from './lib/auth.js';
import { loadRoles, GROUP_SQL, classify } from './lib/roles.js';
import { importUrls, importListing, rowsFromFile, urlsFromRows } from './lib/importer.js';
import { extractListing } from './lib/listing.js';
import { peopleWhere, peopleOrder, PEOPLE_SELECT, toCsv } from './lib/queries.js';
import { logActivity, REPORT_SQL } from './lib/discovery.js';
import { searchConfigured, webSearch, aiJson, aiConfigured, searchStats, usageReport } from './lib/providers.js';
import * as sheets from './lib/sheets.js';
import { workerState } from './lib/worker.js';
import { normLinkedinProfile } from './lib/util.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const STATUSES = ['not_contacted', 'queued', 'sent', 'skipped', 'already_connected', 'already_pending'];
const intParam = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

export function buildRouter() {
  const r = express.Router();
  r.use(express.json({ limit: '5mb' }));

  // ===================== auth =====================
  r.get('/auth/me', wrap(async (req, res) => {
    const id = readToken(parseCookies(req.headers.cookie).ff_session);
    const user = id ? await one('SELECT id,email FROM users WHERE id=$1', [id]) : null;
    const n = (await one('SELECT count(*)::int AS n FROM users')).n;
    res.json({ user, needsSetup: n === 0 });
  }));
  r.post('/auth/setup', rateLimitLogin, wrap(async (req, res) => {
    const { email, password } = req.body || {};
    if ((await one('SELECT count(*)::int AS n FROM users')).n > 0) return res.status(403).json({ error: 'Account already exists. Sign in instead.' });
    if (!/^\S+@\S+\.\S+$/.test(email || '')) return res.status(400).json({ error: 'Enter a valid email.' });
    if (String(password || '').length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    const u = await one('INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id,email', [email.toLowerCase(), hashPassword(password)]);
    setSessionCookie(res, u.id);
    res.json({ user: u });
  }));
  r.post('/auth/login', rateLimitLogin, wrap(async (req, res) => {
    const { email, password } = req.body || {};
    const u = await one('SELECT * FROM users WHERE email=$1', [String(email || '').toLowerCase()]);
    if (!u || !verifyPassword(String(password || ''), u.password_hash)) return res.status(401).json({ error: 'Incorrect email or password.' });
    setSessionCookie(res, u.id);
    res.json({ user: { id: u.id, email: u.email } });
  }));
  r.post('/auth/logout', (req, res) => { clearSessionCookie(res); res.json({ ok: true }); });

  // everything below requires a session
  r.use(requireAuth);

  r.post('/auth/change-password', wrap(async (req, res) => {
    const { current, next } = req.body || {};
    const u = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!verifyPassword(String(current || ''), u.password_hash)) return res.status(400).json({ error: 'Current password is incorrect.' });
    if (String(next || '').length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
    await query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, hashPassword(next)]);
    res.json({ ok: true });
  }));
  r.post('/auth/change-email', wrap(async (req, res) => {
    const { password, email } = req.body || {};
    const u = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!verifyPassword(String(password || ''), u.password_hash)) return res.status(400).json({ error: 'Password is incorrect.' });
    if (!/^\S+@\S+\.\S+$/.test(email || '')) return res.status(400).json({ error: 'Enter a valid email.' });
    await query('UPDATE users SET email=$2 WHERE id=$1', [u.id, email.toLowerCase()]);
    res.json({ ok: true });
  }));

  // ===================== companies =====================
  r.post('/companies/import', upload.single('file'), wrap(async (req, res) => {
    let list = [];
    const names = [];
    if (req.file) {
      const rows = await rowsFromFile(req.file);
      list = urlsFromRows(rows);
      if (!list.length) return res.status(400).json({ error: 'No website column found. Use a column headed "website" or "url", or one containing URLs.' });
    } else {
      const b = req.body || {};
      if (Array.isArray(b.urls)) list = b.urls;
      else {
        // one entry per line: a line made only of web addresses is split into those addresses; any other line is a COMPANY NAME (researched without a website)
        for (const line of String(b.text || '').split(/\r?\n/)) {
          const t = line.trim();
          if (!t) continue;
          const toks = t.split(/[\s,;]+/).filter(Boolean);
          const looksName = !/:\/\/|@/.test(t) && !toks.some((k) => /\.[a-z]{2,}/i.test(k)) && t.length >= 2 && t.length <= 70 && /\p{L}/u.test(t);
          if (looksName) names.push({ name: t.replace(/^[-*•\d.)\s]+(?=\p{L})/u, '') }); else list.push(...toks);
        }
      }
    }
    if (list.length > 100000) return res.status(400).json({ error: 'Too many URLs in one import (max 100,000).' });
    // A pasted address that is a PAGE LISTING MANY COMPANIES (e.g. an investor's portfolio) is not itself a company: read the companies from it
    // and research those. Only pages with a path are probed, and only when most listed items link out to their own website (team pages do not).
    const listings = [];
    if (!req.file && list.length <= 5) {
      const limit = Math.min(1000, Math.max(1, parseInt(req.body?.limit, 10) || 1000)); // default: every company on the page
      for (const raw of [...list]) {
        let path = '';
        try { const u = new URL(/^[a-z]+:\/\//i.test(String(raw).trim()) ? String(raw).trim() : 'https://' + String(raw).trim()); path = u.pathname.replace(/\/+$/, '') + u.search; } catch { continue; }
        if (!path) continue;
        try {
          const page = await extractListing(String(raw).trim());
          if (page.companies.length >= 8 && page.with_website / page.companies.length >= 0.7) {
            const chosen = page.companies.slice(0, limit);
            const out = await importListing(chosen, page.page_url);
            listings.push({ url: page.page_url, title: page.title, found: page.companies.length, requested: chosen.length, added: out.added, duplicates: out.duplicates, not_imported_over_limit: page.companies.length - chosen.length });
            list.splice(list.indexOf(raw), 1);
          }
        } catch { /* not readable as a listing: treat it as an ordinary company address */ }
      }
    }
    const base = list.length ? await importUrls(list) : { received: 0, added: 0, duplicates: 0, invalid: 0, invalid_examples: [] };
    const byName = names.length ? await importListing(names, null) : { added: 0, duplicates: 0, name_only: 0 };
    res.json({ ...base, added: base.added + byName.added + listings.reduce((n, l) => n + l.added, 0), duplicates: base.duplicates + byName.duplicates, name_only: byName.name_only, listings });
  }));

  // Read company names from a listing page (nothing is saved and no search is made until the user confirms the import)
  r.post('/companies/listing/preview', wrap(async (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!url) return res.status(400).json({ error: 'Enter the address of the page that lists the companies.' });
    try { res.json(await extractListing(url)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));
  // One step: read the page, import every company found (up to `limit`) and queue each for research (one Serper request per company).
  r.post('/companies/listing/research', wrap(async (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!url) return res.status(400).json({ error: 'Enter the address of the page that lists the companies.' });
    const limit = Math.min(1000, Math.max(1, parseInt(req.body?.limit, 10) || 1000));
    let page;
    try { page = await extractListing(url); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
    if (!page.companies.length) return res.status(422).json({ error: page.notes[0] || 'No companies were found on that page.', notes: page.notes });
    const chosen = page.companies.slice(0, limit);
    const out = await importListing(chosen, page.page_url);
    res.json({ ...out, found: page.companies.length, requested: chosen.length, not_imported_over_limit: page.companies.length - chosen.length, title: page.title, method: page.method, notes: page.notes });
  }));
  r.post('/companies/listing/import', wrap(async (req, res) => {
    const list = req.body?.companies;
    if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: 'Select at least one company to import.' });
    if (list.length > 1000) return res.status(400).json({ error: 'Too many companies in one import (max 1,000).' });
    res.json(await importListing(list, String(req.body?.url || '').slice(0, 500)));
  }));

  r.get('/companies/summary', wrap(async (req, res) => {
    const by = Object.fromEntries((await query('SELECT status, count(*)::int AS n FROM companies GROUP BY status')).map((x) => [x.status, x.n]));
    const tot = await one('SELECT count(*)::int AS companies, COALESCE(sum(people_count),0)::int AS people, COALESCE(sum(searches_used),0)::int AS searches FROM companies');
    const processing = await query(`SELECT id,name,domain,stage,progress FROM companies WHERE status='processing' ORDER BY started_at`);
    res.json({ by_status: by, ...tot, processing, worker: workerState(), searches_this_run: searchStats.total });
  }));

  r.get('/companies', wrap(async (req, res) => {
    const { q, status, sort = 'created', dir = 'desc' } = req.query;
    const page = Math.max(1, intParam(req.query.page, 1)), size = Math.min(1000, intParam(req.query.pageSize, 25));
    const w = [], p = [];
    if (q) { p.push(`%${q}%`); w.push(`(name ILIKE $${p.length} OR domain ILIKE $${p.length})`); }
    if (status) { p.push(status); w.push(`status = $${p.length}`); }
    const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
    const col = { name: 'name', status: 'status', people: 'people_count', followers: 'linkedin_followers', created: 'created_at', industry: 'industry' }[sort] || 'created_at';
    const total = (await one(`SELECT count(*)::int AS n FROM companies ${where}`, p)).n;
    const rows = await query(`SELECT id,domain,website,name,industry,location,size,founded_year,linkedin_url,linkedin_followers,status,stage,progress,error,people_count,searches_used,search_status,searched_name,name_source,last_researched_at,attempts,created_at,finished_at, ${REPORT_SQL}
      FROM companies ${where} ORDER BY ${col} ${String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`, p);
    res.json({ rows, total, page, pageSize: size });
  }));

  r.get('/companies/export', wrap(async (req, res) => {
    const rows = await query('SELECT * FROM companies ORDER BY id');
    const cols = ['domain', 'website', 'name', 'description', 'industry', 'location', 'size', 'founded_year', 'linkedin_url', 'linkedin_followers', 'linkedin_followers_source', 'phone', 'status', 'people_count', 'searches_used', 'search_status', 'last_researched_at', 'created_at'].map((k) => ({ key: k, label: k }));
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="companies.csv"');
    res.send('\uFEFF' + toCsv(rows, cols));
  }));

  r.get('/companies/:id', wrap(async (req, res) => {
    const c = await one('SELECT * FROM companies WHERE id=$1', [req.params.id]);
    if (!c) return res.status(404).json({ error: 'Not found' });
    const people = await query(`${PEOPLE_SELECT} WHERE p.company_id=$1 AND p.employment IS DISTINCT FROM 'former' ORDER BY p.confidence DESC, p.id`, [c.id]);
    const former = await query(`SELECT id, full_name, designation, confidence FROM people WHERE company_id=$1 AND employment='former' ORDER BY confidence DESC`, [c.id]);
    const [report] = await query(`SELECT ${REPORT_SQL.replace(/companies\.id/g, '$1').replace(/\) AS report$/, ') AS report')} FROM companies WHERE id=$1`, [c.id]);
    res.json({ company: { ...c, discover_request: undefined }, people, former, report: report.report });
  }));

  r.post('/companies/retry-failed', wrap(async (req, res) => {
    const rows = await query(`UPDATE companies SET status='queued', error=NULL, stage=NULL, progress=0 WHERE status='failed' RETURNING id`);
    res.json({ requeued: rows.length });
  }));
  r.post('/companies/retry', wrap(async (req, res) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean);
    const only = req.body?.statuses || ['failed', 'partial', 'completed'];
    const rows = await query(`UPDATE companies SET status='queued', error=NULL, stage=NULL, progress=0 WHERE id = ANY($1::int[]) AND status = ANY($2::text[]) RETURNING id`, [ids, only]);
    res.json({ requeued: rows.length });
  }));
  // Deliberate NEW Google search for one company (bypasses the cache; counted separately as "fresh"). Normal retries reuse the cache.
  r.post('/companies/:id/research', wrap(async (req, res) => {
    const rows = await query(`UPDATE companies SET status='queued', error=NULL, stage=NULL, progress=0, discover_request=$2::jsonb WHERE id=$1 AND status <> 'processing' RETURNING id`, [req.params.id, JSON.stringify({ fresh: req.body?.fresh === true })]);
    if (!rows.length) return res.status(409).json({ error: 'This company is being processed right now (or does not exist). Try again when it finishes.' });
    res.json({ queued: true, fresh: req.body?.fresh === true });
  }));
  r.post('/companies/delete', wrap(async (req, res) => {
    const ids = (req.body?.ids || []).map(Number).filter(Boolean);
    const rows = await query('DELETE FROM companies WHERE id = ANY($1::int[]) RETURNING id', [ids]);
    res.json({ deleted: rows.length });
  }));

  // ===================== people =====================
  r.get('/people', wrap(async (req, res) => {
    const { where, params } = peopleWhere(req.query);
    const page = Math.max(1, intParam(req.query.page, 1)), size = Math.min(1000, intParam(req.query.pageSize, 25));
    const total = (await one(`SELECT count(*)::int AS n FROM people p JOIN companies c ON c.id=p.company_id ${where}`, params)).n;
    const rows = await query(`${PEOPLE_SELECT} ${where} ${peopleOrder(req.query.sort, req.query.dir)} LIMIT ${size} OFFSET ${(page - 1) * size}`, params);
    res.json({ rows, total, page, pageSize: size });
  }));

  r.get('/people/facets', wrap(async (req, res) => {
    const industries = (await query(`SELECT DISTINCT industry FROM companies WHERE industry IS NOT NULL ORDER BY 1 LIMIT 200`)).map((x) => x.industry);
    const companies = await query(`SELECT id,name,domain FROM companies WHERE people_count>0 ORDER BY name LIMIT 1000`);
    res.json({ industries, companies });
  }));

  r.get('/people/export', wrap(async (req, res) => {
    const { where, params } = peopleWhere(req.query);
    const rows = await query(`${PEOPLE_SELECT} ${where} ${peopleOrder(req.query.sort, req.query.dir)}`, params);
    const cols = [
      ['Person Name', 'full_name'], ['Company', 'company_name'], ['Website', 'company_website'], ['Designation', 'designation'], ['Industry', 'company_industry'], ['Location', 'location'],
      ['Category', 'category'], ['LinkedIn URL', 'linkedin_url'], ['Employment', 'employment'], ['Outreach Status', 'outreach_status'],
      ['Date Sent', 'sent_at'], ['Date Discovered', 'created_at'], ['Confidence', 'confidence'], ['Verification', 'match_status'], ['Evidence', 'evidence'], ['Last Researched', 'last_researched_at'], ['Source URL', 'source_url'],
      ['Company LinkedIn', 'company_linkedin'], ['Company Followers', 'company_followers'], ['Notes', 'notes'],
    ].map(([label, key]) => ({ label, key }));
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', 'attachment; filename="people.csv"');
    res.send('\uFEFF' + toCsv(rows, cols));
  }));

  r.get('/people/:id', wrap(async (req, res) => {
    const p = await one(`${PEOPLE_SELECT} WHERE p.id=$1`, [req.params.id]);
    if (!p) return res.status(404).json({ error: 'Not found' });
    const sources = await query('SELECT * FROM person_sources WHERE person_id=$1 ORDER BY found_at', [p.id]);
    const queue = await one('SELECT id,state FROM outreach_queue WHERE person_id=$1', [p.id]);
    res.json({ person: p, sources, queue });
  }));

  async function applyStatus(personId, status) {
    if (!STATUSES.includes(status)) throw Object.assign(new Error('Invalid status'), { status: 400 });
    await query(`UPDATE people SET outreach_status=$2, sent_at=CASE WHEN $2='sent' THEN COALESCE(sent_at, now()) ELSE NULL END, sheet_dirty=true, updated_at=now() WHERE id=$1`, [personId, status]);
    if (status === 'queued') await query(`INSERT INTO outreach_queue(person_id) VALUES($1) ON CONFLICT(person_id) DO UPDATE SET state='pending'`, [personId]);
    else if (status === 'sent') await query(`UPDATE outreach_queue SET state='sent', acted_at=now() WHERE person_id=$1`, [personId]);
    else await query(`DELETE FROM outreach_queue WHERE person_id=$1 AND state='pending'`, [personId]);
  }

  r.patch('/people/:id', wrap(async (req, res) => {
    const b = req.body || {};
    const id = Number(req.params.id);
    const p = await one('SELECT * FROM people WHERE id=$1', [id]);
    if (!p) return res.status(404).json({ error: 'Not found' });
    if (b.outreach_status !== undefined && b.outreach_status !== p.outreach_status) {
      await applyStatus(id, b.outreach_status);
      if (b.outreach_status === 'sent') await logActivity('outreach_sent', `Marked sent: ${p.full_name}`, p.company_id, id);
    }
    const sets = [], vals = [id];
    const set = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (b.notes !== undefined) set('notes', String(b.notes).slice(0, 2000));
    if (b.designation !== undefined) { set('designation', String(b.designation).slice(0, 200)); set('category', classify(b.designation)); }
    if (b.location !== undefined) set('location', b.location || null);
    if (b.linkedin_url !== undefined) {
      const n = b.linkedin_url ? normLinkedinProfile(b.linkedin_url) : null;
      if (b.linkedin_url && !n) return res.status(400).json({ error: 'Enter a LinkedIn profile URL like https://www.linkedin.com/in/name' });
      if (n && (await one('SELECT id FROM people WHERE linkedin_url=$1 AND id<>$2 AND company_id=(SELECT company_id FROM people WHERE id=$2)', [n, id]))) return res.status(409).json({ error: 'Another lead at this company already uses this LinkedIn URL.' });
      set('linkedin_url', n);
    }
    if (b.employment !== undefined && ['current', 'former', 'uncertain'].includes(b.employment)) set('employment', b.employment);
    if (b.match_status !== undefined && ['confirmed', 'uncertain'].includes(b.match_status)) set('match_status', b.match_status);
    if (sets.length) await query(`UPDATE people SET ${sets.join(',')}, sheet_dirty=true, updated_at=now() WHERE id=$1`, vals);
    sheets.kickSync();
    res.json({ ok: true });
  }));

  r.post('/people/bulk', wrap(async (req, res) => {
    const { ids, filter, action, value } = req.body || {};
    let list = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : null;
    if (!list) {
      const { where, params } = peopleWhere(filter || {});
      list = (await query(`SELECT p.id FROM people p JOIN companies c ON c.id=p.company_id ${where} LIMIT 50000`, params)).map((x) => x.id);
    }
    if (!list.length) return res.json({ affected: 0 });
    if (action === 'delete') {
      const rows = await query('DELETE FROM people WHERE id = ANY($1::int[]) RETURNING id', [list]);
      return res.json({ affected: rows.length });
    }
    if (action === 'set_status') {
      if (!STATUSES.includes(value)) return res.status(400).json({ error: 'Invalid status' });
      for (const id of list) await applyStatus(id, value);
      sheets.kickSync();
      return res.json({ affected: list.length });
    }
    if (action === 'queue') return res.json(await addToQueue(list));
    res.status(400).json({ error: 'Unknown action' });
  }));

  // ===================== outreach =====================
  async function addToQueue(ids) {
    const rows = await query('SELECT id, linkedin_url, outreach_status, employment FROM people WHERE id = ANY($1::int[]) ORDER BY id', [ids]);
    let added = 0, noLinkedin = 0, alreadyDone = 0, alreadyQueued = 0, formerSkipped = 0;
    for (const p of rows) {
      if (p.employment === 'former') { formerSkipped++; continue; } // historical affiliations are not queued by default
      if (!p.linkedin_url) noLinkedin++; // queued anyway: the workspace shows them with Open LinkedIn disabled
      if (['sent', 'already_connected', 'already_pending'].includes(p.outreach_status)) { alreadyDone++; continue; }
      const ins = await query(`INSERT INTO outreach_queue(person_id) VALUES($1) ON CONFLICT(person_id) DO NOTHING RETURNING id`, [p.id]);
      if (!ins.length) { alreadyQueued++; continue; }
      await query(`UPDATE people SET outreach_status='queued', sheet_dirty=true, updated_at=now() WHERE id=$1`, [p.id]);
      added++;
    }
    if (added) await logActivity('queue_add', `Added ${added} lead${added === 1 ? '' : 's'} to the outreach queue`);
    sheets.kickSync();
    return { affected: added, added, no_linkedin: noLinkedin, already_contacted: alreadyDone, already_queued: alreadyQueued, former_skipped: formerSkipped };
  }

  async function queueState() {
    const items = await query(`SELECT q.id AS qid, q.state, q.acted_at, p.id AS person_id, p.full_name, p.designation, p.linkedin_url, p.outreach_status, p.employment,
      c.name AS company_name, c.linkedin_followers AS company_followers, c.linkedin_url AS company_linkedin
      FROM outreach_queue q JOIN people p ON p.id=q.person_id JOIN companies c ON c.id=p.company_id ORDER BY q.id`);
    const s = await loadSettings(true);
    let cursor = Number(s.outreach_cursor) || null;
    if (!items.some((i) => i.qid === cursor)) cursor = items.find((i) => i.state === 'pending')?.qid || items[items.length - 1]?.qid || null;
    const idx = items.findIndex((i) => i.qid === cursor);
    const count = (st) => items.filter((i) => i.state === st).length;
    const totalSent = (await one(`SELECT count(*)::int AS n FROM people WHERE outreach_status='sent'`)).n;
    return {
      items, cursor, started: !!s.outreach_started, paused: s.outreach_paused === '1' || s.outreach_paused === true,
      stats: { total: items.length, position: idx + 1, sent: count('sent'), skipped: count('skipped'), done: count('done'), remaining: count('pending'), finished: items.length > 0 && count('pending') === 0, total_sent_all_time: totalSent },
    };
  }
  const setCursor = (id) => setSetting('outreach_cursor', id ? String(id) : '');
  const nextPending = (items, qid) => items.find((i) => i.qid > qid && i.state === 'pending') || null;

  r.get('/outreach', wrap(async (req, res) => res.json(await queueState())));
  const notPaused = wrap(async (req, res, next) => { const st = await queueState(); if (st.paused) return res.status(409).json({ error: 'Outreach is paused. Press Resume to continue.', state: st }); next(); });
  r.post('/outreach/pause', wrap(async (req, res) => { await setSetting('outreach_paused', req.body?.paused === false ? '' : '1'); res.json(await queueState()); }));
  r.post('/outreach/add', wrap(async (req, res) => {
    const { ids, filter } = req.body || {};
    let list = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : null;
    if (!list) {
      const { where, params } = peopleWhere(filter || {});
      list = (await query(`SELECT p.id FROM people p JOIN companies c ON c.id=p.company_id ${where} LIMIT 50000`, params)).map((x) => x.id);
    }
    res.json({ ...(await addToQueue(list)), state: await queueState() });
  }));
  r.post('/outreach/start', notPaused, wrap(async (req, res) => {
    const st = await queueState();
    const first = st.items.find((i) => i.state === 'pending');
    if (!first) return res.status(400).json({ error: 'The queue has no pending people. Add leads from the People page.' });
    await setCursor(first.qid);
    await setSetting('outreach_started', '1');
    res.json(await queueState());
  }));
  r.post('/outreach/goto', notPaused, wrap(async (req, res) => { await setCursor(Number(req.body?.qid)); res.json(await queueState()); }));
  r.post('/outreach/previous', notPaused, wrap(async (req, res) => {
    const st = await queueState();
    const prev = [...st.items].reverse().find((i) => i.qid < st.cursor);
    if (prev) await setCursor(prev.qid);
    res.json(await queueState());
  }));
  r.post('/outreach/act', notPaused, wrap(async (req, res) => {
    const { qid, action } = req.body || {};
    const st = await queueState();
    const item = st.items.find((i) => i.qid === Number(qid));
    if (!item) return res.status(404).json({ error: 'That person is no longer in the queue.' });
    const map = { sent: ['sent', 'sent'], skipped: ['skipped', 'skipped'], already_connected: ['done', 'already_connected'], already_pending: ['done', 'already_pending'] };
    if (!map[action]) return res.status(400).json({ error: 'Unknown action' });
    const [qs, ps] = map[action];
    await query('UPDATE outreach_queue SET state=$2, acted_at=now() WHERE id=$1', [item.qid, qs]);
    await query(`UPDATE people SET outreach_status=$2, sent_at=CASE WHEN $2='sent' THEN now() ELSE NULL END, sheet_dirty=true, updated_at=now() WHERE id=$1`, [item.person_id, ps]);
    if (['sent', 'already_connected', 'already_pending'].includes(action)) // same LinkedIn profile listed under another company: already contacted
      await query(`UPDATE people SET outreach_status=$2, sent_at=CASE WHEN $2='sent' THEN COALESCE(sent_at, now()) ELSE sent_at END, sheet_dirty=true, updated_at=now() WHERE id<>$1 AND linkedin_url=(SELECT linkedin_url FROM people WHERE id=$1) AND linkedin_url IS NOT NULL AND outreach_status IN ('not_contacted','queued','skipped')`, [item.person_id, ps]);
    if (action === 'sent') await logActivity('outreach_sent', `Connection request marked sent: ${item.full_name} (${item.company_name})`, null, item.person_id);
    const after = await queueState();
    const nxt = nextPending(after.items, item.qid);
    await setCursor(nxt ? nxt.qid : item.qid);
    sheets.kickSync();
    res.json(await queueState());
  }));
  r.post('/outreach/remove', wrap(async (req, res) => {
    const st = await queueState();
    const item = st.items.find((i) => i.qid === Number(req.body?.qid));
    if (!item) return res.json(st);
    const nxt = nextPending(st.items, item.qid) || [...st.items].reverse().find((i) => i.qid < item.qid && i.state === 'pending');
    await query('DELETE FROM outreach_queue WHERE id=$1', [item.qid]);
    if (item.outreach_status === 'queued') await query(`UPDATE people SET outreach_status='not_contacted', sheet_dirty=true, updated_at=now() WHERE id=$1`, [item.person_id]);
    if (st.cursor === item.qid) await setCursor(nxt?.qid || null);
    sheets.kickSync();
    res.json(await queueState());
  }));
  r.post('/outreach/clear', wrap(async (req, res) => {
    const all = req.body?.all === true;
    await query(`UPDATE people SET outreach_status='not_contacted', sheet_dirty=true, updated_at=now() WHERE outreach_status='queued' AND id IN (SELECT person_id FROM outreach_queue WHERE state='pending')`);
    await query(all ? 'DELETE FROM outreach_queue' : `DELETE FROM outreach_queue WHERE state='pending'`);
    await setCursor(null);
    sheets.kickSync();
    res.json(await queueState());
  }));

  // ===================== dashboard =====================
  r.get('/stats', wrap(async (req, res) => {
    const g = GROUP_SQL;
    const [t] = await query(`SELECT
      (SELECT count(*)::int FROM companies) AS companies,
      count(*)::int AS people,
      count(*) FILTER (WHERE ${g.founders})::int AS founders,
      count(*) FILTER (WHERE ${g.hr})::int AS hr,
      count(*) FILTER (WHERE ${g.ceo_cto})::int AS ceo_cto,
      count(*) FILTER (WHERE linkedin_url IS NOT NULL)::int AS linkedin,
      count(*) FILTER (WHERE match_status='confirmed')::int AS confirmed,
      count(*) FILTER (WHERE match_status='uncertain')::int AS uncertain,
      count(*) FILTER (WHERE outreach_status='sent')::int AS sent,
      count(*) FILTER (WHERE outreach_status IN ('not_contacted','queued','skipped'))::int AS pending
      FROM people WHERE employment IS DISTINCT FROM 'former'`);
    const days = await query(`SELECT to_char(d::date,'YYYY-MM-DD') AS day,
      (SELECT count(*)::int FROM companies WHERE created_at::date = d::date) AS companies,
      (SELECT count(*)::int FROM people WHERE created_at::date = d::date) AS people,
      (SELECT count(*)::int FROM people WHERE sent_at::date = d::date) AS sent
      FROM generate_series(current_date - interval '29 days', current_date, interval '1 day') d ORDER BY d`);
    const byCat = await query(`SELECT COALESCE(category,'other') AS name, count(*)::int AS value FROM people WHERE employment IS DISTINCT FROM 'former' GROUP BY 1 ORDER BY 2 DESC`);
    const byIndustry = await query(`SELECT COALESCE(c.industry,'Unknown') AS name, count(*)::int AS value FROM people p JOIN companies c ON c.id=p.company_id GROUP BY 1 ORDER BY 2 DESC LIMIT 10`);
    const byCompany = await query(`SELECT c.name, count(*)::int AS value FROM people p JOIN companies c ON c.id=p.company_id GROUP BY c.id, c.name ORDER BY 2 DESC LIMIT 10`);
    const byStatus = await query(`SELECT outreach_status AS name, count(*)::int AS value FROM people GROUP BY 1`);
    const activity = await query('SELECT * FROM activity ORDER BY id DESC LIMIT 20');
    res.json({ totals: t, days, byCategory: byCat, byIndustry, byCompany, byStatus, activity });
  }));

  r.get('/usage', wrap(async (req, res) => res.json(await usageReport())));
  r.get('/issues', wrap(async (req, res) => {
    const companies = await query(`SELECT id,name,domain,status,error FROM companies WHERE status IN ('failed','partial') AND error IS NOT NULL ORDER BY finished_at DESC NULLS LAST LIMIT 15`);
    const services = await query(`SELECT * FROM service_health WHERE last_error IS NOT NULL AND (last_ok_at IS NULL OR last_error_at > last_ok_at) ORDER BY last_error_at DESC`);
    const sync = await sheets.syncState();
    res.json({ companies, services, sync_error: sync.last?.status === 'error' ? sync.last.message : null });
  }));

  // ===================== roles =====================
  r.get('/roles', wrap(async (req, res) => res.json(await loadRoles())));
  r.post('/roles', wrap(async (req, res) => {
    const { label, grp = 'other', keywords } = req.body || {};
    if (!String(label || '').trim()) return res.status(400).json({ error: 'Designation name is required.' });
    const row = await one(`INSERT INTO roles(label,grp,keywords) VALUES($1,$2,$3) ON CONFLICT(label) DO NOTHING RETURNING *`, [label.trim(), grp, (keywords || label).toLowerCase()]);
    if (!row) return res.status(409).json({ error: 'That designation already exists.' });
    res.json(row);
  }));
  r.patch('/roles/:id', wrap(async (req, res) => {
    const b = req.body || {};
    await query('UPDATE roles SET enabled=COALESCE($2,enabled), keywords=COALESCE($3,keywords), grp=COALESCE($4,grp) WHERE id=$1', [req.params.id, b.enabled ?? null, b.keywords ? String(b.keywords).toLowerCase() : null, b.grp ?? null]);
    res.json({ ok: true });
  }));
  r.delete('/roles/:id', wrap(async (req, res) => {
    const row = await one('SELECT builtin FROM roles WHERE id=$1', [req.params.id]);
    if (row?.builtin) return res.status(400).json({ error: 'Built-in designations can be disabled but not deleted.' });
    await query('DELETE FROM roles WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  }));

  // ===================== settings =====================
  r.get('/settings', wrap(async (req, res) => {
    const s = await loadSettings(true);
    const pub = await publicSettings();
    res.json({
      ...pub,
      status: {
        search: searchConfigured(s), ai: await aiConfigured(),
        google_client: !!(s.google_client_id && s.google_client_secret), google_connected: !!s.google_refresh_token,
        database: driver, redirect_uri: sheets.redirectUri(),
      },
      sync: await sheets.syncState(),
    });
  }));
  r.put('/settings', wrap(async (req, res) => {
    const { values = {}, secrets = {} } = req.body || {};
    const before = await loadSettings(true);
    for (const [k, v] of Object.entries(values)) {
      if (!EDITABLE.has(k) || k in SECRET_KEYS) continue;
      const val = k === 'sheet_id' ? (sheets.parseSheetId(v) || String(v || '').trim()) : v;
      await setSetting(k, typeof val === 'boolean' ? String(val) : val);
    }
    for (const [k, v] of Object.entries(secrets)) {
      if (!(k in SECRET_KEYS) || k === 'google_refresh_token') continue;
      await setSetting(k, v === null ? '' : String(v).trim());
    }
    const after = await loadSettings(true);
    if (after.sheet_id !== before.sheet_id || after.sheet_tab !== before.sheet_tab) await sheets.markAllDirty();
    res.json({ ok: true });
  }));
  r.post('/settings/test', wrap(async (req, res) => {
    const { what } = req.body || {};
    try {
      if (what === 'search') { const out = await webSearch('serper connection test', 1, { fresh: true, test: true }); return res.json({ ok: true, message: `Serper works — received ${out.length} result${out.length === 1 ? '' : 's'}. (This test counts as one request in API usage.)` }); }
      if (what === 'ai') { await aiJson('Reply with JSON only.', 'Return {"ok":true}', 50); return res.json({ ok: true, message: 'AI key works.' }); }
      if (what === 'google') return res.json({ ok: true, message: await sheets.testGoogle() });
      if (what === 'sheets') return res.json({ ok: true, message: await sheets.testSheets() });
      res.status(400).json({ ok: false, message: 'Unknown test' });
    } catch (e) { res.json({ ok: false, message: e.message }); }
  }));

  // ===================== Google =====================
  r.post('/google/auth-url', wrap(async (req, res) => {
    try { res.json({ url: await sheets.authUrl(req.user.id) }); } catch (e) { res.status(400).json({ error: e.message }); }
  }));
  r.post('/google/disconnect', wrap(async (req, res) => { await sheets.disconnect(); res.json({ ok: true }); }));
  r.post('/google/spreadsheet', wrap(async (req, res) => {
    try {
      const s = await sheets.createSpreadsheet(req.body?.title || 'FounderFinder AI Leads');
      await setSetting('sheet_id', s.id);
      await sheets.markAllDirty();
      res.json(s);
    } catch (e) { res.status(400).json({ error: e.message }); }
  }));
  r.post('/sync', wrap(async (req, res) => {
    if (req.body?.full) await sheets.markAllDirty();
    res.json(await sheets.syncNow({ manual: true }));
  }));
  r.get('/sync', wrap(async (req, res) => res.json(await sheets.syncState())));
  r.get('/sync/log', wrap(async (req, res) => res.json(await query('SELECT * FROM sync_log ORDER BY id DESC LIMIT 20'))));

  // ===================== export =====================
  r.get('/export/backup', wrap(async (req, res) => {
    const out = {
      exported_at: new Date().toISOString(),
      companies: await query('SELECT * FROM companies ORDER BY id'),
      people: await query('SELECT * FROM people ORDER BY id'),
      sources: await query('SELECT * FROM person_sources ORDER BY id'),
      roles: await loadRoles(),
    };
    res.setHeader('content-disposition', 'attachment; filename="founderfinder-backup.json"');
    res.json(out);
  }));

  r.use((err, req, res, next) => {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    console.error('[api]', req.method, req.originalUrl, err);
    res.status(500).json({ error: err.message || 'Server error' });
  });
  return r;
}
