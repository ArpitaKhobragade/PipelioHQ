import crypto from 'node:crypto';
import { ENDPOINTS } from './config.js';
import { loadSettings, serperKey } from './settings.js';
import { query, one } from './db.js';
import { sleep, withRetry, cleanText } from './util.js';

export class NotConfigured extends Error {
  constructor(what, message) { super(message || `${what} is not configured. Add it in Settings → Integrations.`); this.code = 'NOT_CONFIGURED'; }
}
export const SERPER_MISSING = 'The Serper API key is not configured. The administrator needs to set the SERPER_API_KEY environment variable in Render (service → Environment) and redeploy.';

// Never let the Serper key appear in a message, log line or API response.
export function redact(text) {
  const k = serperKey();
  return k && k.length >= 4 ? String(text ?? '').split(k).join('[redacted]') : String(text ?? '');
}

const SERVICE_NAMES = { search: 'Google search', ai: 'AI provider', google: 'Google', sheets: 'Google Sheets' };

// Turn raw HTTP failures into something a person can act on.
export function explain(service, status, raw = '') {
  const name = SERVICE_NAMES[service] || service;
  const low = String(raw).toLowerCase();
  if (status === 401 || (status === 403 && /key|credential|unauth|invalid|not valid|api_key/.test(low))) return { code: 'AUTH', message: `${name} rejected the API key (${status}). Check that the key configured on the server (the SERPER_API_KEY environment variable for search) is correct, active and not revoked.` };
  if (status === 402 || (status === 429 && /quota|limit|credit|exceed|usage/.test(low)) || /quota|credits?|usage limit|exceeded/.test(low) && status >= 400) return { code: 'QUOTA', message: `${name} quota or credits are exhausted (${status}). Top up the plan or wait for the quota to reset; results found so far are saved.` };
  if (status === 403) return { code: 'AUTH', message: `${name} denied access (403): ${redact(cleanText(raw, 140))}` };
  if (status === 429) return { code: 'RATE', message: `${name} is rate-limiting requests (429). The app retries with backoff; lower “Companies processed at once” or raise the delay between searches if it persists.` };
  if (status >= 500) return { code: 'SERVER', message: `${name} had a server error (${status}). It will be retried.` };
  if (!status) return { code: 'NETWORK', message: `Could not reach ${name}: ${cleanText(raw, 120)}` };
  return { code: 'HTTP', message: `${name} error ${status}: ${cleanText(raw, 160)}` };
}

async function health(service, ok, message) {
  try {
    if (ok) await query(`INSERT INTO service_health(service,last_ok_at) VALUES($1,now()) ON CONFLICT(service) DO UPDATE SET last_ok_at=now()`, [service]);
    else await query(`INSERT INTO service_health(service,last_error,last_error_at) VALUES($1,$2,now()) ON CONFLICT(service) DO UPDATE SET last_error=$2, last_error_at=now()`, [service, message]);
  } catch { /* health is advisory */ }
}
export async function track(service, field = 'calls', n = 1) {
  const col = { calls: 'calls', cached: 'cached', errors: 'errors', fresh: 'fresh' }[field];
  try {
    await query(`INSERT INTO api_usage(day,service,${col}) VALUES(current_date,$1,$2) ON CONFLICT(day,service) DO UPDATE SET ${col}=api_usage.${col}+$2`, [service, n]);
  } catch { /* advisory */ }
}

export async function getJson(url, opts = {}, timeout = 25000, service = null) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    let res;
    try { res = await fetch(url, { ...opts, signal: ctl.signal }); } catch (e) {
      const x = explain(service, 0, e.name === 'AbortError' ? 'timed out' : e.message);
      throw Object.assign(new Error(x.message), { code: x.code, friendly: true });
    }
    const body = await res.text();
    let json = null;
    try { json = JSON.parse(body); } catch { /* */ }
    if (!res.ok) {
      const raw = json?.error?.message || json?.message || json?.errors?.[0]?.details || json?.error_description || (typeof json?.error === 'string' ? json.error : '') || body;
      const x = explain(service || 'service', res.status, raw);
      throw Object.assign(new Error(x.message), { status: res.status, code: x.code, friendly: true, raw: cleanText(raw, 300) });
    }
    return json;
  } finally { clearTimeout(t); }
}
const retryable = (e) => !e.status ? e.code === 'NETWORK' : e.status === 429 || e.status >= 500;
const fatal = (e) => e.code === 'AUTH' || e.code === 'QUOTA';

// every attempt that actually leaves for the provider is counted (a retry after a 429/5xx is a real extra request)
async function call(service, fn, retryOpts = {}, { fresh = false, onAttempt } = {}) {
  const attempt = async () => { await track(service, 'calls'); if (fresh) await track(service, 'fresh'); onAttempt?.(); return fn(); };
  try {
    const r = await withRetry(attempt, { tries: 3, base: 1500, shouldRetry: retryable, ...retryOpts });
    await health(service, true);
    return r;
  } catch (e) {
    await track(service, 'errors');
    await health(service, false, e.message);
    throw e;
  }
}

// ---------- Search (Google results via API providers) ----------
let searchChain = Promise.resolve();
let lastSearchAt = 0;
export const searchStats = { total: 0 };

export function searchConfigured(s) { return !!s.serper_key; } // Serper is the only search provider

export const normQuery = (q) => String(q).toLowerCase().replace(/\s+/g, ' ').trim();

export async function webSearch(q, num = 10, { fresh = false, test = false } = {}) {
  const s = await loadSettings();
  if (!searchConfigured(s)) throw new NotConfigured('Serper', SERPER_MISSING);
  const key = crypto.createHash('sha1').update(`serper|${num}|${normQuery(q)}`).digest('hex');
  if (!fresh) { // cached responses are reused forever unless an expiry is configured; a deliberate fresh search bypasses the cache
    const hit = s.search_cache_days > 0
      ? await one(`SELECT results FROM search_cache WHERE key=$1 AND created_at > now() - ($2 || ' days')::interval`, [key, String(s.search_cache_days)])
      : await one('SELECT results FROM search_cache WHERE key=$1', [key]);
    if (hit) { await track('search', 'cached'); return Object.assign(typeof hit.results === 'string' ? JSON.parse(hit.results) : hit.results, { meta: { cached: true, requests: 0 } }); }
  }
  const meta = { cached: false, requests: 0 };
  const run = async () => {
    const wait = lastSearchAt + s.search_delay_ms - Date.now();
    if (wait > 0) await sleep(wait);
    lastSearchAt = Date.now();
    searchStats.total++;
    return call('search', async () => {
      const j = await getJson(`${ENDPOINTS.serper}/search`, { method: 'POST', headers: { 'X-API-KEY': s.serper_key, 'content-type': 'application/json' }, body: JSON.stringify({ q, num }) }, 25000, 'search');
      return (j.organic || []).map((r) => ({ title: r.title || '', link: r.link, snippet: r.snippet || '' }));
    }, { tries: 2, base: 2000 }, { fresh: fresh && !test, onAttempt: () => { meta.requests++; } }).catch((e) => { throw Object.assign(e, { meta }); });
  };
  const p = searchChain.then(run, run).then(async (results) => {
    {
      await query(`INSERT INTO search_cache(key,provider,query,results,created_at) VALUES($1,$2,$3,$4::jsonb,now()) ON CONFLICT(key) DO UPDATE SET results=EXCLUDED.results, created_at=now()`,
        [key, 'serper', q.slice(0, 500), JSON.stringify(results)]);
    }
    return Object.assign(results, { meta });
  });
  searchChain = p.catch(() => {});
  return p;
}

// ---------- AI (Anthropic) – optional, strictly grounded extraction ----------
export async function aiConfigured() { const s = await loadSettings(); return !!(s.ai_key && s.ai_enabled); }

export async function aiJson(system, user, maxTokens = 3000) {
  const s = await loadSettings();
  if (!s.ai_key) throw new NotConfigured('Anthropic API key');
  const j = await call('ai', () => getJson(`${ENDPOINTS.anthropic}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': s.ai_key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: s.ai_model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
  }, 60000, 'ai'), { tries: 2, base: 2000 });
  const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The AI provider returned no JSON, so nothing was extracted.');
  try { return JSON.parse(m[0]); } catch { throw new Error('The AI provider returned malformed JSON, so nothing was extracted.'); }
}

// ---------- Google (OAuth / Sheets low-level) ----------
export async function googleFetch(url, opts = {}, service = 'sheets') {
  return call(service, () => getJson(url, opts, 40000, service));
}

// ---------- usage reporting ----------
const COST_PER_1K = { serper: 1.0 }; // rough defaults for ESTIMATES only; set the real price of your plan in Settings
export async function usageReport() {
  const s = await loadSettings();
  const rows = await query(`SELECT to_char(day,'YYYY-MM-DD') AS day, service, calls, cached, errors, fresh FROM api_usage ORDER BY day`);
  const sum = (svc, f, pred = () => true) => rows.filter((r) => r.service === svc && pred(r)).reduce((a, r) => a + (r[f] || 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const per1k = s.search_cost_per_1k > 0 ? s.search_cost_per_1k : COST_PER_1K.serper;
  const priced = s.search_cost_per_1k > 0;
  const out = { services: {}, per_day: rows.filter((r) => r.day > new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)), search_cost_per_1k: per1k, price_is_configured: priced, currency: 'USD', health: await query('SELECT * FROM service_health') };
  for (const svc of ['search', 'ai']) {
    out.services[svc] = {
      calls_today: sum(svc, 'calls', (r) => r.day === today), calls_month: sum(svc, 'calls', (r) => r.day.startsWith(month)), calls_total: sum(svc, 'calls'),
      cached_total: sum(svc, 'cached'), fresh_total: sum(svc, 'fresh'), errors_total: sum(svc, 'errors'),
    };
  }
  const sv = out.services.search;
  sv.cache_hit_rate = sv.calls_total + sv.cached_total ? Math.round((sv.cached_total / (sv.calls_total + sv.cached_total)) * 100) : 0;
  sv.est_cost_month = Math.round((sv.calls_month * per1k) / 10) / 100; // estimate = requests × configured price per 1,000; not an invoice
  const per = await one(`SELECT count(*) FILTER (WHERE last_researched_at IS NOT NULL)::int AS n, COALESCE(sum(searches_used),0)::int AS reqs FROM companies`);
  out.companies_researched = per.n;
  out.company_requests = per.reqs;
  out.avg_searches_per_company = per.n ? Math.round((per.reqs / per.n) * 100) / 100 : 0;
  return out;
}
export { fatal };
