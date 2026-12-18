import { query } from './db.js';

// Patterns shared by JS and PostgreSQL (~*). Keep them free of backslashes.
export const GROUP_PATTERNS = {
  founders: '(^|[^a-z])(co-?founders?|co founders?|founders?)([^a-z]|$)',
  ceo_cto: '(^|[^a-z])(ceo|cto|chief executive|chief technology|chief technical)([^a-z]|$)',
  hr: '(^|[^a-z])(hr|chro|human resources?|head of people|people operations|people partner|vp,? (of )?people|vice president,? (of )?people|people and culture|people & culture|chief people|talent|recruit[a-z]*|hiring manager)([^a-z]|$)',
  recruiters: '(recruit|talent acquisition|hiring manager|talent partner)',
};
export const GROUP_SQL = Object.fromEntries(
  Object.entries(GROUP_PATTERNS).map(([k, p]) => [k, `designation ~* '${p.replace(/'/g, "''")}'`])
);
const RE = Object.fromEntries(Object.entries(GROUP_PATTERNS).map(([k, p]) => [k, new RegExp(p, 'i')]));

const EXEC_RE = /(^|[^a-z])(coo|cfo|cio|cpo|cmo|chief [a-z]+ officer|managing director|president|owner|managing partner)([^a-z]|$)/i;
const LEAD_RE = /(vp|vice president|director|head of|head,|department head|general manager)/i;
const TECH_RE = /(engineering manager|ai lead|ml lead|machine learning lead|technical lead|tech lead|team lead|lead engineer|architect)/i;

// Categories: founder, co_founder, executive, director, hr, recruiter, employee, other (no designation)
export const CATEGORIES = ['founder', 'co_founder', 'executive', 'director', 'hr', 'recruiter', 'employee', 'other'];
export const CATEGORY_LABEL = { founder: 'Founder', co_founder: 'Co-founder', executive: 'Executive', director: 'Director', hr: 'HR', recruiter: 'Recruiter', employee: 'Employee', other: 'Other' };
export function classify(title) {
  const t = String(title || '').trim();
  if (!t) return 'other';
  if (RE.founders.test(t)) return /co-?\s?founder/i.test(t) ? 'co_founder' : 'founder';
  if (RE.ceo_cto.test(t) || EXEC_RE.test(t)) return 'executive';
  if (RE.recruiters.test(t)) return 'recruiter';
  if (RE.hr.test(t)) return 'hr';
  if (LEAD_RE.test(t)) return 'director';
  return 'employee';
}

const DEFAULT_ROLES = [
  ['Founder', 'founder', 'founder'], ['Co-founder', 'founder', 'co-founder,cofounder,co founder'],
  ['CEO', 'exec', 'ceo,chief executive'], ['CTO', 'exec', 'cto,chief technology officer,chief technical officer'],
  ['COO', 'exec', 'coo,chief operating officer'], ['CFO', 'exec', 'cfo,chief financial officer'],
  ['CIO', 'exec', 'cio,chief information officer'], ['CPO', 'exec', 'cpo,chief product officer'],
  ['Managing Director', 'exec', 'managing director'], ['President', 'exec', 'president'],
  ['VP Engineering', 'exec', 'vp engineering,vp of engineering,vice president engineering,vice president of engineering'],
  ['Head of Engineering', 'exec', 'head of engineering'], ['Head of Product', 'exec', 'head of product'],
  ['Technical Director', 'exec', 'technical director'],
  ['CHRO', 'hr', 'chro,chief human resources officer,chief people officer'], ['HR Head', 'hr', 'hr head'],
  ['Head of HR', 'hr', 'head of hr,head of human resources'], ['HR Manager', 'hr', 'hr manager'],
  ['HR Executive', 'hr', 'hr executive'], ['HR Business Partner', 'hr', 'hr business partner,hrbp'],
  ['Human Resources Manager', 'hr', 'human resources manager,human resource manager'],
  ['Head of People', 'hr', 'head of people'], ['People Operations Manager', 'hr', 'people operations,people ops'],
  ['Talent Acquisition Head', 'recruit', 'talent acquisition head,head of talent acquisition,head of talent'],
  ['Talent Acquisition Manager', 'recruit', 'talent acquisition'], ['Recruitment Head', 'recruit', 'recruitment head,head of recruitment'],
  ['Recruiter', 'recruit', 'recruiter,recruitment'], ['Technical Recruiter', 'recruit', 'technical recruiter,tech recruiter'],
  ['Hiring Manager', 'recruit', 'hiring manager'],
  ['Talent Acquisition Specialist', 'recruit', 'talent acquisition specialist,talent acquisition partner,talent acquisition lead'], ['Talent Partner', 'recruit', 'talent partner,head of talent,talent lead'],
  ['Recruiting Manager', 'recruit', 'recruiting manager,senior recruiter,lead recruiter,recruiting lead,head of recruiting,sourcer'],
  ['HR Director', 'hr', 'hr director,director of hr,director of human resources,vp hr,vp of hr,vp people,vice president people,vice president of people,vice president hr'],
  ['HR Generalist', 'hr', 'hr generalist,hr specialist,hr partner,people partner,people operations,people and culture,people & culture'],
  ['Chief Human Resources Officer', 'hr', 'chief human resources officer,chief people officer,chief talent officer,chief of people'],
  ['HR Lead', 'hr', 'hr lead,hr team lead,human resources lead,human resources director,human resources business partner,hr operations,people team,people lead,people manager,head of employee experience,head of culture'],
  ['Talent Manager', 'recruit', 'talent manager,talent acquisition director,director of talent,director of recruiting,director of recruitment,recruitment manager,recruitment lead,recruitment consultant,talent scout,campus recruiter,university recruiter,executive recruiter,it recruiter,staffing manager,hiring lead'],
  ['Chief Technology Officer', 'exec', 'chief technology officer,chief technical officer,vp technology,vp of technology,head of technology,head of tech'],
  ['Chief Executive', 'exec', 'chief executive officer,executive director,managing partner,owner,general manager'],
  ['Chief Operating Officer', 'exec', 'chief operating officer,chief of staff,chief revenue officer,cro,chief marketing officer,cmo,chief business officer,chief strategy officer'],
  ['Engineering Leadership', 'exec', 'director of engineering,vp of product,head of data,head of ai,head of infrastructure,head of platform,principal engineer,distinguished engineer'],
  ['Software Engineer', 'employee', 'engineer,developer,programmer,software,devops,sre,architect'], ['Designer', 'employee', 'designer,design lead,ux,ui'], ['Manager', 'employee', 'manager,team lead,lead,analyst,scientist,specialist,consultant,associate,coordinator,executive,sales,marketing,operations,support,intern'],
  ['Director', 'other', 'director'], ['Vice President', 'other', 'vice president,vp'],
  ['Department Head', 'other', 'department head,head of'], ['Engineering Manager', 'other', 'engineering manager'],
  ['AI Lead', 'other', 'ai lead,head of ai'], ['ML Lead', 'other', 'ml lead,machine learning lead,head of ml'],
  ['Technical Lead', 'other', 'technical lead,tech lead'],
];

export async function seedRoles() {
  // adds any built-in designation that is missing (existing choices and custom roles are untouched)
  for (const [label, grp, kw] of DEFAULT_ROLES) {
    await query('INSERT INTO roles(label,grp,keywords,builtin) VALUES($1,$2,$3,true) ON CONFLICT DO NOTHING', [label, grp, kw]);
  }
}

export async function loadRoles() {
  return query('SELECT * FROM roles ORDER BY id');
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function buildMatcher(roles) {
  const kws = [];
  for (const r of roles.filter((x) => x.enabled)) {
    for (const k of new Set([r.label, ...String(r.keywords).split(',')])) {
      const kw = k.trim().toLowerCase();
      if (kw) kws.push({ kw, role: r });
    }
  }
  kws.sort((a, b) => b.kw.length - a.kw.length);
  const compiled = kws.map((x) => ({ re: new RegExp('(^|[^a-z0-9])' + esc(x.kw) + '([^a-z0-9]|$)', 'i'), role: x.role }));
  return (title) => {
    const t = String(title || '');
    for (const c of compiled) if (c.re.test(t)) return c.role;
    return null;
  };
}
