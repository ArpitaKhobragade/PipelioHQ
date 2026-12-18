import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DB_MEMORY = 'true';
process.env.APP_SECRET = 'unit';
import { validateAi } from '../lib/ai.js';
import { parseLinkedInResult, companyMatch, mergeEmployment, buildCompanyQuery, extractCompanyFromResults } from '../lib/discovery.js';
import { buildMatcher, classify } from '../lib/roles.js';
import { normalizeWebsite, normLinkedinProfile, parseCount } from '../lib/util.js';
import { looksLikeName, titleNamesOtherCompany } from '../lib/crawler.js';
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
