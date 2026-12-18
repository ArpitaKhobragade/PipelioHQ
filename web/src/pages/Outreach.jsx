import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, SkipForward, SkipBack, XCircle, Play, PartyPopper, ShieldAlert, Trash2, Users, UserCheck, Clock3, Pause } from 'lucide-react';
import { api } from '../api.js';
import { Linkedin, Chip, Confirm, Empty, PageHead, Spinner, ago, num, useToast } from '../ui.jsx';

const STATE = { pending: ['Pending', ''], sent: ['Sent', 'ok'], skipped: ['Skipped', 'warn'], done: ['Handled', 'brand'] };

export default function Outreach() {
  const [q, setQ] = useState(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  const busyRef = useRef(false);

  const [found, setFound] = useState(null);
  useEffect(() => { api.get('/people?has_linkedin=yes&pageSize=1000&sort=full_name&dir=asc').then((r) => setFound(r.rows.filter((p) => p.employment !== 'former'))).catch(() => setFound([])); }, [q?.items?.length]);
  // queue everyone listed, then start: the first profile opens inside the click so the browser allows the tab
  const startWithFound = async () => {
    if (!found?.length) return;
    window.open(found[0].linkedin_url, '_blank', 'noopener');
    setBusy(true);
    try {
      await api.post('/outreach/add', { ids: found.map((p) => p.id) });
      setQ(await api.post('/outreach/start'));
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const load = useCallback(async () => { try { setQ(await api.get('/outreach')); } catch (e) { toast(e.message, 'err'); } }, [toast]);
  useEffect(() => { load(); }, [load]);

  const items = q?.items || [];
  const current = items.find((i) => i.qid === q?.cursor) || null;
  const stats = q?.stats;

  // Must run synchronously inside the user's click so browsers treat it as user-initiated.
  const openProfile = useCallback((item) => {
    if (!item?.linkedin_url) return false;
    const w = window.open(item.linkedin_url, '_blank');
    if (!w) { setBlocked(item); return false; }
    try { w.opener = null; } catch { /* cross-origin already */ }
    setBlocked(null);
    return true;
  }, []);

  const call = useCallback(async (path, body, after) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const s = await api.post(path, body);
      setQ(s);
      after?.(s);
    } catch (e) { toast(e.message, 'err'); load(); } finally { busyRef.current = false; setBusy(false); }
  }, [toast, load]);

  const start = () => {
    const first = items.find((i) => i.state === 'pending');
    if (first) openProfile(first);
    call('/outreach/start');
  };
  // act on the current person; open the next profile *before* awaiting the server
  const act = useCallback((action) => {
    if (!current || busyRef.current) return;
    const next = items.find((i) => i.qid > current.qid && i.state === 'pending');
    if (next) openProfile(next);
    call('/outreach/act', { qid: current.qid, action }, (s) => {
      if (s.stats.finished) toast('Queue complete — every person has been handled');
      else if (action === 'sent') toast(`Marked sent: ${current.full_name}`);
    });
  }, [current, items, openProfile, call, toast]);
  const previous = () => call('/outreach/previous');
  // move on to the next person in the list (whatever their state) and open their LinkedIn page in a new tab
  const nextProfile = () => {
    if (!current || busyRef.current) return;
    const next = items[items.findIndex((i) => i.qid === current.qid) + 1];
    if (!next) return;
    openProfile(next);
    call('/outreach/goto', { qid: next.qid });
  };
  const addGroup = async (filter, label) => {
    setBusy(true);
    try {
      const r = await api.post('/outreach/add', { filter: { ...filter, has_linkedin: 'yes' } });
      setQ(r.state);
      toast(r.added ? `Added ${r.added} ${label} to the queue` : 'Nobody new to add — they may already be queued or contacted');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  const paused = !!q?.paused;
  const togglePause = () => call('/outreach/pause', { paused: !paused }, (s) => toast(s.paused ? 'Outreach paused — nothing changes until you resume' : 'Resumed'));

  useEffect(() => {
    const h = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || !q?.started || !current || q?.paused) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); act('sent'); }
      else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'o' && current.linkedin_url) openProfile(current);
        else if (e.key === 's') act('skipped');
        else if (e.key === 'p' || e.key === 'ArrowLeft') previous();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  if (!q) return <><PageHead title="Outreach workspace" /><div className="card card-pad"><Spinner size={20} /></div></>;

  if (!items.length) {
    return (
      <>
        <PageHead title="Outreach workspace">Work through your queue one profile at a time. You send every connection request yourself.</PageHead>
        {found?.length > 0 && (
          <section className="card" style={{ marginBottom: 16 }}>
            <div className="card-pad row" style={{ justifyContent: 'space-between', paddingBottom: 10 }}>
              <div><h3>People with a LinkedIn profile ({found.length})</h3><div className="sub">Click a link to open the profile. Start outreach to go through them one by one with Next.</div></div>
              <button className="btn primary" disabled={busy} onClick={startWithFound}>{busy ? <Spinner /> : <Play size={15} />}Start outreach with these {found.length}</button>
            </div>
            <div className="queue-list" style={{ maxHeight: 460 }}>{found.map((p, idx) => (
              <div key={p.id} className="qi" style={{ cursor: 'default' }}><span className="n">{idx + 1}</span><div className="t"><b>{p.full_name}</b><span>{p.designation || '—'} · {p.company_name}</span></div><a className="btn sm" href={p.linkedin_url} target="_blank" rel="noreferrer"><Linkedin size={14} />Open profile ↗</a></div>
            ))}</div>
          </section>
        )}
        <div className="card"><Empty icon={Users} title="Your outreach queue is empty" action={<div className="row" style={{ justifyContent: 'center', flexWrap: 'wrap' }}><button className="btn primary" disabled={busy} onClick={() => addGroup({ group: 'founders' }, 'founders')}>{busy ? <Spinner /> : <Users size={15} />}Add all founders with a LinkedIn URL</button><button className="btn" disabled={busy} onClick={() => addGroup({}, 'people')}>Add everyone with a LinkedIn URL</button><Link className="btn" to="/people">Choose people myself</Link></div>}>
          In People, select the leads you want to contact and choose “Add to outreach queue”. They show up here in order.</Empty></div>
      </>
    );
  }

  const pct = stats.total ? ((stats.total - stats.remaining) / stats.total) * 100 : 0;
  const started = q.started && !stats.finished;
  return (
    <>
      <PageHead title="Outreach workspace" actions={<>
        <Link className="btn" to="/people">Add more people</Link>
        <button className="btn danger" onClick={() => setConfirm(true)}><Trash2 size={15} />Clear queue</button>
      </>}>
        Open each LinkedIn profile, send the request yourself, then come back and confirm. Progress is saved on the server, so you can close this tab and resume later.
      </PageHead>

      {blocked && (
        <div className="notice warn" style={{ marginBottom: 14 }} role="alert">
          <ShieldAlert size={18} />
          <div>
            <b>Your browser blocked the new tab.</b> Your place in the queue is saved. Click this link to open the profile, or allow pop-ups for this site to open the next ones automatically:{' '}
            <a href={blocked.linkedin_url} target="_blank" rel="noreferrer" onClick={() => setBlocked(null)}>Open {blocked.full_name} on LinkedIn ↗</a>
          </div>
        </div>
      )}

      <div className="kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <div className="card kpi hot"><div className="label">Position in queue</div><div className="value">{stats.position || 0}<span style={{ fontSize: 16, opacity: .6 }}> / {stats.total}</span></div></div>
        <div className="card kpi"><div className="label"><UserCheck size={14} />Marked sent</div><div className="value">{stats.sent}</div><div className="foot">{num(stats.total_sent_all_time)} all time</div></div>
        <div className="card kpi"><div className="label"><Clock3 size={14} />Remaining</div><div className="value">{stats.remaining}</div></div>
        <div className="card kpi"><div className="label"><SkipForward size={14} />Skipped</div><div className="value">{stats.skipped}</div></div>
      </div>
      <div className={`bar ${started ? 'stripes' : ''}`} style={{ marginBottom: 16 }}><i style={{ width: `${pct}%` }} /></div>

      <div className="stage">
        <div className="stack">
          {stats.finished ? (
            <section className="card card-pad"><Empty icon={PartyPopper} title="Queue complete" action={<div className="row" style={{ justifyContent: 'center' }}><Link className="btn primary" to="/people">Pick more people</Link><button className="btn" onClick={() => setConfirm(true)}>Clear finished queue</button></div>}>
              {stats.sent} connection request{stats.sent === 1 ? '' : 's'} marked sent, {stats.skipped} skipped. The database and Google Sheet are updating.</Empty></section>
          ) : !q.started ? (
            <section className="card card-pad" style={{ textAlign: 'center', padding: '44px 28px' }}>
              <div className="empty" style={{ padding: 0 }}><div className="art"><Play size={24} /></div></div>
              <h2 style={{ fontSize: 24 }}>{stats.remaining} {stats.remaining === 1 ? 'person' : 'people'} ready</h2>
              <p className="muted" style={{ maxWidth: 440, margin: '8px auto 22px' }}>“Start Outreach” opens the first LinkedIn profile in a new tab. Send the request there, return here, and press <b>Mark Sent &amp; Next</b>.</p>
              <button className="btn primary lg" onClick={start} disabled={busy}>{busy ? <Spinner /> : <Play size={18} />}Start Outreach</button>
            </section>
          ) : current && (
            <section className="card person-hero">
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
                <Chip tone="brand">{stats.position} of {stats.total}</Chip>
                <button className="btn sm" onClick={togglePause} disabled={busy}>{paused ? <Play size={14} /> : <Pause size={14} />}{paused ? 'Resume' : 'Pause'}</button>
                <Chip tone={STATE[current.state][1]}>{STATE[current.state][0]}</Chip>
              </div>
              <h2>{current.full_name}</h2>
              <div className="role">{current.designation || '—'} · <b>{current.company_name}</b></div>
              <div className="facts">
                <div><div className="lab">LinkedIn</div><div className="val mono">{current.linkedin_url ? <a href={current.linkedin_url} target="_blank" rel="noreferrer">{current.linkedin_url.replace('https://www.', '')}</a> : <span className="muted">No LinkedIn URL found</span>}</div></div>
                <div><div className="lab">Designation</div><div className="val">{current.designation || <span className="muted">—</span>}</div></div>
                <div><div className="lab">Company followers</div><div className="val">{current.company_followers != null ? num(current.company_followers) : <span className="muted">Not Available</span>}</div></div>
                <div><div className="lab">Status</div><div className="val">{current.outreach_status.replace('_', ' ')}</div></div>
              </div>
              <div className="actions">
                <button className="btn lg" onClick={() => openProfile(current)} disabled={!current.linkedin_url || paused} title={current.linkedin_url ? '' : 'No LinkedIn URL for this person'}><Linkedin size={18} />Open LinkedIn <kbd>O</kbd></button>
                <button className="btn primary lg" onClick={() => act('sent')} disabled={busy || paused}>{busy ? <Spinner /> : <Check size={18} />}Mark Sent &amp; Next <kbd style={{ color: 'inherit', background: 'rgba(0,0,0,.18)', borderColor: 'transparent' }}>Ctrl ⏎</kbd></button>
              </div>
              <div className="actions" style={{ marginTop: 12 }}>
                <button className="btn" onClick={nextProfile} disabled={busy || paused || stats.position >= stats.total} title="Open the next person's LinkedIn page without marking this one"><SkipForward size={15} />Next profile ↗</button>
                <button className="btn" onClick={previous} disabled={busy || paused || stats.position <= 1}><SkipBack size={15} />Previous <kbd>P</kbd></button>
                <button className="btn" onClick={() => act('skipped')} disabled={busy || paused}><SkipForward size={15} />Skip <kbd>S</kbd></button>
                <button className="btn" onClick={() => call('/outreach/remove', { qid: current.qid })} disabled={busy || paused}><XCircle size={15} />Remove from queue</button>
              </div>
              <div className="actions" style={{ marginTop: 14, fontSize: 13 }}>
                <span className="muted">Already on LinkedIn?</span>
                <button className="btn sm" onClick={() => act('already_connected')} disabled={busy || paused}>Already connected</button>
                <button className="btn sm" onClick={() => act('already_pending')} disabled={busy || paused}>Request already pending</button>
              </div>
            </section>
          )}
        </div>

        <section className="card">
          <div className="card-pad" style={{ paddingBottom: 10 }}><h3>People to contact ({items.length})</h3><div className="sub">Name and LinkedIn URL. Click a row to jump to that person; “Next profile” opens the following one.</div></div>
          <div className="queue-list">
            {items.map((i, idx) => (
              <div key={i.qid} className={`qi ${i.qid === q.cursor ? 'cur' : ''}`} onClick={() => call('/outreach/goto', { qid: i.qid })}>
                <span className="n">{idx + 1}</span>
                <div className="t"><b>{i.full_name}</b><span>{i.designation || '—'} · {i.company_name}</span>{i.linkedin_url ? <a className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }} href={i.linkedin_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{i.linkedin_url.replace(/^https?:\/\/(www\.)?/, '')}</a> : <span className="muted">No LinkedIn URL</span>}</div>
                <Chip tone={STATE[i.state][1]}>{STATE[i.state][0]}</Chip>
              </div>
            ))}
          </div>
        </section>
      </div>
      {confirm && (
        <Confirm danger title="Clear the outreach queue?" confirmLabel="Clear queue" onCancel={() => setConfirm(false)}
          onConfirm={async () => { await call('/outreach/clear', { all: true }); setConfirm(false); toast('Queue cleared'); }}>
          People waiting in the queue go back to “Not Contacted”. Anyone already marked Sent keeps that status. No records are deleted.
        </Confirm>
      )}
    </>
  );
}
