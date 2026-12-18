import { useState } from 'react';
import { Search, ShieldCheck, FileCheck2, MousePointerClick } from 'lucide-react';
import { api } from '../api.js';
import { Spinner } from '../ui.jsx';

export default function Login({ needsSetup, onDone, error }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState(error || '');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await api.post(needsSetup ? '/auth/setup' : '/auth/login', { email, password }); await onDone(); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <section className="login-art">
        <div className="grid-bg" />
        <div className="brand" style={{ padding: 0, position: 'relative' }}><div className="logo"><Search size={17} strokeWidth={2.6} /></div><div>FounderFinder</div></div>
        <div style={{ position: 'relative' }}>
          <h1>Find the people behind the companies. <em>Reach out once, properly.</em></h1>
          <p style={{ marginTop: 18 }}>Upload company websites. FounderFinder researches founders, executives, HR and recruiters from public sources, keeps the evidence, and queues each LinkedIn profile for you to contact by hand.</p>
        </div>
        <div className="stack" style={{ position: 'relative', fontSize: 13.5, color: 'var(--side-ink)' }}>
          <div className="row"><ShieldCheck size={16} color="#c6f432" /> Every lead keeps its source URL — nothing invented.</div>
          <div className="row"><FileCheck2 size={16} color="#c6f432" /> Verified only when a verifier says so.</div>
          <div className="row"><MousePointerClick size={16} color="#c6f432" /> You send every request yourself. No automation on LinkedIn.</div>
        </div>
      </section>
      <section className="login-form">
        <form onSubmit={submit}>
          <div>
            <h2 style={{ fontSize: 24 }}>{needsSetup ? 'Create your account' : 'Welcome back'}</h2>
            <p className="muted" style={{ margin: '6px 0 0' }}>{needsSetup ? 'This is a private workspace. The first account created owns it.' : 'Sign in to continue to your workspace.'}</p>
          </div>
          <label className="field">Email<input type="email" required autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="field">Password{needsSetup && <span className="hint">At least 8 characters</span>}
            <input type="password" required minLength={needsSetup ? 8 : 1} autoComplete={needsSetup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {err && <div className="notice bad" role="alert">{err}</div>}
          <button className="btn primary lg" disabled={busy}>{busy && <Spinner />}{needsSetup ? 'Create account' : 'Sign in'}</button>
        </form>
      </section>
    </div>
  );
}
