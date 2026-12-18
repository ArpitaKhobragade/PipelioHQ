// End-to-end tests. External services (Serper, Google OAuth/Sheets) are LOCAL STAND-INS (see mocks.js):
// they validate our logic against documented response shapes, not the real services.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { startSite, startSerper, startGoogle } from './mocks.js';

let site, serper, google, app, base, cookie = '';
const results = {};
let HEADERS;

async function api(method, url, body, { raw = false, form = null } = {}) {
  const headers = { cookie };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  if (raw) return res;
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  if (res.status >= 400) { const e = new Error(`${method} ${url} → ${res.status} ${text}`); e.status = res.status; e.body = json; throw e; }
  return json;
}
async function waitFor(fn, { timeout = 60000, every = 300, label = 'condition' } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, every)); }
  throw new Error('Timed out waiting for ' + label);
}
// research queries only (excludes the Settings connection test)
const testQueries = () => serper.queries.filter((q) => !q.includes('connection test'));
const peopleOf = async (qs = '') => (await api('GET', `/api/people?pageSize=200${qs}`)).rows;
const finished = async (id) => ['completed', 'partial', 'failed'].includes((await api('GET', `/api/companies/${id}`)).company.status);

before(async () => {
  site = await startSite(); serper = await startSerper(); google = await startGoogle();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-test-'));
  Object.assign(process.env, {
    DB_MEMORY: 'true', DATA_DIR: dir, APP_SECRET: 'test-secret', ALLOW_PRIVATE_HOSTS: 'true',
    SERPER_BASE: serper.url, GOOGLE_SHEETS_BASE: google.url + '/v4/spreadsheets',
    GOOGLE_TOKEN_URL: google.url + '/token', GOOGLE_USERINFO_URL: google.url + '/userinfo', GOOGLE_AUTH_URL: google.url + '/auth',
    PUBLIC_URL: 'http://localhost:4000',
  });
  ({ HEADERS } = await import('../lib/sheets.js'));
  const { boot } = await import('../index.js');
  const b = await boot({ port: 0 });
  app = b; base = `http://127.0.0.1:${b.port}`;
});
after(async () => {
  const m = await import('../index.js');
  await m.stopWorker(); await m.closeDb();
  for (const s of [site, serper, google, app]) s?.server.close();
  setTimeout(() => process.exit(0), 100).unref();
});

test('auth: setup, protected API, login', async () => {
  assert.equal((await api('GET', '/api/auth/me')).needsSetup, true);
  await assert.rejects(() => api('GET', '/api/stats'), (e) => e.status === 401);
  await assert.rejects(() => api('POST', '/api/auth/setup', { email: 'a@b.co', password: 'short' }), (e) => e.status === 400);
  await api('POST', '/api/auth/setup', { email: 'owner@example.com', password: 'correct horse battery' });
  assert.equal((await api('GET', '/api/auth/me')).user.email, 'owner@example.com');
  cookie = '';
  await assert.rejects(() => api('POST', '/api/auth/login', { email: 'owner@example.com', password: 'wrong-password' }), (e) => e.status === 401);
  await api('POST', '/api/auth/login', { email: 'owner@example.com', password: 'correct horse battery' });
  assert.ok((await api('GET', '/api/stats')).totals);
});

test('settings: secrets encrypted and never returned; no Hunter/email settings; Serper test is a real request', async () => {
  // the Serper key comes ONLY from the SERPER_API_KEY environment variable
  delete process.env.SERPER_API_KEY;
  const missing = await api('POST', '/api/settings/test', { what: 'search' });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /administrator needs to set the SERPER_API_KEY environment variable in Render/);
  assert.equal((await api('GET', '/api/settings')).status.search, false);
  process.env.SERPER_API_KEY = 'test-serper-key';
  // a key sent through the API is ignored and never stored
  await api('PUT', '/api/settings', { values: { search_delay_ms: 0, concurrency: 2, google_client_id: 'cid' }, secrets: { serper_key: 'attacker-key', google_client_secret: 'csecret' } });
  const s = await api('GET', '/api/settings');
  assert.equal(s.status.search, true);
  assert.equal(s.secrets.serper_key, undefined, 'no editable Serper secret exists');
  assert.ok(!JSON.stringify(s).includes('test-serper-key') && !JSON.stringify(s).includes('attacker-key'));
  const { query } = await import('../lib/db.js');
  assert.equal((await query("SELECT 1 FROM settings WHERE key='serper_key'")).length, 0, 'never persisted in the database');
  assert.ok(!/hunter|email_lookups|public_email/i.test(JSON.stringify(s)), 'no email/Hunter settings remain');
  const t = await api('POST', '/api/settings/test', { what: 'search' });
  assert.equal(t.ok, true, t.message);
  assert.equal(serper.queries.length, 1, 'the test made one real request');
  await assert.rejects(() => api('POST', '/api/settings/test', { what: 'hunter' }), (e) => e.status === 400, 'there is no Hunter test any more');
});

test('google: OAuth connect + create spreadsheet', async () => {
  const { url } = await api('POST', '/api/google/auth-url');
  const state = new URL(url).searchParams.get('state');
  assert.ok(url.startsWith(google.url + '/auth'));
  const cb = await api('GET', `/api/google/callback?code=abc&state=${state}`, undefined, { raw: true });
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get('location'), /google=connected/);
  assert.equal((await api('GET', '/api/settings')).sync.connected, true);
  const bad = await api('GET', `/api/google/callback?code=abc&state=forged`, undefined, { raw: true });
  assert.match(bad.headers.get('location'), /google=error/);
  assert.equal((await api('POST', '/api/google/spreadsheet', { title: 'Test Leads' })).id, 'sheet1');
});

test('import: text URLs, duplicates, invalid entries, CSV upload', async () => {
  const r = await api('POST', '/api/companies/import', { text: `${site.url}\n${site.url}/\n###\nftp://bad.example.com\nhttp://127.0.0.1:1\n` });
  assert.equal(r.added, 2);
  assert.equal(r.duplicates, 1);
  assert.equal(r.invalid, 2);
  assert.equal((await api('POST', '/api/companies/import', { urls: [site.url] })).added, 0);
  const csv = `Company,Website,Notes\nAcme alias,http://localhost:${site.port},x\n`;
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'companies.csv');
  assert.equal((await api('POST', '/api/companies/import', undefined, { form })).added, 1);
  const bad = new FormData();
  bad.append('file', new Blob(['a,b\nfoo,bar\n'], { type: 'text/csv' }), 'x.csv');
  await assert.rejects(() => api('POST', '/api/companies/import', undefined, { form: bad }), (e) => e.status === 400);
});

test('ONE Serper request per company; one response yields many people; the crawl adds no searches', async () => {
  await waitFor(async () => { const s = await api('GET', '/api/companies/summary'); return !s.by_status.queued && !s.by_status.processing; }, { label: 'all companies processed' });
  const list = (await api('GET', '/api/companies?pageSize=50')).rows;
  assert.equal(list.length, 3);
  const good = list.find((c) => c.domain === `127.0.0.1:${site.port}`);
  const alias = list.find((c) => c.domain === `localhost:${site.port}`);
  const dead = list.find((c) => c.domain === '127.0.0.1:1');
  results.companyId = good.id; results.aliasId = alias.id; results.deadId = dead.id;
  assert.equal(testQueries().length, 3, 'three companies → exactly three research requests');
  for (const c of list) assert.equal((await api('GET', `/api/companies/${c.id}`)).company.searches_used, 1, c.domain + ' used exactly one request');
  assert.ok(site.calls.length > 5, 'website pages were crawled independently of Google');
  assert.ok(testQueries().every((q) => q.includes('site:linkedin.com/in') && q.includes('site:linkedin.com/company')), 'one comprehensive query');
  const usage = await api('GET', '/api/usage');
  assert.equal(usage.services.search.calls_total, 4, '3 research requests + 1 connection test');
  assert.equal(usage.companies_researched, 3);
  assert.equal(usage.avg_searches_per_company, 1);
  assert.ok(!JSON.stringify(usage).toLowerCase().includes('hunter'));

  const full = await api('GET', `/api/companies/${good.id}`);
  const c = full.company;
  assert.equal(c.name, 'Acme Robotics');
  assert.equal(c.search_status, 'ok');
  assert.ok(c.search_results >= 10);
  assert.ok(c.last_researched_at);
  assert.equal(c.linkedin_url, 'https://www.linkedin.com/company/acme-robotics');
  assert.equal(c.linkedin_followers, 12345);
  assert.match(c.linkedin_followers_source, /acme-robotics/);
  assert.ok(c.linkedin_followers_at);
  assert.equal(c.industry, null, 'industry is never guessed');
  assert.ok(c.research_sources.some((s) => s.kind === 'google_company_linkedin') && c.research_sources.some((s) => s.kind.startsWith('website_')));
  assert.ok(full.report.founders >= 3, JSON.stringify(full.report));
  assert.ok(full.report.members >= 8);

  assert.equal(dead.status, 'failed');
  assert.match(dead.error, /crawl|search/);
  assert.equal((await api('GET', `/api/companies/${dead.id}`)).company.linkedin_followers, null, 'missing follower count stays empty');
});

test('people: multiple founders and members, evidence for everyone, no fabrication, former/uncertain separated', async () => {
  const people = await peopleOf(`&company_id=${results.companyId}`);
  const by = Object.fromEntries(people.map((p) => [p.full_name, p]));
  for (const n of ['Jane Doe', 'Rahul Mehta', 'Sana Iyer', 'Alex Kim', 'Priya Rao', 'Tom Hire', 'Dev Singh', 'Maria Garcia']) assert.ok(by[n], 'missing ' + n);
  for (const n of ['Wrong Co', 'Mystery Person', 'Hidden Person', 'Meera Nair', 'Old Guy']) assert.ok(!by[n], 'should not be listed: ' + n);
  assert.equal(by['Weak Match'].match_status, 'uncertain', 'snippet-only evidence is stored but clearly uncertain');
  assert.equal(by['Weak Match'].employment, 'uncertain');
  assert.equal(by['Jane Doe'].category, 'co_founder');
  assert.equal(by['Sana Iyer'].category, 'founder');
  assert.equal(by['Dev Singh'].category, 'employee');
  assert.equal(by['Dev Singh'].designation, 'Software Engineer');
  assert.equal(by['Priya Rao'].category, 'hr');
  assert.equal(by['Tom Hire'].category, 'recruiter');
  assert.equal(by['Alex Kim'].category, 'director');
  assert.equal(by['Jane Doe'].linkedin_url, 'https://www.linkedin.com/in/jane-doe-acme');
  assert.equal(by['Jane Doe'].employment, 'current');
  assert.equal(by['Jane Doe'].match_status, 'confirmed');
  assert.equal(by['Maria Garcia'].linkedin_url, null, 'no profile in the response → left empty; no extra lookup is made');
  assert.equal(by['Maria Garcia'].match_status, 'uncertain');
  assert.equal(by['Maria Garcia'].employment, 'uncertain');
  const jane = await api('GET', `/api/people/${by['Jane Doe'].id}`);
  assert.ok(jane.sources.length >= 2 && jane.sources.every((s) => /^https?:/.test(s.url)));
  assert.ok(people.every((p) => p.source_url && p.last_researched_at && p.evidence));
  const company = await api('GET', `/api/companies/${results.companyId}`);
  assert.ok(company.former.some((f) => f.full_name === 'Old Guy'));
  assert.equal(company.report.former, 1);
  assert.ok((await peopleOf('&employment=former')).some((p) => p.full_name === 'Old Guy' && p.employment === 'former'));
  assert.ok(!(await peopleOf()).some((p) => p.full_name === 'Old Guy'), 'default list = current + uncertain');
  assert.equal(company.people.length, company.report.members);
});

test('cached search is reused; a deliberate fresh search is separate and counted', async () => {
  const before = testQueries().length;
  const u0 = (await api('GET', '/api/usage')).services.search;
  const n0 = (await peopleOf()).length;
  await api('POST', '/api/companies/retry', { ids: [results.companyId] });
  await waitFor(async () => (await finished(results.companyId)), { label: 'retry' });
  const c = (await api('GET', `/api/companies/${results.companyId}`)).company;
  assert.equal(testQueries().length, before, 'no new Serper request');
  assert.equal(c.search_status, 'cached');
  assert.equal(c.searches_used, 1);
  const u1 = (await api('GET', '/api/usage')).services.search;
  assert.equal(u1.calls_total, u0.calls_total);
  assert.equal(u1.cached_total, u0.cached_total + 1);
  assert.ok(u1.cache_hit_rate > 0);
  assert.equal((await peopleOf()).length, n0, 'no duplicate people on re-processing');

  await api('POST', `/api/companies/${results.companyId}/research`, { fresh: true });
  await waitFor(async () => { const x = (await api('GET', `/api/companies/${results.companyId}`)).company; return ['completed', 'partial'].includes(x.status) && x.searches_used === 2; }, { label: 'fresh' });
  assert.equal(testQueries().length, before + 1);
  const u2 = (await api('GET', '/api/usage')).services.search;
  assert.equal(u2.calls_total, u1.calls_total + 1);
  assert.equal(u2.fresh_total, 1);
  assert.equal((await peopleOf()).length, n0, 'fresh research merges into the existing people');
});

test('errors: invalid key, quota and missing key are explained and visible; a rejected key is not retried', async () => {
  process.env.SERPER_API_KEY = 'wrong';
  const bad = await api('POST', '/api/settings/test', { what: 'search' });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /rejected the API key/);
  const before = serper.queries.length;
  const used0 = (await api('GET', `/api/companies/${results.aliasId}`)).company.searches_used;
  await api('POST', `/api/companies/${results.aliasId}/research`, { fresh: true });
  await waitFor(async () => finished(results.aliasId), { label: 'badkey' });
  const c = (await api('GET', `/api/companies/${results.aliasId}`)).company;
  assert.equal(c.search_status, 'failed');
  assert.match(c.error, /rejected the API key/);
  assert.equal(c.searches_used, used0 + 1, 'exactly one (rejected) request, no silent retry');
  assert.equal(serper.queries.length, before, 'the stand-in only logs accepted queries');
  const issues = await api('GET', '/api/issues');
  assert.ok(issues.services.some((x) => x.service === 'search' && /rejected/.test(x.last_error)));
  process.env.SERPER_API_KEY = 'quota-key';
  const q = await api('POST', '/api/settings/test', { what: 'search' });
  assert.match(q.message, /quota or credits are exhausted/);
  assert.ok(!q.message.includes('quota-key'));
  delete process.env.SERPER_API_KEY;
  const used1 = (await api('GET', `/api/companies/${results.deadId}`)).company.searches_used;
  await api('POST', `/api/companies/${results.deadId}/research`, { fresh: false });
  await waitFor(async () => finished(results.deadId), { label: 'nokey' });
  const d = (await api('GET', `/api/companies/${results.deadId}`)).company;
  assert.match(d.error, /Serper is not configured.*SERPER_API_KEY/);
  assert.equal(d.searches_used, used1, 'no key → no request');
  process.env.SERPER_API_KEY = 'test-serper-key';
  assert.equal((await api('POST', '/api/settings/test', { what: 'search' })).ok, true);
  assert.ok(!(await api('GET', '/api/issues')).services.some((x) => x.service === 'search'), 'issue clears after a successful call');
});

test('identity: cross-company affiliations are linked by LinkedIn URL; same names are never merged', async () => {
  const jane = (await api('GET', '/api/people?q=jane&pageSize=50')).rows.filter((p) => p.full_name === 'Jane Doe');
  assert.equal(jane.length, 2, 'one affiliation per company');
  assert.notEqual(jane[0].company_id, jane[1].company_id);
  assert.equal(jane[0].also_at.length, 1);
  assert.equal(jane[0].also_at[0].person_id, jane[1].id);
  const { savePerson } = await import('../lib/discovery.js');
  const { one, query } = await import('../lib/db.js');
  const co = await one('SELECT * FROM companies WHERE id=$1', [results.companyId]);
  const a = await savePerson(co, { name: 'Sam Lee', title: 'Designer', linkedin_url: 'https://www.linkedin.com/in/sam-lee-a', confidence: 85, source_type: 't', evidence: 'e', source: { url: 'https://x.example/a' } });
  const b = await savePerson(co, { name: 'Sam Lee', title: 'Accountant', linkedin_url: 'https://www.linkedin.com/in/sam-lee-b', confidence: 85, source_type: 't', evidence: 'e', source: { url: 'https://x.example/b' } });
  assert.notEqual(a.id, b.id, 'two LinkedIn URLs = two people');
  const rows = await query(`SELECT * FROM people WHERE company_id=$1 AND norm_name='sam lee'`, [co.id]);
  assert.equal(rows.length, 2);
  assert.ok(rows.some((r) => r.match_status === 'uncertain' && /same name/.test(r.evidence)), 'the later duplicate-name record is flagged uncertain for review');
  const c = await savePerson(co, { name: 'Sam Lee', title: 'Designer', confidence: 60, source_type: 't', evidence: 'e', source: { url: 'https://x.example/c' } });
  assert.equal(c.ambiguous, true, 'a mention without a URL cannot be attached to either Sam Lee');
  assert.equal((await query(`SELECT 1 FROM people WHERE company_id=$1 AND norm_name='sam lee'`, [co.id])).length, 2);
  // the same person at a second company has its own designation and employment status
  const other = await one('SELECT * FROM companies WHERE id=$1', [results.aliasId]);
  const d = await savePerson(other, { name: 'Sam Lee', title: 'Advisor', linkedin_url: 'https://www.linkedin.com/in/sam-lee-a', confidence: 85, employment: 'former', source_type: 't', evidence: 'e', source: { url: 'https://x.example/d' } });
  assert.notEqual(d.id, a.id);
  const det = (await api('GET', `/api/people/${a.id}`)).person;
  assert.equal(det.also_at.length, 1);
  assert.equal(det.also_at[0].employment, 'former');
  assert.equal(det.designation, 'Designer');
  await query(`DELETE FROM people WHERE norm_name='sam lee'`);
});

test('people table: filters, sorting, pagination and export', async () => {
  const names = (rows) => rows.map((r) => r.full_name);
  assert.deepEqual(names(await peopleOf(`&category=co_founder&company_id=${results.companyId}`)).sort(), ['Jane Doe', 'Rahul Mehta']);
  assert.ok(names(await peopleOf('&category=recruiter')).includes('Tom Hire'));
  assert.ok(names(await peopleOf('&category=employee')).includes('Dev Singh'));
  assert.ok(names(await peopleOf('&match=uncertain')).includes('Maria Garcia'));
  assert.ok((await peopleOf('&has_linkedin=yes')).every((p) => p.linkedin_url));
  assert.ok((await peopleOf('&has_linkedin=no')).every((p) => !p.linkedin_url));
  assert.ok((await peopleOf('&designation=engineer')).every((p) => /engineer/i.test(p.designation)));
  assert.ok((await peopleOf('&location=pune')).length >= 3);
  assert.equal((await peopleOf('&q=zzzznone')).length, 0);
  assert.ok((await peopleOf('&q=acme')).length > 5, 'search by company');
  assert.equal((await api('GET', '/api/people?pageSize=3&page=2&sort=name&dir=asc')).rows.length, 3);
  const csv = await (await api('GET', '/api/people/export?category=co_founder', undefined, { raw: true })).text();
  assert.match(csv, /Person Name,Company/);
  assert.ok(csv.includes('Jane Doe') && !csv.includes('Tom Hire'));
  assert.ok(!/email|hunter/i.test(csv.split('\n')[0]));
  const ids = (await peopleOf('&category=co_founder')).slice(0, 2).map((p) => p.id).join(',');
  assert.equal((await (await api('GET', `/api/people/export?ids=${ids}`, undefined, { raw: true })).text()).trim().split('\n').length, 3, 'export selected');
});

test('outreach: queue, pause/resume, start, mark sent & next, skip, previous, remove, missing URL, former excluded', async () => {
  const ids = (await peopleOf(`&company_id=${results.companyId}&has_linkedin=yes`)).map((p) => p.id);
  const noLi = (await peopleOf(`&company_id=${results.companyId}&has_linkedin=no`)).map((p) => p.id);
  const former = (await peopleOf('&employment=former')).map((p) => p.id);
  const add = await api('POST', '/api/outreach/add', { ids: [...ids, ...noLi, ...former] });
  assert.equal(add.added, ids.length + noLi.length, 'people without a LinkedIn URL are queued too (Open LinkedIn is disabled for them)');
  assert.equal(add.no_linkedin, noLi.length);
  assert.equal(add.former_skipped, former.length, 'former employees are not queued by default');
  assert.equal((await api('POST', '/api/outreach/add', { ids })).added, 0);
  let st = await api('POST', '/api/outreach/start');
  const total = ids.length + noLi.length;
  assert.equal(st.stats.position, 1);
  const first = st.items.find((i) => i.qid === st.cursor);
  assert.ok(st.items.some((i) => !i.linkedin_url), 'a person without a URL is visible in the queue');
  assert.ok(first.linkedin_url.startsWith('https://www.linkedin.com/in/'));
  assert.equal(first.company_followers, 12345);
  st = await api('POST', '/api/outreach/pause', { paused: true });
  assert.equal(st.paused, true);
  await assert.rejects(() => api('POST', '/api/outreach/act', { qid: st.cursor, action: 'sent' }), (e) => e.status === 409 && /paused/.test(e.body.error));
  st = await api('POST', '/api/outreach/pause', { paused: false });
  assert.equal(st.paused, false);
  st = await api('POST', '/api/outreach/act', { qid: st.cursor, action: 'sent' });
  assert.equal(st.stats.sent, 1);
  assert.equal(st.stats.position, 2);
  const sentPerson = (await api('GET', `/api/people/${first.person_id}`)).person;
  assert.equal(sentPerson.outreach_status, 'sent');
  assert.ok(sentPerson.sent_at);
  results.sentId = first.person_id;
  const second = st.cursor;
  st = await api('POST', '/api/outreach/act', { qid: st.cursor, action: 'skipped' });
  assert.equal(st.stats.skipped, 1);
  st = await api('POST', '/api/outreach/previous');
  assert.equal(st.cursor, second);
  st = await api('POST', '/api/outreach/remove', { qid: st.cursor });
  assert.equal(st.stats.total, total - 1);
  while (!st.stats.finished) st = await api('POST', '/api/outreach/act', { qid: st.cursor, action: 'sent' });
  assert.equal(st.stats.remaining, 0);
  const janeOther = (await peopleOf(`&company_id=${results.aliasId}`)).find((p) => p.full_name === 'Jane Doe');
  assert.equal(janeOther.outreach_status, 'sent', 'the same LinkedIn profile under another company is not contacted twice');
  await api('PATCH', `/api/people/${first.person_id}`, { outreach_status: 'already_connected' });
  assert.equal((await api('GET', `/api/people/${first.person_id}`)).person.sent_at, null);
  await api('PATCH', `/api/people/${first.person_id}`, { outreach_status: 'sent' });
});

test('google sheets: one row per affiliation, stable Lead IDs, updates (no duplicates), history kept, failures retried', async () => {
  const total = (await api('GET', '/api/people?employment=any&pageSize=1')).total;
  const r = await api('POST', '/api/sync', { full: true });
  assert.equal(r.status, 'ok', JSON.stringify(r));
  const rows = google.state.tabs.Leads;
  assert.deepEqual(rows[0], HEADERS);
  assert.equal(rows.length - 1, total, 'one row per person-company affiliation (former included)');
  assert.equal(new Set(rows.slice(1).map((x) => x[0])).size, total, 'unique stable Lead IDs');
  const col = (n) => HEADERS.indexOf(n);
  const jane = rows.find((x) => x[col('Person Name')] === 'Jane Doe' && x[col('Company Website')].includes('127.0.0.1'));
  assert.equal(jane[col('Company Followers')], 12345);
  assert.equal(jane[col('Category')], 'Co-founder');
  assert.equal(jane[col('Employment Status')], 'Current');
  assert.equal(jane[col('Verification Status')], 'Confirmed');
  assert.equal(rows.find((x) => x[col('Person Name')] === 'Old Guy')[col('Employment Status')], 'Former');
  assert.ok(!rows[0].some((h) => /email/i.test(h)));
  const sent = rows.find((x) => x[0] === String(results.sentId));
  assert.equal(sent[col('Outreach Status')], 'Sent');
  assert.match(sent[col('Date Sent')], /UTC$/);
  const leadIds = new Map(rows.slice(1).map((x) => [x[col('Person Name')] + x[col('Company Website')], x[0]]));

  await api('PATCH', `/api/people/${results.sentId}`, { outreach_status: 'already_pending' });
  const r2 = await api('POST', '/api/sync');
  assert.equal(r2.status, 'ok');
  assert.equal(r2.added, 0);
  assert.ok(r2.updated >= 1);
  const upd = google.state.tabs.Leads.find((x) => x[0] === String(results.sentId));
  assert.equal(upd[col('Outreach Status')], 'Already Pending');
  assert.equal(upd[col('Date Sent')], '');
  assert.equal(google.state.tabs.Leads.length - 1, total);
  // re-processing the same company creates no rows and keeps every Lead ID
  await api('POST', '/api/companies/retry', { ids: [results.companyId] });
  await waitFor(async () => ['completed', 'partial'].includes((await api('GET', `/api/companies/${results.companyId}`)).company.status), { label: 'resync' });
  await api('POST', '/api/sync');
  assert.equal(google.state.tabs.Leads.length - 1, total);
  for (const x of google.state.tabs.Leads.slice(1)) assert.equal(leadIds.get(x[col('Person Name')] + x[col('Company Website')]), x[0]);

  google.state.failNext = 1;
  await api('PATCH', `/api/people/${results.sentId}`, { outreach_status: 'sent' });
  assert.equal((await api('POST', '/api/sync')).status, 'error');
  assert.match((await api('GET', '/api/sync')).last.message, /permission/);
  assert.equal((await api('POST', '/api/sync')).status, 'ok');
  assert.equal((await api('GET', '/api/sync')).pending, 0);
  assert.equal(google.state.tabs.Leads.find((x) => x[0] === String(results.sentId))[col('Outreach Status')], 'Sent');
});

test('sheets: an older column layout is kept under another name and a fresh tab is written', async () => {
  google.state.tabs.Leads[0] = ['Company Name', 'Website', 'Professional Email', 'Lead ID'];
  await api('POST', '/api/sync', { full: true });
  assert.ok(google.state.renamed && /old layout/.test(google.state.renamed));
  assert.deepEqual(google.state.tabs.Leads[0], HEADERS);
  assert.ok(google.state.tabs[google.state.renamed]);
});

test('dashboard statistics and usage come from real records', async () => {
  const s = await api('GET', '/api/stats');
  assert.equal(s.totals.people, (await api('GET', '/api/people?pageSize=1')).total);
  assert.equal(s.totals.companies, 3);
  assert.ok(s.totals.founders >= 3 && s.totals.hr >= 1);
  assert.equal(s.totals.confirmed + s.totals.uncertain, s.totals.people);
  assert.ok(!('emails' in s.totals) && !('verified' in s.totals));
  assert.equal(s.days.length, 30);
  const u = await api('GET', '/api/usage');
  assert.ok(u.services.search.est_cost_month >= 0 && u.price_is_configured === false, 'cost is labelled as an estimate from a default price');
  assert.equal(u.companies_researched, 3);
});

test('bulk actions and delete', async () => {
  const ids = (await peopleOf('&status=not_contacted')).slice(0, 2).map((r) => r.id);
  await api('POST', '/api/people/bulk', { ids, action: 'set_status', value: 'skipped' });
  assert.equal((await peopleOf('&status=skipped')).filter((p) => ids.includes(p.id)).length, ids.length);
  assert.equal((await api('POST', '/api/people/bulk', { ids, action: 'delete' })).affected, ids.length);
  await api('POST', '/api/companies/delete', { ids: [results.companyId] });
  assert.equal((await peopleOf(`&company_id=${results.companyId}`)).length, 0);
});

test('listing page: companies are read from a page, confirmed, then each is researched with ONE search (name-only works)', async () => {
  // preview reads the page only: nothing is saved and no search is made
  const before = serper.queries.length;
  const p = await api('POST', '/api/companies/listing/preview', { url: `${site.url}/listing` });
  assert.equal(serper.queries.length, before, 'previewing makes no search');
  const names = p.companies.map((c) => c.name);
  assert.deepEqual(names, ['Acme Robotics', 'Northwind Foundry', 'Globex Labs', 'Initech', 'Umbrella Health', 'Hooli']);
  assert.ok(!names.some((n) => /home|privacy|terms|about|careers/i.test(n)), 'navigation and footer links are not companies');
  assert.equal(p.companies.find((c) => c.name === 'Globex Labs').website, 'https://www.globex-labs.example.org');
  assert.equal(p.companies.find((c) => c.name === 'Initech').website, null, 'no link on the page → no website invented');
  assert.equal(p.companies.find((c) => c.name === 'Hooli').website, null, 'a social-media link is not a company website');
  assert.equal(p.with_website, 4, 'Acme, Northwind, Globex and Umbrella link to a website');
  const t = await api('POST', '/api/companies/listing/preview', { url: `${site.url}/listing-table` });
  assert.deepEqual(t.companies.map((c) => c.name), ['Alpha Dynamics', 'Beta Works', 'Gamma Grid', 'Delta Forge']);
  assert.equal(t.method, 'table');
  const e = await api('POST', '/api/companies/listing/preview', { url: `${site.url}/listing-empty` });
  assert.equal(e.companies.length, 0);
  assert.ok(e.notes.length, 'an unreadable page is explained, not guessed');
  await assert.rejects(() => api('POST', '/api/companies/listing/preview', { url: `${site.url}/nope` }), (x) => x.status === 400);
  await assert.rejects(() => api('POST', '/api/companies/listing/import', { companies: [] }), (x) => x.status === 400);

  // confirm: Northwind (name only) is new; Acme Robotics already exists (crawled earlier) so it is not researched twice
  const imp = await api('POST', '/api/companies/listing/import', { url: p.page_url, companies: [{ name: 'Northwind Foundry' }, { name: 'Acme Robotics' }] });
  assert.equal(imp.added, 1); assert.equal(imp.name_only, 1); assert.equal(imp.duplicates, 1);
  const co = (await api('GET', '/api/companies?q=Northwind')).rows[0];
  assert.equal(co.domain, null); assert.equal(co.website, null);
  await waitFor(async () => finished(co.id), { label: 'northwind' });
  const d = (await api('GET', `/api/companies/${co.id}`));
  assert.equal(d.company.name, 'Northwind Foundry');
  assert.equal(d.company.searches_used, 1, 'exactly one Serper request');
  assert.equal(serper.queries.filter((q) => q.includes('Northwind Foundry')).length, 1);
  assert.ok(!/site:\S*\.\S+ ?\)?$/.test(serper.queries.find((q) => q.includes('Northwind Foundry')).replace(/site:linkedin\.com\/(in|company)/g, '')), 'no site: filter without a website');
  assert.match(d.company.linkedin_url, /linkedin\.com\/company\/northwind-foundry/);
  const founders = d.people.filter((x) => ['founder', 'co_founder'].includes(x.category));
  assert.deepEqual(founders.map((x) => x.full_name).sort(), ['Nora Wells', 'Omar Reyes']);
  assert.equal(founders.find((x) => x.full_name === 'Nora Wells').linkedin_url, 'https://www.linkedin.com/in/nora-wells-nf');
  assert.equal(founders.find((x) => x.full_name === 'Omar Reyes').linkedin_url, 'https://www.linkedin.com/in/omar-reyes-nf');
  // importing the same listing again adds nothing
  const again = await api('POST', '/api/companies/listing/import', { url: p.page_url, companies: [{ name: 'northwind foundry' }] });
  assert.equal(again.added, 0);
  // a name-only company exports/syncs cleanly
  const exp = await fetch(`${base}/api/companies/export`, { headers: { cookie } });
  assert.equal(exp.status, 200);
});

test('listing page, one step: every company found is imported and queued (up to the limit) with no website needed from the user', async () => {
  const before = serper.queries.length;
  const r = await api('POST', '/api/companies/listing/research', { url: `${site.url}/listing-table`, limit: 3 });
  assert.equal(r.found, 4); assert.equal(r.requested, 3); assert.equal(r.added, 3); assert.equal(r.not_imported_over_limit, 1);
  assert.equal(r.with_website + r.name_only, 3);
  const rows = (await api('GET', '/api/companies?q=&pageSize=50')).rows.filter((c) => ['Alpha Dynamics', 'Beta Works', 'Gamma Grid', 'Delta Forge'].includes(c.name));
  assert.deepEqual(rows.map((c) => c.name).sort(), ['Alpha Dynamics', 'Beta Works', 'Gamma Grid']);
  for (const c of rows) await waitFor(async () => finished(c.id), { label: c.name, timeout: 60000 });
  assert.equal(serper.queries.length - before, 3, 'exactly one search per imported company');
  const done = (await api('GET', '/api/companies?pageSize=50')).rows.filter((c) => ['Alpha Dynamics', 'Beta Works', 'Gamma Grid'].includes(c.name));
  assert.ok(done.every((c) => c.searched_name === c.name), 'the list shows which company name was searched');
  await assert.rejects(() => api('POST', '/api/companies/listing/research', { url: `${site.url}/listing-empty` }), (e) => e.status === 422);
  await assert.rejects(() => api('POST', '/api/companies/listing/research', { url: '' }), (e) => e.status === 400);
});

test('a pasted address that is a PAGE LISTING MANY COMPANIES is researched as those companies, not as one company', async () => {
  const before = (await api('GET', '/api/companies?pageSize=200')).total;
  const r = await api('POST', '/api/companies/import', { text: `${site.url}/listing-many`, limit: 2 });
  assert.equal(r.listings.length, 1);
  assert.equal(r.listings[0].found, 9); assert.equal(r.listings[0].added, 2); assert.equal(r.listings[0].not_imported_over_limit, 7);
  assert.equal(r.added, 2);
  const all = (await api('GET', '/api/companies?pageSize=200')).rows;
  assert.equal(all.length, before + 2, 'only the listed companies were added; the listing site itself is not a company');
  assert.ok(all.some((c) => c.name === 'Orbit Pay') && all.some((c) => c.name === 'Quill Health'));
  // a team page (people cards, no outbound company links) is NOT mistaken for a listing
  const t = await api('POST', '/api/companies/import', { text: `${site.url}/team` });
  assert.equal(t.listings.length, 0);
  for (const c of all.filter((x) => ['Orbit Pay', 'Quill Health'].includes(x.name))) await waitFor(async () => finished(c.id), { label: c.name, timeout: 60000 });
});

test('a company list spread over several pages is read in full', async () => {
  const p = await api('POST', '/api/companies/listing/preview', { url: `${site.url}/listing-paged?page=1` });
  assert.equal(p.companies.length, 15, 'all three pages were read');
  assert.ok(p.notes.some((n) => /3 pages/.test(n)));
  assert.equal(p.companies[0].name, 'Paged Co A'); assert.equal(p.companies[14].name, 'Paged Co O');
});

test('by default every company on a listing page is imported (no hidden cap) and lists can show all rows', async () => {
  const r = await api('POST', '/api/companies/listing/research', { url: `${site.url}/listing-paged?page=1` });
  assert.equal(r.found, 15); assert.equal(r.requested, 15); assert.equal(r.added, 15); assert.equal(r.not_imported_over_limit, 0);
  const all = await api('GET', '/api/companies?pageSize=1000');
  assert.equal(all.pageSize, 1000);
  assert.ok(all.rows.length >= 15);
  assert.equal((await api('GET', '/api/people?pageSize=1000')).pageSize, 1000);
});

test('several companies can be requested by NAME (one per line) without any website', async () => {
  const r = await api('POST', '/api/companies/import', { text: 'Northwind Foundry\n1. Quill Labs\nOrbit Pay Ltd\n\n' });
  assert.equal(r.name_only, 2, 'Northwind already exists as a company; the other two are new');
  assert.equal(r.duplicates, 1);
  assert.equal(r.added, 2);
  const rows = (await api('GET', '/api/companies?pageSize=1000')).rows;
  const q = rows.find((c) => c.name === 'Quill Labs');
  assert.ok(q && q.domain === null && q.website === null, 'numbering is stripped and no website is invented');
  await waitFor(async () => finished(q.id), { label: 'quill' });
  await waitFor(async () => (await api('GET', '/api/companies?pageSize=1000')).rows.filter((c) => ['Quill Labs', 'Orbit Pay Ltd'].includes(c.name)).every((c) => ['completed', 'partial', 'failed'].includes(c.status)), { label: 'orbit' });
  assert.equal(serper.queries.filter((x) => x.includes('Quill Labs')).length, 1);
  assert.equal(serper.queries.filter((x) => x.includes('Orbit Pay Ltd')).length, 1, 'one search per new company');
});

test('outreach: all founders with a LinkedIn URL can be queued in one call, and the list carries name + URL', async () => {
  const r = await api('POST', '/api/outreach/add', { filter: { group: 'founders', has_linkedin: 'yes' } });
  assert.ok(r.state.items.every((i) => i.full_name && i.linkedin_url), 'only people with a LinkedIn URL were queued');
  assert.ok(r.state.items.length >= 1 && r.added >= 1);
});
