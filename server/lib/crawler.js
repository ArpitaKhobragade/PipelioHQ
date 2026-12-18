import * as cheerio from 'cheerio';
import { fetchHtml, robotsAllowed } from './http.js';
import { normLinkedinProfile, normLinkedinCompany, cleanText, titleCase, normText } from './util.js';

const PAGE_KINDS = [
  ['team', /(^|[/-])(team|our-team|the-team|meet|people|leadership|management|founders?|executive|board|who-we-are|our-people)([/-]|$|\.)/i],
  ['about', /(^|[/-])(about|about-us|company|our-story|story|who-we-are|mission)([/-]|$|\.)/i],
  ['contact', /(^|[/-])(contact|contact-us|get-in-touch|reach-us|support)([/-]|$|\.)/i],
  ['careers', /(^|[/-])(careers?|jobs?|join-us|join|work-with-us|hiring)([/-]|$|\.)/i],
];
const NAME_STOP = new Set('our team meet about us the leadership contact careers read more learn view join and company people management founders board advisors advisor investors executive executives with from get touch email phone follow connect linkedin twitter share see all show hello welcome privacy terms cookie policy home blog news press products product services solutions pricing login sign'.split(' '));
const PARTICLES = new Set(['de', 'da', 'del', 'van', 'von', 'bin', 'al', 'el', 'la', 'le', 'di', 'dos', 'der', 'ben', 'ibn', 'mc']);

export function looksLikeName(s) {
  let t = cleanText(s, 80).replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '').replace(/,\s*(ph\.?d|mba|cfa|cpa|esq)\.?$/i, '');
  if (!t || /[\d@:/()]/.test(t)) return null;
  const toks = t.split(' ');
  if (toks.length < 2 || toks.length > 4) return null;
  const allCaps = t === t.toUpperCase();
  for (const tok of toks) {
    if (PARTICLES.has(tok.toLowerCase())) continue;
    if (!/^\p{Lu}[\p{L}'’.-]*$/u.test(tok) || tok.length < 2 && !/\./.test(tok)) return null;
    if (NAME_STOP.has(tok.toLowerCase())) return null;
  }
  return allCaps ? titleCase(t) : t;
}

export function pageKind(url, text = '') {
  let path = '';
  try { path = new URL(url).pathname; } catch { /* */ }
  for (const [k, re] of PAGE_KINDS) if (re.test(path)) return k;
  for (const [k, re] of PAGE_KINDS) if (text && re.test(' ' + text.toLowerCase().replace(/\s+/g, '-') + ' ')) return k;
  return null;
}

function sameSite(a, b) {
  const h = (u) => new URL(u).hostname.replace(/^www\./, '');
  return h(a) === h(b);
}

export function parseJsonLd($) {
  const out = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).contents().text().trim());
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        out.push(n);
        if (n['@graph']) walk(n['@graph']);
        for (const k of ['member', 'employee', 'founder', 'author', 'subOrganization', 'publisher', 'brand']) if (n[k]) walk(n[k]);
      };
      walk(j);
    } catch { /* ignore bad json */ }
  });
  return out;
}
const hasType = (n, re) => [].concat(n['@type'] || []).some((t) => re.test(String(t)));

function bodyText($) {
  const c = $('body').clone();
  c.find('script,style,noscript,svg,template,iframe').remove();
  return cleanText(c.text().replace(/\s+/g, ' '), 30000);
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BAD_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|^(example|test|your|name|email|user|username|sentry|wixpress)@|@(example|sentry|wixpress|domain|email)\./i;
function pageEmails($, text) {
  const set = new Set();
  $('a[href^="mailto:"]').each((_, a) => {
    const e = decodeURIComponent($(a).attr('href').slice(7).split('?')[0]).trim().toLowerCase();
    if (e) set.add(e);
  });
  for (const m of text.match(EMAIL_RE) || []) set.add(m.toLowerCase());
  return [...set].filter((e) => !BAD_EMAIL.test(e));
}
const emailOnDomain = (e, domain) => { const h = e.split('@')[1] || ''; const d = domain.replace(/:\d+$/, ''); return h === d || h.endsWith('.' + d); };

// Walk text-bearing elements in document order for card-style team layouts.
function textBlocks($) {
  const blocks = [];
  $('body *').each((_, el) => {
    if (['script', 'style', 'noscript', 'svg'].includes(el.tagName)) return;
    const own = $(el).contents().filter((_, n) => n.type === 'text').text().replace(/\s+/g, ' ').trim();
    if (own && own.length < 160) blocks.push({ text: own, el });
  });
  return blocks;
}

// Find a value (LinkedIn link / email) that belongs to exactly this person's card:
// climb from the name element, but stop as soon as the container holds more than one candidate person.
function cardLookup($, el, all, selectorFn) {
  let cur = $(el);
  for (let i = 0; i < 4 && cur.length; i++) {
    cur = cur.parent();
    if (!cur.length || cur[0].tagName === 'body' || cur[0].tagName === 'html') return null;
    const inside = all.filter((c) => c.el === el || $.contains(cur[0], c.el));
    if (inside.length > 1) return null;
    const found = selectorFn(cur);
    if (found === 'many') return null;
    if (found) return found;
  }
  return null;
}

export function extractPeopleFromDom($, pageUrl, matchRole, domain) {
  const cands = [];
  const seen = new Set();
  const add = (name, title, el) => {
    const nm = looksLikeName(name);
    const key = nm && normText(nm);
    if (!nm || seen.has(key)) return;
    const t = cleanText(title, 120).replace(/^[\s·|,–—•-]+/, '');
    if (!t || t.split(' ').length > 12 || !matchRole(t)) return;
    seen.add(key);
    cands.push({ name: nm, title: t, el });
  };
  const blocks = textBlocks($);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i].text;
    // "Name, Title" / "Name – Title" / "Name | Title" on one line
    const m = b.match(/^(.{3,60}?)\s*(?:,|\s[-–—|]\s|\s·\s)\s*(.{3,100})$/);
    if (m) add(m[1], m[2], blocks[i].el);
    if (looksLikeName(b)) {
      for (const j of [1, 2]) if (blocks[i + j] && matchRole(blocks[i + j].text) && blocks[i + j].text.length < 90) { add(b, blocks[i + j].text, blocks[i].el); break; }
    } else if (matchRole(b) && b.length < 90 && blocks[i + 1] && looksLikeName(blocks[i + 1].text) && !(i > 0 && looksLikeName(blocks[i - 1].text))) {
      add(blocks[i + 1].text, b, blocks[i + 1].el);
    }
  }
  return cands.map((c) => {
    const linkedin = cardLookup($, c.el, cands, (card) => {
      const l = [...new Set(card.find('a[href*="linkedin.com/in/"]').map((_, a) => normLinkedinProfile($(a).attr('href'))).get().filter(Boolean))];
      return l.length > 1 ? 'many' : l[0] || null;
    });
    const email = cardLookup($, c.el, cands, (card) => {
      const es = [...new Set(card.find('a[href^="mailto:"]').map((_, a) => decodeURIComponent($(a).attr('href').slice(7).split('?')[0]).toLowerCase()).get())].filter((e) => emailOnDomain(e, domain));
      return es.length > 1 ? 'many' : es[0] || null;
    });
    return { name: c.name, title: c.title, linkedin_url: linkedin, email, evidence: `${c.name} — ${c.title}` };
  });
}

const DEPT = /\b(engineering|product|design|platform|sales|marketing|operations|people|finance|data|ai|ml|security|growth|hr|talent|recruiting|recruitment|technology|research|legal|customer|success|support|infrastructure|software|business|global|north america|europe|asia|emea|apac)\b/i;
// Titles like "Head of Product, Sierra" or "CTO at Acme" name an employer. If it isn't this company the person is a customer/quote/author, not an employee.
export function titleNamesOtherCompany(title, ownNames, isRoleLike = () => false) {
  const own = (s) => ownNames.some((n) => n && normText(s).includes(n));
  const at = title.match(/\s(?:at|@)\s+(.+)$/i);
  if (at) return !own(at[1]);
  const segs = title.split(/\s*,\s*|\s[|–—-]\s/).slice(1);
  return segs.some((s) => s && !own(s) && !DEPT.test(s) && !isRoleLike(s));
}

const NAME_GENERIC = /^(home|homepage|welcome|index|official site|official website|website|untitled|just a moment|attention required|access denied|403 forbidden|404|coming soon|under construction|loading)\b/i;
/**
 * The company's real name, read from the website itself (structured data, og:site_name, title, headings, logo alt text, copyright line).
 * A name derived only from the domain ("aforecapital.com" → "Aforecapital") is the LAST resort and is labelled as such.
 */
export function companyNameFrom($, ld, domain) {
  const label = normText(String(domain).split('.')[0]).replace(/ /g, '');
  const compat = (p) => { const n = normText(p).replace(/ /g, ''); return n.length >= 3 && label.length >= 3 && (n.includes(label) || (label.includes(n) && n.length >= 4)); };
  const clean = (p) => cleanText(String(p || '').replace(/^[©\s]+|\s+$/g, ''), 120);
  const okName = (p) => { const t = clean(p); return t.length >= 2 && t.length <= 60 && t.split(/\s+/).length <= 6 && !NAME_GENERIC.test(t) && /[a-z]/i.test(t) && !/^https?:|@/.test(t); };
  const segs = (t) => String(t || '').split(/\s[|\-–—:·•]\s|\s[|·•]\s/).map((p) => p.trim()).filter(Boolean);
  const cands = []; // [name, source, trusted] in priority order
  const org = ld.find((n) => hasType(n, /Organization|Corporation|LocalBusiness|Company/i) && n.name);
  if (org) cands.push([clean(org.name), 'jsonld', true]);
  const site = ld.find((n) => hasType(n, /^WebSite$/i) && n.name);
  if (site) cands.push([clean(site.name), 'jsonld', true]);
  for (const v of [$('meta[property="og:site_name"]').attr('content'), $('meta[name="application-name"]').attr('content')]) if (v) cands.push([clean(v), 'og:site_name', true]);
  for (const p of segs($('title').first().text())) cands.push([p, 'title', false]);
  for (const p of segs($('meta[property="og:title"]').attr('content'))) cands.push([p, 'og:title', false]);
  const cr = ($('footer').text() || $('body').text()).replace(/\s+/g, ' ').match(/(?:©|\(c\)|copyright)\s*(?:\d{4}(?:\s*[-–]\s*\d{4})?)?\s*,?\s*([A-Z][\w&.'’-]*(?:\s+[A-Z&][\w&.'’-]*){0,4})/);
  if (cr) cands.push([cr[1].split(/\.\s/)[0].replace(/\s+all\s+rights.*$/i, '').replace(/\.$/, ''), 'copyright', false]);
  $('header img[alt], nav img[alt], a[href="/"] img[alt], img[alt*="logo" i]').slice(0, 6).each((_, e) => cands.push([$(e).attr('alt').replace(/\s*logo\s*$/i, '').replace(/^logo( of)?\s*/i, ''), 'logo', false]));
  for (const h of $('h1').slice(0, 2).toArray()) cands.push([$(h).text(), 'heading', false]);
  // 1) a candidate that clearly matches the domain; 2) a trusted explicit site name; 3) the domain itself (last resort)
  const match = cands.find(([n]) => okName(n) && compat(n));
  if (match) return { name: clean(match[0]), source: match[1] };
  const trusted = cands.find(([n, , t]) => t && okName(n));
  if (trusted) return { name: clean(trusted[0]), source: trusted[1] };
  // abbreviated domains (qleaf.com for Quantum Leaf): a short logo / copyright / title name still beats a guess from the address
  const short = (n) => okName(n) && n.split(/\s+/).length <= 4;
  const firstTitle = cands.find(([, src]) => src === 'title');
  const weak = cands.find(([n, src]) => src === 'logo' && short(n)) || cands.find(([n, src]) => src === 'copyright' && short(n)) || (firstTitle && short(firstTitle[0]) ? firstTitle : null);
  if (weak) return { name: clean(weak[0]), source: weak[1] };
  return { name: titleCase(String(domain).split('.')[0].replace(/-/g, ' ')), source: 'domain' };
}

function extractFacts(text, ld, $) {
  const out = {};
  const org = ld.find((n) => hasType(n, /Organization|Corporation|LocalBusiness|Company/i));
  if (org) {
    if (org.foundingDate) { const y = String(org.foundingDate).match(/\d{4}/); if (y) out.founded_year = Number(y[0]); }
    const a = [].concat(org.address || org.location?.address || [])[0];
    if (a && typeof a === 'object') {
      const loc = [a.addressLocality, a.addressRegion, a.addressCountry && (a.addressCountry.name || a.addressCountry)].filter(Boolean).join(', ');
      if (loc) out.location = cleanText(loc, 200);
    }
    if (org.numberOfEmployees) {
      const n = org.numberOfEmployees;
      out.size = typeof n === 'object' ? String(n.value ?? n.minValue ?? '') : String(n);
    }
    if (org.industry) out.industry = cleanText(org.industry, 120);
    if (org.email) out.email = String(org.email).replace(/^mailto:/, '').toLowerCase();
    if (org.telephone) out.phone = cleanText(org.telephone, 40);
    if (org.description) out.description = cleanText(org.description, 600);
  }
  if (!out.founded_year) {
    const m = text.match(/\b(?:founded|established|started|incorporated)\s+(?:in\s+)?((?:19|20)\d{2})\b/i);
    if (m) out.founded_year = Number(m[1]);
  }
  if (!out.size) {
    const m = text.match(/\b(\d{1,3}(?:,\d{3})*\+?|\d+\s*[-–]\s*\d+)\s+(?:full[- ]time\s+)?(?:employees|team members)\b/i);
    if (m) out.size = m[1].replace(/\s/g, '');
  }
  return out;
}

export function rankLinks($, base, domain) {
  const found = [];
  $('a[href]').each((_, a) => {
    let href = $(a).attr('href');
    if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) return;
    let abs;
    try { abs = new URL(href, base); } catch { return; }
    abs.hash = '';
    if (!/^https?:$/.test(abs.protocol) || !sameSite(abs.toString(), base)) return;
    const kind = pageKind(abs.toString(), cleanText($(a).text(), 40));
    if (kind) found.push({ url: abs.toString(), kind });
  });
  const order = { team: 0, about: 1, contact: 2, careers: 3 };
  const uniq = new Map();
  for (const f of found) if (!uniq.has(f.url)) uniq.set(f.url, f);
  return [...uniq.values()].sort((a, b) => order[a.kind] - order[b.kind]);
}

/**
 * Visit homepage + about/team/leadership/contact/careers pages and extract structured facts.
 */
export async function analyzeSite(website, domain, { matchRole, maxPages = 6, respectRobots = true, onPage } = {}) {
  const result = {
    company: {}, pages: [], emails: [], people: [], linkedin: null, social: {}, phones: [], texts: [], errors: [],
  };
  const visited = new Set();
  const lds = [];
  const allText = [];
  const companyEmails = new Map();

  async function visit(url, kind) {
    if (visited.has(url) || visited.size >= maxPages) return null;
    visited.add(url);
    try {
      if (respectRobots && !(await robotsAllowed(url))) { result.errors.push(`robots.txt disallows ${url}`); return null; }
      const r = await fetchHtml(url);
      if (!r.ok) { result.errors.push(`${url} → HTTP ${r.status}`); return null; }
      const $ = cheerio.load(r.html);
      const text = bodyText($);
      result.pages.push({ url: r.url, kind, status: r.status });
      result.texts.push({ url: r.url, kind, text });
      allText.push(text);
      const ld = parseJsonLd($);
      lds.push(...ld);
      for (const e of pageEmails($, text)) if (!companyEmails.has(e)) companyEmails.set(e, r.url);
      $('a[href*="linkedin.com/company/"],a[href*="linkedin.com/school/"]').each((_, a) => { result.linkedin ||= normLinkedinCompany($(a).attr('href')); });
      for (const n of ld) for (const s of [].concat(n.sameAs || [])) { const c = normLinkedinCompany(String(s)); if (c) result.linkedin ||= c; }
      for (const [k, re] of [['twitter', /(twitter|x)\.com\//i], ['facebook', /facebook\.com\//i], ['instagram', /instagram\.com\//i], ['youtube', /youtube\.com\//i]]) {
        const a = $('a[href]').filter((_, el) => re.test($(el).attr('href') || '')).first().attr('href');
        if (a && !result.social[k]) result.social[k] = a;
      }
      $('a[href^="tel:"]').each((_, a) => { const p = cleanText($(a).attr('href').slice(4), 30); if (p && !result.phones.includes(p)) result.phones.push(p); });
      if (kind !== 'careers') {
        for (const p of extractPeopleFromDom($, r.url, matchRole, domain)) result.people.push({ ...p, source_url: r.url, page_kind: kind });
        for (const n of ld.filter((n) => hasType(n, /^Person$/i) && n.name && (n.jobTitle || n.description))) {
          const nm = looksLikeName(n.name);
          const title = cleanText(n.jobTitle || '', 120);
          if (nm && title && matchRole(title)) {
            result.people.push({ name: nm, title, linkedin_url: [].concat(n.sameAs || []).map((s) => normLinkedinProfile(String(s))).find(Boolean) || null, email: null, evidence: `${nm} — ${title} (structured data)`, source_url: r.url });
          }
        }
      }
      onPage?.(url);
      return { $, ld, text, finalUrl: r.url };
    } catch (e) {
      result.errors.push(`${url} → ${e.message}`);
      return null;
    }
  }

  const home = await visit(website, 'home');
  if (!home) {
    result.errors.unshift('Homepage could not be fetched');
    return result;
  }
  const links = rankLinks(home.$, home.finalUrl, domain);
  const picked = [];
  const perKind = {};
  for (const l of links) { perKind[l.kind] = (perKind[l.kind] || 0) + 1; if (perKind[l.kind] <= 2) picked.push(l); }
  // Probe common paths only for kinds the homepage did not link to
  const probes = { team: ['/team', '/leadership'], about: ['/about', '/about-us'], contact: ['/contact', '/contact-us'], careers: ['/careers'] };
  for (const [kind, paths] of Object.entries(probes)) {
    if (!perKind[kind]) for (const p of paths.slice(0, 1)) picked.push({ url: new URL(p, home.finalUrl).toString(), kind, probe: true });
  }
  for (const l of picked) {
    if (visited.size >= maxPages) break;
    await visit(l.url, l.kind);
  }
  // probes that 404 are noise, not errors
  result.errors = result.errors.filter((e) => !/→ HTTP 404/.test(e));

  // Company facts
  const homeInfo = companyNameFrom(home.$, lds, domain);
  const facts = extractFacts(allText.join(' \n '), lds, home.$);
  const desc = home.$('meta[name="description"]').attr('content') || home.$('meta[property="og:description"]').attr('content');
  result.company = {
    name: homeInfo.name, name_source: homeInfo.source,
    description: facts.description || (desc ? cleanText(desc, 600) : null),
    ...facts,
  };
  delete result.company.email; delete result.company.phone;
  // company contact email: prefer generic mailboxes on the domain
  const pref = ['contact', 'hello', 'info', 'sales', 'support', 'team', 'hr', 'careers', 'jobs'];
  const domEmails = [...companyEmails.keys()].filter((e) => emailOnDomain(e, domain));
  domEmails.sort((a, b) => {
    const ia = pref.indexOf(a.split('@')[0]), ib = pref.indexOf(b.split('@')[0]);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const ldEmail = lds.map((n) => n.email).find(Boolean);
  result.company.email = ldEmail ? String(ldEmail).replace(/^mailto:/, '').toLowerCase() : domEmails[0] || null;
  result.company.phone = facts.phone || result.phones[0] || null;
  result.emails = [...companyEmails.entries()].map(([email, page]) => ({ email, page, onDomain: emailOnDomain(email, domain) }));
  // dedupe people found on site by name
  const m = new Map();
  for (const p of result.people) {
    const k = normText(p.name);
    const prev = m.get(k);
    if (!prev) m.set(k, p);
    else { prev.linkedin_url ||= p.linkedin_url; prev.email ||= p.email; if (p.title.length > prev.title.length && p.title.length < 80) prev.title = p.title; }
  }
  const own = [normText(result.company.name || ''), normText(domain.split('.')[0])].filter((x) => x && x.length > 2);
  result.people = [...m.values()].filter((p) => !titleNamesOtherCompany(p.title, own, matchRole));
  return result;
}
