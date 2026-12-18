import { GROUP_SQL } from './roles.js';

const SORTS = {
  name: 'p.full_name', company: 'c.name', designation: 'p.designation', industry: 'c.industry', location: 'p.location',
  status: 'p.outreach_status', date: 'p.created_at', confidence: 'p.confidence', linkedin: 'p.linkedin_url',
};
const g = (k) => GROUP_SQL[k].replace(/designation/, 'p.designation');

export function peopleWhere(f = {}) {
  const w = [], p = [];
  const add = (sql, ...vals) => { let i = p.length; w.push(sql.replace(/\?/g, () => `$${++i}`)); p.push(...vals); };
  if (f.employment === 'any') { /* include former */ } else if (f.employment) add('p.employment = ?', f.employment); else w.push("p.employment IS DISTINCT FROM 'former'");
  if (f.q) add('(p.full_name ILIKE ? OR c.name ILIKE ? OR c.domain ILIKE ?)', `%${f.q}%`, `%${f.q}%`, `%${f.q}%`);
  if (f.company_id) add('p.company_id = ?', Number(f.company_id));
  if (f.group === 'founders') w.push(g('founders'));
  else if (f.group === 'hr') w.push(g('hr'));
  else if (f.group === 'recruiters') w.push(g('recruiters'));
  else if (f.group === 'ceo_cto') w.push(g('ceo_cto'));
  if (f.category) add('p.category = ?', f.category);
  if (f.designation) add('p.designation ILIKE ?', `%${f.designation}%`);
  if (f.industry) add('c.industry ILIKE ?', `%${f.industry}%`);
  if (f.location) add('(p.location ILIKE ? OR c.location ILIKE ?)', `%${f.location}%`, `%${f.location}%`);
  if (f.has_linkedin === 'yes') w.push('p.linkedin_url IS NOT NULL');
  if (f.has_linkedin === 'no') w.push('p.linkedin_url IS NULL');
  if (f.status) add('p.outreach_status = ?', f.status);
  if (f.match) add('p.match_status = ?', f.match);
  if (f.unsent === 'true' || f.unsent === true) w.push(`p.outreach_status IN ('not_contacted','queued','skipped')`);
  if (f.ids) add('p.id = ANY(?::int[])', String(f.ids).split(',').map(Number).filter(Boolean));
  return { where: w.length ? 'WHERE ' + w.join(' AND ') : '', params: p };
}
export function peopleOrder(sort, dir) {
  const col = SORTS[sort] || SORTS.date;
  return `ORDER BY ${col} ${String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, p.id DESC`;
}
export const PEOPLE_SELECT = `SELECT p.*, c.name AS company_name, c.domain AS company_domain, c.website AS company_website, c.industry AS company_industry,
  c.linkedin_url AS company_linkedin, c.last_researched_at AS company_researched_at,
  (SELECT COALESCE(json_agg(json_build_object('person_id',o.id,'company',oc.name,'designation',o.designation,'employment',o.employment)),'[]'::json) FROM people o JOIN companies oc ON oc.id=o.company_id WHERE o.linkedin_url IS NOT NULL AND o.linkedin_url=p.linkedin_url AND o.id<>p.id) AS also_at,
  (SELECT COALESCE(json_agg(json_build_object('person_id',o.id,'company',oc.name,'designation',o.designation)),'[]'::json) FROM people o JOIN companies oc ON oc.id=o.company_id WHERE o.norm_name=p.norm_name AND o.company_id<>p.company_id AND (o.linkedin_url IS DISTINCT FROM p.linkedin_url OR o.linkedin_url IS NULL OR p.linkedin_url IS NULL)) AS similar_names, c.linkedin_followers AS company_followers, c.location AS company_location
  FROM people p JOIN companies c ON c.id = p.company_id`;

export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(rows, cols) {
  return [cols.map((c) => c.label).join(','), ...rows.map((r) => cols.map((c) => csvCell(c.get ? c.get(r) : r[c.key])).join(','))].join('\r\n');
}
