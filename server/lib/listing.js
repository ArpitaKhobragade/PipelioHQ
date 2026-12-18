// Extract company names (and, when the page links to them, their websites) from a listing page.
// Nothing is invented: every name comes literally from the page. The user reviews the list before any research (and any Serper request) happens.
import * as cheerio from 'cheerio';
import { fetchHtml } from './http.js';
import { normText, cleanText } from './util.js';
import { aiConfigured, aiJson } from './providers.js';

const MAX_COMPANIES = 500;
const SOCIAL = /(^|\.)(linkedin|twitter|x|facebook|instagram|youtube|youtu|github|medium|tiktok|pinterest|reddit|wikipedia|crunchbase|angel|wellfound|producthunt|t|wa|bit|goo|apple|google|play|apps|maps|whatsapp|telegram|discord|substack)\.[a-z.]{2,}$/i;
const GENERIC = new Set([
  'home', 'about', 'about us', 'contact', 'contact us', 'login', 'log in', 'sign in', 'sign up', 'register', 'privacy', 'privacy policy', 'terms', 'terms of service', 'terms and conditions',
  'read more', 'learn more', 'view all', 'see all', 'load more', 'next', 'previous', 'prev', 'blog', 'careers', 'jobs', 'pricing', 'faq', 'search', 'menu', 'skip to content', 'subscribe', 'submit',
  'apply', 'view profile', 'visit website', 'website', 'details', 'companies', 'all companies', 'startups', 'portfolio', 'our portfolio', 'team', 'our team', 'news', 'press', 'events', 'resources',
  'help', 'support', 'cookies', 'cookie policy', 'sitemap', 'back to top', 'share', 'tweet', 'email', 'newsletter', 'filter', 'filters', 'sort', 'clear all', 'categories', 'category', 'more', 'less',
  'show more', 'show less', 'open', 'close', 'yes', 'no', 'cancel', 'ok', 'all',
]);
const SKIP_AREA = 'nav, header, footer, aside, form, script, style, noscript, [role=navigation], [role=banner], [role=contentinfo], [aria-hidden=true]';

const host = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const rootOf = (h) => h.split('.').slice(-2).join('.');

export function validName(raw) {
  const s = cleanText(raw, 200);
  if (!s || s.length < 2 || s.length > 70) return null;
  if (!/[\p{L}]/u.test(s)) return null;
  if (/^(https?:|www\.)|@/.test(s) || /^(link to|visit|go to|open)\b/i.test(s) || /\bwebsite\s*$/i.test(s) && /^link/i.test(s)) return null;
  if (s.split(/\s+/).length > 8) return null;
  if (/[.!?]$/.test(s) && s.split(/\s+/).length > 3) return null; // a sentence, not a name
  const n = normText(s);
  if (!n || GENERIC.has(n) || /^\d+$/.test(n)) return null;
  return s;
}

function externalSite(href, pageUrl) {
  if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) return null;
  let u;
  try { u = new URL(href, pageUrl); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!h.includes('.') || rootOf(h) === rootOf(host(pageUrl)) || SOCIAL.test(h)) return null;
  return `${u.protocol}//${u.host}`;
}

function nameOf($, el) {
  const $el = $(el);
  if (/^h[1-6]$/i.test(el.tagName)) return validName($el.text());
  const cands = [
    $el.find('[itemprop=name]').first().text(),
    $el.find('h1,h2,h3,h4,h5,h6').first().text(),
    $el.find('[class]').filter((_, e) => /name|title|company/i.test($(e).attr('class') || '') && !/description|year|link|item$|wrap|row|col/i.test($(e).attr('class') || '') && $(e).children().length < 3).first().text(),
  ];
  for (const c of cands) { const v = validName(String(c).split(/\s+[|–—]\s+/)[0]); if (v) return v; }
  const a = $el.find('a').filter((_, e) => validName($(e).text())).first();
  if (a.length) { const v = validName($(a).text()); if (v) return v; }
  if (/^(li|tr|td|dd|dt|p)$/i.test(el.tagName)) { const v = validName($el.clone().children('ul,ol').remove().end().text()); if (v) return v; }
  // rows laid out as <div>s without helpful class names: the first leaf element holding a name-like text (not a year or a number)
  for (const e of $el.find('*').toArray()) { if ($(e).children().length) continue; const v = validName($(e).text()); if (v && !/^[\d\W]/.test(v)) return v; }
  const alt = $el.find('img[alt]').first().attr('alt');
  return validName(alt);
}

function siteOf($, el, pageUrl) {
  const links = $(el).is('a') ? [el] : $(el).find('a[href]').toArray();
  const ranked = links.map((a) => ({ a, site: externalSite($(a).attr('href'), pageUrl), txt: $(a).text().toLowerCase() })).filter((x) => x.site);
  const pref = ranked.find((x) => /website|visit|site|www\.|\.com|\.io|\.ai|\.co/.test(x.txt)) || ranked[0];
  return pref ? pref.site : null;
}

function fromJsonLd($, pageUrl) {
  const out = [];
  const take = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(take);
    const t = [].concat(o['@type'] || []).join(' ');
    if (/Organization|Corporation|LocalBusiness|Company/i.test(t) && o.name) { const n = validName(o.name); if (n) out.push({ name: n, website: externalSite(o.url, pageUrl) }); }
    if (o.item) take(o.item);
    for (const k of ['itemListElement', '@graph', 'hasPart', 'member', 'subOrganization']) if (o[k]) take(o[k]);
    if (/ListItem/i.test(t) && o.name && !o.item) { const n = validName(o.name); if (n) out.push({ name: n, website: externalSite(o.url, pageUrl) }); }
  };
  $('script[type="application/ld+json"]').each((_, s) => { try { take(JSON.parse($(s).contents().text())); } catch { /* ignore malformed JSON-LD */ } });
  return out.length > 1 ? out : []; // a single Organization is the site's own company, not a list
}

function fromTables($, pageUrl) {
  let best = [];
  $('table').each((_, t) => {
    if ($(t).closest(SKIP_AREA).length) return;
    const rows = $(t).find('tr').toArray();
    if (rows.length < 3) return;
    const heads = $(rows[0]).children('th,td').toArray().map((c) => normText($(c).text()));
    const col = heads.findIndex((h) => /^(company|company name|name|startup|startup name|organization|organisation|brand|business|portfolio company)$/.test(h));
    if (col < 0) return;
    const wcol = heads.findIndex((h) => /^(website|web site|url|link|domain|site)$/.test(h));
    const items = [];
    for (const r of rows.slice(1)) {
      const cells = $(r).children('td,th').toArray();
      const c = cells[col];
      if (!c) continue;
      const name = validName($(c).text());
      if (!name) continue;
      const w = wcol >= 0 && cells[wcol] ? ($(cells[wcol]).find('a').attr('href') || $(cells[wcol]).text().trim()) : null;
      const website = externalSite((w || '').match(/^https?:|^\/\//) ? w : (w && /\.[a-z]{2,}/i.test(w) && !/\s/.test(w) ? `https://${w}` : null), pageUrl) || siteOf($, c, pageUrl);
      items.push({ name, website });
    }
    if (items.length > best.length) best = items;
  });
  return best;
}

function fromRepeats($, pageUrl) {
  const groups = [];
  $('body *').each((_, parent) => {
    if (!parent.children || $(parent).closest(SKIP_AREA).length || $(parent).is('table, thead, tbody, tfoot, tr')) return; // tables are read by fromTables
    const kids = $(parent).children().toArray().filter((k) => k.type === 'tag');
    if (kids.length < 5) return;
    const bySig = new Map();
    for (const k of kids) {
      const sig = `${k.tagName}.${($(k).attr('class') || '').split(/\s+/).filter(Boolean)[0] || ''}`; // first class only: cards often carry per-item category classes
      (bySig.get(sig) || bySig.set(sig, []).get(sig)).push(k);
    }
    for (const [sig, els] of bySig) {
      if (els.length < 5 || /^(br|hr|option|script|style|img|svg|input|button|span\.)/.test(sig)) continue;
      const items = [];
      for (const el of els) { const name = nameOf($, el); if (name) items.push({ name, website: siteOf($, el, pageUrl) }); }
      if (items.length < 5 || items.length < els.length * 0.6) continue;
      const uniq = new Set(items.map((i) => normText(i.name))).size;
      if (uniq < items.length * 0.8) continue;
      const avgWords = items.reduce((n, i) => n + i.name.split(/\s+/).length, 0) / items.length;
      const withSite = items.filter((i) => i.website).length / items.length;
      groups.push({ sig, items, score: items.length * (1 + 0.5 * withSite) * (avgWords <= 4 ? 1 : 0.5) });
    }
  });
  if (!groups.length) return [];
  groups.sort((a, b) => b.score - a.score);
  const top = groups[0];
  // include other blocks built from the same card (e.g. one grid per category)
  return groups.filter((g) => g.sig === top.sig).flatMap((g) => g.items);
}

function dedupe(items) {
  const seen = new Map();
  for (const i of items) {
    const k = normText(i.name);
    if (!k) continue;
    const prev = seen.get(k);
    if (!prev) seen.set(k, { ...i });
    else if (!prev.website && i.website) prev.website = i.website;
  }
  return [...seen.values()];
}

/** Pure: HTML in, candidates out (used by the tests). */
export function extractFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const attempts = [
    ['structured data', fromJsonLd($, pageUrl)],
    ['table', fromTables($, pageUrl)],
    ['repeated cards / list', fromRepeats($, pageUrl)],
  ].map(([method, items]) => ({ method, items: dedupe(items) }));
  attempts.sort((a, b) => b.items.length - a.items.length);
  const best = attempts[0];
  const title = cleanText($('title').first().text(), 120);
  const $t = cheerio.load(html);
  $t(SKIP_AREA).remove();
  const text = cleanText($t('body').text().replace(/\s+/g, ' '), 60000);
  return { title, method: best.items.length >= 3 ? best.method : null, companies: best.items.length >= 3 ? best.items : [], text };
}

async function viaAi(text) {
  const out = await aiJson(
    'You extract company names from the text of a web page that lists companies. Use ONLY names that literally appear in the text. Never add, guess or complete names. Return JSON only: {"companies":[{"name":"..."}]}',
    `Page text:\n${text.slice(0, 14000)}`, 3000);
  const hay = ` ${normText(text)} `;
  return (Array.isArray(out.companies) ? out.companies : []).map((c) => validName(c?.name)).filter((n) => n && hay.includes(` ${normText(n)} `)).map((name) => ({ name, website: null }));
}

const MAX_PAGES = 15;
/** Links to further pages of the same list (rel=next, ?page=N, /page/N) on the same site. */
export function nextPages(html, pageUrl, visited) {
  const $ = cheerio.load(html);
  const base = host(pageUrl);
  const found = new Map();
  const add = (href, n) => {
    let u; try { u = new URL(href, pageUrl); } catch { return; }
    if (!/^https?:$/.test(u.protocol) || rootOf(u.hostname.toLowerCase().replace(/^www\./, '')) !== rootOf(base)) return;
    u.hash = '';
    const k = u.toString();
    if (!visited.has(k) && !found.has(k)) found.set(k, n);
  };
  $('link[rel=next], a[rel=next]').each((_, e) => add($(e).attr('href'), 0));
  $('a[href]').each((_, e) => {
    const h = $(e).attr('href') || '';
    const m = h.match(/[?&](?:page|paged|p|pg)=(\d+)/i) || h.match(/\/page\/(\d+)/i);
    if (m && !$(e).closest('nav, header, footer').length) add(h, Number(m[1]));
  });
  return [...found.entries()].sort((a, b) => a[1] - b[1]).map(([u]) => u);
}

export async function extractListing(url) {
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`); } catch { throw Object.assign(new Error('That is not a valid web address.'), { status: 400 }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http and https addresses are supported.'), { status: 400 });
  let page;
  try { page = await fetchHtml(u.toString(), { maxBytes: 3_000_000 }); } catch (e) { throw Object.assign(new Error(`Could not open the page: ${e.message}`), { status: 400 }); }
  if (!page.ok) throw Object.assign(new Error(`The page returned HTTP ${page.status || 'an error'}, so no companies could be read.`), { status: 400 });
  const r = extractFromHtml(page.html, page.url);
  let companies = r.companies, method = r.method;
  const notes = [];
  // follow the list's own pagination (page 2, 3, ...) so the whole list is read, not just its first page
  const visited = new Set([page.url]);
  let queue = nextPages(page.html, page.url, visited), pagesRead = 1;
  while (companies.length >= 3 && queue.length && pagesRead < MAX_PAGES) {
    const next = queue.shift();
    visited.add(next);
    let p2; try { p2 = await fetchHtml(next, { maxBytes: 3_000_000 }); } catch { continue; }
    if (!p2.ok) continue;
    pagesRead++;
    const more = extractFromHtml(p2.html, p2.url);
    const have = new Set(companies.map((c) => normText(c.name)));
    const fresh = more.companies.filter((c) => !have.has(normText(c.name)));
    if (!fresh.length) continue; // a page that adds nothing (the same list again) is not followed further
    companies = dedupe([...companies, ...fresh]);
    queue = [...new Set([...queue, ...nextPages(p2.html, p2.url, visited)])];
  }
  if (pagesRead > 1) notes.push(`The list spans ${pagesRead} pages; all were read.`);
  if (companies.length < 3 && r.text.length > 200 && await aiConfigured()) {
    try { const ai = dedupe(await viaAi(r.text)); if (ai.length > companies.length) { companies = ai; method = 'AI reading of the page text (every name checked against the page)'; } } catch (e) { notes.push(`AI extraction failed: ${e.message}`); }
  }
  if (companies.length < 3) {
    notes.push('No clear list of companies was found on this page. If the list is loaded by JavaScript (it appears only after the page runs scripts) or sits behind a login, this tool cannot read it — try the page\'s "view source"/export, or paste the company websites instead.');
  }
  const total = companies.length;
  companies = companies.slice(0, MAX_COMPANIES);
  if (total > MAX_COMPANIES) notes.push(`Only the first ${MAX_COMPANIES} of ${total} companies are shown.`);
  return { page_url: page.url, title: r.title, method, companies, with_website: companies.filter((c) => c.website).length, notes };
}
