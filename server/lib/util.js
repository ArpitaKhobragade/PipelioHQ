export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function normalizeWebsite(input) {
  if (!input) return null;
  let s = String(input).trim().replace(/^["'<\s]+|["'>\s,;]+$/g, '');
  if (!s || /\s/.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') && host !== 'localhost') return null;
  if (!/^[a-z0-9.-]+$/.test(host) && !/^xn--/.test(host)) return null;
  const domain = host.replace(/^www\./, '');
  const port = u.port ? ':' + u.port : '';
  return { domain: domain + port, website: `${u.protocol}//${u.host}`, host };
}

export function normName(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
export function normText(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function normLinkedinProfile(url) {
  const m = String(url || '').match(/linkedin\.com\/in\/([^/?#\s]+)/i);
  if (!m) return null;
  let slug;
  try { slug = decodeURIComponent(m[1]); } catch { slug = m[1]; }
  slug = slug.toLowerCase().replace(/\/+$/, '');
  if (!slug || ['dir', 'pub'].includes(slug)) return null;
  return `https://www.linkedin.com/in/${encodeURIComponent(slug)}`;
}
export function normLinkedinCompany(url) {
  const m = String(url || '').match(/linkedin\.com\/(company|school|showcase)\/([^/?#\s]+)/i);
  if (!m) return null;
  let slug;
  try { slug = decodeURIComponent(m[2]); } catch { slug = m[2]; }
  return `https://www.linkedin.com/company/${encodeURIComponent(slug.toLowerCase())}`;
}

export function parseCount(str) {
  const m = String(str || '').replace(/,/g, '').match(/([\d.]+)\s*([KkMm])?/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (Number.isNaN(n)) return null;
  if (m[2]) n *= /k/i.test(m[2]) ? 1e3 : 1e6;
  return Math.round(n);
}

export function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export function cleanText(s, max = 1000) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function titleCase(s) {
  return s.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
}

export async function withRetry(fn, { tries = 3, base = 800, shouldRetry = () => true } = {}) {
  let err;
  for (let i = 0; i < tries; i++) {
    try { return await fn(i); } catch (e) {
      err = e;
      if (i === tries - 1 || !shouldRetry(e)) break;
      await sleep(base * 2 ** i + Math.random() * 200);
    }
  }
  throw err;
}
