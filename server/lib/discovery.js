import { query, one } from './db.js';
import { classify } from './roles.js';
import { normName, normText, normLinkedinProfile, normLinkedinCompany, parseCount, cleanText, chunk } from './util.js';
import { looksLikeName, extractPeopleFromDom } from './crawler.js';

export async function logActivity(kind, message, companyId = null, personId = null) {
  await query('INSERT INTO activity(kind,message,company_id,person_id) VALUES($1,$2,$3,$4)', [kind, message, companyId, personId]);
}

// ---------- company-name matching ----------
const SUFFIX = /\b(inc|llc|ltd|limited|pvt|private|corp|corporation|co|gmbh|plc|technologies|technology|labs|solutions)\b/g;
export function companyVariants(co) {
  const v = new Set();
  const base = normText(co.name || '');
  if (base) { v.add(base); const s = base.replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim(); if (s.length >= 3) v.add(s); }
  const label = String(co.domain || '').split('.')[0];
  if (label.length >= 5) v.add(normText(label));
  return [...v].filter(Boolean);
}
export function companyMatch(co, text) {
  const t = ` ${normText(text)} `;
  return companyVariants(co).some((v) => t.includes(` ${v} `));
}

// ---------- LinkedIn search-result parsing ----------
/**
 * A LinkedIn /in/ result for this company. No job-title whitelist: any designation is accepted, but the company MUST be evidenced.
 * Returns null when it is not a profile, has no plausible name, or shows no evidence of the company.
 */
export function parseLinkedInResult(r, co) {
  const url = normLinkedinProfile(r.link);
  if (!url) return null;
  const title = String(r.title || '').replace(/\s*[|\-–—]\s*LinkedIn.*$/i, '').trim();
  const parts = title.split(/\s+[-–—]\s+|\s+\|\s+/);
  const rawName = parts[0].replace(/,.*$/, '').replace(/[^\p{L}\s'’.-]/gu, '').trim();
  const name = looksLikeName(rawName);
  if (!name) return null;
  const headline = parts.slice(1).join(' - ');
  const snippet = String(r.snippet || '');
  const segs = headline.split(/\s+[-–—|·]\s+/).filter(Boolean);
  const FORMER = /\b(former|formerly|ex|previously|past|retired|alumni)\b|\bex-/i;
  const coSeg = segs.find((s) => companyMatch(co, s));
  // designation: the first segment that is not just the company name; "Engineer at Acme" → "Engineer"
  let roleSeg = segs.find((s) => !(companyMatch(co, s) && normText(s).split(' ').length <= normText(co.name || '').split(' ').length + 1 && !/\b(at|@)\b/i.test(s)));
  if (!roleSeg && segs.length) roleSeg = segs[0];
  const former = !!((roleSeg && FORMER.test(roleSeg)) || (coSeg && FORMER.test(coSeg)));
  const designation = roleSeg ? cleanText(roleSeg.replace(/^(former|ex|previously)[\s-]+/i, '').replace(/\s+(at|@)\s+.*$/i, '').trim(), 120) : '';
  const exp = (snippet.match(/Experience:\s*(.+?)(?:\s*·\s*(?:Education|Location)|\s*\.\s*View|$)/i) || [])[1] || '';
  const expList = exp.split(/\s*·\s*/).map((x) => x.trim()).filter(Boolean);
  const inHeadline = companyMatch(co, headline);
  const inExpFirst = expList[0] ? companyMatch(co, expList[0]) : false;
  const inSnippet = companyMatch(co, snippet);
  let confidence;
  if (inHeadline) confidence = 85;
  else if (inExpFirst) confidence = 72;
  else if (inSnippet) confidence = 50;
  else return null; // no evidence of association → never stored
  const loc = (snippet.match(/Location:\s*([^·]+?)\s*(?:·|$)/i) || [])[1]
    || (snippet.match(/^(?:[^.]{0,80}\.\s*)?([A-Z][\p{L}\s,.-]{2,50}(?:Area|Region|Metropolitan[^·]*|,\s[A-Z][\p{L}\s]+))\s*·/u) || [])[1];
  const prev = expList.filter((x) => !companyMatch(co, x)).slice(0, 4).join(', ');
  return { name, url, designation, confidence, employment: former ? 'former' : undefined, location: loc ? cleanText(loc, 100) : null, previous_experience: prev || null, headline, snippet };
}

// ---------- persistence ----------
async function addSource(personId, s) {
  if (!s?.url) return false;
  const r = await query(
    `INSERT INTO person_sources(person_id,url,title,snippet,kind,query) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(person_id,url) DO NOTHING RETURNING id`,
    [personId, s.url, cleanText(s.title, 300) || null, cleanText(s.snippet, 600) || null, s.kind || null, s.query || null]
  );
  return r.length > 0;
}

/** current / former / uncertain. Conflicting evidence (one source says current, another former) is kept as uncertain. */
export function mergeEmployment(oldE, newE, conf) {
  if (!oldE || oldE === newE) return newE || (conf >= 70 ? 'current' : 'uncertain');
  if ((oldE === 'former' && newE === 'current') || (oldE === 'current' && newE === 'former')) return 'uncertain';
  if (oldE === 'former' || newE === 'former') return 'former';
  return conf >= 70 ? 'current' : 'uncertain'; // current vs uncertain
}

/**
 * One row = one person's affiliation with ONE company. The same real person at two companies is two rows (own designation,
 * own employment status) linked only by an identical LinkedIn URL — names alone never merge or link people.
 */
export async function savePerson(co, p, minConf = 0) {
  const norm = normName(p.name);
  const li = normLinkedinProfile(p.linkedin_url);
  if (norm.split(' ').length < 2) return null;
  // identity: LinkedIn URL is the strong signal. Same name alone never merges two records unless exactly one candidate exists and nothing contradicts it.
  let ex = li ? await one('SELECT * FROM people WHERE linkedin_url=$1 AND company_id=$2', [li, co.id]) : null;
  let ambiguousName = false;
  if (!ex) {
    const same = await query('SELECT * FROM people WHERE company_id=$1 AND norm_name=$2 ORDER BY id', [co.id, norm]);
    if (li) {
      const unlinked = same.filter((x) => !x.linkedin_url);
      if (unlinked.length === 1 && same.length === 1) ex = unlinked[0]; // one record, no URL yet: this result completes it
      else if (same.length) ambiguousName = true; // a same-name person with another/unknown URL exists → keep separate
    } else if (same.length === 1) ex = same[0];
    else if (same.length > 1) return { id: same[0].id, created: false, ambiguous: true }; // cannot tell which one this is: attach to none
  }
  if (ex) {
    const isNewSource = await addSource(ex.id, p.source);
    const conf = Math.min(100, Math.max(ex.confidence, p.confidence) + (isNewSource ? 8 : 0));
    const upgrade = p.confidence > ex.confidence;
    const emp = mergeEmployment(ex.employment, p.employment, conf);
    const liOk = li && !ex.linkedin_url && !(await one('SELECT id FROM people WHERE linkedin_url=$1 AND company_id=$2', [li, co.id]));
    // an existing record with a different LinkedIn URL is a different person who shares the name → never merge
    if (li && ex.linkedin_url && ex.linkedin_url !== li) return { id: ex.id, created: false, conflict: true };
    await query(
      `UPDATE people SET designation=COALESCE(NULLIF($2,''), designation), category=$3, linkedin_url=COALESCE(linkedin_url,$4),
        linkedin_match=CASE WHEN linkedin_url IS NULL AND $4::text IS NOT NULL THEN $11::jsonb ELSE linkedin_match END,
        location=COALESCE(location,$5), previous_experience=COALESCE(previous_experience,$6),
        last_researched_at=now(),
        confidence=$7, match_status=$8, employment=$12, evidence=CASE WHEN $9 THEN $10 ELSE evidence END,
        sheet_dirty=true, updated_at=now() WHERE id=$1`,
      [ex.id, upgrade ? p.title : (ex.designation ? '' : p.title), classify(upgrade ? p.title : ex.designation || p.title), liOk ? li : null,
        p.location || null, p.previous_experience || null, conf, conf >= 70 ? 'confirmed' : 'uncertain', upgrade, p.evidence || null,
        li ? JSON.stringify(p.linkedin_match || { score: p.confidence, status: 'direct', evidence: [p.evidence || 'Listed with this profile link'] }) : null, emp]
    );
    return { id: ex.id, created: false };
  }
  if (p.confidence < minConf) return null;
  const emp = p.employment || (p.confidence >= 70 && !ambiguousName ? 'current' : 'uncertain');
  const [row] = await query(
    `INSERT INTO people(company_id,full_name,norm_name,designation,category,linkedin_url,linkedin_match,location,previous_experience,source_url,source_type,evidence,confidence,match_status,employment,sheet_dirty,last_researched_at)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,true,now()) RETURNING id`,
    [co.id, p.name, norm, p.title || null, classify(p.title), li, li ? JSON.stringify(p.linkedin_match || { score: p.confidence, status: 'direct', evidence: [p.evidence || 'Listed with this profile link'] }) : null,
      p.location || null, p.previous_experience || null, p.source?.url || null, p.source_type, cleanText(ambiguousName ? `${p.evidence || ''} [Another person with the same name exists at this company; kept separate until reviewed]` : p.evidence, 400), p.confidence, p.confidence >= 70 && !ambiguousName ? 'confirmed' : 'uncertain', emp]
  );
  await addSource(row.id, p.source);
  await logActivity('person_found', `${p.name} — ${p.title} at ${co.name}${emp === 'former' ? ' (former)' : ''}`, co.id, row.id);
  return { id: row.id, created: true, employment: emp };
}

// ---------- web (non-LinkedIn) snippet extraction ----------
const NAME = "\\p{Lu}[\\p{L}'’-]+(?:\\s(?:\\p{Lu}[\\p{L}'’-]+|\\p{Lu}\\.)){1,2}"; // initials allowed ("Jane Q. Doe"); a word ending in "." can never glue two sentences together
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TITLE = "(?:[A-Za-z&/,'’ -]{2,60}?)";
/** Strict sentence patterns only. Returns [{name,title,evidence}] — never anything not literally in the text. */
export function extractFromWebText(text, co, matchRole) {
  const out = [];
  const t = String(text || '').replace(/\s+/g, ' ');
  const cos = companyVariants(co).map((v) => co.name && normText(co.name) === v ? escRe(co.name) : null).filter(Boolean);
  if (!co.name) return out;
  const C = `(?:${[escRe(co.name), ...cos].join('|')})`;
  const add = (name, title, m, kindTitle) => {
    const nm = looksLikeName(name);
    if (!nm) return;
    let ti = cleanText(title, 100).replace(/^(the|a|its|their)\s+/i, '').replace(/\s+(of|at)$/i, '').trim();
    if (kindTitle) ti = kindTitle;
    if (!ti || !matchRole(ti)) return;
    const after = /[.;!?]$/.test(m[0]) ? '' : t.slice(m.index + m[0].length, m.index + m[0].length + 30).split(/[.;!?]/)[0]; // only the same sentence
    const ctx = t.slice(Math.max(0, m.index - 30), m.index) + m[0] + after;
    const former = /\b(former|formerly|ex-|previously|until|resigned|stepped down|succeeded|left the company)\b/i.test(ctx);
    out.push({ name: nm, title: ti, evidence: cleanText(m[0], 200), employment: former ? 'former' : undefined });
  };
  const re = (p) => new RegExp(p, 'gu');
  let m;
  // "Jane Doe, co-founder and CEO of Acme" / "Jane Doe, CEO at Acme"
  for (const x of t.matchAll(re(`(${NAME}),\\s+(?:the\\s+)?(${TITLE})\\s+(?:of|at)\\s+${C}\\b`))) add(x[1], x[2], x);
  // "Acme CEO Jane Doe" / "Acme's CTO Jane Doe"
  for (const x of t.matchAll(re(`${C}(?:['’]s)?\\s+((?:co-?founder|founder|CEO|CTO|COO|CFO|CIO|CPO|chief [A-Za-z ]{3,25}?officer|head of [A-Za-z ]{2,25}?|HR (?:head|manager|director)|(?:talent acquisition|recruiting|recruitment) (?:head|manager|lead|specialist)|director of [A-Za-z ]{2,25}?|VP of [A-Za-z ]{2,20}?))[,:]?\\s+(${NAME})`))) add(x[2], x[1], x);
  // "founded by Jane Doe and John Smith" (only when Acme is in the same sentence)
  for (const x of t.matchAll(re(`${C}[^.]{0,60}?\\bfounded by\\s+(${NAME})(?:\\s+and\\s+(${NAME}))?`))) { add(x[1], '', x, 'Founder'); if (x[2]) add(x[2], '', x, 'Founder'); }
  for (const x of t.matchAll(re(`\\bfounded by\\s+(${NAME})(?:\\s+and\\s+(${NAME}))?[^.]{0,60}?\\b${C}`))) { add(x[1], '', x, 'Founder'); if (x[2]) add(x[2], '', x, 'Founder'); }
  // "Acme appoints Jane Doe as Head of HR" / "Jane Doe joins Acme as VP of Engineering"
  for (const x of t.matchAll(re(`${C}\\s+(?:appoints|names|hires|welcomes|promotes)\\s+(${NAME})\\s+as\\s+(?:its\\s+|the\\s+|new\\s+)*(${TITLE})(?:[.,;]|\\s+to\\s|\\s+effective|$)`))) add(x[1], x[2], x);
  for (const x of t.matchAll(re(`(${NAME})\\s+(?:joins|has joined|joined)\\s+${C}\\s+as\\s+(?:its\\s+|the\\s+)*(${TITLE})(?:[.,;]|\\s+to\\s|$)`))) add(x[1], x[2], x);
  const seen = new Set();
  return out.filter((p) => { const k = normName(p.name); return seen.has(k) ? false : (seen.add(k), true); });
}

// ---------- company LinkedIn page + followers ----------
export async function findCompanyLinkedIn(co, siteLinkedIn, cfg) {
  const out = { url: co.linkedin_url || siteLinkedIn || null, source: siteLinkedIn ? 'company website' : null };
  if (!searchConfigured(cfg)) return out;
  const q = out.url ? `${out.url.replace('https://www.', '')}` : `"${co.name}" site:linkedin.com/company`;
  const results = await webSearch(q, 10);
  const cands = results.map((r) => ({ ...r, norm: normLinkedinCompany(r.link) })).filter((r) => r.norm);
  if (!out.url) {
    const pick = cands.find((c) => companyMatch(co, c.title.replace(/\s*[|\-–]\s*LinkedIn.*$/i, '').replace(/\s*\|.*$/, '')) || (String(co.domain || '').length >= 1 && normText(decodeURIComponent(c.norm.split('/').pop())).replace(/ /g, '').includes(co.domain.split('.')[0].replace(/-/g, ''))));
    if (pick) { out.url = pick.norm; out.source = 'Google search'; }
  }
  const chosen = out.url && cands.find((c) => c.norm === out.url);
  if (chosen) {
    const text = `${chosen.title} ${chosen.snippet}`;
    const f = text.match(/([\d][\d.,]*\s*[KkMm]?)\+?\s+followers/i);
    if (f) {
      const n = parseCount(f[1]);
      if (n !== null) { out.followers = n; out.followers_source = `${chosen.link} (Google result snippet: “${cleanText(f[0], 40)}”)`; }
    }
    const d = chosen.snippet.match(/followers(?: on LinkedIn)?\.?\s*(.+)$/i);
    if (d) out.description = cleanText(d[1].replace(/\s*\|\s*/g, ' — '), 500);
    out.industry = (text.match(/Industr(?:y|ies):\s*([^·|.]+)/i) || [])[1]?.trim() || null;
    out.location = (text.match(/(?:Headquarters|Location):\s*([^·|]+)/i) || [])[1]?.trim() || null;
  }
  return out;
}

// ---------- people discovery ----------
async function recordSearch(co, e, results, newPeople) {
  await query(`INSERT INTO company_searches(company_id,key,category,query,page,kind,results,new_people,ran_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())
    ON CONFLICT(company_id,key) DO UPDATE SET results=$7, new_people=$8, ran_at=now(), query=$4`, [co.id, e.key, e.category, e.query.slice(0, 500), e.page, e.kind, results, newPeople]);
}


// ---------- the ONE comprehensive search ----------
/**
 * Exactly one Google query per company. It targets the company page, founders, leadership, employees, HR and recruiters at once,
 * restricted to LinkedIn profile/company pages and the company's own site.
 */
export function buildCompanyQuery(co) {
  const domain = String(co.domain || '').replace(/^www\./, '').replace(/:\d+$/, '');
  const label = domain.split('.')[0];
  const name = (co.name || '').trim();
  const ident = domain && name ? `("${name}" OR "${domain}")` : `"${name || domain}"`; // the domain is always included so results stay tied to THIS website's company
  return `${ident} (founder OR "co-founder" OR CEO OR CTO OR director OR head OR HR OR recruiter OR engineer OR team OR leadership) (site:linkedin.com/in OR site:linkedin.com/company${domain ? ` OR site:${domain}` : ''})`;
}

/** Company LinkedIn page + follower count from the single response. A count is stored only when the snippet states "N followers". */
export function extractCompanyFromResults(co, results, knownLinkedin) {
  const out = { url: knownLinkedin || co.linkedin_url || null, url_source: knownLinkedin ? 'company website' : null };
  const cands = results.map((r) => ({ ...r, norm: normLinkedinCompany(r.link) })).filter((r) => r.norm);
  const label = String(co.domain || '').split('.')[0].replace(/-/g, '').toLowerCase();
  const slugOk = (c) => label.length >= 1 && normText(decodeURIComponent(c.norm.split('/').pop())).replace(/ /g, '').includes(label);
  const titleOf = (c) => c.title.replace(/\s*[|\-–]\s*LinkedIn.*$/i, '').replace(/\s*\|.*$/, '');
  let chosen = out.url ? cands.find((c) => c.norm === out.url) : null;
  if (!out.url) {
    chosen = cands.find((c) => companyMatch(co, titleOf(c)) || slugOk(c));
    if (chosen) { out.url = chosen.norm; out.url_source = `Google result (${chosen.link})`; }
  }
  if (chosen) {
    const text = `${chosen.title} ${chosen.snippet}`;
    const f = text.match(/([\d][\d.,]*\s*[KkMm]?)\+?\s+followers/i);
    if (f) {
      const n = parseCount(f[1]);
      if (n !== null) { out.followers = n; out.followers_source = chosen.link; out.followers_evidence = `Google result snippet: “${cleanText(f[0], 40)}”`; }
    }
    const d = chosen.snippet.match(/followers(?: on LinkedIn)?\.?\s*(.+)$/i);
    if (d) out.description = cleanText(d[1].replace(/\s*\|\s*/g, ' — '), 500);
    out.industry = (text.match(/Industr(?:y|ies):\s*([^·|.]+)/i) || [])[1]?.trim() || null;
    out.location = (text.match(/(?:Headquarters|Location):\s*([^·|]+)/i) || [])[1]?.trim() || null;
  }
  return out;
}

/**
 * Turn the single response into people. No extra searches happen here.
 * LinkedIn profile results → people with evidence; other results that mention the company → strict sentence patterns only.
 */
export async function extractPeopleFromResults(co, results, cfg, matchRole, query_) {
  const stats = { profiles: 0, web: 0, created: 0, merged: 0, former: 0, rejected: 0 };
  for (const r of results) {
    const parsed = parseLinkedInResult(r, co);
    if (parsed) {
      if (parsed.employment === 'former') stats.former++;
      const saved = await savePerson(co, {
        name: parsed.name, title: parsed.designation, linkedin_url: parsed.url, confidence: parsed.confidence, employment: parsed.employment,
        location: parsed.location, previous_experience: parsed.previous_experience, evidence: `${parsed.headline} | ${cleanText(parsed.snippet, 200)}`,
        source_type: 'linkedin_search', source: { url: r.link, title: r.title, snippet: r.snippet, kind: 'google_result', query: query_ },
      }, cfg.min_confidence);
      if (!saved) { stats.rejected++; continue; }
      stats.profiles++; if (saved.created) stats.created++; else stats.merged++;
      continue;
    }
    if (/linkedin\.com/i.test(r.link || '') || !companyMatch(co, `${r.title} ${r.snippet}`)) continue;
    for (const w of extractFromWebText(`${r.title}. ${r.snippet}`, co, matchRole)) {
      const saved = await savePerson(co, {
        name: w.name, title: w.title, confidence: 58, employment: w.employment, evidence: w.evidence, source_type: 'web_snippet',
        source: { url: r.link, title: r.title, snippet: r.snippet, kind: 'web_snippet', query: query_ },
      }, cfg.min_confidence);
      if (!saved) continue;
      stats.web++; if (saved.created) stats.created++; else stats.merged++;
    }
  }
  return stats;
}

export async function savePeopleFromSite(co, site, cfg) {
  let n = 0;
  for (const p of site?.people || []) {
    const r = await savePerson(co, {
      name: p.name, title: p.title, linkedin_url: p.linkedin_url, confidence: p.page_kind === 'team' ? 85 : p.page_kind === 'about' ? 72 : 55, evidence: p.evidence,
      source_type: 'company_site', source: { url: p.source_url, title: 'Company website', snippet: p.evidence, kind: 'company_site' },
    }, cfg.min_confidence);
    if (r?.created) n++;
  }
  return n;
}

// ---------- research report (counts come from real rows) ----------
export const REPORT_SQL = `(SELECT row_to_json(x) FROM (SELECT
  count(*) FILTER (WHERE employment IS DISTINCT FROM 'former')::int AS members,
  count(*) FILTER (WHERE category IN ('founder','co_founder') AND employment IS DISTINCT FROM 'former')::int AS founders,
  count(*) FILTER (WHERE linkedin_url IS NOT NULL AND employment IS DISTINCT FROM 'former')::int AS linkedin,
  count(*) FILTER (WHERE match_status='uncertain' AND employment IS DISTINCT FROM 'former')::int AS needs_verification,
  count(*) FILTER (WHERE employment='current')::int AS current,
  count(*) FILTER (WHERE employment='former')::int AS former
  FROM people WHERE people.company_id=companies.id) x) AS report`;
