import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, Building2, Users, Crown, HeartHandshake, Link2, ShieldQuestion, BadgeCheck, Send, Hourglass, UploadCloud } from 'lucide-react';
import { api } from '../api.js';
import { CATEGORY_LABEL, Empty, PageHead, STATUS_LABEL, SkeletonRows, ago, num, usePoll } from '../ui.jsx';

const COLORS = ['#0f9d8a', '#c6f432', '#6366f1', '#f59e0b', '#ec4899', '#38bdf8', '#a3a3a3', '#f97316', '#14b8a6', '#8b5cf6'];
const VERIFY_COLORS = { confirmed: '#16a34a', uncertain: '#f59e0b' };
const axis = { stroke: 'var(--muted)', fontSize: 11.5, tickLine: false, axisLine: false };
const tip = { contentStyle: { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 10, fontSize: 12.5, boxShadow: 'var(--shadow)' }, labelStyle: { color: 'var(--ink)', fontWeight: 600 }, itemStyle: { color: 'var(--ink-2)' }, cursor: { fill: 'var(--neutral-bg)', opacity: 0.5 } };
const shortDay = (d) => d.slice(5);

function Kpi({ icon: I, label, value, foot, hot }) {
  return (
    <div className={`card kpi ${hot ? 'hot' : ''}`}>
      <div className="label"><I size={15} />{label}</div>
      <div className="value">{num(value)}</div>
      {foot && <div className="foot">{foot}</div>}
    </div>
  );
}

function ChartCard({ title, sub, span = 'c6', children, empty }) {
  return (
    <section className={`card card-pad ${span}`}>
      <div className="section-title"><div><h3>{title}</h3>{sub && <div className="sub">{sub}</div>}</div></div>
      {empty ? <div className="muted" style={{ height: 200, display: 'grid', placeItems: 'center' }}>No data yet</div> : children}
    </section>
  );
}

export default function Dashboard() {
  const [d, setD] = useState(null);
  const [issues, setIssues] = useState(null);
  const [usage, setUsage] = useState(null);
  usePoll(async () => { setD(await api.get('/stats')); setIssues(await api.get('/issues')); setUsage(await api.get('/usage')); }, 10000);
  if (!d) return (<><PageHead title="Overview" /><div className="card"><table className="tbl"><tbody><SkeletonRows rows={8} cols={4} /></tbody></table></div></>);
  const t = d.totals;
  if (!t.companies) {
    return (
      <>
        <PageHead title="Overview">Real-time numbers from your research database.</PageHead>
        <div className="card"><Empty icon={UploadCloud} title="Nothing here yet" action={<Link className="btn primary" to="/companies">Add your first companies</Link>}>
          Paste a few company websites or upload a CSV. FounderFinder will research each one in the background and this dashboard will fill in with real numbers.</Empty></div>
      </>
    );
  }
  const cat = d.byCategory.map((x) => ({ name: CATEGORY_LABEL[x.name] || x.name, value: x.value }));
  const verify = [{ name: 'Confirmed', key: 'confirmed', value: t.confirmed }, { name: 'Needs verification', key: 'uncertain', value: t.uncertain }].filter((x) => x.value > 0);
  const status = d.byStatus.map((x) => ({ name: STATUS_LABEL[x.name] || x.name, value: x.value }));
  return (
    <>
      <PageHead title="Overview">Real-time numbers from your research database.</PageHead>
      {issues && (issues.services.length > 0 || issues.sync_error || issues.companies.length > 0) && (
        <section className="card card-pad" style={{ marginBottom: 16, borderColor: 'var(--warn)' }}>
          <div className="section-title"><h3><AlertTriangle size={15} style={{ verticalAlign: -2 }} /> Needs attention</h3><Link to="/settings?tab=usage" className="btn sm">API usage</Link></div>
          <div className="stack" style={{ gap: 8 }}>
            {issues.services.map((x) => <div key={x.service} className="notice bad"><AlertTriangle size={16} /><span><b>{x.service}:</b> {x.last_error}</span></div>)}
            {issues.sync_error && <div className="notice bad"><AlertTriangle size={16} /><span><b>Google Sheets sync:</b> {issues.sync_error}</span></div>}
            {issues.companies.slice(0, 5).map((c) => <div key={c.id} className={`notice ${c.status === 'failed' ? 'bad' : 'warn'}`}><AlertTriangle size={16} /><span><b>{c.name || c.domain}</b> ({c.status}): {c.error}</span></div>)}
            {issues.companies.length > 5 && <Link to="/companies">+{issues.companies.length - 5} more on the Companies page</Link>}
          </div>
        </section>
      )}
      <div className="kpis">
        <Kpi hot icon={Building2} label="Companies" value={t.companies} />
        <Kpi hot icon={Users} label="People discovered" value={t.people} />
        <Kpi icon={Crown} label="Founders & co-founders" value={t.founders} />
        <Kpi icon={HeartHandshake} label="HR professionals" value={t.hr} foot="incl. talent & recruiting" />
        <Kpi icon={Link2} label="LinkedIn profiles" value={t.linkedin} />
        <Kpi icon={BadgeCheck} label="Confirmed association" value={t.confirmed} foot="company evidence is strong" />
        <Kpi icon={ShieldQuestion} label="Needs verification" value={t.uncertain} foot="check before outreach" />
        <Kpi icon={Send} label="Requests marked sent" value={t.sent} />
        <Kpi icon={Hourglass} label="Pending leads" value={t.pending} foot="not yet contacted" />
      </div>

      <div className="charts">
        <ChartCard title="Companies discovered" sub="Last 30 days" span="c8" empty={!d.days.some((x) => x.companies || x.people)}>
          <div className="chart-box"><ResponsiveContainer>
            <AreaChart data={d.days} margin={{ left: -18, right: 6, top: 6 }}>
              <defs><linearGradient id="g1" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#0f9d8a" stopOpacity={0.45} /><stop offset="100%" stopColor="#0f9d8a" stopOpacity={0} /></linearGradient></defs>
              <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4" />
              <XAxis dataKey="day" tickFormatter={shortDay} {...axis} interval={4} /><YAxis allowDecimals={false} domain={[0, (m) => Math.max(3, m)]} tickCount={4} {...axis} />
              <Tooltip {...tip} /><Area type="monotone" dataKey="companies" name="Companies" stroke="#0f9d8a" strokeWidth={2.2} fill="url(#g1)" />
              <Area type="monotone" dataKey="people" name="People" stroke="#6366f1" strokeWidth={2} fill="none" strokeDasharray="4 3" />
            </AreaChart></ResponsiveContainer></div>
        </ChartCard>
        <ChartCard title="Verification status" sub={`${t.confirmed} of ${t.people} current/uncertain people confirmed`} span="c4" empty={!t.people}>
          <div className="chart-box" style={{ height: 190 }}><ResponsiveContainer>
            <PieChart><Pie data={verify} dataKey="value" nameKey="name" innerRadius={52} outerRadius={78} paddingAngle={3} stroke="none">
              {verify.map((e) => <Cell key={e.key} fill={VERIFY_COLORS[e.key]} />)}</Pie><Tooltip {...tip} /></PieChart></ResponsiveContainer></div>
          <div className="legend">{verify.map((e) => <span key={e.key}><i style={{ background: VERIFY_COLORS[e.key] }} />{e.name} · {e.value}</span>)}</div>
        </ChartCard>
        <ChartCard title="People by designation" span="c6" empty={!cat.length}>
          <div className="chart-box"><ResponsiveContainer><BarChart data={cat} layout="vertical" margin={{ left: 18, right: 14 }}>
            <XAxis type="number" hide /><YAxis type="category" dataKey="name" width={112} {...axis} /><Tooltip {...tip} />
            <Bar dataKey="value" name="People" radius={[0, 6, 6, 0]} barSize={16}>{cat.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}</Bar></BarChart></ResponsiveContainer></div>
        </ChartCard>
        <ChartCard title="People by industry" sub="Industry is only shown when it is known from a source" span="c6" empty={!d.byIndustry.length}>
          <div className="chart-box"><ResponsiveContainer><BarChart data={d.byIndustry} layout="vertical" margin={{ left: 18, right: 14 }}>
            <XAxis type="number" hide /><YAxis type="category" dataKey="name" width={112} {...axis} /><Tooltip {...tip} />
            <Bar dataKey="value" name="People" fill="#6366f1" radius={[0, 6, 6, 0]} barSize={16} /></BarChart></ResponsiveContainer></div>
        </ChartCard>
        <ChartCard title="Outreach activity" sub="Requests marked sent, last 30 days" span="c6" empty={!t.sent && !status.length}>
          <div className="chart-box" style={{ height: 170 }}><ResponsiveContainer><BarChart data={d.days} margin={{ left: -18, right: 6 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4" /><XAxis dataKey="day" tickFormatter={shortDay} {...axis} interval={4} /><YAxis allowDecimals={false} domain={[0, (m) => Math.max(3, m)]} tickCount={4} {...axis} />
            <Tooltip {...tip} /><Bar dataKey="sent" name="Sent" fill="#16a34a" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
          <div className="legend">{status.map((s, i) => <span key={s.name}><i style={{ background: COLORS[i % COLORS.length] }} />{s.name} · {s.value}</span>)}</div>
        </ChartCard>
        <ChartCard title="Company-wise lead distribution" sub="Top 10 companies by people found" span="c6" empty={!d.byCompany.length}>
          <div className="chart-box"><ResponsiveContainer><BarChart data={d.byCompany} layout="vertical" margin={{ left: 18, right: 14 }}>
            <XAxis type="number" hide /><YAxis type="category" dataKey="name" width={112} {...axis} /><Tooltip {...tip} />
            <Bar dataKey="value" name="People" fill="#0f9d8a" radius={[0, 6, 6, 0]} barSize={16} /></BarChart></ResponsiveContainer></div>
        </ChartCard>
        {usage && (
          <section className="card card-pad c12">
            <div className="section-title"><h3>Search API usage</h3><Link to="/settings?tab=usage" className="btn sm">Details</Link></div>
            <div className="stat-row">
              <div className="stat"><b>{usage.services.search.calls_today}</b><span>Serper requests today</span></div>
              <div className="stat"><b>{usage.services.search.calls_month}</b><span>this month</span></div>
              <div className="stat"><b>${usage.services.search.est_cost_month.toFixed(2)}</b><span>est. cost this month (estimate)</span></div>
              <div className="stat"><b>{usage.services.search.cache_hit_rate}%</b><span>cache hit rate</span></div>
              <div className="stat"><b>{usage.services.search.calls_total}</b><span>requests in total</span></div>
              <div className="stat"><b>{usage.avg_searches_per_company}</b><span>avg requests / company</span></div>
            </div>
          </section>
        )}
        <section className="card card-pad c12">
          <div className="section-title"><h3>Recent activity</h3></div>
          {d.activity.length === 0 ? <div className="muted">No activity yet.</div> : (
            <div className="stack" style={{ gap: 0 }}>
              {d.activity.map((a) => (
                <div key={a.id} className="row" style={{ padding: '9px 0', borderBottom: '1px solid var(--line-2)' }}>
                  <span className={`dot ${a.kind.includes('failed') ? 'bad' : a.kind.includes('sent') ? 'ok' : ''}`} />
                  <span className="grow">{a.message}</span><span className="muted nowrap">{ago(a.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
