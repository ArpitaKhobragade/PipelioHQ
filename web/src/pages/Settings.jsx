import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, Copy, ExternalLink, KeyRound, Plug, RefreshCw, Sheet, Trash2, Plus, Download, Unplug, FileDown, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api } from '../api.js';
import { Chip, PageHead, Spinner, ago, fmtDate, useToast } from '../ui.jsx';

const TABS = [['search', 'Serper search'], ['sheets', 'Google Sheets'], ['ai', 'AI extraction (optional)'], ['roles', 'Title keywords'], ['usage', 'API usage'], ['prefs', 'Processing'], ['export', 'Data export'], ['account', 'Account']];

function Steps({ title = 'How to get this', children }) {
  return <details style={{ marginTop: 6 }}><summary style={{ cursor: 'pointer', fontWeight: 550, color: 'var(--brand)' }}>{title}</summary><ol className="steps">{children}</ol></details>;
}

function Secret({ label, name, s, draft, setDraft, hint, placeholder }) {
  const info = s.secrets[name] || { set: false };
  const has = draft[name] !== undefined;
  return (
    <label className="field">{label}{hint && <span className="hint">{hint}</span>}
      <div className="row">
        <input type="password" autoComplete="off" placeholder={info.set && !has ? `${info.hint} (saved)` : placeholder || 'Paste key'} value={has ? draft[name] || '' : ''} onChange={(e) => setDraft((d) => ({ ...d, [name]: e.target.value }))} />
        {info.set && <button type="button" className="btn sm" title="Remove saved key" onClick={() => setDraft((d) => ({ ...d, [name]: null }))}><Trash2 size={14} /></button>}
      </div>
      {draft[name] === null && <span className="hint" style={{ color: 'var(--warn)' }}>Will be removed when you save.</span>}
    </label>
  );
}

function useSettings() {
  const [s, setS] = useState(null);
  const [draftV, setDraftV] = useState({});
  const [draftS, setDraftS] = useState({});
  const toast = useToast();
  const load = useCallback(async () => { setS(await api.get('/settings')); }, []);
  useEffect(() => { load().catch((e) => toast(e.message, 'err')); }, [load, toast]);
  const save = async (extra = {}) => {
    try {
      await api.put('/settings', { values: { ...draftV, ...extra }, secrets: draftS });
      setDraftV({}); setDraftS({}); await load(); toast('Settings saved');
    } catch (e) { toast(e.message, 'err'); }
  };
  const val = (k) => (draftV[k] !== undefined ? draftV[k] : s?.values?.[k] ?? '');
  const setVal = (k) => (e) => setDraftV((d) => ({ ...d, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const dirty = Object.keys(draftV).length + Object.keys(draftS).length > 0;
  return { s, load, save, val, setVal, draftS, setDraftS, setDraftV, dirty };
}

function TestButton({ what, ok }) {
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button className="btn" disabled={!ok || busy} onClick={async () => { setBusy(true); setR(await api.post('/settings/test', { what })); setBusy(false); }}>{busy ? <Spinner /> : <Plug size={15} />}Test connection</button>
      {r && <span className={`chip ${r.ok ? 'ok' : 'bad'}`} style={{ whiteSpace: 'normal' }}>{r.ok ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}{r.message}</span>}
    </>
  );
}

function Section({ title, sub, status, children, footer }) {
  return (
    <section className="card card-pad">
      <div className="section-title"><div><h3 style={{ fontSize: 16 }}>{title}</h3><div className="sub">{sub}</div></div>{status}</div>
      <div className="stack" style={{ gap: 16 }}>{children}</div>
      {footer && <div className="row wrap" style={{ marginTop: 18 }}>{footer}</div>}
    </section>
  );
}

function SearchTab({ S }) {
  const { s, save, draftS, setDraftS, dirty, val, setVal } = S;
  return (
    <Section title="Serper (Google search)" sub="Each company gets exactly ONE Serper request. Its result is saved and reused, so re-processing a company costs nothing unless you deliberately run a fresh search. LinkedIn itself is never scraped." status={<Chip tone={s.status.search ? 'ok' : 'warn'}>{s.status.search ? 'Configured' : 'Not configured'}</Chip>}
      footer={<><button className="btn primary" onClick={() => save()} disabled={!dirty}><Check size={15} />Save</button><TestButton what="search" ok={s.status.search && !dirty} /></>}>
      {s.status.search
        ? <div className="notice"><span>The Serper API key is loaded from the server's <code>SERPER_API_KEY</code> environment variable. It is never shown in the browser or saved in the app. To change it, update the variable in Render and redeploy.</span></div>
        : <div className="notice warn"><span><b>Serper is not configured.</b> The administrator needs to set the <code>SERPER_API_KEY</code> environment variable in Render (service → Environment) and redeploy. Until then, only company websites are crawled and no Google search is made.</span></div>}
      <label className="field" style={{ maxWidth: 260 }}>Results requested per search<input type="number" min="1" max="20" value={val('results_per_search')} onChange={setVal('results_per_search')} /><span className="hint">Serper may charge more credits for larger result counts — check your plan.</span></label>
      <Steps><li>Get a key at <a href="https://serper.dev" target="_blank" rel="noreferrer">serper.dev</a> (free credits included).</li><li>In Render open your service → Environment, add <code>SERPER_API_KEY</code> and save (this redeploys).</li><li>Press “Test connection”. The test uses one request and is counted in API usage.</li></Steps>
      <div className="notice"><span>Invalid keys, exhausted credits and rate limits are reported in plain language on the company and in the dashboard. A rejected key is not retried.</span></div>
    </Section>
  );
}

function AiTab({ S }) {
  const { s, val, setVal, save, draftS, setDraftS, dirty } = S;
  return (
    <Section title="AI extraction (optional)" sub="Claude reads the pages already fetched and extracts team members and company facts. Every result must quote the source text; anything that can't be matched to that text is discarded." status={<Chip tone={s.status.ai ? 'ok' : ''}>{s.status.ai ? 'Enabled' : 'Off'}</Chip>}
      footer={<><button className="btn primary" onClick={() => save()} disabled={!dirty}><Check size={15} />Save</button><TestButton what="ai" ok={s.secrets.ai_key.set && !dirty} /></>}>
      <Secret label="Anthropic API key" name="ai_key" s={s} draft={draftS} setDraft={setDraftS} />
      <div className="form-grid">
        <label className="field">Model<input type="text" value={val('ai_model')} onChange={setVal('ai_model')} /><span className="hint">A fast, low-cost model is plenty for extraction.</span></label>
        <label className="switch" style={{ alignSelf: 'center' }}><input type="checkbox" checked={!!val('ai_enabled')} onChange={setVal('ai_enabled')} /> Use AI during research</label>
      </div>
      <Steps><li>Create a key in the <a href="https://console.anthropic.com" target="_blank" rel="noreferrer">Anthropic Console</a> → API keys.</li><li>Paste it above and Save. The product works without it — it only adds extraction from non-LinkedIn pages and fills industry when a site doesn't state it (labelled “ai” in the company detail).</li></Steps>
    </Section>
  );
}

function SheetsTab({ S }) {
  const { s, val, setVal, save, draftS, setDraftS, dirty, load } = S;
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState([]);
  const sync = s.sync;
  const loadLog = useCallback(() => api.get('/sync/log').then(setLog).catch(() => {}), []);
  useEffect(() => { loadLog(); }, [loadLog, sync.last?.id]);
  useEffect(() => {
    const g = sp.get('google');
    if (g === 'connected') { toast('Google account connected'); load(); }
    if (g === 'error') toast(sp.get('msg') || 'Google connection failed', 'err');
    if (g) { sp.delete('google'); sp.delete('msg'); setSp(sp, { replace: true }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const run = async (key, fn) => { setBusy(key); try { await fn(); } catch (e) { toast(e.message, 'err'); } finally { setBusy(''); load(); loadLog(); } };
  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast('Copied'));
  return (
    <>
      <Section title="Google Sheets sync" sub="Every person becomes one row. The database stays the source of truth; the sheet is updated automatically and never duplicated."
        status={<Chip tone={sync.connected && sync.sheet_id ? (sync.last?.status === 'error' ? 'bad' : 'ok') : 'warn'}>{!sync.connected ? 'Not connected' : !sync.sheet_id ? 'Choose a spreadsheet' : sync.last?.status === 'error' ? 'Last sync failed' : 'Connected'}</Chip>}>
        <div className="form-grid">
          <label className="field">OAuth client ID<input type="text" value={val('google_client_id')} onChange={setVal('google_client_id')} placeholder="123…apps.googleusercontent.com" /></label>
          <Secret label="OAuth client secret" name="google_client_secret" s={s} draft={draftS} setDraft={setDraftS} />
        </div>
        <label className="field">Authorized redirect URI (add this exactly in Google Cloud)
          <div className="row"><input type="text" readOnly value={s.status.redirect_uri} /><button className="btn sm" onClick={() => copy(s.status.redirect_uri)}><Copy size={14} /></button></div>
          {/localhost|127\.0\.0\.1/.test(s.status.redirect_uri) && <span className="hint">This looks like a local address. For a deployed app, set the PUBLIC_URL environment variable to your site's URL.</span>}
        </label>
        <Steps title="Set up Google access (one-time, ~5 minutes)">
          <li>Open <a href="https://console.cloud.google.com" target="_blank" rel="noreferrer">Google Cloud Console</a>, create a project, then enable the <b>Google Sheets API</b>.</li>
          <li>APIs &amp; Services → OAuth consent screen: choose <b>External</b>, fill in the app name, and add your Google account under <b>Test users</b>.</li>
          <li>Credentials → Create credentials → <b>OAuth client ID</b> → Application type <b>Web application</b>. Add the redirect URI shown above.</li>
          <li>Copy the client ID and secret into the fields above and press Save, then “Connect Google account”.</li>
        </Steps>
        <div className="row wrap">
          <button className="btn primary" disabled={dirty} onClick={() => save()} style={dirty ? { display: 'inline-flex' } : { display: 'none' }}><Check size={15} />Save credentials</button>
          {!sync.connected ? (
            <button className="btn primary" disabled={!s.status.google_client || dirty || busy === 'auth'} onClick={() => run('auth', async () => { const r = await api.post('/google/auth-url'); window.location.href = r.url; })}>{busy === 'auth' ? <Spinner /> : <KeyRound size={15} />}Connect Google account</button>
          ) : (
            <>
              <Chip tone="ok"><CheckCircle2 size={13} />{sync.email || 'Connected'}</Chip>
              <TestButton what="google" ok={!dirty} />
              <button className="btn sm" onClick={() => run('dc', async () => { await api.post('/google/disconnect'); toast('Disconnected'); })}><Unplug size={14} />Disconnect</button>
            </>
          )}
        </div>
      </Section>

      {sync.connected && (
        <Section title="Spreadsheet" sub="Choose where leads are saved. Changing the spreadsheet re-syncs everything to the new one.">
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <label className="field grow" style={{ minWidth: 260 }}>Spreadsheet URL or ID
              <input type="text" placeholder="https://docs.google.com/spreadsheets/d/…" value={val('sheet_id')} onChange={setVal('sheet_id')} /></label>
            <label className="field" style={{ width: 150 }}>Tab name<input type="text" value={val('sheet_tab')} onChange={setVal('sheet_tab')} /></label>
            <button className="btn primary" disabled={!dirty} onClick={() => save()}><Check size={15} />Save</button>
            <button className="btn" disabled={busy === 'new'} onClick={() => run('new', async () => { const r = await api.post('/google/spreadsheet', { title: 'FounderFinder AI Leads' }); toast('Spreadsheet created'); window.open(r.url, '_blank'); })}>{busy === 'new' ? <Spinner /> : <Plus size={15} />}Create new spreadsheet</button>
          </div>
          <label className="switch"><input type="checkbox" checked={!!val('auto_sync')} onChange={(e) => { setVal('auto_sync')(e); save({ auto_sync: e.target.checked }); }} /> Sync automatically (new people, outreach status changes, “Mark Sent”)</label>
          <div className="card-pad" style={{ background: 'var(--surface-2)', borderRadius: 10, border: '1px solid var(--line)' }}>
            <div className="row wrap" style={{ justifyContent: 'space-between' }}>
              <div className="stat-row">
                <div className="stat"><b>{sync.pending}</b><span>waiting to sync</span></div>
                <div className="stat"><b>{sync.last_ok_at ? ago(sync.last_ok_at) : '—'}</b><span>last successful sync</span></div>
                <div className="stat"><b style={{ color: sync.last?.status === 'error' ? 'var(--bad)' : undefined }}>{sync.last ? (sync.last.status === 'ok' ? 'OK' : 'Failed') : '—'}</b><span>latest attempt</span></div>
              </div>
              <div className="row">
                <TestButton what="sheets" ok={!!sync.sheet_id && !dirty} />
                {sync.sheet_url && <a className="btn" href={sync.sheet_url} target="_blank" rel="noreferrer"><ExternalLink size={15} />Open sheet</a>}
                <button className="btn primary" disabled={!sync.sheet_id || busy === 'sync'} onClick={() => run('sync', async () => { const r = await api.post('/sync'); r.status === 'ok' ? toast(`Synced — ${r.added} added, ${r.updated} updated`) : toast(r.error || 'Sync failed', 'err'); })}>{busy === 'sync' ? <Spinner /> : <RefreshCw size={15} />}Sync now</button>
                <button className="btn" disabled={!sync.sheet_id || busy === 'full'} title="Rewrite every row from the database" onClick={() => run('full', async () => { const r = await api.post('/sync', { full: true }); r.status === 'ok' ? toast(`Full resync — ${r.added} added, ${r.updated} updated`) : toast(r.error || 'Sync failed', 'err'); })}>Full resync</button>
              </div>
            </div>
            {sync.last?.status === 'error' && <div className="notice bad" style={{ marginTop: 12 }}><AlertTriangle size={16} /><span><b>Last sync failed:</b> {sync.last.message}. Nothing is lost — rows stay queued and retry automatically with backoff.</span></div>}
          </div>
          {log.length > 0 && (
            <details><summary style={{ cursor: 'pointer', fontWeight: 550 }}>Sync history</summary>
              <div className="stack" style={{ gap: 4, marginTop: 8 }}>{log.map((l) => <div key={l.id} className="row" style={{ fontSize: 13 }}><span className={`dot ${l.status === 'ok' ? 'ok' : 'bad'}`} /><span className="grow">{l.message}</span><span className="muted">{fmtDate(l.created_at, true)}</span></div>)}</div></details>
          )}
        </Section>
      )}
    </>
  );
}

function RolesTab() {
  const [roles, setRoles] = useState([]);
  const [form, setForm] = useState({ label: '', grp: 'other', keywords: '' });
  const toast = useToast();
  const load = useCallback(() => api.get('/roles').then(setRoles), []);
  useEffect(() => { load(); }, [load]);
  const GROUPS = { founder: 'Founders', exec: 'Leadership', hr: 'HR', recruit: 'Recruiting', other: 'Other' };
  const patch = async (id, body) => { await api.patch(`/roles/${id}`, body); load(); };
  return (
    <Section title="Title keywords" sub="Used only to recognise titles on company team pages and to choose a category. They do not limit what the Google search returns — people of any designation found there are kept.">
      <form className="row wrap" style={{ alignItems: 'flex-end' }} onSubmit={async (e) => { e.preventDefault(); try { await api.post('/roles', form); setForm({ label: '', grp: 'other', keywords: '' }); load(); toast('Designation added'); } catch (x) { toast(x.message, 'err'); } }}>
        <label className="field grow" style={{ minWidth: 180 }}>New designation<input type="text" required value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="e.g. Head of Growth" /></label>
        <label className="field grow" style={{ minWidth: 200 }}>Match phrases <span className="hint">comma-separated, optional</span><input type="text" value={form.keywords} onChange={(e) => setForm({ ...form, keywords: e.target.value })} placeholder="head of growth, growth lead" /></label>
        <label className="field">Group<select value={form.grp} onChange={(e) => setForm({ ...form, grp: e.target.value })}>{Object.entries(GROUPS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <button className="btn primary"><Plus size={15} />Add</button>
      </form>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>Enabled</th><th>Designation</th><th>Group</th><th>Match phrases</th><th /></tr></thead>
        <tbody>{roles.map((r) => (
          <tr key={r.id}><td><input type="checkbox" checked={r.enabled} onChange={(e) => patch(r.id, { enabled: e.target.checked })} aria-label={`Enable ${r.label}`} /></td>
            <td className="name">{r.label}</td><td>{GROUPS[r.grp] || r.grp}</td><td className="mono muted">{r.keywords}</td>
            <td className="right">{!r.builtin && <button className="icon-btn" aria-label="Delete" onClick={async () => { await api.del(`/roles/${r.id}`); load(); }}><Trash2 size={15} /></button>}</td></tr>
        ))}</tbody></table></div>
    </Section>
  );
}

function PrefsTab({ S }) {
  const { val, setVal, save, dirty } = S;
  const F = ({ k, label, hint, min = 0, max }) => <label className="field">{label}<input type="number" min={min} max={max} value={val(k)} onChange={setVal(k)} />{hint && <span className="hint">{hint}</span>}</label>;
  return (
    <Section title="Limits & processing" sub="Control cost and speed. Bulk research runs in the background and survives restarts."
      footer={<button className="btn primary" onClick={() => save()} disabled={!dirty}><Check size={15} />Save</button>}>
      <div className="form-grid">
        <F k="concurrency" label="Companies processed at once" max={10} min={1} />
        <F k="search_delay_ms" label="Delay between companies' searches (ms)" hint="Respects Serper rate limits." max={10000} />
        <F k="max_pages_per_site" label="Pages read per website" max={15} min={1} />
        <F k="search_cache_days" label="Expire cached searches after (days)" hint="0 = never expire (recommended: repeat research reuses the saved response)." max={365} />
        <F k="search_cost_per_1k" label="Cost per 1,000 requests (USD)" hint="Used only for the spend estimate. 0 = a rough $1 per 1,000 placeholder — set your plan's real price." />
        <F k="min_confidence" label="Minimum confidence to save (0–100)" hint="Below 70 is shown as “Uncertain”." max={100} />
      </div>
      <label className="switch"><input type="checkbox" checked={!!val('respect_robots')} onChange={setVal('respect_robots')} /> Respect robots.txt when reading company websites</label>
    </Section>
  );
}

function UsageTab() {
  const [u, setU] = useState(null);
  useEffect(() => { api.get('/usage').then(setU); }, []);
  if (!u) return <Section title="API usage"><Spinner /></Section>;
  const sv = u.services;
  const Row = ({ name, d }) => (
    <tr><td className="name">{name}</td><td>{d.calls_today}</td><td>{d.calls_month}</td><td>{d.calls_total}</td><td>{d.cached_total ?? 0}</td><td>{d.fresh_total ?? 0}</td><td>{d.errors_total}</td></tr>
  );
  return (
    <Section title="API usage" sub="Counts are actual HTTP requests made (retries included) plus results served from the saved cache, which cost nothing. Spend is an estimate — your provider's billing is the real figure.">
      <div className="stat-row">
        <div className="stat"><b>{sv.search.calls_total}</b><span>Serper requests in total</span></div>
        <div className="stat"><b>{sv.search.calls_today} / {sv.search.calls_month}</b><span>today / this month</span></div>
        <div className="stat"><b>{sv.search.cached_total}</b><span>results reused from cache · {sv.search.cache_hit_rate}% hit rate</span></div>
        <div className="stat"><b>{u.companies_researched}</b><span>companies researched</span></div>
        <div className="stat"><b>{u.avg_searches_per_company}</b><span>avg requests per company</span></div>
        <div className="stat"><b>≈ ${sv.search.est_cost_month.toFixed(2)}</b><span>estimated spend this month{u.price_is_configured ? ` ($${u.search_cost_per_1k}/1k)` : ' — placeholder $1/1k; set your real price in Processing'}</span></div>
      </div>
      <div className="table-wrap"><table className="tbl"><thead><tr><th>Service</th><th>Today</th><th>This month</th><th>Total</th><th>Cache hits</th><th>Fresh searches</th><th>Errors</th></tr></thead>
        <tbody><Row name="Serper search" d={sv.search} /><Row name="Anthropic (optional)" d={sv.ai} /></tbody></table></div>
      {u.health.filter((h) => h.last_error).map((h) => <div key={h.service} className="notice warn"><AlertTriangle size={16} /><span><b>{h.service}:</b> {h.last_error} <span className="muted">({ago(h.last_error_at)})</span></span></div>)}
    </Section>
  );
}

function ExportTab() {
  return (
    <Section title="Data export" sub="Your data is yours. Exports reflect the database, not the sheet.">
      <div className="row wrap">
        <a className="btn" href="/api/people/export"><Download size={15} />All people (CSV)</a>
        <a className="btn" href="/api/companies/export"><Download size={15} />All companies (CSV)</a>
        <a className="btn" href="/api/export/backup"><FileDown size={15} />Full backup (JSON)</a>
      </div>
    </Section>
  );
}

function AccountTab({ user }) {
  const toast = useToast();
  const [pw, setPw] = useState({ current: '', next: '' });
  const [em, setEm] = useState({ email: '', password: '' });
  const submit = (path, body, reset, msg) => async (e) => { e.preventDefault(); try { await api.post(path, body); reset(); toast(msg); } catch (x) { toast(x.message, 'err'); } };
  return (
    <>
      <Section title="Account" sub={`Signed in as ${user.email}`}>
        <form className="form-grid" onSubmit={submit('/auth/change-password', pw, () => setPw({ current: '', next: '' }), 'Password changed')}>
          <label className="field">Current password<input type="password" autoComplete="current-password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
          <label className="field">New password<input type="password" autoComplete="new-password" minLength={8} required value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
          <div style={{ alignSelf: 'end' }}><button className="btn primary">Change password</button></div>
        </form>
        <form className="form-grid" onSubmit={submit('/auth/change-email', em, () => setEm({ email: '', password: '' }), 'Email changed — it applies next time you sign in')}>
          <label className="field">New email<input type="email" required value={em.email} onChange={(e) => setEm({ ...em, email: e.target.value })} /></label>
          <label className="field">Confirm password<input type="password" autoComplete="current-password" required value={em.password} onChange={(e) => setEm({ ...em, password: e.target.value })} /></label>
          <div style={{ alignSelf: 'end' }}><button className="btn">Change email</button></div>
        </form>
      </Section>
    </>
  );
}

export default function Settings({ user }) {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') || (sp.get('google') ? 'sheets' : 'search');
  const S = useSettings();
  if (!S.s) return <><PageHead title="Settings" /><div className="card card-pad"><Spinner size={20} /></div></>;
  return (
    <>
      <PageHead title="Settings">Connect your services, tune the research and manage your account. Keys are encrypted at rest and never shown again after saving.</PageHead>
      <div className="settings-grid">
        <nav className="subnav" aria-label="Settings sections">
          {TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setSp({ tab: k })}>{l}</button>)}
          <div className="muted" style={{ padding: '14px 12px 0', fontSize: 12 }}>Database: {S.s.status.database}</div>
        </nav>
        <div className="stack" style={{ gap: 16 }}>
          {tab === 'search' && <SearchTab S={S} />}
          {tab === 'ai' && <AiTab S={S} />}
                    {tab === 'sheets' && <SheetsTab S={S} />}
          {tab === 'roles' && <RolesTab />}
          {tab === 'usage' && <UsageTab />}
          {tab === 'prefs' && <PrefsTab S={S} />}
          {tab === 'export' && <ExportTab />}
          {tab === 'account' && <AccountTab user={user} />}
        </div>
      </div>
    </>
  );
}
