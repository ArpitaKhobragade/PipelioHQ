import dns from 'node:dns/promises';
import net from 'node:net';
import { ALLOW_PRIVATE_HOSTS } from './config.js';

export const UA = 'FounderFinderBot/1.0 (+company research; respects robots.txt)';

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:127.') || l.startsWith('::ffff:10.') || l.startsWith('::ffff:192.168.');
}

export async function assertPublicHost(hostname) {
  if (ALLOW_PRIVATE_HOSTS) return;
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) throw new Error('Blocked: private address');
    return;
  }
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) throw new Error('Blocked: private host');
  const addrs = await dns.lookup(hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('Blocked: host resolves to a private address');
}

// Fetch an HTML page: SSRF-safe redirects, size cap, timeout. Returns {ok,status,url,html,contentType}
export async function fetchHtml(url, { timeout = 15000, maxBytes = 2_000_000 } = {}) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(current);
    if (!/^https?:$/.test(u.protocol)) throw new Error('Unsupported protocol');
    await assertPublicHost(u.hostname);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(current, {
        redirect: 'manual', signal: ctl.signal,
        headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'en' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location'), current).toString();
        continue;
      }
      const ct = res.headers.get('content-type') || '';
      if (!res.ok) return { ok: false, status: res.status, url: current, html: '', contentType: ct };
      if (ct && !/html|xml|text/i.test(ct)) return { ok: false, status: res.status, url: current, html: '', contentType: ct };
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        chunks.push(value);
        if (size > maxBytes) { await reader.cancel(); break; }
      }
      return { ok: true, status: res.status, url: current, html: Buffer.concat(chunks).toString('utf8'), contentType: ct };
    } finally { clearTimeout(timer); }
  }
  throw new Error('Too many redirects');
}

// ---- robots.txt ----
const robotsCache = new Map();
function parseRobots(txt) {
  const groups = [];
  let cur = null, lastWasUA = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') {
      if (!lastWasUA) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
      lastWasUA = true;
    } else {
      lastWasUA = false;
      if (cur && (k === 'allow' || k === 'disallow')) cur.rules.push({ allow: k === 'allow', path: v });
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => 'founderfinderbot'.includes(a) && a !== '*' && a));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  return use.flatMap((g) => g.rules).filter((r) => r.path);
}
export async function robotsAllowed(url) {
  const u = new URL(url);
  let rules = robotsCache.get(u.origin);
  if (!rules) {
    rules = [];
    try {
      const r = await fetchHtml(u.origin + '/robots.txt', { timeout: 6000, maxBytes: 200_000 });
      if (r.ok) rules = parseRobots(r.html);
    } catch { /* no robots → allowed */ }
    robotsCache.set(u.origin, rules);
  }
  const p = u.pathname + u.search;
  let best = null;
  for (const r of rules) {
    const pat = r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
    if (new RegExp('^' + pat).test(p) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}
