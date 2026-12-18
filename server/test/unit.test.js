import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_MEMORY = 'true';
process.env.APP_SECRET = 'unit';
import { validateAi } from '../lib/ai.js';
import { parseLinkedInResult, companyMatch, mergeEmployment, buildCompanyQuery, extractCompanyFromResults } from '../lib/discovery.js';
import { buildMatcher, classify } from '../lib/roles.js';
import { normalizeWebsite, normLinkedinProfile, parseCount } from '../lib/util.js';
import { looksLikeName, titleNamesOtherCompany, companyNameFrom } from '../lib/crawler.js';
import * as cheerio from 'cheerio';
import { assertPublicHost } from '../lib/http.js';

const roles = [{ label: 'CEO', keywords: 'ceo', enabled: true, grp: 'exec' }, { label: 'Recruiter', keywords: 'recruiter', enabled: true, grp: 'recruit' }, { label: 'Founder', keywords: 'founder,co-founder', enabled: true, grp: 'founder' }];
const match = buildMatcher(roles);
const co = { name: 'Acme Robotics', domain: 'acme.io' };

test('AI output is dropped unless grounded in the fetched text', () => {
  const docs = [{ id: 1, url: 'https://acme.io/team', kind: 'own', text: 'Our team. Jane Doe is the CEO of Acme Robotics and leads the company.' }];
  const out = {
    company: { founded_year: 1999, evidence: { founded_year: 'founded in 1999' } },
    people: [
      { name: 'Jane Doe', title: 'CEO', doc_id: 1, quote: 'Jane Doe is the CEO of Acme Robotics', current: true },
      { name: 'Made Up', title: 'CEO', doc_id: 1, quote: 'Made Up is the CEO of Acme Robotics', current: true },
      { name: 'Jane Doe', title: 'CEO', doc_id: 1, quote: 'Jane Doe is the CEO of Acme Robotics', current: false },
      { name: 'Jane Doe', title: 'CEO', doc_id: 9, quote: 'Jane Doe is the CEO of Acme Robotics', current: true },
    ],
  };
  const v = validateAi(out, co, docs, match);
  assert.deepEqual(v.people.map((p) => p.name), ['Jane Doe']);
  assert.equal(v.company.founded_year, undefined, 'ungrounded year dropped');
  assert.equal(v.dropped, 3);
});

test('LinkedIn result parsing: current vs former vs unrelated', () => {
  const r = (title, snippet = '') => ({ title, link: 'https://in.linkedin.com/in/some-one/', snippet });
  const ok = parseLinkedInResult(r('Jane Doe - Co-Founder & CEO at Acme Robotics | LinkedIn'), co);
  assert.equal(ok.designation, 'Co-Founder & CEO');
  assert.equal(ok.url, 'https://www.linkedin.com/in/some-one');
  assert.equal(ok.confidence, 85);
  assert.equal(parseLinkedInResult(r('Jane Doe - Former CEO at Acme Robotics | LinkedIn'), co).employment, 'former');
  assert.equal(parseLinkedInResult(r('Jane Doe - CEO at Other Inc | LinkedIn', 'Experience: Other Inc'), co), null);
  assert.equal(parseLinkedInResult(r('LinkedIn Profiles | LinkedIn'), co), null);
  assert.equal(parseLinkedInResult({ title: 'x', link: 'https://example.com/in/x' }, co), null);
});

test('helpers', () => {
  assert.equal(normalizeWebsite('Acme.com/about').domain, 'acme.com');
  assert.equal(normalizeWebsite('https://www.Acme.com').domain, 'acme.com');
  assert.equal(normalizeWebsite('not a url'), null);
  assert.equal(normalizeWebsite('ftp://x.com'), null);
  assert.equal(normLinkedinProfile('https://uk.linkedin.com/in/Jane-Doe/?x=1'), 'https://www.linkedin.com/in/jane-doe');
  assert.equal(parseCount('12.5K'), 12500);
  assert.equal(parseCount('1,234'), 1234);
  assert.equal(looksLikeName('JOHN SMITH'), 'John Smith');
  assert.equal(looksLikeName('Our Team'), null);
  assert.equal(looksLikeName('Meet the team'), null);
  assert.equal(classify('Co-Founder & CTO'), 'co_founder'); assert.equal(classify('Founder'), 'founder');
  assert.equal(classify('Software Engineer'), 'employee'); assert.equal(classify('VP Engineering'), 'director'); assert.equal(classify('CTO'), 'executive'); assert.equal(classify(''), 'other');
  assert.equal(classify('Head of Talent Acquisition'), 'recruiter'); assert.equal(classify('Head of People'), 'hr');
  assert.equal(classify('Technical Recruiter'), 'recruiter');
  assert.ok(companyMatch(co, 'CEO at Acme Robotics Inc'));
  assert.ok(!companyMatch(co, 'CEO at Acmerobotics-like'));
});

test('SSRF guard blocks private addresses', async () => {
  for (const h of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.5', 'localhost', '::1']) {
    await assert.rejects(() => assertPublicHost(h), /Blocked/, h);
  }
});

test('titles that name another employer are rejected (testimonials, customers)', () => {
  const own = ['linear'];
  const T = (t, o) => titleNamesOtherCompany(t, o, match);
  assert.equal(T('Head of Product, Sierra', own), true);
  assert.equal(T('Senior Director, AI-Native Engineering, Coinbase', own), true);
  assert.equal(T('CTO at Acme', own), true);
  assert.equal(T('Co-founder, CEO', own), false);
  assert.equal(T('Head of Engineering, Platform', own), false);
  assert.equal(T('CTO at Linear', own), false);
});

test('employment status merges conflicting evidence into uncertain', () => {
  assert.equal(mergeEmployment('current', 'former', 85), 'uncertain');
  assert.equal(mergeEmployment('former', 'former', 60), 'former');
  assert.equal(mergeEmployment('uncertain', 'current', 85), 'current');
  assert.equal(mergeEmployment(null, undefined, 58), 'uncertain');
});


test('the single company query targets company page, founders, members and the site at once', () => {
  const q = buildCompanyQuery({ name: 'Acme Robotics', domain: 'acme.io' });
  for (const part of ['"Acme Robotics"', '"acme.io"', 'founder', 'co-founder', 'recruiter', 'engineer', 'site:linkedin.com/in', 'site:linkedin.com/company', 'site:acme.io']) assert.ok(q.includes(part), part);
  assert.ok(!buildCompanyQuery({ name: null, domain: 'x.io:3000' }).includes(':3000'));
});

test('any designation is accepted for a profile, but the company must be evidenced', () => {
  const r = (title, snippet = '') => ({ title, link: 'https://www.linkedin.com/in/dev-s', snippet });
  const p = parseLinkedInResult(r('Dev Singh - Software Engineer at Acme Robotics | LinkedIn'), co);
  assert.equal(p.designation, 'Software Engineer');
  assert.equal(parseLinkedInResult(r('Dev Singh - Software Engineer | LinkedIn', 'Experience: Elsewhere'), co), null);
  assert.equal(parseLinkedInResult(r('Dev Singh - Software Engineer | LinkedIn', 'Experience: Elsewhere · worked with Acme Robotics once'), co).confidence, 50);
});

test('follower count only from an explicit "N followers" statement', () => {
  const res = [{ title: 'Acme Robotics | LinkedIn', link: 'https://www.linkedin.com/company/acme-robotics', snippet: 'Acme Robotics | 1,234 followers on LinkedIn. We build robots.' }];
  const o = extractCompanyFromResults({ name: 'Acme Robotics', domain: 'acme.io' }, res, null);
  assert.equal(o.url, 'https://www.linkedin.com/company/acme-robotics');
  assert.equal(o.followers, 1234);
  assert.ok(o.followers_evidence.includes('followers'));
  const none = extractCompanyFromResults({ name: 'Acme Robotics', domain: 'acme.io' }, [{ title: 'Acme Robotics | LinkedIn', link: 'https://www.linkedin.com/company/acme-robotics', snippet: '500 employees on LinkedIn' }], null);
  assert.equal(none.followers, undefined, 'employees are not followers');
  assert.equal(extractCompanyFromResults({ name: 'Acme', domain: 'acme.io' }, [{ title: 'Other | LinkedIn', link: 'https://www.linkedin.com/company/other-co', snippet: '9 followers' }], null).url, null);
});

import { extractFromHtml, validName } from '../lib/listing.js';

test('listing: cards, tables, JSON-LD and plain lists yield company names; navigation and footers are ignored', () => {
  const card = (n, w) => `<li class="c"><a href="${w || '/c/' + n}"><strong class="name">${n}</strong></a></li>`;
  const list = extractFromHtml(`<html><body><nav><ul>${['Home', 'About', 'Blog', 'Jobs', 'Contact', 'Press'].map((x) => `<li><a href="/${x}">${x}</a></li>`).join('')}</ul></nav>
    <ul>${['Aster Co', 'Birch Ltd', 'Cedar Inc', 'Dune Labs', 'Elm Works'].map((n) => card(n)).join('')}</ul></body></html>`, 'https://dir.example.com/list');
  assert.deepEqual(list.companies.map((c) => c.name), ['Aster Co', 'Birch Ltd', 'Cedar Inc', 'Dune Labs', 'Elm Works']);
  const ld = extractFromHtml(`<html><head><script type="application/ld+json">{"@type":"ItemList","itemListElement":[
    {"@type":"ListItem","item":{"@type":"Organization","name":"One Co","url":"https://one.example.net"}},{"@type":"ListItem","item":{"@type":"Organization","name":"Two Co"}},{"@type":"ListItem","item":{"@type":"Organization","name":"Three Co"}}]}</script></head><body></body></html>`, 'https://dir.example.com/x');
  assert.deepEqual(ld.companies.map((c) => c.name), ['One Co', 'Two Co', 'Three Co']);
  assert.equal(ld.companies[0].website, 'https://one.example.net');
  assert.equal(extractFromHtml('<html><body><p>No list.</p></body></html>', 'https://x.example.com').companies.length, 0);
  // a page of a single organisation is not a list
  assert.equal(extractFromHtml('<html><head><script type="application/ld+json">{"@type":"Organization","name":"Solo Inc"}</script></head><body></body></html>', 'https://x.example.com').companies.length, 0);
});

test('listing: name validation rejects sentences, URLs and navigation words', () => {
  assert.equal(validName('Acme Robotics'), 'Acme Robotics');
  for (const bad of ['Read more', 'Privacy Policy', 'https://x.com', 'info@x.com', 'We build the best robots for every warehouse in the world today.', '12345', 'A']) assert.equal(validName(bad), null, bad);
});

test('single query for a name-only company has no empty domain and cannot match any LinkedIn page by slug', () => {
  const q = buildCompanyQuery({ name: 'Northwind Foundry', domain: null });
  assert.ok(q.startsWith('"Northwind Foundry" ') && !q.includes('site:)') && !/site:\s/.test(q) && !q.includes('OR ""'));
  const r = extractCompanyFromResults({ name: 'Northwind Foundry', domain: null }, [{ title: 'Other Company | LinkedIn', link: 'https://www.linkedin.com/company/other-company', snippet: '10 followers on LinkedIn' }], null);
  assert.equal(r.url, null, 'an unrelated company page is never adopted');
});

test('listing: cards with per-item category classes and a screen-reader "Link to X\'s website" anchor (seedcamp.com layout)', () => {
  const card = (n, w, cat) => `<div class="company__item mix ${cat}"><a href="${w}" target="_blank" class="noline company__item__link">Link to ${n}&#039;s website</a>
    <div class="row"><div class="col"><span class="company__item__name heading">${n}<i class="fa"></i></span><h6 class="company__item__year">2024</h6></div>
    <div class="company__item__description"><div class="company__item__description__content">Some tagline</div><a href="${w}" class="noline"><i></i></a></div></div></div>`;
  const html = `<html><head><title>Our Companies</title></head><body><header><a href="/">Home</a></header><div class="company__list">${[
    ['Vaire', 'http://vaire.co', 'ai'], ['Freqens', 'http://freqens.com', 'enterprise'], ['Cofide', 'http://cofide.io', 'security'], ['Botika', 'http://botika.io', 'ai enterprise'], ['Enapi', 'http://enapi.com', 'energy'], ['Kelvin', 'http://kelvin.co', ''],
  ].map((c) => card(...c)).join('')}</div></body></html>`;
  const r = extractFromHtml(html, 'https://seedcamp.com/our-companies/');
  assert.deepEqual(r.companies.map((c) => c.name), ['Vaire', 'Freqens', 'Cofide', 'Botika', 'Enapi', 'Kelvin']);
  assert.equal(r.companies[0].website, 'http://vaire.co');
  assert.equal(validName("Link to Vaire's website"), null);
});

test('company name is read from the website, not just the domain', () => {
  const nm = (html, domain) => companyNameFrom(cheerio.load(html), [], domain);
  assert.deepEqual(nm('<html><head><title>Afore Capital | Pre-seed venture capital</title></head></html>', 'afore.vc'), { name: 'Afore Capital', source: 'title' });
  assert.equal(nm('<html><head><meta property="og:site_name" content="Northstar Robotics Inc"><title>Home</title></head></html>', 'nsr.io').name, 'Northstar Robotics Inc', 'an explicit site name beats the domain');
  assert.equal(nm('<html><head><title>Welcome</title></head><body><header><a href="/"><img alt="Quantum Leaf logo" src="x.png"></a></header></body></html>', 'qleaf.com').name, 'Quantum Leaf');
  assert.equal(nm('<html><head><title>Home</title></head><body><footer>© 2025 Brightside Labs. All rights reserved.</footer></body></html>', 'bsl.io').name, 'Brightside Labs');
  assert.deepEqual(nm('<html><head><title>Home</title></head><body><p>hi</p></body></html>', 'aforecapital.com'), { name: 'Aforecapital', source: 'domain' }, 'the domain is the last resort and is labelled as such');
});

test('the query always carries the domain together with the real name', () => {
  const q = buildCompanyQuery({ name: 'AFORE', domain: 'afore.io' });
  assert.ok(q.startsWith('("AFORE" OR "afore.io")'));
});
