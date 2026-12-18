import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search, Download, Send, Trash2, ListChecks, ExternalLink, X, Users as UsersIcon, SlidersHorizontal, ShieldQuestion, Globe } from 'lucide-react';
import { api, qs } from '../api.js';
import { Linkedin, Chip, Confirm, Drawer, Empty, PageHead, Pager, STATUS_LABEL, SkeletonRows, Spinner, StatusChip, fmtDate, num, useDebounced, usePoll, useToast } from '../ui.jsx';

const VIEWS = [['', 'Current'], ['founders', 'Founders'], ['hr', 'HR'], ['recruiters', 'Recruiters'], ['unsent', 'Unsent'], ['former', 'Former (history)']];
const CATS = [['founder', 'Founder'], ['co_founder', 'Co-founder'], ['executive', 'Executive'], ['director', 'Director'], ['employee', 'Employee'], ['hr', 'HR'], ['recruiter', 'Recruiter'], ['other', 'Other']];
const CAT_LABEL = Object.fromEntries(CATS);
const EMP_LABEL = { current: 'Current', former: 'Former', uncertain: 'Uncertain' };
const EMP_TONE = { current: 'ok', former: '', uncertain: 'warn' };
const EMPTY_FILTERS = { designation: '', industry: '', location: '', has_linkedin: '', status: '', category: '', employment: '', match: '', company_id: '' };

function PersonDrawer({ id, onClose, onChanged }) {
  const [d, setD] = useState(null);
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const load = useCallback(async () => { const r = await api.get(`/people/${id}`); setD(r); setForm({ notes: r.person.notes || '', linkedin_url: r.person.linkedin_url || '', outreach_status: r.person.outreach_status, designation: r.person.designation || '', location: r.person.location || '' }); }, [id]);
  useEffect(() => { load(); }, [load]);
  if (!d) return <Drawer title="Loading…" onClose={onClose}><Spinner size={22} /></Drawer>;
  const p = d.person;
  const save = async () => {
    setBusy(true);
    try {
      const patch = {};
      for (const k of ['notes', 'designation', 'location', 'outreach_status']) if (form[k] !== (p[k] || '') && !(k === 'outreach_status' && form[k] === p[k])) patch[k] = form[k];
      if (form.linkedin_url !== (p.linkedin_url || '')) patch.linkedin_url = form.linkedin_url;
      if (!Object.keys(patch).length) { toast('Nothing to save'); return; }
      await api.patch(`/people/${id}`, patch);
      toast('Saved'); await load(); onChanged();
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Drawer title={p.full_name} subtitle={`${p.designation || '—'} · ${p.company_name}`} onClose={onClose}
      actions={p.linkedin_url && <a className="btn sm" href={p.linkedin_url} target="_blank" rel="noreferrer"><Linkedin size={14} />Open</a>}>
      {(p.match_status === 'uncertain' || p.employment === 'uncertain') && (
        <div className="notice warn"><ShieldQuestion size={17} /><span><b>Uncertain match.</b> The evidence that {p.full_name.split(' ')[0]} currently works at {p.company_name} is weak (confidence {p.confidence}%). Check the sources below before reaching out.</span></div>
      )}
      <dl className="kv">
        <dt>Company</dt><dd>{p.company_name} · <a href={p.company_website} target="_blank" rel="noreferrer">{p.company_domain}</a></dd>
        <dt>Industry</dt><dd>{p.company_industry || <span className="muted">Unknown</span>}</dd>
        <dt>Company followers</dt><dd>{p.company_followers != null ? num(p.company_followers) : <span className="muted">Not Available</span>}</dd>
        <dt>Confidence</dt><dd><Chip tone={p.confidence >= 70 ? 'ok' : 'warn'}>{p.confidence}% · {p.match_status}</Chip></dd>
        <dt>Category</dt><dd>{CAT_LABEL[p.category] || p.category}</dd>
        <dt>Employment</dt><dd><Chip tone={EMP_TONE[p.employment]}>{EMP_LABEL[p.employment] || p.employment}</Chip>{p.employment === 'former' && <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>Kept as history. Not queued for outreach by default.</div>}</dd>
        <dt>Last researched</dt><dd>{p.last_researched_at ? fmtDate(p.last_researched_at, true) : <span className="muted">—</span>}</dd>
        {p.source_url && (<><dt>Main source</dt><dd><a href={p.source_url} target="_blank" rel="noreferrer" style={{ wordBreak: 'break-all' }}>{p.source_url}</a></dd></>)}
        <dt>Discovered</dt><dd>{fmtDate(p.created_at, true)}</dd>
        {p.sent_at && (<><dt>Request sent</dt><dd>{fmtDate(p.sent_at, true)}</dd></>)}
        {p.previous_experience && (<><dt>Previous experience</dt><dd>{p.previous_experience}</dd></>)}
        {p.evidence && (<><dt>Evidence</dt><dd className="mono" style={{ fontSize: 12 }}>{p.evidence}</dd></>)}
      </dl>
      <div className="form-grid">
        <label className="field">Designation<input type="text" value={form.designation} onChange={set('designation')} /></label>
        <label className="field">Location<input type="text" value={form.location} onChange={set('location')} /></label>
        <label className="field">LinkedIn URL<input type="url" placeholder="https://www.linkedin.com/in/…" value={form.linkedin_url} onChange={set('linkedin_url')} /></label>
        <label className="field">Outreach status
          <select value={form.outreach_status} onChange={set('outreach_status')} style={{ width: '100%' }}>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
      </div>
      <label className="field">Notes<textarea value={form.notes} onChange={set('notes')} placeholder="Private notes — synced to the Notes column in Google Sheets" /></label>
      <button className="btn primary" onClick={save} disabled={busy}>{busy && <Spinner />}Save changes</button>
      {(p.also_at?.length > 0 || p.similar_names?.length > 0) && (
        <div>
          <h3 style={{ marginBottom: 10 }}>Other affiliations</h3>
          <div className="stack">
            {(p.also_at || []).map((a) => (
              <div key={a.person_id} className="src"><div className="t">{a.company_name || a.company_domain} · {a.designation || '—'}</div>
                <p>Same LinkedIn profile · {EMP_LABEL[a.employment] || a.employment}</p></div>
            ))}
            {(p.similar_names || []).map((a) => (
              <div key={a.person_id} className="src"><div className="t">{a.company_name || a.company_domain} · {a.designation || '—'}</div>
                <p>Same name, different or unknown profile — <b>not merged</b>; check before treating as one person.</p></div>
            ))}
          </div>
        </div>
      )}
      <div>
        <h3 style={{ marginBottom: 10 }}>Outreach history</h3>
        <div className="src"><p>Status: <b>{STATUS_LABEL[p.outreach_status] || p.outreach_status}</b>{p.sent_at ? ` · request sent ${fmtDate(p.sent_at, true)}` : ''}{d.queue ? ` · in the outreach queue (${d.queue.state})` : ''}</p>
          {!p.sent_at && !d.queue && p.outreach_status === 'not_contacted' && <p>Not contacted yet.</p>}</div>
      </div>
      <div>
        <h3 style={{ marginBottom: 10 }}>Research sources ({d.sources.length})</h3>
        <div className="stack">
          {d.sources.map((s) => (
            <div key={s.id} className="src">
              <div className="t"><Globe size={12} /> <a href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a></div>
              <div className="mono muted" style={{ wordBreak: 'break-all' }}>{s.url}</div>
              {s.snippet && <p>{s.snippet}</p>}
              <p>{s.kind?.replace('_', ' ')}{s.query ? ` · query: ${s.query}` : ''} · {fmtDate(s.found_at)}</p>
            </div>
          ))}
        </div>
      </div>
    </Drawer>
  );
}

export default function People() {
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const [view, setView] = useState(sp.get('group') || '');
  const [q, setQ] = useState('');
  const [f, setF] = useState({ ...EMPTY_FILTERS, company_id: sp.get('company_id') || '' });
  const [showF, setShowF] = useState(!!sp.get('company_id'));
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(1000);
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [open, setOpen] = useState(null);
  const [facets, setFacets] = useState({ industries: [], companies: [] });
  const [confirm, setConfirm] = useState(false);
  const dq = useDebounced(q);
  const dloc = useDebounced(f.location);
  const ddes = useDebounced(f.designation);

  const filter = { q: dq, group: ['unsent', 'former'].includes(view) ? '' : view, unsent: view === 'unsent', ...f, employment: view === 'former' ? 'former' : f.employment, location: dloc, designation: ddes };
  const key = JSON.stringify(filter);
  const load = useCallback(async () => {
    try { setData(await api.get(`/people?${qs({ ...filter, page, pageSize: size, sort: sort.key, dir: sort.dir })}`)); } catch (e) { toast(e.message, 'err'); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, page, size, sort]);
  usePoll(load, 5000, [load]);
  useEffect(() => { api.get('/people/facets').then(setFacets).catch(() => {}); }, []);
  useEffect(() => { setSel(new Set()); setAllMatching(false); }, [key]);

  const nFilters = Object.values(f).filter(Boolean).length;
  const setFilter = (k) => (e) => { setF((x) => ({ ...x, [k]: e.target.value })); setPage(1); };
  const th = (k, label) => <th className="sortable" onClick={() => setSort((s) => ({ key: k, dir: s.key === k && s.dir === 'asc' ? 'desc' : 'asc' }))}>{label}{sort.key === k ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</th>;
  const allOnPage = data.rows.length > 0 && data.rows.every((r) => sel.has(r.id));
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const count = allMatching ? data.total : sel.size;
  const target = () => (allMatching ? { filter } : { ids: [...sel] });

  const bulk = async (action, value) => {
    try {
      const r = await api.post('/people/bulk', { ...target(), action, value });
      if (action === 'queue') {
        toast(`${r.added} added to outreach queue${r.no_linkedin ? ` · ${r.no_linkedin} skipped (no LinkedIn URL)` : ''}${r.already_contacted ? ` · ${r.already_contacted} already contacted` : ''}`);
      } else toast(`${r.affected} updated`);
      setSel(new Set()); setAllMatching(false); load();
    } catch (e) { toast(e.message, 'err'); }
  };
  const exportUrl = `/api/people/export?${qs({ ...filter, ids: allMatching ? '' : [...sel].join(','), sort: sort.key, dir: sort.dir })}`;

  return (
    <>
      <PageHead title="People" actions={<a className="btn" href={exportUrl}><Download size={15} />Export {sel.size && !allMatching ? `${sel.size} selected` : 'CSV'}</a>}>
        Everyone discovered across all companies, each with the evidence behind it. A person at two companies appears once per company. Missing LinkedIn URLs stay empty — they are never guessed.
      </PageHead>

      <section className="card">
        <div className="row wrap" style={{ padding: 14, borderBottom: '1px solid var(--line)' }}>
          <div className="search grow" style={{ maxWidth: 320 }}><Search size={15} /><input type="search" placeholder="Search name or company" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
          <div className="seg">{VIEWS.map(([v, l]) => <button key={v} className={view === v ? 'on' : ''} onClick={() => { setView(v); setPage(1); }}>{l}</button>)}</div>
          <button className={`btn ${nFilters ? 'primary' : ''}`} onClick={() => setShowF((s) => !s)}><SlidersHorizontal size={15} />Filters{nFilters ? ` · ${nFilters}` : ''}</button>
        </div>
        {showF && (
          <div className="form-grid" style={{ padding: 14, borderBottom: '1px solid var(--line)', background: 'var(--surface-2)', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
            <label className="field">Designation<input type="text" placeholder="e.g. Head of" value={f.designation} onChange={setFilter('designation')} /></label>
            <label className="field">Industry<select value={f.industry} onChange={setFilter('industry')} style={{ width: '100%' }}><option value="">Any</option>{facets.industries.map((i) => <option key={i}>{i}</option>)}</select></label>
            <label className="field">Location<input type="text" placeholder="City or country" value={f.location} onChange={setFilter('location')} /></label>
            <label className="field">Company<select value={f.company_id} onChange={setFilter('company_id')} style={{ width: '100%' }}><option value="">Any</option>{facets.companies.map((c) => <option key={c.id} value={c.id}>{c.name || c.domain}</option>)}</select></label>
            <label className="field">Category<select value={f.category} onChange={setFilter('category')} style={{ width: '100%' }}><option value="">Any</option>{CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="field">Employment<select value={f.employment} onChange={setFilter('employment')} style={{ width: '100%' }}><option value="">Current + uncertain</option><option value="current">Current</option><option value="uncertain">Uncertain</option><option value="former">Former</option><option value="any">All (incl. former)</option></select></label>
            <label className="field">LinkedIn<select value={f.has_linkedin} onChange={setFilter('has_linkedin')} style={{ width: '100%' }}><option value="">Any</option><option value="yes">Has profile URL</option><option value="no">No profile URL</option></select></label>
            <label className="field">Outreach<select value={f.status} onChange={setFilter('status')} style={{ width: '100%' }}><option value="">Any</option>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="field">Verification<select value={f.match} onChange={setFilter('match')} style={{ width: '100%' }}><option value="">Any</option><option value="confirmed">Confirmed</option><option value="uncertain">Uncertain</option></select></label>
            <div style={{ alignSelf: 'end' }}><button className="btn" onClick={() => { setF(EMPTY_FILTERS); setSp({}); }}><X size={14} />Clear filters</button></div>
          </div>
        )}
        {count > 0 && (
          <div className="bulkbar" style={{ margin: 12 }}>
            <b>{count.toLocaleString()} selected</b>
            {!allMatching && allOnPage && data.total > data.rows.length && <a onClick={() => setAllMatching(true)}>Select all {data.total.toLocaleString()} matching</a>}
            {allMatching && <a onClick={() => { setAllMatching(false); setSel(new Set()); }}>Clear</a>}
            <span className="grow" />
            <button className="btn sm" onClick={() => bulk('queue')}><Send size={14} />Add to outreach queue</button>
            <select aria-label="Set status" value="" onChange={(e) => e.target.value && bulk('set_status', e.target.value)} style={{ background: 'rgba(255,255,255,.1)', color: 'inherit', border: 0 }}>
              <option value="">Set status…</option>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v} style={{ color: '#000' }}>{l}</option>)}
            </select>
            <button className="btn sm" onClick={() => setConfirm(true)}><Trash2 size={14} />Delete</button>
          </div>
        )}
        {!loading && data.total === 0 ? (
          <Empty icon={UsersIcon} title={nFilters || q || view ? 'No one matches these filters' : 'No people discovered yet'} action={!(nFilters || q || view) && <button className="btn primary" onClick={() => nav('/companies')}>Add companies</button>}>
            {nFilters || q || view ? 'Loosen the filters or clear the search.' : 'People appear here as soon as the research for each company finds them. Make sure SERPER_API_KEY is set on the server (see Settings → Serper search).'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr>
                <th style={{ width: 36 }}><input type="checkbox" checked={allOnPage} onChange={() => setSel(allOnPage ? new Set() : new Set(data.rows.map((r) => r.id)))} aria-label="Select page" /></th>
                {th('name', 'Person')}{th('company', 'Company')}{th('designation', 'Designation')}<th>Category</th>{th('industry', 'Industry')}{th('location', 'Location')}<th>LinkedIn</th><th>Employment</th><th>Confidence</th><th>Verification</th>{th('status', 'Outreach')}{th('date', 'Added')}<th>Researched</th>
              </tr></thead>
              <tbody>
                {loading ? <SkeletonRows rows={8} cols={14} /> : data.rows.map((p) => (
                  <tr key={p.id} className={`clickable ${sel.has(p.id) || allMatching ? 'sel' : ''}`} onClick={() => setOpen(p.id)}>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(p.id) || allMatching} disabled={allMatching} onChange={() => toggle(p.id)} aria-label={`Select ${p.full_name}`} /></td>
                    <td><div className="name">{p.full_name}</div>{p.also_at?.length > 0 && <div className="sub" title="Same LinkedIn profile is linked to other companies">+{p.also_at.length} other {p.also_at.length === 1 ? 'company' : 'companies'}</div>}</td>
                    <td>{p.company_name || p.company_domain}</td>
                    <td style={{ maxWidth: 220 }}>{p.designation || <span className="muted">—</span>}</td>
                    <td>{CAT_LABEL[p.category] || '—'}</td>
                    <td>{p.company_industry || <span className="muted">—</span>}</td>
                    <td>{p.location || <span className="muted">—</span>}</td>
                    <td onClick={(e) => e.stopPropagation()}>{p.linkedin_url ? <a className="ext" href={p.linkedin_url} target="_blank" rel="noreferrer"><Linkedin size={14} />Profile</a> : <span className="muted">—</span>}</td>
                    <td><Chip tone={EMP_TONE[p.employment]}>{EMP_LABEL[p.employment] || p.employment}</Chip></td>
                    <td>{p.confidence != null ? p.confidence + '%' : '—'}</td>
                    <td><Chip tone={p.match_status === 'confirmed' ? 'ok' : 'warn'}>{p.match_status === 'confirmed' ? 'Confirmed' : 'Uncertain'}</Chip></td>
                    <td><StatusChip status={p.outreach_status} /></td>
                    <td className="nowrap muted">{fmtDate(p.created_at)}</td>
                    <td className="nowrap muted">{p.last_researched_at ? fmtDate(p.last_researched_at) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager page={page} pageSize={size} total={data.total} onPage={setPage} onSize={(n) => { setSize(n); setPage(1); }} />
      </section>
      {open && <PersonDrawer id={open} onClose={() => setOpen(null)} onChanged={load} />}
      {confirm && (
        <Confirm danger title={`Delete ${count.toLocaleString()} ${count === 1 ? 'person' : 'people'}?`} confirmLabel="Delete" onCancel={() => setConfirm(false)}
          onConfirm={async () => { await bulk('delete'); setConfirm(false); }}>
          They are removed from the database. They will not be removed from Google Sheets automatically. If you re-research the company they may be discovered again.
        </Confirm>
      )}
    </>
  );
}
