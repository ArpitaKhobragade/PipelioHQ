# FounderFinder AI

Company intelligence and LinkedIn outreach workspace.

Enter company website URLs → the app reads each site and makes **exactly one Serper (Google) search per company** → it stores the company's LinkedIn page, its follower count (only when a result states it), founders, co-founders and any other associated people it finds → you manage the leads, work through a manual LinkedIn outreach queue (you open every profile and send every request yourself) → everything syncs to Google Sheets.

**Stack:** Node.js 20+ (Express) · PostgreSQL · React + Vite. One process serves the API, the background research worker and the web UI.

There is **no email discovery** (Hunter and all email handling were removed). LinkedIn is never scraped or automated.

---

## 1. Run it locally

```powershell
npm install
npm run build        # builds the web app
npm start            # http://localhost:3000
```

Open <http://localhost:3000>, create your account (the first account owns the workspace), then make sure `SERPER_API_KEY` is set and (optionally) configure Google Sheets.

Without `DATABASE_URL` the app uses an embedded PostgreSQL (PGlite) in `./data` — fine for trying it out. For real use point it at PostgreSQL:

```powershell
$env:DATABASE_URL = "postgres://user:password@localhost:5432/founderfinder"
npm start
```

Development with hot reload: `npm run dev` (API on :3000) and `npm run dev:web` (UI on :5173, proxies `/api`).

### Upgrading an existing database (migration)
Nothing to run. The schema is migrated automatically on start and is idempotent: new columns/tables are added, old rows are kept, old categories are mapped (`ceo_cto → executive`, `leadership → director`, `tech_lead → employee`), `employment` is back-filled from the previous match status, and a unique index per (company, LinkedIn URL) replaces the global one so the same person can be affiliated with several companies. The unused email columns stay in the tables but are not read or written. **Back up first** if the data matters (Settings → Data export → Full backup). If your Google Sheet uses the previous column layout, the first sync renames that tab to `"<tab> (old layout YYYY-MM-DD)"` and writes a fresh tab — nothing is deleted.

## 2. Configure the two integrations

Everything is in **Settings**. Keys are encrypted at rest (AES-256-GCM keyed by `APP_SECRET`) and never returned to the browser. You can also supply them as environment variables (see `.env.example`).

### Serper (required for Google discovery)
1. Create an account at [serper.dev](https://serper.dev) (free credits included) and copy the API key.
2. Set the `SERPER_API_KEY` environment variable (locally in `.env`; on Render: service → **Environment** → add it → save, which redeploys). The key is read only from the environment — it is not entered in the UI, not stored in the database and never sent to the browser or written to logs.
3. Settings → **Serper search** → **Test connection** tests that environment key. The test itself uses one request and is counted in API usage. If the variable is missing, the app says the administrator needs to configure `SERPER_API_KEY` in Render.
4. Check Serper's pricing: requesting more than the default 10 results per search may cost more credits. The setting is *Results requested per search*.
5. Set *Cost per 1,000 requests* in Settings → Processing to your real plan price so the spend estimate is meaningful (the default is a placeholder).

Without a key the website crawl still runs and saves what the company's own pages show; the company is marked with a clear "Serper is not configured" message.

### Google Sheets (one-time, ~5 minutes)
1. [Google Cloud Console](https://console.cloud.google.com) → create a project → enable the **Google Sheets API**.
2. *OAuth consent screen* → **External** → add your own Google account as a **Test user**.
3. *Credentials* → **Create credentials → OAuth client ID → Web application**. Under *Authorized redirect URIs* add the URI shown in Settings → Google Sheets (`PUBLIC_URL` + `/api/google/callback`).
4. Paste client ID and secret in Settings → **Save credentials** → **Connect Google account**.
5. Paste a spreadsheet URL, or press **Create new spreadsheet**. Use **Test connection** and **Sync now**.

Columns (one row per person-company affiliation, keyed by a stable **Lead ID** in column A — don't delete or edit it): *Lead ID, Person Name, Designation, Category, Company Name, Company Website, Industry, Location, Company LinkedIn URL, Company Followers, Person LinkedIn URL, Employment Status, Verification Status, Confidence, Outreach Status, Date Sent, Source URL, Last Updated.*

New people are appended, changed people are updated in place (no duplicates), former affiliations are kept and labelled *Former*. The database is the source of truth: edits made in the sheet are overwritten by the next sync. Failures (including revoked Google permission) are logged, shown in the app and retried with backoff; rows stay flagged until written. **Sync now** and **Full resync** are in Settings.

### Optional: Anthropic extraction
An Anthropic API key lets Claude read the website/search text that was *already fetched* and extract extra people and company facts. Every item must quote the source text; ungrounded output is discarded. It never triggers extra searches. The app works without it.

## 3. How one-search research works

For each company (in the background, with retries on temporary errors):
1. **Crawl** the company's website (independent of Google, not counted as a search): robots.txt respected (switchable), private/internal addresses blocked (SSRF), 403s and timeouts handled, testimonials/customer quotes ignored, company size never inferred from unrelated numbers.
2. **One Serper request** with one query built from the company name and domain that targets, in a single request, the company's LinkedIn page and follower count, founders/co-founders, and members of any department or level (employees, leadership, directors, HR, recruiters, engineers…). No titles are required for a result to be kept; the company must be evidenced in the result.
   `("Acme" OR "acme.com") (founder OR "co-founder" OR CEO OR … OR team OR leadership) (site:linkedin.com/in OR site:linkedin.com/company OR site:acme.com)`
3. **Extract** the company LinkedIn URL, follower count (only from an explicit "N followers" statement; otherwise empty), and people from the one response plus the website.
4. **Never** a second search for missing founders, employees, LinkedIn URLs, followers or departments. Missing data stays empty.

The response is **cached**. Re-processing a company reuses it (zero requests). **Run fresh search** in the company drawer deliberately repeats the search; it is counted separately. Requests are counted per actual HTTP attempt — a retry after a temporary error counts as another request, and a rejected key is not retried. The company drawer shows the real number of Serper requests, the response status, pages crawled and a research report; no completeness percentages are claimed because the app cannot know how many people a company really has.

## 4. Using it

1. **Companies** → **From a listing page**: paste the address of a page that lists many companies (you do not need any individual company website) and press **Find founders & LinkedIn**. It reads the page, imports every company found (all of them by default, or the first 10/25/50/100/250 if you choose) and queues each for research; **People → Founders** then lists the founders, co-founders and LinkedIn URLs as they are found. Use **Preview list first** to review and untick names before anything is researched. Details: paste the address of a page that lists companies (a portfolio, directory, accelerator batch…). The page is read once and you see the company names it contains (with each company's website when the page links to one). Untick anything that is not a company, then **Research N companies**. Each company then gets exactly one Serper request to find its founders, co-founders and their LinkedIn profile URLs; a company with a website is also crawled, a name-only one is researched from the search alone (the Companies list marks it "name only"). Nothing is researched or searched until you confirm; names already in the database are skipped. Names come only from the page; no website is ever guessed. Pages whose list is built by JavaScript or sits behind a login cannot be read (you are told, and can paste websites instead). Or paste URLs or drop a `.csv` / `.xlsx`. Duplicates by normalised domain are skipped. Progress, failures and totals update live; the queue lives in the database and resumes after a restart. **Retry failed** re-queues failures.
2. **People** → search; filter by company, designation, category, industry, location, LinkedIn availability, verification, employment, outreach status; sort; page; bulk select (including *select all N matching*); export selected or all. The **Former (history)** view lists former affiliations, which are excluded from counts and the outreach queue by default. Click a person for evidence, sources, other affiliations and outreach history.
3. Select people → **Add to outreach queue**. Former employees are skipped; people without a LinkedIn URL are queued but cannot be opened (the button is disabled); already contacted people are skipped.
4. **Outreach** → **Start Outreach** opens the first profile in a new tab. Send the request on LinkedIn yourself, come back, press **Mark Sent & Next** (`Ctrl+Enter`). Also **Open LinkedIn** (`O`), **Skip** (`S`), **Previous** (`P`), **Remove from queue**, **Pause / Resume**, *Already connected*, *Request already pending*. Marking someone sent also marks the same LinkedIn profile under other companies.

**Pop-up blockers:** the next tab is opened synchronously inside your click. If a browser still blocks it, a banner shows a direct link; your position is stored on the server, so reloading resumes at the same person.

**Which company name is searched?** After the website is read, the company name is taken from the site itself (structured data, site name, page title, logo text, copyright line). Only if the site states no name at all is it guessed from the web address, and then it is labelled "guessed from the web address". The query always contains both that name and the domain, and the Companies list shows **Searched for: <name>** under every company (the drawer shows where the name came from).

## 5. Data rules

* **Evidence required.** Every person has a source URL, evidence text, a 0–100 confidence and a verification status (*Confirmed* at ≥70, otherwise *Uncertain*). Company in the headline = 85, in the latest experience entry = 72, snippet only = 50, website team page = 85.
* **Employment** is *Current*, *Former* or *Uncertain*; conflicting evidence becomes *Uncertain*. Old association is not assumed to be current.
* **Identity.** One database row = one person's affiliation with one company, with its own designation and employment status. The LinkedIn URL is the strong identity signal: the same URL under two companies is two affiliations linked as "other affiliations". **Identical names are never merged** on name alone; a same-name record with a different LinkedIn URL is kept separately and flagged *Uncertain*; a mention without a URL that could match several same-name people is attached to none.
* **Company followers** are stored at company level with source URL, date observed and the note that it came from a Google result snippet and is not confirmed on LinkedIn.
* **No fabrication.** No guessed URLs, titles, industries or counts.

## 6. API usage

Settings → *API usage* and the dashboard show Serper requests today / this month / total, cached results and cache hit rate, fresh searches, companies researched, average requests per company, errors, and an **estimated** spend (requests × the price you configure; an estimate, not an invoice).

Errors are translated into plain language (invalid key, quota exhausted, rate limited, Google authorization revoked…) and shown in the dashboard's *Needs attention* panel until a later call succeeds.

## 7. Deploying

**Single instance only:** the research worker and sync scheduler run inside the web process.

Required environment: `DATABASE_URL`, `APP_SECRET` (never change it after saving keys), `PUBLIC_URL`. Set `PGSSL=true` if your managed Postgres requires SSL. Health check: `/healthz`.

* **Docker Compose** (app + Postgres):
  ```powershell
  copy .env.example .env      # set APP_SECRET and PUBLIC_URL
  docker compose up --build -d
  ```
* **Render:** *New → Blueprint* with `render.yaml`; set `PUBLIC_URL`. Railway/Fly work with the `Dockerfile`.
* **Any Node host:** `npm run build && npm start`.

After deploying add `PUBLIC_URL/api/google/callback` to the OAuth client's redirect URIs and serve the app over HTTPS (sessions are an HttpOnly SameSite=Lax cookie, Secure over https).

## 8. Tests

```powershell
npm test
```

24 tests: unit tests (parsing, AI grounding, query building, follower extraction, SSRF guard, employment merging) and an end-to-end suite that boots the real server. It covers auth, encrypted settings, Google OAuth connect, spreadsheet creation, import/dedupe/CSV, **one Serper request per company**, many people from one response, extraction only when present, cache reuse, fresh research counted separately, error messages (invalid key, quota, missing key), cross-company affiliations and no name-only merging, filters/sort/pagination/export, the outreach queue (including pause/resume, missing URL, former excluded), Google Sheets sync (new header, stable Lead IDs, in-place updates, no duplicates, failure + retry, old-layout tab), stats and usage from real records, and bulk actions.

**What these tests are:** they use **local stand-ins** for Serper and Google (`server/test/mocks.js`) built from the services' documented formats. They prove our logic, not that the real services behave identically. Set `DATABASE_URL` (empty database) to run on real PostgreSQL; the suite passes on both the embedded PGlite and PostgreSQL 17.

`node server/test/dev-harness.js` starts the app with the stand-ins at <http://localhost:3100> (login `owner@example.com` / `demo-password-123`) so you can click through the UI without keys. Development only; its data is simulated.

## 9. Validation status — read this

| Integration | Status |
|---|---|
| Company website crawling | **Tested on real sites** in earlier phases (posthog.com, linear.app, basecamp.com, notion.com; infosys.com returned 403 and is reported as a crawl failure). |
| Serper search | **Not tested live** (no key was available). Tested against a stand-in. The real hit rate of the single combined query — in particular whether Google returns LinkedIn profile *and* company pages for one OR-query — is unproven until you run it with a key. |
| Google OAuth + Sheets | **Not tested live** (needs your consent screen and account). Tested against an in-memory stand-in. |
| Anthropic extraction | **Not tested live.** Output validation is covered by unit tests. |

To validate with your own accounts: set `SERPER_API_KEY` → **Test connection** → import 2–3 companies → review People (especially *Uncertain* rows and the sources) → connect Google → **Sync now** and check the sheet → run a short outreach queue and confirm Outreach Status and Date Sent change.

## 10. Known limits

* One search per company means coverage is whatever one Google response returns (≈10 results by default). Companies with many employees will be only partially listed, by design.
* The affiliation model stores one row per person-company pair (no separate "persons" table); the same person is linked across companies by LinkedIn URL.
* Listing-page import reads server-rendered HTML with heuristics (structured data, tables, repeated cards/lists). It can include an item that is not a company or miss one on unusual layouts — that is why you confirm the list first. A name-only company is ambiguous if its name is common; its results are only kept when the company is evidenced in the result, and uncertain ones are marked.
* The crawler reads server-rendered HTML; JavaScript-only team pages yield fewer people.
* Single user per deployment; single process (don't scale horizontally).
* Legacy `.xls` isn't supported (save as `.xlsx`/`.csv`).
* Use of search services and outreach must comply with their terms, LinkedIn's terms and applicable privacy/anti-spam law.
