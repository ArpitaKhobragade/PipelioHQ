import { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Building2, Users, Send, Settings as Cog, Moon, Sun, LogOut, Sheet, Search, Loader2 } from 'lucide-react';
import { api } from './api.js';
import { usePoll, useToast, ago } from './ui.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Companies from './pages/Companies.jsx';
import People from './pages/People.jsx';
import Outreach from './pages/Outreach.jsx';
import Settings from './pages/Settings.jsx';

function useTheme() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'light');
  const toggle = () => {
    const t = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('ff-theme', t); } catch { /* private mode */ }
    setTheme(t);
  };
  return [theme, toggle];
}

function Shell({ user, onLogout }) {
  const [theme, toggleTheme] = useTheme();
  const [sync, setSync] = useState(null);
  const [queue, setQueue] = useState(0);
  const nav = useNavigate();
  usePoll(async () => {
    const [s, o] = await Promise.all([api.get('/sync'), api.get('/outreach')]);
    setSync(s);
    setQueue(o.stats.remaining);
  }, 6000);
  const syncTone = !sync?.connected ? '' : sync.last?.status === 'error' ? 'bad' : sync.pending > 0 ? 'warn' : 'ok';
  const syncText = !sync?.connected ? 'Sheets not connected' : sync.last?.status === 'error' ? 'Sync failed — retrying' : sync.pending > 0 ? `${sync.pending} waiting to sync` : sync.last_ok_at ? `Synced ${ago(sync.last_ok_at)}` : 'Sheets connected';
  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <div className="logo"><Search size={17} strokeWidth={2.6} /></div>
          <div>FounderFinder<small>AI lead intelligence</small></div>
        </div>
        <nav className="nav">
          <NavLink to="/" end><LayoutDashboard size={18} /><span className="lbl">Overview</span></NavLink>
          <NavLink to="/companies"><Building2 size={18} /><span className="lbl">Companies</span></NavLink>
          <NavLink to="/people"><Users size={18} /><span className="lbl">People</span></NavLink>
          <NavLink to="/outreach"><Send size={18} /><span className="lbl">Outreach</span>{queue > 0 && <span className="count">{queue}</span>}</NavLink>
          <NavLink to="/settings"><Cog size={18} /><span className="lbl">Settings</span></NavLink>
        </nav>
        <div className="side-foot">
          <button className="sync-pill" onClick={() => nav('/settings?tab=sheets')} title="Open Google Sheets settings">
            <span className={`dot ${syncTone}`} /><Sheet size={14} /><span>{syncText}</span>
          </button>
          <div className="userbar">
            <span className="email">{user.email}</span>
            <button className="icon-btn" onClick={toggleTheme} aria-label="Toggle theme" title="Toggle light/dark">{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
            <button className="icon-btn" onClick={onLogout} aria-label="Sign out" title="Sign out"><LogOut size={16} /></button>
          </div>
        </div>
      </aside>
      <main className="main">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/companies" element={<Companies />} />
          <Route path="/people" element={<People />} />
          <Route path="/outreach" element={<Outreach />} />
          <Route path="/settings" element={<Settings user={user} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState({ loading: true, user: null, needsSetup: false });
  const toast = useToast();
  const load = useCallback(async () => {
    try {
      const r = await api.get('/auth/me');
      setState({ loading: false, user: r.user, needsSetup: r.needsSetup });
    } catch (e) {
      setState({ loading: false, user: null, needsSetup: false, error: e.message });
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const h = () => setState((s) => ({ ...s, user: null }));
    window.addEventListener('ff-unauthorized', h);
    return () => window.removeEventListener('ff-unauthorized', h);
  }, []);
  if (state.loading) return <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}><Loader2 className="spin" /></div>;
  if (!state.user) return <Login needsSetup={state.needsSetup} error={state.error} onDone={load} />;
  return <Shell user={state.user} onLogout={async () => { await api.post('/auth/logout'); toast('Signed out'); load(); }} />;
}
