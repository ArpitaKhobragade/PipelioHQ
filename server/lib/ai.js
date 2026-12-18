import { aiJson } from './providers.js';
import { normText, cleanText } from './util.js';

const SYSTEM = `You extract facts from provided web documents for a B2B research tool.
Rules: use ONLY the documents given. Never guess or use outside knowledge. If something is not explicitly stated, omit it.
Every person you return must include the document id and an exact verbatim quote (copied character-for-character) that shows the person's name together with their role at the company.
Do not return former employees (words like former, ex-, previously, formerly). Return strict JSON only.`;

export async function extractWithAi(company, docs) {
  const body = docs.map((d) => `[doc ${d.id}] ${d.url}\n${d.text.slice(0, 4500)}`).join('\n\n---\n\n');
  const user = `Company: ${company.name} (${company.domain || 'no website known'})

Return JSON: {"company":{"industry":string|null,"headquarters":string|null,"size":string|null,"founded_year":number|null,"description":string|null,"evidence":{"headquarters":quote|null,"size":quote|null,"founded_year":quote|null}},
"people":[{"name":string,"title":string,"doc_id":number,"quote":string,"linkedin_url":string|null,"current":boolean}]}
Include founders, executives, HR, recruiters, directors, VPs, heads of department, engineering/AI/ML leads who work at THIS company.

Documents:
${body}`;
  return aiJson(SYSTEM, user);
}

const squash = (s) => normText(s).replace(/ /g, '');

// Validate AI output against the source documents. Anything not literally supported is dropped.
export function validateAi(out, company, docs, matchRole) {
  const res = { company: {}, people: [], dropped: 0 };
  const byId = new Map(docs.map((d) => [d.id, d]));
  const coName = squash(company.name || '');
  const c = out?.company || {};
  const corpus = squash(docs.map((d) => d.text).join(' '));
  if (c.industry) res.company.industry = cleanText(c.industry, 120);
  if (c.description) res.company.description = cleanText(c.description, 600);
  if (c.headquarters && c.evidence?.headquarters && corpus.includes(squash(c.evidence.headquarters)) && corpus.includes(squash(c.headquarters).slice(0, 12))) res.company.location = cleanText(c.headquarters, 200);
  if (c.size && c.evidence?.size && corpus.includes(squash(c.evidence.size))) res.company.size = cleanText(String(c.size), 60);
  if (Number.isInteger(c.founded_year) && c.founded_year > 1800 && c.founded_year <= new Date().getFullYear() && c.evidence?.founded_year && corpus.includes(squash(c.evidence.founded_year))) res.company.founded_year = c.founded_year;
  for (const p of out?.people || []) {
    const doc = byId.get(p.doc_id);
    const q = squash(p.quote || '');
    const grounded = !!doc && !!p.name && !!p.title && p.current !== false && q.length > 8
      && squash(doc.text).includes(q) && q.includes(squash(p.name));
    const ok = grounded && (doc.kind === 'own' || q.includes(coName) || squash(doc.text).includes(coName));
    if (!ok || /\b(former|formerly|ex-|previously)\b/i.test(p.quote) || !matchRole(p.title)) { res.dropped++; continue; }
    res.people.push({
      name: cleanText(p.name, 80), title: cleanText(p.title, 120), linkedin_url: p.linkedin_url || null,
      evidence: cleanText(p.quote, 300), source_url: doc.url, kind: doc.kind,
    });
  }
  return res;
}
