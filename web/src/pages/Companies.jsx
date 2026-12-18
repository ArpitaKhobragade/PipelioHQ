import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Upload, RotateCw, Trash2, Search, Globe, ExternalLink, FileSpreadsheet, Building2, ListPlus, AlertTriangle, CheckCircle2, Link2 } from 'lucide-react';
import { api, qs } from '../api.js';
import { Chip, Confirm, Drawer, Empty, PageHead, Pager, SkeletonRows, Spinner, fmtDate, num, useDebounced, usePoll, useToast, ago } from '../ui.jsx';

const STATUS = {
  queued: ['Queued', ''], processing: ['Researching', 'info'], completed: ['Completed', 'ok'], partial: ['Partial', 'warn'], failed: ['Failed', 'bad'],
};
const STAGE = { starting: 'Starting', crawling: 'Reading website', searching_people: 'Google search (1 request)', extracting: 'Extracting people', done: 'Done' };

function AddPanel({ onAdded }) {
  const [mode, setMode] = useState('paste');
  const [listUrl, setListUrl] = useState('');
  const [preview, setPreview] = useState(null);
  const [pick, setPick] = useState(new Set());
  const [limit, setLimit] = useState('all');
  const [note, setNote] = useState(null);
  const [auto, setAuto] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [result, setResult] = useState(null);
  const file = useRef();
  const toast = useToast();
  const report = (r) => {
    setResult(r);
    setNote(r.listings?.length ? r.listings : null);
    toast(`${r.added} added${r.duplicates ? `, ${r.duplicates} duplicate${r.duplicates > 1 ? 's' : ''} skipped` : ''}${r.invalid ? `, ${r.invalid} invalid` : ''}`, r.added ? 'ok' : 'err');
    if (r.added) onAdded();
  };
  const submitText = async () => {
    setBusy(true);
    try { report(await api.post('/companies/import', { text })); setText(''); } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const readListing = async () => {
    setBusy(true); setPreview(null);
    try { const p = await api.post('/companies/listing/preview', { url: listUrl }); setPreview(p); setPick(new Set(p.companies.map((_, i) => i))); } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const runAll = async () => {
    setBusy(true); setPreview(null); setAuto(null);
    try {
      const r = await api.post('/companies/listing/research', { url: listUrl, limit: limit === 'all' ? 1000 : Number(limit) || 1000 });
      setAuto(r); setResult(r);
      toast(`${r.added} compan${r.added === 1 ? 'y' : 'ies'} queued for research${r.duplicates ? `, ${r.duplicates} already existed` : ''}`, r.added ? 'ok' : 'err');
      if (r.added) onAdded();
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const importListing = async () => {
    setBusy(true);
    try {
      const chosen = preview.companies.filter((_, i) => pick.has(i));
      const r = await api.post('/companies/listing/import', { url: preview.page_url, companies: chosen });
      setResult(r); toast(`${r.added} added (${r.with_website} with website, ${r.name_only} name only)${r.duplicates ? `, ${r.duplicates} already existed` : ''}`, r.added ? 'ok' : 'err');
      if (r.added) { onAdded(); setPreview(null); setListUrl(''); }
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const upload = async (f) => {
    if (!f) return;
    setBusy(true);
    try { const fd = new FormData(); fd.append('file', f); report(await api.upload('/companies/import', fd)); } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); if (file.current) file.current.value = ''; }
  };
  return (
    <section className="card card-pad" style={{ marginBottom: 16 }}>
      <div className="section-title">
        <div><h3>Add companies</h3><div className="sub">Duplicates (same domain or same name) are detected and skipped automatically. A company name without a website is researched from the search alone.</div></div>
        <div className="seg">
          <button className={mode === 'paste' ? 'on' : ''} onClick={() => setMode('paste')}><ListPlus size={14} />Paste URLs</button>
          <button className={mode === 'file' ? 'on' : ''} onClick={() => setMode('file')}><FileSpreadsheet size={14} />Upload CSV / Excel</button>
          <button className={mode === 'listing' ? 'on' : ''} onClick={() => setMode('listing')}><Link2 size={14} />From a listing page</button>
        </div>
      </div>
      {mode === 'listing' ? (
        <div className="stack" style={{ gap: 12 }}>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="field" style={{ flex: 1 }}>Page that lists companies<input type="url" value={listUrl} onChange={(e) => setListUrl(e.target.value)} placeholder="https://example.com/our-portfolio" onKeyDown={(e) => e.key === 'Enter' && listUrl.trim() && !busy && runAll()} /></label>
            <label className="field" style={{ width: 150 }}>Companies to research<select value={limit} onChange={(e) => setLimit(e.target.value)}>{['all', '10', '25', '50', '100', '250'].map((v) => <option key={v} value={v}>{v === 'all' ? 'All companies' : `First ${v}`}</option>)}</select></label>
            <button className="btn primary" disabled={busy || !listUrl.trim()} onClick={runAll} style={{ height: 40 }}>{busy && !preview ? <Spinner /> : <Search size={16} />}Find founders & LinkedIn</button>
            <button className="btn" disabled={busy || !listUrl.trim()} onClick={readListing} style={{ height: 40 }}>Preview list first</button>
          </div>
          <div className="sub">Paste a page that lists many companies — no individual websites needed. Every company found gets <b>one Serper request</b> to find its founders, co-founders and LinkedIn profiles, so the number you choose above is the number of credits used. Prefer to check the list first? Use “Preview list first”.</div>
          {auto && <div className="notice"><CheckCircle2 size={16} /><span>Read <b>{auto.found}</b> compan{auto.found === 1 ? 'y' : 'ies'} on “{auto.title || 'the page'}” and queued <b>{auto.added}</b> for research{auto.not_imported_over_limit ? ` (${auto.not_imported_over_limit} more not imported — raise the limit to include them)` : ''}. They are researched in the background (about one per few seconds); watch the progress below, then open <Link to="/people?group=founders"><b>People → Founders</b></Link> for names and LinkedIn URLs.</span></div>}
          {preview && (
            <div className="stack" style={{ gap: 10 }}>
              <div className="notice"><CheckCircle2 size={16} /><span>Found <b>{preview.companies.length}</b> compan{preview.companies.length === 1 ? 'y' : 'ies'} on “{preview.title || preview.page_url}” ({preview.method || 'no clear list'}); {preview.with_website} link to a website. Untick anything that is not a company.</span></div>
              {preview.notes.map((n, i) => <div key={i} className="notice warn"><AlertTriangle size={16} /><span>{n}</span></div>)}
              {preview.companies.length > 0 && (
                <>
                  <div className="table-wrap" style={{ maxHeight: 280, overflow: 'auto' }}><table className="table"><thead><tr>
                    <th style={{ width: 36 }}><input type="checkbox" aria-label="Select all" checked={pick.size === preview.companies.length} onChange={(e) => setPick(e.target.checked ? new Set(preview.companies.map((_, i) => i)) : new Set())} /></th><th>Company</th><th>Website found on the page</th></tr></thead>
                    <tbody>{preview.companies.map((c, i) => (
                      <tr key={i}><td><input type="checkbox" checked={pick.has(i)} aria-label={`Select ${c.name}`} onChange={() => setPick((s) => { const n = new Set(s); n.has(i) ? n.delete(i) : n.add(i); return n; })} /></td>
                        <td>{c.name}</td><td>{c.website ? <a href={c.website} target="_blank" rel="noreferrer">{c.website.replace(/^https?:\/\//, '')}</a> : <span className="muted">— name only</span>}</td></tr>))}</tbody></table></div>
                  <div className="row"><button className="btn primary" disabled={busy || !pick.size} onClick={importListing}>{busy ? <Spinner /> : <Plus size={16} />}Research {pick.size} compan{pick.size === 1 ? 'y' : 'ies'}</button><span className="sub">{pick.size} Serper request{pick.size === 1 ? '' : 's'} (fewer if results are already saved)</span></div>
                </>
              )}
            </div>
          )}
        </div>
      ) : mode === 'paste' ? (
        <div className="row" style={{ alignItems: 'stretch' }}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={'One per line: a company website, a company NAME, or the address of a page that lists many companies (detected automatically)\nacme.com\nGlobex Labs\nhttps://seedcamp.com/our-companies/'} style={{ minHeight: 92 }} aria-label="Company websites" />
          <button className="btn primary" disabled={busy || !text.trim()} onClick={submitText} style={{ alignSelf: 'flex-end', height: 40 }}>{busy ? <Spinner /> : <Plus size={16} />}Research</button>
        </div>
      ) : (
        <div className={`drop ${over ? 'over' : ''}`} onClick={() => file.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files[0]); }}>
          {busy ? <Spinner size={22} /> : <Upload size={22} />}
          <div style={{ marginTop: 8, fontWeight: 600 }}>Drop a .csv or .xlsx file here, or click to browse</div>
          <div style={{ fontSize: 12.5, marginTop: 4 }}>Uses the column headed “website” or “url”, or the column that contains URLs. Thousands of rows are fine.</div>
          <input ref={file} type="file" hidden accept=".csv,.tsv,.txt,.xlsx" onChange={(e) => upload(e.target.files[0])} />
        </div>
      )}
      {note && note.map((l) => (
        <div key={l.url} className="notice" style={{ marginTop: 12 }}><CheckCircle2 size={16} /><span><b>{l.title || l.url}</b> is a page that lists <b>{l.found}</b> companies, not a single company. The companies on it are being researched (not the site itself): <b>{l.added}</b> queued{l.duplicates ? `, ${l.duplicates} already existed` : ''}{l.not_imported_over_limit ? `; ${l.not_imported_over_limit} more were not imported — use “From a listing page” to choose how many` : ''}. Founders and LinkedIn URLs appear under <Link to="/people?group=founders"><b>People → Founders</b></Link>.</span></div>
      ))}
      {result && (result.invalid > 0) && <div className="notice warn" style={{ marginTop: 12 }}><AlertTriangle size={16} /><span>Skipped {result.invalid} invalid entr{result.invalid > 1 ? 'ies' : 'y'}: {result.invalid_examples.slice(0, 5).join(', ')}{result.invalid > 5 ? '…' : ''}</span></div>}
    </section>
  );
}

function Detail({ id, onClose, onChanged }) {
  const [d, setD] = useState(null);
  const toast = useToast();
  usePoll(async () => setD(await api.get(`/companies/${id}`)), 4000, [id]);
  if (!d) return <Drawer title="Loading…" onClose={onClose}><Spinner size={22} /></Drawer>;
  const c = d.company;
  const errs = Object.entries(c.stage_errors || {});
  const busy = c.status === 'processing' || c.status === 'queued';
  const fresh = async () => { try { await api.post(`/companies/${c.id}/research`, { fresh: true }); toast('Fresh search queued — this uses one more Serper request'); onChanged(); } catch (e) { toast(e.message, 'err'); } };
  const rp = d.report || {};
  return (
    <Drawer title={c.name || c.domain} subtitle={c.website ? <a href={c.website} target="_blank" rel="noreferrer">{c.domain} <ExternalLink size={12} /></a> : <span className="muted">No website known (name only)</span>} onClose={onClose}
      actions={<><button className="btn sm" disabled={busy} title="Re-run using the saved Google result — no new Serper request" onClick={async () => { await api.post('/companies/retry', { ids: [c.id] }); toast('Queued — reuses the saved search'); onChanged(); }}><RotateCw size={14} />Re-process</button>
        <button className="btn sm" disabled={busy} title="Deliberately repeat the Google search (counted as an extra request)" onClick={fresh}><Search size={14} />Run fresh search</button></>}>
      {errs.length > 0 && <div className="notice warn"><AlertTriangle size={16} /><div>{errs.map(([k, v]) => <div key={k}><b>{k}:</b> {String(v)}</div>)}</div></div>}
      <dl className="kv">
        <dt>Status</dt><dd><Chip tone={STATUS[c.status]?.[1]}>{STATUS[c.status]?.[0]}</Chip> {c.status === 'processing' && <span className="muted">{STAGE[c.stage]}</span>}</dd>
        <dt>Description</dt><dd>{c.description || <span className="muted">Not found on website</span>}</dd>
        <dt>Industry</dt><dd>{c.industry ? <>{c.industry} <span className="muted">({c.industry_source})</span></> : <span className="muted">Unknown</span>}</dd>
        <dt>Location</dt><dd>{c.location || <span className="muted">Unknown</span>}</dd>
        <dt>Size</dt><dd>{c.size ? `${c.size} employees` : <span className="muted">Unknown</span>}</dd>
        <dt>Founded</dt><dd>{c.founded_year || <span className="muted">Unknown</span>}</dd>
        <dt>Phone</dt><dd>{c.phone || <span className="muted">Not found</span>}</dd>
        <dt>Company LinkedIn</dt><dd>{c.linkedin_url ? <a href={c.linkedin_url} target="_blank" rel="noreferrer">{c.linkedin_url.replace('https://www.', '')}</a> : <span className="muted">Not found</span>}</dd>
        <dt>LinkedIn followers</dt>
        <dd>{c.linkedin_followers != null ? <><b>{num(c.linkedin_followers)}</b><div className="muted" style={{ fontSize: 12 }}>Source: {c.linkedin_followers_source} · {fmtDate(c.linkedin_followers_at)}</div></> : <span className="muted">Not Available</span>}</dd>
        {c.linkedin_description && (<><dt>LinkedIn about</dt><dd>{c.linkedin_description}</dd></>)}
        <dt>Pages read</dt><dd>{(c.pages || []).map((p) => <div key={p.url} className="mono"><a href={p.url} target="_blank" rel="noreferrer">{new URL(p.url).pathname || '/'}</a> <span className="muted">· {p.kind}</span></div>)}</dd>
      </dl>
      <div style={{ marginBottom: 18 }}>
        <h3 style={{ marginBottom: 8 }}>Research report</h3>
        <div className="stat-row" style={{ marginBottom: 8 }}>
          <div className="stat"><b>{rp.founders ?? 0}</b><span>founders found</span></div>
          <div className="stat"><b>{rp.members ?? 0}</b><span>members found</span></div>
          <div className="stat"><b>{rp.linkedin ?? 0}</b><span>LinkedIn profiles</span></div>
          <div className="stat"><b>{rp.needs_verification ?? 0}</b><span>need verification</span></div>
          <div className="stat"><b>{rp.current ?? 0} / {rp.former ?? 0}</b><span>current / former</span></div>
        </div>
        <dl className="kv">
          <dt>Company name searched</dt><dd><b>{c.searched_name || <span className="muted">Not searched yet</span>}</b> <span className="muted">{c.name_source ? `(${{ jsonld: "read from the website's structured data", "og:site_name": "read from the website's site name", title: "read from the page title", "og:title": "read from the page title", copyright: "read from the copyright line", logo: "read from the logo", heading: "read from the main heading", domain: "guessed from the web address — the site did not state its name", listing: "from the listing page" }[c.name_source] || c.name_source})` : ""}</span></dd>
          <dt>Serper requests</dt><dd><b>{c.searches_used ?? 0}</b> <span className="muted">(actual HTTP requests for this company; cached re-runs add none)</span></dd>
          <dt>Search response</dt><dd>{{ ok: 'Fresh response from Serper', cached: 'Reused the saved response (no request)', failed: 'Failed — see the error above', not_configured: 'Serper is not configured' }[c.search_status] || <span className="muted">Not run yet</span>}{c.search_results != null && c.search_status && c.search_status !== 'failed' ? <span className="muted"> · {c.search_results} results</span> : null}</dd>
          <dt>Website pages crawled</dt><dd>{(c.pages || []).length}</dd>
          <dt>Last researched</dt><dd>{c.last_researched_at ? fmtDate(c.last_researched_at, true) : <span className="muted">Never</span>}</dd>
          <dt>Research status</dt><dd>{STATUS[c.status]?.[0]} <span className="muted">· only what was found in the sources above; this is not a complete census of the company.</span></dd>
          {c.search_query && (<><dt>Query used</dt><dd className="mono" style={{ fontSize: 11.5, wordBreak: 'break-word' }}>{c.search_query}</dd></>)}
        </dl>
      </div>
      <div>
        <h3 style={{ marginBottom: 10 }}>People ({d.people.length})</h3>
        {d.people.length === 0 ? <div className="muted">None discovered yet.</div> : d.people.map((p) => (
          <div key={p.id} className="row" style={{ padding: '8px 0', borderBottom: '1px solid var(--line-2)' }}>
            <div className="grow"><b>{p.full_name}</b><div className="muted" style={{ fontSize: 12.5 }}>{p.designation || '—'} · confidence {p.confidence}% · {p.employment}</div>{p.linkedin_match?.evidence && <div className="muted" style={{ fontSize: 11.5 }} title={p.linkedin_match.evidence.join('\n')}>LinkedIn match {p.linkedin_match.score ?? ''} · {p.linkedin_match.status} — {p.linkedin_match.evidence[0]}</div>}{p.linkedin_match?.status === 'needs_review' && <div style={{ fontSize: 11.5, color: 'var(--warn)' }} title={p.linkedin_match.candidates.map((c) => `${c.url} (${c.score})`).join('\n')}>LinkedIn: {p.linkedin_match.candidates.length} possible profile(s), not attached — {p.linkedin_match.reason}</div>}{p.also_at?.length > 0 && <div className="muted" style={{ fontSize: 11.5 }}>Same LinkedIn profile also listed at: {p.also_at.map((o) => `${o.company} (${o.employment})`).join(', ')}</div>}</div>
            {p.match_status === 'uncertain' && <Chip tone="warn" title="Association with the company is not fully confirmed">Uncertain</Chip>}
            {p.linkedin_url && <a href={p.linkedin_url} target="_blank" rel="noreferrer" aria-label="LinkedIn"><Link2 size={15} /></a>}
          </div>
        ))}
        {d.former?.length > 0 && <div className="muted" style={{ marginTop: 10, fontSize: 12.5 }}><b>Former employees ({d.former.length}, not included in counts or outreach):</b> {d.former.map((f) => `${f.full_name} (${f.designation})`).join(', ')}</div>}
        {d.people.length > 0 && <Link className="btn sm" style={{ marginTop: 12 }} to={`/people?company_id=${c.id}`}>Open in People</Link>}
      </div>
    </Drawer>
  );
}

export default function Companies() {
  const [summary, setSummary] = useState(null);
  const [list, setList] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(1000);
  const [sort, setSort] = useState({ key: 'created', dir: 'desc' });
  const [sel, setSel] = useState(new Set());
  const [open, setOpen] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const dq = useDebounced(q);
  const toast = useToast();

  const load = useCallback(async () => {
    const [s, l] = await Promise.all([api.get('/companies/summary'), api.get(`/companies?${qs({ q: dq, status, page, pageSize: size, sort: sort.key, dir: sort.dir })}`)]);
    setSummary(s); setList(l); setLoading(false);
  }, [dq, status, page, size, sort]);
  usePoll(load, () => (document.hidden ? 8000 : 2000), [load]);

  const by = summary?.by_status || {};
  const total = summary?.companies || 0;
  const done = (by.completed || 0) + (by.partial || 0) + (by.failed || 0);
  const active = (by.queued || 0) + (by.processing || 0);
  const th = (key, label) => (
    <th className="sortable" onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }))}>{label}{sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</th>
  );
  const allSel = list.rows.length > 0 && list.rows.every((r) => sel.has(r.id));
  const toggle = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <>
      <PageHead title="Company discovery" actions={<a className="btn" href="/api/companies/export"><FileSpreadsheet size={15} />Export CSV</a>}>
        Add websites and FounderFinder reads each site, finds the company's public details, and researches the people behind it. You can leave this page — work continues in the background.
      </PageHead>
      <AddPanel onAdded={load} />

      {total > 0 && (
        <section className="card card-pad" style={{ marginBottom: 16 }}>
          <div className="row wrap" style={{ justifyContent: 'space-between', gap: 20 }}>
            <div className="stat-row">
              <div className="stat"><b>{done.toLocaleString()} / {total.toLocaleString()}</b><span>companies finished</span></div>
              <div className="stat"><b>{(by.processing || 0).toLocaleString()}</b><span>processing now</span></div>
              <div className="stat"><b>{(by.queued || 0).toLocaleString()}</b><span>waiting</span></div>
              <div className="stat"><b style={{ color: by.failed ? 'var(--bad)' : undefined }}>{(by.failed || 0).toLocaleString()}</b><span>failed</span></div>
              <div className="stat"><b>{num(summary.people)}</b><span>people discovered</span></div>
              <div className="stat"><b>{num(summary.searches)}</b><span>Serper requests</span></div>
            </div>
            <div className="row">
              {by.failed > 0 && <button className="btn" onClick={async () => { const r = await api.post('/companies/retry-failed'); toast(`${r.requeued} failed compan${r.requeued === 1 ? 'y' : 'ies'} re-queued`); load(); }}><RotateCw size={15} />Retry {by.failed} failed</button>}
            </div>
          </div>
          <div className={`bar ${active ? 'stripes' : ''}`} style={{ marginTop: 14 }}><i style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
          {summary.processing.length > 0 && (
            <div className="muted" style={{ marginTop: 10, fontSize: 12.5 }}>
              {summary.processing.map((p) => <span key={p.id} style={{ marginRight: 16 }}><Spinner size={12} /> {p.name || p.domain} — {STAGE[p.stage] || 'Working'}</span>)}
            </div>
          )}
        </section>
      )}

      <section className="card">
        <div className="row wrap" style={{ padding: 14, borderBottom: '1px solid var(--line)' }}>
          <div className="search grow" style={{ maxWidth: 340 }}><Search size={15} /><input type="search" placeholder="Search company or domain" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
          <div className="seg">
            {[['', 'All'], ['processing', 'Processing'], ['queued', 'Queued'], ['completed', 'Completed'], ['partial', 'Partial'], ['failed', 'Failed']].map(([v, l]) => (
              <button key={v} className={status === v ? 'on' : ''} onClick={() => { setStatus(v); setPage(1); }}>{l}{v && by[v] ? <span className="muted">{by[v]}</span> : null}</button>
            ))}
          </div>
          {sel.size > 0 && (<>
            <button className="btn sm" onClick={async () => { const r = await api.post('/companies/retry', { ids: [...sel] }); toast(`${r.requeued} re-queued`); setSel(new Set()); load(); }}><RotateCw size={14} />Re-research {sel.size}</button>
            <button className="btn sm danger" onClick={() => setConfirm({ ids: [...sel] })}><Trash2 size={14} />Delete {sel.size}</button>
          </>)}
        </div>
        {!loading && list.total === 0 ? (
          <Empty icon={Building2} title={total ? 'No companies match' : 'No companies yet'}>{total ? 'Try a different search or status filter.' : 'Paste a website or upload a spreadsheet above to start researching.'}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr>
                <th style={{ width: 36 }}><input type="checkbox" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(list.rows.map((r) => r.id)))} aria-label="Select all" /></th>
                {th('name', 'Company')}{th('status', 'Status')}{th('industry', 'Industry')}<th>Location</th>{th('followers', 'LinkedIn followers')}{th('people', 'People')}<th>Requests</th><th />
              </tr></thead>
              <tbody>
                {loading ? <SkeletonRows cols={8} /> : list.rows.map((c) => (
                  <tr key={c.id} className={`clickable ${sel.has(c.id) ? 'sel' : ''}`} onClick={() => setOpen(c.id)}>
                    <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(c.id)} onChange={() => toggle(c.id)} aria-label={`Select ${c.name || c.domain}`} /></td>
                    <td><div className="name">{c.name || c.domain}</div><div className="sub"><Globe size={11} /> {c.domain || "name only — no website"}</div>
                    {c.searched_name ? <div className="sub" title={c.name_source === "domain" ? "The website did not state its name, so the name was taken from the web address" : "Company name read from the website"}>Searched for: <b>{c.searched_name}</b>{c.name_source === "domain" ? <span className="muted"> (from web address)</span> : null}</div> : null}</td>
                    <td>
                      <Chip tone={STATUS[c.status]?.[1]}>{c.status === 'processing' && <Spinner size={11} />}{STATUS[c.status]?.[0]}</Chip>
                      {c.status === 'processing' && <div className="bar thin" style={{ marginTop: 5 }}><i style={{ width: `${c.progress}%` }} /></div>}
                      {c.status === 'processing' && <div className="sub">{STAGE[c.stage]}</div>}
                      {(c.status === 'failed' || c.status === 'partial') && c.error && <div className="sub" style={{ maxWidth: 260, color: c.status === 'failed' ? 'var(--bad)' : 'var(--warn)' }} title={c.error}>{c.error.slice(0, 70)}{c.error.length > 70 ? '…' : ''}</div>}
                    </td>
                    <td>{c.industry || <span className="muted">—</span>}</td>
                    <td>{c.location || <span className="muted">—</span>}</td>
                    <td>{c.linkedin_followers != null ? num(c.linkedin_followers) : <span className="muted">Not Available</span>}</td>
                    <td>{num(c.people_count)}{c.report?.members > 0 && <div className="sub" title="Founders · members with a LinkedIn URL · need verification">F{c.report.founders} · in {c.report.linkedin}{c.report.needs_verification > 0 && <> · ?{c.report.needs_verification}</>}</div>}</td>
                    <td>{c.searches_used ?? 0}{c.search_status === 'cached' && <div className="sub">cached</div>}</td>
                    <td className="right nowrap" onClick={(e) => e.stopPropagation()}>
                      {['failed', 'partial', 'completed'].includes(c.status) && <button className="icon-btn" title="Retry" onClick={async () => { await api.post('/companies/retry', { ids: [c.id] }); toast('Queued again'); load(); }}><RotateCw size={15} /></button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager page={page} pageSize={size} total={list.total} onPage={setPage} onSize={(n) => { setSize(n); setPage(1); }} />
      </section>
      {open && <Detail id={open} onClose={() => setOpen(null)} onChanged={load} />}
      {confirm && (
        <Confirm danger title={`Delete ${confirm.ids.length} compan${confirm.ids.length > 1 ? 'ies' : 'y'}?`} confirmLabel="Delete" onCancel={() => setConfirm(null)}
          onConfirm={async () => { await api.post('/companies/delete', { ids: confirm.ids }); toast('Deleted'); setConfirm(null); setSel(new Set()); load(); }}>
          This also removes every person discovered for {confirm.ids.length > 1 ? 'them' : 'it'}. This cannot be undone.
        </Confirm>
      )}
    </>
  );
}
