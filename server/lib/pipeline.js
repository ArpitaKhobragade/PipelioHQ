import { query, one } from './db.js';
import { loadSettings } from './settings.js';
import { loadRoles, buildMatcher } from './roles.js';
import { analyzeSite } from './crawler.js';
import { searchConfigured, aiConfigured, webSearch, fatal } from './providers.js';
import { buildCompanyQuery, extractCompanyFromResults, extractPeopleFromResults, savePeopleFromSite, savePerson, logActivity } from './discovery.js';
import { extractWithAi, validateAi } from './ai.js';
import { cleanText } from './util.js';

async function setStage(id, stage, progress) {
  await query('UPDATE companies SET stage=$2, progress=$3, updated_at=now() WHERE id=$1', [id, stage, progress]);
}

/**
 * Research one company.
 *   initial research: website crawl + exactly ONE Serper request (served from the cache when this company/query was researched before)
 *   req.fresh = true: the user deliberately asked for a new search; it bypasses the cache and is counted separately
 * Nothing in here issues a second search, whatever is missing.
 */
export async function processCompany(id) {
  let co = await one('SELECT * FROM companies WHERE id=$1', [id]);
  if (!co) return;
  const cfg = await loadSettings(true);
  const matchRole = buildMatcher(await loadRoles());
  const errors = {};
  const req = co.discover_request || null;
  await query(`UPDATE companies SET discover_request=NULL, status='processing', started_at=now(), attempts=attempts+1, error=NULL, stage_errors='{}'::jsonb, stage='crawling', progress=5, updated_at=now() WHERE id=$1`, [id]);

  // ---- 1. website (independent of Google; never counts as a search) ----
  let site = null;
  if (co.website && co.domain) {
    try {
      site = await analyzeSite(co.website, co.domain, { matchRole, maxPages: cfg.max_pages_per_site, respectRobots: cfg.respect_robots, onPage: () => {} });
      if (!site.pages.length) errors.crawl = site.errors[0] || 'Website could not be fetched';
    } catch (e) { errors.crawl = e.message; }
  } // a company imported from a listing page by name only has no website: it is researched from the one search alone
  if (site?.pages.length) {
    const c = site.company;
    await query(
      `UPDATE companies SET name=$2, name_source=$3, description=COALESCE($4,description), location=COALESCE($5,location), size=COALESCE($6,size), founded_year=COALESCE($7,founded_year),
        industry=COALESCE($8,industry), industry_source=CASE WHEN $8::text IS NOT NULL THEN 'website' ELSE industry_source END, email=COALESCE($9,email), phone=COALESCE($10,phone),
        linkedin_url=COALESCE(linkedin_url,$11), contact_info=$12::jsonb, pages=$13::jsonb, updated_at=now() WHERE id=$1`,
      [id, c.name, c.name_source, c.description || null, c.location || null, c.size || null, c.founded_year || null, c.industry || null, c.email || null, c.phone || null, site.linkedin,
        JSON.stringify({ social: site.social, phones: site.phones, crawl_notes: site.errors.slice(0, 8) }), JSON.stringify(site.pages)]
    );
  }
  co = await one('SELECT * FROM companies WHERE id=$1', [id]);
  const sources = (site?.pages || []).map((p) => ({ url: p.url, kind: `website_${p.kind}` }));
  await setStage(id, 'searching_people', 35);

  // ---- 2. the single comprehensive search ----
  let requests = 0, searchStatus = 'not_configured', resultCount = null, results = [], q = null;
  if (!searchConfigured(cfg)) {
    errors.search = 'Serper is not configured, so no Google search was made. Only information published on the company website was saved. The administrator needs to set the SERPER_API_KEY environment variable in Render and redeploy.';
  } else {
    q = buildCompanyQuery(co);
    try {
      results = await webSearch(q, cfg.results_per_search, { fresh: !!req?.fresh });
      requests = results.meta?.requests || 0;
      searchStatus = results.meta?.cached ? 'cached' : 'ok';
      resultCount = results.length;
      if (!results.length) errors.search = 'The search returned no results for this company. Nothing was inferred; add or correct the company website and retry.';
    } catch (e) {
      requests = e.meta?.requests || 0;
      searchStatus = 'failed';
      errors.search = e.message;
    }
  }
  await query(`UPDATE companies SET search_query=$2, search_status=$3, search_results=$4, searches_used=searches_used+$5, searched_name=$6, updated_at=now() WHERE id=$1`, [id, q, searchStatus, resultCount, requests, q ? (co.name || co.domain) : null]);

  // ---- 3. extract everything we can from that one response and from the crawled pages ----
  await setStage(id, 'extracting', 60);
  try {
    await savePeopleFromSite(co, site, cfg);
    if (results.length) {
      const c = site?.linkedin || co.linkedin_url || null;
      const li = extractCompanyFromResults(co, results, c);
      for (const r of results) sources.push({ url: r.link, kind: /linkedin\.com\/company/i.test(r.link) ? 'google_company_linkedin' : /linkedin\.com\/in\//i.test(r.link) ? 'google_profile' : 'google_result' });
      if (li.url) {
        await query(
          `UPDATE companies SET linkedin_url=$2, linkedin_followers=COALESCE($3,linkedin_followers), linkedin_followers_source=COALESCE($4,linkedin_followers_source),
            linkedin_followers_at=CASE WHEN $3::int IS NOT NULL THEN now() ELSE linkedin_followers_at END,
            linkedin_followers_status=CASE WHEN $3::int IS NOT NULL THEN 'Taken from a Google result snippet; not confirmed on LinkedIn' ELSE linkedin_followers_status END,
            linkedin_description=COALESCE($5,linkedin_description), linkedin_industry=COALESCE($6,linkedin_industry), linkedin_location=COALESCE($7,linkedin_location),
            industry=COALESCE(industry,$6), industry_source=CASE WHEN industry IS NULL AND $6::text IS NOT NULL THEN 'linkedin' ELSE industry_source END, location=COALESCE(location,$7), updated_at=now() WHERE id=$1`,
          [id, li.url, li.followers ?? null, li.followers_source ? `${li.followers_source} (${li.followers_evidence})` : null, li.description || null, li.industry || null, li.location || null]
        );
      }
      co = await one('SELECT * FROM companies WHERE id=$1', [id]);
      await extractPeopleFromResults(co, results, cfg, matchRole, q);
    }
  } catch (e) { errors.people = e.message; }

  // ---- 3b. optional AI extraction, strictly grounded in text we already fetched (no new searches) ----
  if (await aiConfigured() && site?.texts?.length) {
    try {
      const docs = [];
      let n = 1;
      for (const t of site.texts.filter((x) => x.kind !== 'careers')) docs.push({ id: n++, url: t.url, text: t.text, kind: 'own' });
      for (const r of results) docs.push({ id: n++, url: r.link, text: `${r.title}. ${r.snippet}`, kind: 'web' });
      const out = await extractWithAi(co, docs);
      const v = validateAi(out, co, docs, matchRole);
      const c = v.company;
      await query(
        `UPDATE companies SET description=COALESCE(description,$2), industry=COALESCE(industry,$3), industry_source=CASE WHEN industry IS NULL AND $3::text IS NOT NULL THEN 'ai' ELSE industry_source END,
         location=COALESCE(location,$4), size=COALESCE(size,$5), founded_year=COALESCE(founded_year,$6), updated_at=now() WHERE id=$1`,
        [id, c.description || null, c.industry || null, c.location || null, c.size || null, c.founded_year || null]);
      for (const p of v.people) {
        await savePerson(co, { name: p.name, title: p.title, linkedin_url: p.linkedin_url, confidence: p.kind === 'own' ? 75 : 60, evidence: p.evidence, source_type: 'ai_extraction',
          source: { url: p.source_url, title: 'AI-extracted from fetched page', snippet: p.evidence, kind: 'ai_extraction' } }, cfg.min_confidence);
      }
    } catch (e) { errors.ai = e.message; }
  }

  // ---- finalize ----
  const [counts] = await query(`SELECT count(*)::int AS p FROM people WHERE company_id=$1 AND employment IS DISTINCT FROM 'former'`, [id]);
  const crawlFailed = !!errors.crawl;
  const searchFailed = searchStatus === 'failed' || searchStatus === 'not_configured';
  const status = counts.p === 0 && !results.length && (crawlFailed || searchFailed) ? 'failed' : Object.keys(errors).length ? 'partial' : 'completed';
  const msg = Object.entries(errors).map(([k, v]) => `${k}: ${cleanText(v, 300)}`).join(' | ') || null;
  await query(
    `UPDATE companies SET status=$2, stage='done', progress=100, error=$3, stage_errors=$4::jsonb, people_count=$5, emails_count=0, research_sources=$6::jsonb,
       last_researched_at=now(), finished_at=now(), updated_at=now() WHERE id=$1`,
    [id, status, msg, JSON.stringify(errors), counts.p, JSON.stringify(sources.slice(0, 80))]
  );
  const fresh = await one('SELECT name FROM companies WHERE id=$1', [id]);
  await logActivity(status === 'failed' ? 'company_failed' : 'company_done', `${fresh.name || co.domain}: ${counts.p} people, ${requests} search request${requests === 1 ? '' : 's'}${searchStatus === 'cached' ? ' (cached)' : ''} (${status})`, id);
}

export { fatal };
