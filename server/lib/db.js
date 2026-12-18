import path from 'node:path';
import { DATA_DIR, DATABASE_URL } from './config.js';

let pool = null;
let lite = null;
export let driver = '';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, secret BOOLEAN DEFAULT false, updated_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS roles (id SERIAL PRIMARY KEY, label TEXT UNIQUE NOT NULL, grp TEXT NOT NULL, keywords TEXT NOT NULL, enabled BOOLEAN DEFAULT true, builtin BOOLEAN DEFAULT false);
CREATE TABLE IF NOT EXISTS companies (
  id SERIAL PRIMARY KEY, domain TEXT UNIQUE NOT NULL, website TEXT NOT NULL, name TEXT, name_source TEXT, description TEXT, industry TEXT, industry_source TEXT,
  location TEXT, size TEXT, founded_year INT,
  linkedin_url TEXT, linkedin_followers INT, linkedin_followers_source TEXT, linkedin_followers_at TIMESTAMPTZ,
  linkedin_description TEXT, linkedin_industry TEXT, linkedin_location TEXT,
  email TEXT, phone TEXT, contact_info JSONB DEFAULT '{}'::jsonb, pages JSONB DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued', stage TEXT, progress INT DEFAULT 0, error TEXT, stage_errors JSONB DEFAULT '{}'::jsonb, attempts INT DEFAULT 0,
  people_count INT DEFAULT 0, emails_count INT DEFAULT 0, searches_used INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS companies_status ON companies(status);
CREATE TABLE IF NOT EXISTS people (
  id SERIAL PRIMARY KEY, company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL, norm_name TEXT NOT NULL, designation TEXT, category TEXT, linkedin_url TEXT,
  email TEXT, email_status TEXT DEFAULT 'not_found', email_source TEXT, email_verified_at TIMESTAMPTZ,
  location TEXT, previous_experience TEXT, source_url TEXT, source_type TEXT, evidence TEXT,
  confidence INT DEFAULT 0, match_status TEXT DEFAULT 'uncertain',
  outreach_status TEXT DEFAULT 'not_contacted', sent_at TIMESTAMPTZ, notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(),
  sheet_dirty BOOLEAN DEFAULT true, sheet_synced_at TIMESTAMPTZ,
  UNIQUE(company_id, norm_name)
);
DROP INDEX IF EXISTS people_linkedin;
CREATE UNIQUE INDEX IF NOT EXISTS people_company_linkedin ON people(company_id, linkedin_url) WHERE linkedin_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS people_linkedin_any ON people(linkedin_url) WHERE linkedin_url IS NOT NULL;
ALTER TABLE people DROP CONSTRAINT IF EXISTS people_company_id_norm_name_key;
CREATE INDEX IF NOT EXISTS people_company_name ON people(company_id, norm_name);
CREATE INDEX IF NOT EXISTS people_dirty ON people(sheet_dirty) WHERE sheet_dirty;
CREATE TABLE IF NOT EXISTS person_sources (
  id SERIAL PRIMARY KEY, person_id INT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  url TEXT NOT NULL, title TEXT, snippet TEXT, kind TEXT, query TEXT, found_at TIMESTAMPTZ DEFAULT now(), UNIQUE(person_id, url)
);
CREATE TABLE IF NOT EXISTS outreach_queue (
  id SERIAL PRIMARY KEY, person_id INT UNIQUE NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'pending', added_at TIMESTAMPTZ DEFAULT now(), acted_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS activity (id SERIAL PRIMARY KEY, kind TEXT NOT NULL, message TEXT NOT NULL, company_id INT, person_id INT, created_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS activity_created ON activity(created_at DESC);
CREATE TABLE IF NOT EXISTS search_cache (key TEXT PRIMARY KEY, provider TEXT, query TEXT, results JSONB, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS api_usage (day DATE NOT NULL, service TEXT NOT NULL, calls INT DEFAULT 0, cached INT DEFAULT 0, errors INT DEFAULT 0, PRIMARY KEY(day, service));
CREATE TABLE IF NOT EXISTS service_health (service TEXT PRIMARY KEY, last_ok_at TIMESTAMPTZ, last_error TEXT, last_error_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS company_searches (
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE, key TEXT NOT NULL, category TEXT, query TEXT, page INT DEFAULT 1, kind TEXT,
  results INT DEFAULT 0, new_people INT DEFAULT 0, ran_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(company_id, key)
);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS discover_request JSONB;
ALTER TABLE companies ALTER COLUMN domain DROP NOT NULL;
ALTER TABLE companies ALTER COLUMN website DROP NOT NULL;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS source_url TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS searched_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS companies_name_only_uq ON companies (lower(name)) WHERE domain IS NULL;
ALTER TABLE people ADD COLUMN IF NOT EXISTS email_checked_at TIMESTAMPTZ;
ALTER TABLE people ADD COLUMN IF NOT EXISTS lookup_done BOOLEAN DEFAULT false;
ALTER TABLE people ADD COLUMN IF NOT EXISTS employment TEXT;
ALTER TABLE people ADD COLUMN IF NOT EXISTS last_researched_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS search_query TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS search_status TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS search_results INT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS last_researched_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS research_sources JSONB;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS linkedin_followers_status TEXT;
ALTER TABLE api_usage ADD COLUMN IF NOT EXISTS fresh INT DEFAULT 0;
UPDATE people SET category='executive' WHERE category='ceo_cto';
UPDATE people SET category='director' WHERE category='leadership';
UPDATE people SET category='employee' WHERE category='tech_lead';
UPDATE people SET category='co_founder' WHERE category='founder' AND designation ~* 'co-?founder|co founder';
UPDATE people SET last_researched_at=updated_at WHERE last_researched_at IS NULL;
ALTER TABLE people ADD COLUMN IF NOT EXISTS linkedin_match JSONB;
UPDATE people SET employment = CASE WHEN match_status='confirmed' THEN 'current' ELSE 'uncertain' END WHERE employment IS NULL;
CREATE TABLE IF NOT EXISTS sync_log (id SERIAL PRIMARY KEY, status TEXT, message TEXT, added INT DEFAULT 0, updated INT DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now());
`;

export async function initDb() {
  if (DATABASE_URL) {
    const pg = (await import('pg')).default;
    pool = new pg.Pool({
      connectionString: DATABASE_URL,
      max: 10,
      ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
    await pool.query('SELECT 1');
    driver = 'postgres';
    await pool.query(SCHEMA);
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    lite = new PGlite(process.env.DB_MEMORY === 'true' ? undefined : path.join(DATA_DIR, 'pgdata'));
    await lite.waitReady;
    driver = 'pglite';
    await lite.exec(SCHEMA);
  }
}

export async function closeDb() {
  if (pool) await pool.end();
  if (lite) await lite.close();
}

export async function query(sql, params = []) {
  const r = pool ? await pool.query(sql, params) : await lite.query(sql, params);
  return r.rows;
}
export async function one(sql, params = []) {
  return (await query(sql, params))[0] || null;
}
